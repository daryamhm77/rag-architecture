import type { Timed } from '../common/metrics.service.js';
import type { IngestRequest, IngestResponse, JobStatus, SearchHit, StoreStats } from '../rag/contracts.js';
import type { RagService } from '../rag/rag.service.js';

/**
 * What the API needs from "the data side" of RAG. This is the one seam
 * where the architectures differ; the ask pipeline, cache, LLM gateway and
 * HTTP contract above it are identical for all of them.
 *
 *  monolith      LocalRetrieval    — in this process
 *  queue         QueueRetrieval    — ingestion via Redis/BullMQ to workers
 *  stream        StreamRetrieval   — ingestion via a Kafka (Redpanda) topic to a consumer group
 *  microservice  TcpRetrieval      — retrieval service over Nest TCP
 *  grpc          GrpcRetrieval     — the same retrieval service over gRPC
 */
export interface RetrievalPort {
  ingest(request: IngestRequest): Promise<IngestResponse>;
  jobStatus(jobId: string): Promise<JobStatus>;
  embed(text: string): Promise<Timed<number[]>>;
  searchByVector(vector: readonly number[], topK: number): Promise<Timed<SearchHit[]>>;
  stats(): Promise<StoreStats>;
  reset(): Promise<StoreStats>;
}

export const RETRIEVAL_PORT = Symbol('RETRIEVAL_PORT');

/** The read side every in-process architecture shares (monolith, queue, stream). */
export type LocalReads = Pick<RetrievalPort, 'embed' | 'searchByVector' | 'stats'>;

export const localReads = (rag: RagService): LocalReads => ({
  embed: async (text) => rag.embedQuery(text),
  searchByVector: async (vector, topK) => rag.searchByVector(vector, topK),
  stats: async () => rag.stats(),
});
