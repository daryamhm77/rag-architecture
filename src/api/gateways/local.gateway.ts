import { Injectable, NotFoundException } from '@nestjs/common';
import { roundMs } from '../../common/metrics.service.js';
import type { AskResult, IngestRequest, IngestResponse, JobStatus, SearchRequest, SearchResult, StoreStats } from '../../rag/contracts.js';
import { AnswerService } from '../../rag/llm/answer.service.js';
import { RagService } from '../../rag/rag.service.js';
import type { RagGateway } from '../rag-gateway.js';

/**
 * Builds an answer from a retrieval step that may run anywhere (in-process
 * or over the network). Shared by every gateway so they time the same stages.
 */
export async function askWith(
  retrieve: (request: SearchRequest) => Promise<SearchResult>,
  answers: AnswerService,
  question: string,
  topK: number,
): Promise<AskResult> {
  const start = performance.now();
  const retrieved = await retrieve({ query: question, topK });
  const generated = await answers.generate(question, retrieved.hits);
  return {
    answer: generated.result,
    sources: retrieved.hits,
    model: answers.model,
    timings: { ...retrieved.timings, generate: generated.ms, total: roundMs(performance.now() - start) },
  };
}

/** Monolith: chunking, embedding, storage, search and generation all run inside the API process. */
@Injectable()
export class LocalRagGateway implements RagGateway {
  constructor(
    private readonly rag: RagService,
    private readonly answers: AnswerService,
  ) {}

  async ingest(request: IngestRequest): Promise<IngestResponse> {
    return { status: 'indexed', ...(await this.rag.ingest(request)) };
  }

  async jobStatus(jobId: string): Promise<JobStatus> {
    throw new NotFoundException(`No job ${jobId}: the monolith indexes documents synchronously, there are no jobs`);
  }

  async search(request: SearchRequest): Promise<SearchResult> {
    return this.rag.search(request);
  }

  async ask(question: string, topK: number): Promise<AskResult> {
    return askWith(async (request) => this.rag.search(request), this.answers, question, topK);
  }

  async stats(): Promise<StoreStats> {
    return this.rag.stats();
  }

  async reset(): Promise<StoreStats> {
    return this.rag.reset();
  }
}
