/**
 * Shapes shared by every architecture: the HTTP API, the queue jobs and the
 * TCP messages between the gateway and the retrieval microservice all use them,
 * so the three architectures are compared on exactly the same contract.
 */

/** Duration of each pipeline stage in milliseconds, e.g. { embed: 12.3, search: 4.1 }. */
export type StageTimings = Readonly<Record<string, number>>;

export interface IngestRequest {
  readonly title: string;
  readonly text: string;
}

export interface IngestResult {
  readonly documentId: string;
  readonly title: string;
  readonly chunks: number;
  readonly timings: StageTimings;
}

export interface SearchHit {
  readonly id: string;
  readonly documentId: string;
  readonly title: string;
  readonly chunkIndex: number;
  readonly content: string;
  readonly score: number;
}

export interface SearchRequest {
  readonly query: string;
  readonly topK: number;
}

export interface SearchResult {
  readonly hits: readonly SearchHit[];
  readonly timings: StageTimings;
}

export interface AskResult {
  readonly answer: string;
  readonly sources: readonly SearchHit[];
  readonly timings: StageTimings;
  readonly model: string;
}

export interface StoreStats {
  readonly collection: string;
  readonly store: string;
  readonly chunks: number;
}

/** Ingestion either finished in the request (monolith, microservice) or was queued (event-driven). */
export type IngestResponse =
  | ({ readonly status: 'indexed' } & IngestResult)
  | { readonly status: 'queued'; readonly jobId: string };

export interface JobStatus {
  readonly jobId: string;
  readonly state: string;
  readonly result: IngestResult | null;
  readonly failedReason: string | null;
}

/** TCP message patterns of the retrieval microservice. */
export const RETRIEVAL_PATTERNS = Object.freeze({
  ingest: 'rag.ingest',
  search: 'rag.search',
  stats: 'rag.stats',
  reset: 'rag.reset',
} as const);

export const INGEST_QUEUE = 'ingest';
export const INGEST_JOB = 'ingest-document';
