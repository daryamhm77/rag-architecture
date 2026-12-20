import { Controller, Injectable, Module, UseFilters } from '@nestjs/common';
import { GrpcMethod, MessagePattern, Payload } from '@nestjs/microservices';
import { collectionFor } from '../config.js';
import { CoreModule } from '../common/core.module.js';
import { parseEmbedBody, parseIngestBody, parseVectorSearchBody } from '../api/validation.js';
import type { EmbedReply, SearchReply } from '../api/ports/remote.port.js';
import { RETRIEVAL_PATTERNS, type IngestResult, type StoreStats } from '../rag/contracts.js';
import { RagService } from '../rag/rag.service.js';
import { RetrievalCoreModule } from '../rag/rag.modules.js';
import { RpcErrorFilter } from './rpc-error.filter.js';

const GRPC_SERVICE = 'Retrieval';

/** The operations of the retrieval service, independent of transport. */
@Injectable()
class RetrievalHandlers {
  constructor(private readonly rag: RagService) {}

  async ingest(payload: unknown): Promise<IngestResult> {
    return this.rag.ingest(parseIngestBody(payload));
  }

  async embed(payload: unknown): Promise<EmbedReply> {
    const embedded = await this.rag.embedQuery(parseEmbedBody(payload).text);
    return { vector: embedded.result, ms: embedded.ms };
  }

  async searchByVector(payload: unknown): Promise<SearchReply> {
    const { vector, topK } = parseVectorSearchBody(payload);
    const found = await this.rag.searchByVector(vector, topK);
    return { hits: found.result, ms: found.ms };
  }

  async stats(): Promise<StoreStats> {
    return this.rag.stats();
  }

  async reset(): Promise<StoreStats> {
    return this.rag.reset();
  }
}

/**
 * The same handlers are exposed over two transports (one controller each,
 * since a handler can carry only one pattern): Nest TCP for the
 * "microservice" gateway and gRPC for the "grpc" gateway, so the comparison
 * isolates the transport.
 */
@Controller()
@UseFilters(RpcErrorFilter)
class TcpRetrievalController {
  constructor(private readonly handlers: RetrievalHandlers) {}

  @MessagePattern(RETRIEVAL_PATTERNS.ingest)
  async ingest(@Payload() payload: unknown): Promise<IngestResult> {
    return this.handlers.ingest(payload);
  }
  @MessagePattern(RETRIEVAL_PATTERNS.embed)
  async embed(@Payload() payload: unknown): Promise<EmbedReply> {
    return this.handlers.embed(payload);
  }
  @MessagePattern(RETRIEVAL_PATTERNS.searchByVector)
  async searchByVector(@Payload() payload: unknown): Promise<SearchReply> {
    return this.handlers.searchByVector(payload);
  }
  @MessagePattern(RETRIEVAL_PATTERNS.stats)
  async stats(): Promise<StoreStats> {
    return this.handlers.stats();
  }
  @MessagePattern(RETRIEVAL_PATTERNS.reset)
  async reset(): Promise<StoreStats> {
    return this.handlers.reset();
  }
}

@Controller()
@UseFilters(RpcErrorFilter)
class GrpcRetrievalController {
  constructor(private readonly handlers: RetrievalHandlers) {}

  @GrpcMethod(GRPC_SERVICE, 'Ingest')
  async ingest(payload: unknown): Promise<IngestResult> {
    return this.handlers.ingest(payload);
  }
  @GrpcMethod(GRPC_SERVICE, 'Embed')
  async embed(payload: unknown): Promise<EmbedReply> {
    return this.handlers.embed(payload);
  }
  @GrpcMethod(GRPC_SERVICE, 'SearchByVector')
  async searchByVector(payload: unknown): Promise<SearchReply> {
    return this.handlers.searchByVector(payload);
  }
  @GrpcMethod(GRPC_SERVICE, 'Stats')
  async stats(): Promise<StoreStats> {
    return this.handlers.stats();
  }
  @GrpcMethod(GRPC_SERVICE, 'Reset')
  async reset(): Promise<StoreStats> {
    return this.handlers.reset();
  }
}

/** Owns embeddings + the vector store in the microservices architectures. */
@Module({
  imports: [CoreModule.forRole('retrieval', 'microservice', collectionFor('microservice')), RetrievalCoreModule],
  controllers: [TcpRetrievalController, GrpcRetrievalController],
  providers: [RetrievalHandlers],
})
export class RetrievalModule {}
