import { config, type ProviderKind } from '../../config.js';
import { ProviderError } from '../../common/errors.js';
import { isRecord, postJson, type OpenAiEndpoint } from '../openai-client.js';

export interface EmbeddingProvider {
  /** Human-readable id shown in /health, e.g. "openai:bge-m3". */
  readonly name: string;
  embed(texts: readonly string[]): Promise<number[][]>;
}

export const EMBEDDING_PROVIDER = Symbol('EMBEDDING_PROVIDER');

const EMBED_BATCH_SIZE = 32;
const FAKE_DIMENSIONS = 256;
const FNV_OFFSET = 0x811c9dc5;
const FNV_PRIME = 0x01000193;

// Word tokens: runs of letters or digits in any script.
// "Hello, world 42 سلام دنیا" → Hello, world, 42, سلام, دنیا; "--- !!!" yields none.
// https://regex101.com/?flavor=javascript&regex=%5B%5Cp%7BL%7D%5Cp%7BN%7D%5D%2B&flags=gmu&testString=Hello%2C%20world%2042%20%D8%B3%D9%84%D8%A7%D9%85%20%D8%AF%D9%86%DB%8C%D8%A7%0A---%20!!!
const WORD_PATTERN = /[\p{L}\p{N}]+/gu;

interface EmbeddingItem {
  readonly index: number;
  readonly embedding: number[];
}

const isEmbeddingItem = (value: unknown): value is EmbeddingItem =>
  isRecord(value) &&
  typeof value.index === 'number' &&
  Array.isArray(value.embedding) &&
  value.embedding.every((n) => typeof n === 'number');

function chunkArray<TItem>(items: readonly TItem[], size: number): TItem[][] {
  return Array.from({ length: Math.ceil(items.length / size) }, (_, i) => items.slice(i * size, (i + 1) * size));
}

/** Any OpenAI-compatible /embeddings endpoint: Ollama (local) or a cloud API. */
export function openAiEmbeddings(endpoint: OpenAiEndpoint, model: string): EmbeddingProvider {
  const embedBatch = async (batch: readonly string[]): Promise<number[][]> => {
    const body = await postJson(endpoint, '/embeddings', { model, input: batch });
    const data = isRecord(body) ? body.data : undefined;
    if (!Array.isArray(data) || !data.every(isEmbeddingItem) || data.length !== batch.length) {
      throw new ProviderError(endpoint.name, `Unexpected /embeddings response for model "${model}"`);
    }
    return [...data].sort((a, b) => a.index - b.index).map((item) => item.embedding);
  };

  return {
    name: `${endpoint.name}:${model}`,
    embed: async (texts) => {
      const batches = chunkArray(texts, EMBED_BATCH_SIZE);
      const results = await Promise.all(batches.map(embedBatch));
      return results.flat();
    },
  };
}

/** FNV-1a: a fast, stable string hash used to place words into vector buckets. */
function fnv1a(word: string): number {
  return Array.from(word).reduce(
    (hash, char) => Math.imul(hash ^ (char.codePointAt(0) ?? 0), FNV_PRIME) >>> 0,
    FNV_OFFSET,
  );
}

function normalize(vector: readonly number[]): number[] {
  const norm = Math.hypot(...vector);
  return norm ? vector.map((v) => v / norm) : [...vector];
}

/**
 * Offline "hashing trick" embedding: each word adds 1 to a hashed bucket.
 * It needs no model, so the whole system (and load tests that should not be
 * bottlenecked by a model) runs anywhere. Retrieval is lexical, not semantic.
 */
export function fakeEmbeddings(dimensions: number = FAKE_DIMENSIONS): EmbeddingProvider {
  const embedOne = (text: string): number[] => {
    const words = text.toLowerCase().match(WORD_PATTERN) ?? [];
    const counts = words.reduce<number[]>((acc, word) => {
      const bucket = fnv1a(word) % dimensions;
      return acc.map((value, i) => (i === bucket ? value + 1 : value));
    }, new Array<number>(dimensions).fill(0));
    return normalize(counts);
  };
  return {
    name: `fake:hash-${dimensions}`,
    embed: async (texts) => texts.map(embedOne),
  };
}

const embeddingFactories = {
  openai: () =>
    openAiEmbeddings(
      { name: 'openai', baseUrl: config.embedding.baseUrl, apiKey: config.embedding.apiKey },
      config.embedding.model,
    ),
  fake: () => fakeEmbeddings(),
} as const satisfies Record<ProviderKind, () => EmbeddingProvider>;

export const createEmbeddingProvider = (): EmbeddingProvider => embeddingFactories[config.embedding.provider]();
