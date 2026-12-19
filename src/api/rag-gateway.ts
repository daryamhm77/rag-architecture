import type {
  AskResult,
  IngestRequest,
  IngestResponse,
  JobStatus,
  SearchRequest,
  SearchResult,
  StoreStats,
} from '../rag/contracts.js';

/**
 * What the HTTP API needs from "the RAG system". Each architecture provides
 * its own implementation; the controller and the HTTP contract never change.
 *
 *  - monolith:     LocalRagGateway  — everything in this process
 *  - queue:        QueueRagGateway  — ingestion goes through Redis/BullMQ to a worker
 *  - microservice: RemoteRagGateway — retrieval lives in another service over TCP
 */
export interface RagGateway {
  ingest(request: IngestRequest): Promise<IngestResponse>;
  jobStatus(jobId: string): Promise<JobStatus>;
  search(request: SearchRequest): Promise<SearchResult>;
  ask(question: string, topK: number): Promise<AskResult>;
  stats(): Promise<StoreStats>;
  reset(): Promise<StoreStats>;
}

export const RAG_GATEWAY = Symbol('RAG_GATEWAY');
