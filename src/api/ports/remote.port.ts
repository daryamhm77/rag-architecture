import { BadGatewayException, Inject, Injectable, NotFoundException, type OnModuleInit } from '@nestjs/common';
import type { ClientGrpc, ClientProxy } from '@nestjs/microservices';
import { join } from 'node:path';
import { firstValueFrom, timeout, type Observable } from 'rxjs';
import { MetricsService, type Timed } from '../../common/metrics.service.js';
import {
  RETRIEVAL_PATTERNS,
  type IngestRequest,
  type IngestResponse,
  type IngestResult,
  type JobStatus,
  type SearchHit,
  type StoreStats,
} from '../../rag/contracts.js';
import { isRecord } from '../../rag/openai-client.js';
import type { RetrievalPort } from '../retrieval-port.js';

export const RETRIEVAL_CLIENT = 'RETRIEVAL_CLIENT';
export const GRPC_PACKAGE = 'rag';
export const GRPC_SERVICE = 'Retrieval';
export const PROTO_PATH = join(import.meta.dirname, '..', '..', '..', 'proto', 'retrieval.proto');

const RPC_TIMEOUT_MS = 180_000;

/** Wire shapes returned by the retrieval service for embed / search. */
export interface EmbedReply {
  readonly vector: number[];
  readonly ms: number;
}
export interface SearchReply {
  readonly hits: SearchHit[];
  readonly ms: number;
}

/** The generated gRPC client, as Nest exposes it (one Observable per rpc). */
interface RetrievalGrpcClient {
  ingest(request: IngestRequest): Observable<IngestResult>;
  embed(request: { text: string }): Observable<EmbedReply>;
  searchByVector(request: { vector: readonly number[]; topK: number }): Observable<SearchReply>;
  stats(request: object): Observable<StoreStats>;
  reset(request: object): Observable<StoreStats>;
}

const rpcMessage = (err: unknown): string => {
  if (err instanceof Error) return err.message;
  if (isRecord(err) && typeof err.message === 'string') return err.message;
  return JSON.stringify(err);
};

/**
 * Shared by both transports: every remote call is timed as the `rpc` stage so
 * network overhead shows up in Grafana, and failures become a 502 that names
 * the remote error (e.g. "Is Ollama running?").
 */
abstract class RemoteRetrieval implements RetrievalPort {
  protected abstract readonly transport: string;

  constructor(protected readonly metrics: MetricsService) {}

  protected abstract callIngest(request: IngestRequest): Observable<IngestResult>;
  protected abstract callEmbed(text: string): Observable<EmbedReply>;
  protected abstract callSearch(vector: readonly number[], topK: number): Observable<SearchReply>;
  protected abstract callStats(): Observable<StoreStats>;
  protected abstract callReset(): Observable<StoreStats>;

  async ingest(request: IngestRequest): Promise<IngestResponse> {
    return { status: 'indexed', ...(await this.call('ingest', () => this.callIngest(request))).result };
  }

  async jobStatus(jobId: string): Promise<JobStatus> {
    throw new NotFoundException(`No job ${jobId}: the retrieval service indexes documents synchronously`);
  }

  async embed(text: string): Promise<Timed<number[]>> {
    const timed = await this.call('embed', () => this.callEmbed(text));
    return { result: timed.result.vector, ms: timed.ms };
  }

  async searchByVector(vector: readonly number[], topK: number): Promise<Timed<SearchHit[]>> {
    const timed = await this.call('searchByVector', () => this.callSearch(vector, topK));
    return { result: timed.result.hits, ms: timed.ms };
  }

  async stats(): Promise<StoreStats> {
    return (await this.call('stats', () => this.callStats())).result;
  }

  async reset(): Promise<StoreStats> {
    return (await this.call('reset', () => this.callReset())).result;
  }

  /** Round-trip time including the network, which is what the gateway actually waits for. */
  private async call<TResult>(operation: string, send: () => Observable<TResult>): Promise<Timed<TResult>> {
    try {
      return await this.metrics.time('rpc', async () => firstValueFrom(send().pipe(timeout(RPC_TIMEOUT_MS))));
    } catch (err) {
      throw new BadGatewayException(`retrieval-service ${this.transport} ${operation} failed: ${rpcMessage(err)}`, {
        cause: err,
      });
    }
  }
}

/** Microservices over Nest's TCP transport (JSON messages on a socket). */
@Injectable()
export class TcpRetrieval extends RemoteRetrieval {
  protected readonly transport = 'tcp';

  constructor(
    @Inject(RETRIEVAL_CLIENT) private readonly client: ClientProxy,
    metrics: MetricsService,
  ) {
    super(metrics);
  }

  protected callIngest(request: IngestRequest): Observable<IngestResult> {
    return this.client.send(RETRIEVAL_PATTERNS.ingest, request);
  }
  protected callEmbed(text: string): Observable<EmbedReply> {
    return this.client.send(RETRIEVAL_PATTERNS.embed, { text });
  }
  protected callSearch(vector: readonly number[], topK: number): Observable<SearchReply> {
    return this.client.send(RETRIEVAL_PATTERNS.searchByVector, { vector, topK });
  }
  protected callStats(): Observable<StoreStats> {
    return this.client.send(RETRIEVAL_PATTERNS.stats, {});
  }
  protected callReset(): Observable<StoreStats> {
    return this.client.send(RETRIEVAL_PATTERNS.reset, {});
  }
}

/** Microservices over gRPC (HTTP/2 + Protocol Buffers, contract in proto/retrieval.proto). */
@Injectable()
export class GrpcRetrieval extends RemoteRetrieval implements OnModuleInit {
  protected readonly transport = 'grpc';
  private service?: RetrievalGrpcClient;

  constructor(
    @Inject(RETRIEVAL_CLIENT) private readonly client: ClientGrpc,
    metrics: MetricsService,
  ) {
    super(metrics);
  }

  onModuleInit(): void {
    this.service = this.client.getService<RetrievalGrpcClient>(GRPC_SERVICE);
  }

  private get grpc(): RetrievalGrpcClient {
    if (!this.service) throw new BadGatewayException('gRPC client is not initialised yet');
    return this.service;
  }

  protected callIngest(request: IngestRequest): Observable<IngestResult> {
    return this.grpc.ingest(request);
  }
  protected callEmbed(text: string): Observable<EmbedReply> {
    return this.grpc.embed({ text });
  }
  protected callSearch(vector: readonly number[], topK: number): Observable<SearchReply> {
    return this.grpc.searchByVector({ vector, topK });
  }
  protected callStats(): Observable<StoreStats> {
    return this.grpc.stats({});
  }
  protected callReset(): Observable<StoreStats> {
    return this.grpc.reset({});
  }
}
