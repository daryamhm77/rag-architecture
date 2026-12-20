import 'dotenv/config';

/**
 * The architectures this lab compares:
 *  monolith · queue (BullMQ) · stream (Kafka/Redpanda) · microservice (TCP) · grpc (gRPC)
 */
export const ARCH_MODES = ['monolith', 'queue', 'stream', 'microservice', 'grpc'] as const;
export type ArchMode = (typeof ARCH_MODES)[number];

/** Every process the lab runs: the APIs plus the two workers and the retrieval microservice. */
export type ProcessRole = ArchMode | 'worker' | 'stream-worker' | 'retrieval';

export const VECTOR_STORES = ['pgvector', 'qdrant', 'memory'] as const;
export type VectorStoreKind = (typeof VECTOR_STORES)[number];

export const PROVIDERS = ['openai', 'fake'] as const;
export type ProviderKind = (typeof PROVIDERS)[number];
const FAKE_PROVIDER: ProviderKind = 'fake';

/** The fallback LLM can also be switched off. */
export const FALLBACK_PROVIDERS = ['none', ...PROVIDERS] as const;
export type FallbackKind = (typeof FALLBACK_PROVIDERS)[number];

const MONOLITH_PORT = 3001;
const QUEUE_PORT = 3002;
const GATEWAY_PORT = 3003;
const WORKER_PORT = 3004;
const RETRIEVAL_PORT = 3005;
const STREAM_PORT = 3006;
const GRPC_GATEWAY_PORT = 3007;
const STREAM_WORKER_PORT = 3008;
const DEFAULT_REDIS_PORT = 6379;
const DEFAULT_RETRIEVAL_TCP_PORT = 4000;
const DEFAULT_RETRIEVAL_GRPC_PORT = 50051;
const DEFAULT_CHUNK_SIZE = 800;
const DEFAULT_CHUNK_OVERLAP = 120;
const DEFAULT_TOP_K = 4;
const DEFAULT_FAKE_LLM_DELAY_MS = 0;
const DEFAULT_FAKE_TOKEN_DELAY_MS = 0;
const DEFAULT_LLM_TIMEOUT_MS = 120_000;
const DEFAULT_LLM_RETRIES = 1;
const DEFAULT_CIRCUIT_FAILURES = 3;
const DEFAULT_CIRCUIT_OPEN_MS = 30_000;
const DEFAULT_RATE_LIMIT_RPS = 0;
const DEFAULT_RATE_LIMIT_BURST = 20;
const DEFAULT_CACHE_SIMILARITY = 0.95;
const DEFAULT_CACHE_TTL_SECONDS = 3600;
const DEFAULT_CACHE_MAX_ENTRIES = 500;
const DEFAULT_STREAM_PARTITIONS = 3;
const DEFAULT_PRICE = 0;

/** Default HTTP port for each process, so all of them can run side by side. */
export const DEFAULT_PORTS = Object.freeze({
  monolith: MONOLITH_PORT,
  queue: QUEUE_PORT,
  microservice: GATEWAY_PORT,
  worker: WORKER_PORT,
  retrieval: RETRIEVAL_PORT,
  stream: STREAM_PORT,
  grpc: GRPC_GATEWAY_PORT,
  'stream-worker': STREAM_WORKER_PORT,
} as const satisfies Record<ProcessRole, number>);

const ARCH_FLAG = '--arch=';
const DECIMAL = 10;
const LIST_SEPARATOR = ',';
const TRUE_VALUES: readonly string[] = ['1', 'true', 'yes', 'on'];

const env = (key: string, fallback: string): string => process.env[key] ?? fallback;

function int(key: string, fallback: number): number {
  const raw = process.env[key];
  if (raw === undefined) return fallback;
  const value = Number.parseInt(raw, DECIMAL);
  if (Number.isNaN(value)) throw new Error(`Env ${key} must be an integer, got "${raw}"`);
  return value;
}

function num(key: string, fallback: number): number {
  const raw = process.env[key];
  if (raw === undefined) return fallback;
  const value = Number.parseFloat(raw);
  if (Number.isNaN(value)) throw new Error(`Env ${key} must be a number, got "${raw}"`);
  return value;
}

function bool(key: string, fallback: boolean): boolean {
  const raw = process.env[key];
  return raw === undefined ? fallback : TRUE_VALUES.includes(raw.toLowerCase());
}

