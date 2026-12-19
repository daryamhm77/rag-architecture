import { BadGatewayException, Inject, Injectable, NotFoundException } from '@nestjs/common';
import type { ClientProxy } from '@nestjs/microservices';
import { firstValueFrom, timeout } from 'rxjs';
import { MetricsService } from '../../common/metrics.service.js';
import {
  RETRIEVAL_PATTERNS,
  type AskResult,
  type IngestRequest,
  type IngestResponse,
  type IngestResult,
  type JobStatus,
  type SearchRequest,
  type SearchResult,
  type StoreStats,
} from '../../rag/contracts.js';
import { AnswerService } from '../../rag/llm/answer.service.js';
import { isRecord } from '../../rag/openai-client.js';
import type { RagGateway } from '../rag-gateway.js';
import { askWith } from './local.gateway.js';

export const RETRIEVAL_CLIENT = 'RETRIEVAL_CLIENT';

const RPC_TIMEOUT_MS = 180_000;

type Pattern = (typeof RETRIEVAL_PATTERNS)[keyof typeof RETRIEVAL_PATTERNS];

const rpcMessage = (err: unknown): string => {
  if (err instanceof Error) return err.message;
  if (isRecord(err) && typeof err.message === 'string') return err.message;
  return JSON.stringify(err);
};

/**
 * Microservices: this API gateway owns only the LLM step. Ingestion and
 * vector search are sent over TCP to the retrieval microservice, which owns
 * the embeddings model and the vector database.
 */
@Injectable()
export class RemoteRagGateway implements RagGateway {
  constructor(
    @Inject(RETRIEVAL_CLIENT) private readonly client: ClientProxy,
    private readonly answers: AnswerService,
    private readonly metrics: MetricsService,
  ) {}

  /** Every remote call is timed as the `rpc` stage so network overhead shows up in Grafana. */
  private async call<TResult>(pattern: Pattern, payload: unknown): Promise<TResult> {
    try {
      const timed = await this.metrics.time('rpc', async () =>
        firstValueFrom(this.client.send<TResult>(pattern, payload).pipe(timeout(RPC_TIMEOUT_MS))),
      );
      return timed.result;
    } catch (err) {
      throw new BadGatewayException(`retrieval-service ${pattern} failed: ${rpcMessage(err)}`, { cause: err });
    }
  }

  async ingest(request: IngestRequest): Promise<IngestResponse> {
    return { status: 'indexed', ...(await this.call<IngestResult>(RETRIEVAL_PATTERNS.ingest, request)) };
  }

  async jobStatus(jobId: string): Promise<JobStatus> {
    throw new NotFoundException(`No job ${jobId}: the retrieval service indexes documents synchronously`);
  }

  async search(request: SearchRequest): Promise<SearchResult> {
    return this.call<SearchResult>(RETRIEVAL_PATTERNS.search, request);
  }

  async ask(question: string, topK: number): Promise<AskResult> {
    return askWith(async (request) => this.search(request), this.answers, question, topK);
  }

  async stats(): Promise<StoreStats> {
    return this.call<StoreStats>(RETRIEVAL_PATTERNS.stats, {});
  }

  async reset(): Promise<StoreStats> {
    return this.call<StoreStats>(RETRIEVAL_PATTERNS.reset, {});
  }
}
