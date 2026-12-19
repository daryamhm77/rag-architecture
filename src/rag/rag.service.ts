import { Inject, Injectable, type OnModuleDestroy } from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import { InvalidInputError } from '../common/errors.js';
import { MetricsService, roundMs } from '../common/metrics.service.js';
import { COLLECTION } from '../common/tokens.js';
import { chunkText } from './chunker.js';
import type { IngestRequest, IngestResult, SearchRequest, SearchResult, StoreStats } from './contracts.js';
import { EMBEDDING_PROVIDER, type EmbeddingProvider } from './embeddings/embedding.provider.js';
import { VECTOR_STORE, type ChunkRecord, type VectorStore } from './vector-store/index.js';

/**
 * The retrieval half of RAG: chunk → embed → store, and embed → search.
 * Every architecture runs this same class; only *where* it runs changes
 * (inside the API, inside a queue worker, or inside a separate microservice).
 */
@Injectable()
export class RagService implements OnModuleDestroy {
  constructor(
    @Inject(EMBEDDING_PROVIDER) private readonly embeddings: EmbeddingProvider,
    @Inject(VECTOR_STORE) private readonly store: VectorStore,
    @Inject(COLLECTION) private readonly collection: string,
    private readonly metrics: MetricsService,
  ) {}

  async ingest(request: IngestRequest): Promise<IngestResult> {
    const total = performance.now();
    const chunked = await this.metrics.time('chunk', async () => chunkText(request.text));
    if (!chunked.result.length) throw new InvalidInputError('The document has no text to index');

    const embedded = await this.metrics.time('embed', async () => this.embeddings.embed(chunked.result));
    const documentId = randomUUID();
    const records = chunked.result.map(
      (content, chunkIndex): ChunkRecord => ({
        id: randomUUID(),
        documentId,
        title: request.title,
        chunkIndex,
        content,
        embedding: embedded.result[chunkIndex] ?? [],
      }),
    );
    const stored = await this.metrics.time('store', async () => this.store.upsert(this.collection, records));
    this.metrics.ingestTotal.inc({ status: 'indexed' });

    return {
      documentId,
      title: request.title,
      chunks: records.length,
      timings: {
        chunk: chunked.ms,
        embed: embedded.ms,
        store: stored.ms,
        total: roundMs(performance.now() - total),
      },
    };
  }

  async search(request: SearchRequest): Promise<SearchResult> {
    const embedded = await this.metrics.time('embed', async () => this.embeddings.embed([request.query]));
    const [vector] = embedded.result;
    if (!vector) throw new InvalidInputError('Embedding provider returned no vector for the query');
    const found = await this.metrics.time('search', async () =>
      this.store.search(this.collection, vector, request.topK),
    );
    return { hits: found.result, timings: { embed: embedded.ms, search: found.ms } };
  }

  async stats(): Promise<StoreStats> {
    return { collection: this.collection, store: this.store.kind, chunks: await this.store.count(this.collection) };
  }

  async reset(): Promise<StoreStats> {
    await this.store.reset(this.collection);
    return this.stats();
  }

  async onModuleDestroy(): Promise<void> {
    await this.store.close();
  }
}
