import { Module } from '@nestjs/common';
import { createEmbeddingProvider, EMBEDDING_PROVIDER } from './embeddings/embedding.provider.js';
import { LlmRouter } from './llm/llm.router.js';
import { RagService } from './rag.service.js';
import { createVectorStore, VECTOR_STORE } from './vector-store/index.js';

/** Embeddings + vector store + RagService: whatever process owns the data imports this. */
@Module({
  providers: [
    { provide: EMBEDDING_PROVIDER, useFactory: createEmbeddingProvider },
    { provide: VECTOR_STORE, useFactory: createVectorStore },
    RagService,
  ],
  exports: [RagService],
})
export class RetrievalCoreModule {}

/** The LLM router (primary + fallback providers): whatever process writes the final answer imports this. */
@Module({
  providers: [LlmRouter],
  exports: [LlmRouter],
})
export class GenerationModule {}
