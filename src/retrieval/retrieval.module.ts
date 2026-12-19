import { Controller, Module, UseFilters } from '@nestjs/common';
import { MessagePattern, Payload } from '@nestjs/microservices';
import { collectionFor } from '../config.js';
import { CoreModule } from '../common/core.module.js';
import { RETRIEVAL_PATTERNS, type IngestResult, type SearchResult, type StoreStats } from '../rag/contracts.js';
import { RagService } from '../rag/rag.service.js';
import { RetrievalCoreModule } from '../rag/rag.modules.js';
import { parseIngestBody, parseSearchBody } from '../api/validation.js';
import { RpcErrorFilter } from './rpc-error.filter.js';

/** TCP handlers of the retrieval microservice; the gateway calls them with ClientProxy.send(). */
@Controller()
@UseFilters(RpcErrorFilter)
class RetrievalController {
  constructor(private readonly rag: RagService) {}

  @MessagePattern(RETRIEVAL_PATTERNS.ingest)
  async ingest(@Payload() payload: unknown): Promise<IngestResult> {
    return this.rag.ingest(parseIngestBody(payload));
  }

  @MessagePattern(RETRIEVAL_PATTERNS.search)
  async search(@Payload() payload: unknown): Promise<SearchResult> {
    return this.rag.search(parseSearchBody(payload));
  }

  @MessagePattern(RETRIEVAL_PATTERNS.stats)
  async stats(): Promise<StoreStats> {
    return this.rag.stats();
  }

  @MessagePattern(RETRIEVAL_PATTERNS.reset)
  async reset(): Promise<StoreStats> {
    return this.rag.reset();
  }
}

/** Owns embeddings + the vector store in the microservices architecture. */
@Module({
  imports: [CoreModule.forRole('retrieval', 'microservice', collectionFor('microservice')), RetrievalCoreModule],
  controllers: [RetrievalController],
})
export class RetrievalModule {}
