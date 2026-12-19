import { QdrantClient } from '@qdrant/js-client-rest';
import { VectorStoreError, errorMessage } from '../../common/errors.js';
import type { SearchHit } from '../contracts.js';
import { isRecord } from '../openai-client.js';
import type { VectorStore } from './vector-store.js';

const STORE = 'qdrant';

type Payload = Omit<SearchHit, 'id' | 'score'>;

const isPayload = (value: unknown): value is Payload =>
  isRecord(value) &&
  typeof value.documentId === 'string' &&
  typeof value.title === 'string' &&
  typeof value.chunkIndex === 'number' &&
  typeof value.content === 'string';

/**
 * Vectors in Qdrant, a dedicated vector database: the "specialised store"
 * architecture, compared against pgvector in the report.
 */
export function qdrantStore(url: string): VectorStore {
  const client = new QdrantClient({ url });
  const ready = new Map<string, Promise<void>>();

  const guard = async <TResult>(operation: string, fn: () => Promise<TResult>): Promise<TResult> => {
    try {
      return await fn();
    } catch (err) {
      throw new VectorStoreError(STORE, `${operation} failed: ${errorMessage(err)}`, { cause: err });
    }
  };

  const exists = async (collection: string): Promise<boolean> =>
    guard('collectionExists', async () => (await client.collectionExists(collection)).exists);

  const createIfMissing = async (collection: string, size: number): Promise<void> => {
    if (await exists(collection)) return;
    await guard('createCollection', async () => {
      await client.createCollection(collection, { vectors: { size, distance: 'Cosine' } });
    });
  };

  /** One creation per collection, even when several ingest jobs arrive at once. */
  const ensureCollection = async (collection: string, size: number): Promise<void> => {
    const pending = ready.get(collection) ?? createIfMissing(collection, size);
    ready.set(collection, pending);
    try {
      await pending;
    } catch (err) {
      ready.delete(collection);
      throw err;
    }
  };

  return {
    kind: 'qdrant',
    upsert: async (collection, records) => {
      const [first] = records;
      if (!first) return;
      await ensureCollection(collection, first.embedding.length);
      await guard('upsert', async () => {
        await client.upsert(collection, {
          wait: true,
          points: records.map(({ id, embedding, ...payload }) => ({ id, vector: [...embedding], payload })),
        });
      });
    },
    search: async (collection, vector, topK) => {
      if (!(await exists(collection))) return [];
      const response = await guard('query', async () =>
        client.query(collection, { query: [...vector], limit: topK, with_payload: true }),
      );
      return response.points.flatMap((point): SearchHit[] =>
        isPayload(point.payload) ? [{ id: String(point.id), score: point.score, ...point.payload }] : [],
      );
    },
    count: async (collection) => {
      if (!(await exists(collection))) return 0;
      return guard('count', async () => (await client.count(collection, { exact: true })).count);
    },
    reset: async (collection) => {
      ready.delete(collection);
      if (await exists(collection)) await guard('deleteCollection', async () => client.deleteCollection(collection));
    },
    close: async () => {
      ready.clear();
    },
  };
}
