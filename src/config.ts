import 'dotenv/config';

/** The three architectures this lab compares. */
export const ARCH_MODES = ['monolith', 'queue', 'microservice'] as const;
export type ArchMode = (typeof ARCH_MODES)[number];

/** Every process the lab runs: the three APIs plus the queue worker and the retrieval microservice. */
export type ProcessRole = ArchMode | 'worker' | 'retrieval';

export const VECTOR_STORES = ['pgvector', 'qdrant', 'memory'] as const;
export type VectorStoreKind = (typeof VECTOR_STORES)[number];

export const PROVIDERS = ['openai', 'fake'] as const;
export type ProviderKind = (typeof PROVIDERS)[number];
const FAKE_PROVIDER: ProviderKind = 'fake';

const MONOLITH_PORT = 3001;
const QUEUE_PORT = 3002;
const GATEWAY_PORT = 3003;
const WORKER_PORT = 3004;
const RETRIEVAL_PORT = 3005;
const DEFAULT_REDIS_PORT = 6379;
const DEFAULT_RETRIEVAL_TCP_PORT = 4000;
const DEFAULT_CHUNK_SIZE = 800;
const DEFAULT_CHUNK_OVERLAP = 120;
const DEFAULT_TOP_K = 4;
const DEFAULT_FAKE_LLM_DELAY_MS = 0;

/** Default HTTP port for each process, so all of them can run side by side. */
export const DEFAULT_PORTS = Object.freeze({
  monolith: MONOLITH_PORT,
  queue: QUEUE_PORT,
  microservice: GATEWAY_PORT,
  worker: WORKER_PORT,
  retrieval: RETRIEVAL_PORT,
} as const satisfies Record<ProcessRole, number>);

const ARCH_FLAG = '--arch=';
const DECIMAL = 10;

const env = (key: string, fallback: string): string => process.env[key] ?? fallback;

function int(key: string, fallback: number): number {
  const raw = process.env[key];
  if (raw === undefined) return fallback;
  const value = Number.parseInt(raw, DECIMAL);
  if (Number.isNaN(value)) throw new Error(`Env ${key} must be a number, got "${raw}"`);
  return value;
}

function oneOf<TValue extends string>(key: string, allowed: readonly TValue[], fallback: TValue): TValue {
  const value = env(key, fallback);
  const match = allowed.find((option) => option === value);
  if (!match) throw new Error(`Env ${key} must be one of ${allowed.join(', ')}, got "${value}"`);
  return match;
}

/** Reads `--arch=xxx` from the command line, then the ARCH env var. */
export function archFromArgs(): ArchMode {
  const flag = process.argv.find((arg) => arg.startsWith(ARCH_FLAG))?.slice(ARCH_FLAG.length);
  const value = flag ?? process.env.ARCH ?? 'monolith';
  const match = ARCH_MODES.find((mode) => mode === value);
  if (!match) throw new Error(`Unknown architecture "${value}", expected ${ARCH_MODES.join(', ')}`);
  return match;
}

export const config = Object.freeze({
  embedding: {
    provider: oneOf('EMBEDDING_PROVIDER', PROVIDERS, 'openai'),
    baseUrl: env('EMBEDDING_BASE_URL', 'http://localhost:11434/v1'),
    model: env('EMBEDDING_MODEL', 'bge-m3'),
    apiKey: env('EMBEDDING_API_KEY', 'ollama'),
  },
  llm: {
    provider: oneOf('LLM_PROVIDER', PROVIDERS, 'openai'),
    baseUrl: env('LLM_BASE_URL', 'http://localhost:11434/v1'),
    model: env('LLM_MODEL', 'qwen2.5:3b'),
    apiKey: env('LLM_API_KEY', 'ollama'),
    fakeDelayMs: int('FAKE_LLM_DELAY_MS', DEFAULT_FAKE_LLM_DELAY_MS),
  },
  vectorStore: {
    kind: oneOf('VECTOR_STORE', VECTOR_STORES, 'pgvector'),
    databaseUrl: env('DATABASE_URL', 'postgres://rag:rag@localhost:5432/rag'),
    qdrantUrl: env('QDRANT_URL', 'http://localhost:6333'),
  },
  redis: {
    host: env('REDIS_HOST', 'localhost'),
    port: int('REDIS_PORT', DEFAULT_REDIS_PORT),
  },
  retrieval: {
    host: env('RETRIEVAL_HOST', 'localhost'),
    tcpPort: int('RETRIEVAL_TCP_PORT', DEFAULT_RETRIEVAL_TCP_PORT),
  },
  rag: {
    chunkSize: int('CHUNK_SIZE', DEFAULT_CHUNK_SIZE),
    chunkOverlap: int('CHUNK_OVERLAP', DEFAULT_CHUNK_OVERLAP),
    topK: int('TOP_K', DEFAULT_TOP_K),
  },
});

export type AppConfig = typeof config;

/** "openai:bge-m3" for a real model; just "fake" for the offline stand-in, whose model setting is unused. */
export const describeProvider = (provider: ProviderKind, model: string): string =>
  provider === FAKE_PROVIDER ? provider : `${provider}:${model}`;

/**
 * Each architecture keeps its own collection/table, so a benchmark of one
 * never reads data ingested by another.
 */
export function collectionFor(arch: ArchMode): string {
  return env('COLLECTION', `rag_${arch}`);
}

export function portFor(role: ProcessRole): number {
  return int('PORT', DEFAULT_PORTS[role]);
}
