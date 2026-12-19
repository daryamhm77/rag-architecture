import { config, type VectorStoreKind } from '../../config.js';
import { memoryStore } from './memory.store.js';
import { pgvectorStore } from './pgvector.store.js';
import { qdrantStore } from './qdrant.store.js';
import type { VectorStore } from './vector-store.js';

const storeFactories = {
  pgvector: () => pgvectorStore(config.vectorStore.databaseUrl),
  qdrant: () => qdrantStore(config.vectorStore.qdrantUrl),
  memory: () => memoryStore(),
} as const satisfies Record<VectorStoreKind, () => VectorStore>;

export const createVectorStore = (): VectorStore => storeFactories[config.vectorStore.kind]();

export { VECTOR_STORE, type ChunkRecord, type VectorStore } from './vector-store.js';