function list(key: string): readonly string[] {
  return env(key, '')
    .split(LIST_SEPARATOR)
    .map((item) => item.trim())
    .filter(Boolean);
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

/** Price in USD per million tokens; 0 for a local model. Used by the cost model of the hybrid experiment. */
export interface Pricing {
  readonly inputPerMillion: number;
  readonly outputPerMillion: number;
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
    pricing: {
      inputPerMillion: num('LLM_PRICE_INPUT_PER_M', DEFAULT_PRICE),
      outputPerMillion: num('LLM_PRICE_OUTPUT_PER_M', DEFAULT_PRICE),
    },
    fallback: {
      provider: oneOf('LLM_FALLBACK_PROVIDER', FALLBACK_PROVIDERS, 'none'),
      baseUrl: env('LLM_FALLBACK_BASE_URL', 'http://localhost:11434/v1'),
      model: env('LLM_FALLBACK_MODEL', 'qwen2.5:1.5b'),
      apiKey: env('LLM_FALLBACK_API_KEY', 'ollama'),
      pricing: {
        inputPerMillion: num('LLM_FALLBACK_PRICE_INPUT_PER_M', DEFAULT_PRICE),
        outputPerMillion: num('LLM_FALLBACK_PRICE_OUTPUT_PER_M', DEFAULT_PRICE),
      },
    },
    timeoutMs: int('LLM_TIMEOUT_MS', DEFAULT_LLM_TIMEOUT_MS),
    retries: int('LLM_RETRIES', DEFAULT_LLM_RETRIES),
    circuitFailures: int('LLM_CIRCUIT_FAILURES', DEFAULT_CIRCUIT_FAILURES),
    circuitOpenMs: int('LLM_CIRCUIT_OPEN_MS', DEFAULT_CIRCUIT_OPEN_MS),
    fakeDelayMs: int('FAKE_LLM_DELAY_MS', DEFAULT_FAKE_LLM_DELAY_MS),
    fakeTokenDelayMs: int('FAKE_LLM_TOKEN_DELAY_MS', DEFAULT_FAKE_TOKEN_DELAY_MS),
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
  stream: {
    brokers: list('KAFKA_BROKERS').length ? list('KAFKA_BROKERS') : ['localhost:19092'],
    partitions: int('KAFKA_PARTITIONS', DEFAULT_STREAM_PARTITIONS),
  },
  retrieval: {
    host: env('RETRIEVAL_HOST', 'localhost'),
    tcpPort: int('RETRIEVAL_TCP_PORT', DEFAULT_RETRIEVAL_TCP_PORT),
    grpcPort: int('RETRIEVAL_GRPC_PORT', DEFAULT_RETRIEVAL_GRPC_PORT),
  },
  gateway: {
    /** Empty = no authentication. Otherwise clients send `x-api-key` or `Authorization: Bearer`. */
    apiKeys: list('API_KEYS'),
    /** Requests per second per client; 0 disables rate limiting. */
    rateLimitRps: num('RATE_LIMIT_RPS', DEFAULT_RATE_LIMIT_RPS),
    rateLimitBurst: int('RATE_LIMIT_BURST', DEFAULT_RATE_LIMIT_BURST),
  },
  cache: {
    enabled: bool('CACHE_ENABLED', true),
    /** Cosine similarity above which a new question reuses a cached answer. */
    similarity: num('CACHE_SIMILARITY', DEFAULT_CACHE_SIMILARITY),
    ttlSeconds: int('CACHE_TTL_SECONDS', DEFAULT_CACHE_TTL_SECONDS),
    maxEntries: int('CACHE_MAX_ENTRIES', DEFAULT_CACHE_MAX_ENTRIES),
  },
  rag: {
    chunkSize: int('CHUNK_SIZE', DEFAULT_CHUNK_SIZE),
    chunkOverlap: int('CHUNK_OVERLAP', DEFAULT_CHUNK_OVERLAP),
    topK: int('TOP_K', DEFAULT_TOP_K),
  },
  resultsDir: env('RESULTS_DIR', 'results'),
});

export type AppConfig = typeof config;

/** "openai:bge-m3" for a real model; just "fake" for the offline stand-in, whose model setting is unused. */
export const describeProvider = (provider: ProviderKind, model: string): string =>
  provider === FAKE_PROVIDER ? provider : `${provider}:${model}`;

/** Which architecture's data a process reads and writes. Both microservice gateways share one retrieval service. */
const COLLECTION_OWNER = Object.freeze({
  monolith: 'monolith',
  queue: 'queue',
  stream: 'stream',
  microservice: 'microservice',
  grpc: 'microservice',
} as const satisfies Record<ArchMode, ArchMode>);

/** Each architecture keeps its own collection/table, so a benchmark of one never reads another's data. */
export function collectionFor(arch: ArchMode): string {
  return env('COLLECTION', `rag_${COLLECTION_OWNER[arch]}`);
}

export function portFor(role: ProcessRole): number {
  return int('PORT', DEFAULT_PORTS[role]);
}
