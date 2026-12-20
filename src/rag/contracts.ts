/**
 * Shapes shared by every architecture: the HTTP API, queue/stream jobs and the
 * TCP/gRPC messages to the retrieval microservice all use them, so the
 * architectures are compared on exactly the same contract.
 */

/** Duration of each pipeline stage in milliseconds, e.g. { embed: 12.3, search: 4.1 }. */
export type StageTimings = Readonly<Record<string, number>>;

export interface ChunkOptions {
  /** Target maximum characters per chunk; a chunk can exceed it by at most `overlap`. */
  readonly size: number;
  /** Characters of the previous chunk repeated at the start of the next one. */
  readonly overlap: number;
}

export interface IngestRequest {
  readonly title: string;
  readonly text: string;
  /** Overrides the server's chunking for this document (used by the quality evaluation). */
  readonly chunking?: ChunkOptions;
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

export interface VectorSearchRequest {
  readonly vector: readonly number[];
  readonly topK: number;
}

export interface SearchResult {
  readonly hits: readonly SearchHit[];
  readonly timings: StageTimings;
}

export interface TokenUsage {
  readonly promptTokens: number;
  readonly completionTokens: number;
}

export interface AskResult {
  readonly answer: string;
  readonly sources: readonly SearchHit[];
  readonly timings: StageTimings;
  /** Which LLM actually answered (after any fallback), e.g. "openai:qwen2.5:3b". */
  readonly model: string;
  readonly cached: boolean;
  readonly usage: TokenUsage;
  readonly costUsd: number;
  /** Providers skipped before `model` answered (empty when the primary answered). */
  readonly fallbacks: readonly string[];
}

/** Server-Sent Events of POST /ask/stream, in order: meta → token* → done (or error). */
export interface AskStreamEvents {
  readonly meta: { readonly sources: readonly SearchHit[]; readonly cached: boolean; readonly timings: StageTimings };
  readonly token: { readonly text: string };
  readonly done: AskResult;
  readonly error: { readonly message: string };
}

export interface StoreStats {
  readonly collection: string;
  readonly store: string;
  readonly chunks: number;
}

/** Ingestion either finished in the request (monolith, microservices) or was queued (queue, stream). */
export type IngestResponse =
  | ({ readonly status: 'indexed' } & IngestResult)
  | { readonly status: 'queued'; readonly jobId: string };

export const JOB_STATES = ['queued', 'active', 'completed', 'failed', 'unknown'] as const;
export type JobState = (typeof JOB_STATES)[number];

export interface JobStatus {
  readonly jobId: string;
  readonly state: string;
  readonly result: IngestResult | null;
  readonly failedReason: string | null;
}

/** TCP message patterns of the retrieval microservice. */
export const RETRIEVAL_PATTERNS = Object.freeze({
  ingest: 'rag.ingest',
  embed: 'rag.embed',
  searchByVector: 'rag.searchByVector',
  stats: 'rag.stats',
  reset: 'rag.reset',
} as const);

export const INGEST_QUEUE = 'ingest';
export const INGEST_JOB = 'ingest-document';
export const INGEST_TOPIC = 'rag.ingest';
