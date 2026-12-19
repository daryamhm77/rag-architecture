import type { SearchHit } from '../contracts.js';
import { cosineSimilarity, type ChunkRecord, type VectorStore } from './vector-store.js';

/**
 * Brute-force in-process store. Only valid when a single process both writes
 * and reads (monolith, retrieval microservice); the queue architecture needs a
 * shared database because the worker and the API are separate processes.
 */
export function memoryStore(): VectorStore {
  const collections = new Map<string, readonly ChunkRecord[]>();

  return {
    kind: 'memory',
    upsert: async (collection, records) => {
      collections.set(collection, [...(collections.get(collection) ?? []), ...records]);
    },
    search: async (collection, vector, topK) =>
      (collections.get(collection) ?? [])
        .map(({ embedding, ...rest }): SearchHit => ({ ...rest, score: cosineSimilarity(vector, embedding) }))
        .sort((a, b) => b.score - a.score)
        .slice(0, topK),
    count: async (collection) => collections.get(collection)?.length ?? 0,
    reset: async (collection) => {
      collections.delete(collection);
    },
    close: async () => {
      collections.clear();
    },
  };
}
