import type { VectorStoreKind } from '../../config.js';
import type { SearchHit } from '../contracts.js';

/** One stored chunk with its embedding. */
export interface ChunkRecord extends Omit<SearchHit, 'score'> {
  readonly embedding: readonly number[];
}

/**
 * The storage half of RAG. pgvector (vectors inside PostgreSQL), Qdrant (a
 * dedicated vector database) and an in-memory store all implement it, which
 * is what lets the lab compare them without touching the pipeline.
 */
export interface VectorStore {
  readonly kind: VectorStoreKind;
  upsert(collection: string, records: readonly ChunkRecord[]): Promise<void>;
  search(collection: string, vector: readonly number[], topK: number): Promise<SearchHit[]>;
  count(collection: string): Promise<number>;
  reset(collection: string): Promise<void>;
  close(): Promise<void>;
}

export const VECTOR_STORE = Symbol('VECTOR_STORE');

export function cosineSimilarity(a: readonly number[], b: readonly number[]): number {
  const { dot, normA, normB } = a.reduce(
    (acc, value, i) => {
      const other = b[i] ?? 0;
      return { dot: acc.dot + value * other, normA: acc.normA + value * value, normB: acc.normB + other * other };
    },
    { dot: 0, normA: 0, normB: 0 },
  );
  const denominator = Math.sqrt(normA) * Math.sqrt(normB);
  return denominator ? dot / denominator : 0;
}
