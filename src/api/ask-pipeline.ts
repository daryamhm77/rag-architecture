import { Inject, Injectable } from '@nestjs/common';
import { MetricsService, roundMs } from '../common/metrics.service.js';
import type {
  AskResult,
  AskStreamEvents,
  IngestRequest,
  IngestResponse,
  SearchHit,
  SearchResult,
  StageTimings,
  StoreStats,
} from '../rag/contracts.js';
import { LlmRouter, type GenerationResult } from '../rag/llm/llm.router.js';
import { RETRIEVAL_PORT, type RetrievalPort } from './retrieval-port.js';
import { SemanticCache } from './semantic-cache.js';

export interface AskOptions {
  readonly question: string;
  readonly topK: number;
  /** false bypasses the semantic cache (benchmarks measure the uncached path). */
  readonly useCache: boolean;
}

export type EmitEvent = <TEvent extends keyof AskStreamEvents>(event: TEvent, data: AskStreamEvents[TEvent]) => void;

type Retrieved =
  | { readonly kind: 'cached'; readonly answer: AskResult; readonly timings: StageTimings }
  | {
      readonly kind: 'retrieved';
      readonly vector: readonly number[];
      readonly hits: readonly SearchHit[];
      readonly timings: StageTimings;
    };

/**
 * The request path shared by every architecture:
 *   embed question → semantic cache → vector search → LLM (via the router) → cache store.
 * Only the RetrievalPort behind it changes per architecture.
 */
@Injectable()
export class AskPipeline {
  constructor(
    @Inject(RETRIEVAL_PORT) private readonly retrieval: RetrievalPort,
    private readonly router: LlmRouter,
    private readonly cache: SemanticCache,
    private readonly metrics: MetricsService,
  ) {}

  async search(query: string, topK: number): Promise<SearchResult> {
    const embedded = await this.retrieval.embed(query);
    const found = await this.retrieval.searchByVector(embedded.result, topK);
    return { hits: found.result, timings: { embed: embedded.ms, search: found.ms } };
  }

  async ask(options: AskOptions, signal?: AbortSignal): Promise<AskResult> {
    const start = performance.now();
    const retrieved = await this.retrieve(options);
    if (retrieved.kind === 'cached') return this.finishCached(retrieved, start);
    const generated = await this.router.generate(options.question, retrieved.hits, signal);
    return this.finish(options, retrieved, generated, start);
  }

  /** Same as ask(), but tokens are pushed to `emit` as the LLM produces them. */
  async askStream(options: AskOptions, emit: EmitEvent, signal?: AbortSignal): Promise<void> {
    const start = performance.now();
    const retrieved = await this.retrieve(options);
    if (retrieved.kind === 'cached') {
      const answer = this.finishCached(retrieved, start);
      emit('meta', { sources: answer.sources, cached: true, timings: retrieved.timings });
      emit('token', { text: answer.answer });
      emit('done', answer);
      return;
    }
    emit('meta', { sources: retrieved.hits, cached: false, timings: retrieved.timings });
    const generated = await this.router.generateStream(
      options.question,
      retrieved.hits,
      (text) => emit('token', { text }),
      signal,
    );
    emit('done', this.finish(options, retrieved, generated, start));
  }

  async ingest(request: IngestRequest): Promise<IngestResponse> {
    this.cache.clear();
    return this.retrieval.ingest(request);
  }

  async reset(): Promise<StoreStats> {
    this.cache.clear();
    return this.retrieval.reset();
  }

  private async retrieve(options: AskOptions): Promise<Retrieved> {
    const embedded = await this.retrieval.embed(options.question);
    if (options.useCache && this.cache.enabled) {
      const lookup = await this.metrics.time('cache', async () => this.cache.lookup(embedded.result, options.topK));
      if (lookup.result) {
        return { kind: 'cached', answer: lookup.result.answer, timings: { embed: embedded.ms, cache: lookup.ms } };
      }
    }
    const found = await this.retrieval.searchByVector(embedded.result, options.topK);
    return {
      kind: 'retrieved',
      vector: embedded.result,
      hits: found.result,
      timings: { embed: embedded.ms, search: found.ms },
    };
  }

  private finishCached(retrieved: Extract<Retrieved, { kind: 'cached' }>, start: number): AskResult {
    return {
      ...retrieved.answer,
      cached: true,
      costUsd: 0,
      usage: { promptTokens: 0, completionTokens: 0 },
      timings: { ...retrieved.timings, total: roundMs(performance.now() - start) },
    };
  }

  private finish(
    options: AskOptions,
    retrieved: Extract<Retrieved, { kind: 'retrieved' }>,
    generated: GenerationResult,
    start: number,
  ): AskResult {
    const answer: AskResult = {
      answer: generated.text,
      sources: retrieved.hits,
      model: generated.model,
      cached: false,
      usage: generated.usage,
      costUsd: generated.costUsd,
      fallbacks: generated.fallbacks,
      timings: {
        ...retrieved.timings,
        generate: generated.ms,
        ...(generated.ttftMs === null ? {} : { ttft: generated.ttftMs }),
        total: roundMs(performance.now() - start),
      },
    };
    // A request that opts out of the cache neither reads nor writes it, so a no-cache benchmark leaves it untouched.
    if (options.useCache && this.cache.enabled) this.cache.store(retrieved.vector, options.question, options.topK, answer);
    return answer;
  }
}
