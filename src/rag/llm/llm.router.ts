import { Injectable } from '@nestjs/common';
import { Counter, Gauge, Histogram } from 'prom-client';
import { config, type Pricing } from '../../config.js';
import { forEachAsync } from '../../common/async.js';
import { ProviderError, errorMessage } from '../../common/errors.js';
import { MetricsService, roundMs } from '../../common/metrics.service.js';
import type { SearchHit, TokenUsage } from '../contracts.js';
import { CIRCUIT_GAUGE_VALUE, CircuitBreaker, type CircuitState } from './circuit-breaker.js';
import { createLlmProvider, type ChatMessage, type LlmProvider } from './llm.provider.js';
import { buildPrompt } from './prompt.js';

export interface GenerationResult {
  readonly text: string;
  /** The provider that produced the answer, after any fallback. */
  readonly model: string;
  readonly usage: TokenUsage;
  readonly costUsd: number;
  readonly ms: number;
  /** Time to first token; only measured for streamed answers. */
  readonly ttftMs: number | null;
  /** Providers tried before the one that answered, with why they were skipped. */
  readonly fallbacks: readonly string[];
}

export interface ProviderStatus {
  readonly name: string;
  readonly role: 'primary' | 'fallback';
  readonly circuit: CircuitState;
  readonly consecutiveFailures: number;
  readonly requests: number;
  readonly failures: number;
  readonly promptTokens: number;
  readonly completionTokens: number;
  readonly costUsd: number;
  readonly pricing: Pricing;
}

interface Route {
  readonly provider: LlmProvider;
  readonly role: ProviderStatus['role'];
  readonly breaker: CircuitBreaker;
}

type Totals = Readonly<Pick<ProviderStatus, 'requests' | 'failures' | 'promptTokens' | 'completionTokens' | 'costUsd'>>;

const EMPTY_TOTALS: Totals = { requests: 0, failures: 0, promptTokens: 0, completionTokens: 0, costUsd: 0 };

type Attempt = (provider: LlmProvider) => Promise<{ readonly text: string; readonly usage: TokenUsage | null; readonly ttftMs: number | null }>;

const CHARS_PER_TOKEN = 4;
const TOKENS_PER_MILLION = 1_000_000;
const MS_PER_SECOND = 1000;
const CLIENT_ERROR_MIN = 400;
const CLIENT_ERROR_MAX = 499;
const TOO_MANY_REQUESTS = 429;
const COST_DECIMALS = 1_000_000;

/** Rough token count (~4 characters per token) for APIs that do not report usage. */
const estimateTokens = (text: string): number => Math.ceil(text.length / CHARS_PER_TOKEN);

const costOf = (usage: TokenUsage, pricing: Pricing): number =>
  Math.round(
    ((usage.promptTokens * pricing.inputPerMillion + usage.completionTokens * pricing.outputPerMillion) /
      TOKENS_PER_MILLION) *
      COST_DECIMALS,
  ) / COST_DECIMALS;

/** A 4xx from the provider (bad request, auth) will fail again on retry; 429 is the exception. */
function isRetryable(err: unknown): boolean {
  const cause = err instanceof Error ? err.cause : undefined;
  const status = typeof cause === 'object' && cause !== null && 'status' in cause ? Number(cause.status) : 0;
  const clientError = status >= CLIENT_ERROR_MIN && status <= CLIENT_ERROR_MAX && status !== TOO_MANY_REQUESTS;
  return !clientError;
}

/** Thrown into the fallback chain when a provider fails after tokens were already streamed. */
class MidStreamError extends Error {
  constructor(cause: unknown) {
    super(`stream broke after the first token: ${errorMessage(cause)}`, { cause });
    this.name = 'MidStreamError';
  }
}

/**
 * The LLM half of the AI gateway: an ordered chain of providers (primary,
 * then fallback), each behind a circuit breaker, with retries, token
 * accounting and cost. "Hybrid" = cloud primary + local fallback, or the
 * other way round, chosen purely by configuration.
 */
@Injectable()
export class LlmRouter {
  private readonly routes: readonly Route[];
  /** Running totals per provider name, for /llm/status. */
  private readonly totals = new Map<string, Totals>();
  private readonly requests: Counter<'provider' | 'outcome'>;
  private readonly tokens: Counter<'provider' | 'kind'>;
  private readonly cost: Counter<'provider'>;
  private readonly ttft: Histogram<'provider'>;

  constructor(metrics: MetricsService) {
    const { llm } = config;
    const primary = createLlmProvider(llm, 'primary');
    const fallback = llm.fallback.provider === 'none' ? [] : [createLlmProvider({ ...llm.fallback, provider: llm.fallback.provider }, 'fallback')];
    const route = (provider: LlmProvider, role: Route['role']): Route => ({
      provider,
      role,
      breaker: new CircuitBreaker(llm.circuitFailures, llm.circuitOpenMs),
    });
    this.routes = [route(primary, 'primary'), ...fallback.map((provider) => route(provider, 'fallback'))];

    const registers = [metrics.registry];
    this.requests = new Counter({ name: 'rag_llm_requests_total', help: 'LLM calls by provider and outcome', labelNames: ['provider', 'outcome'], registers });
    this.tokens = new Counter({ name: 'rag_llm_tokens_total', help: 'LLM tokens by provider and kind (prompt/completion)', labelNames: ['provider', 'kind'], registers });
    this.cost = new Counter({ name: 'rag_llm_cost_usd_total', help: 'Estimated LLM cost in USD', labelNames: ['provider'], registers });
    this.ttft = new Histogram({ name: 'rag_llm_ttft_seconds', help: 'Time to first token of streamed answers', labelNames: ['provider'], buckets: metrics.latencyBuckets, registers });
    const routes = this.routes;
    new Gauge({
      name: 'rag_llm_circuit_state',
      help: 'Circuit breaker per provider: 0 closed, 0.5 half-open, 1 open',
      labelNames: ['provider'],
      registers,
      collect(): void {
        routes.forEach((r) => this.set({ provider: r.provider.name }, CIRCUIT_GAUGE_VALUE[r.breaker.state]));
      },
    });
  }

  get primaryModel(): string {
    return this.routes[0]?.provider.name ?? 'none';
  }

  /** Full answer in one response. */
  async generate(question: string, hits: readonly SearchHit[], signal?: AbortSignal): Promise<GenerationResult> {
    const messages = buildPrompt(question, hits);
    return this.run(messages, async (provider) => ({ ...(await provider.complete(messages, signal)), ttftMs: null }));
  }

  /** Streams tokens to `onToken`. Falls back to the next provider only if nothing was streamed yet. */
  async generateStream(
    question: string,
    hits: readonly SearchHit[],
    onToken: (text: string) => void,
    signal?: AbortSignal,
  ): Promise<GenerationResult> {
    const messages = buildPrompt(question, hits);
    return this.run(messages, async (provider) => this.streamOnce(provider, messages, onToken, signal));
  }

  status(): ProviderStatus[] {
    return this.routes.map((r) => {
      const totals = this.totalsOf(r.provider.name);
      return {
        name: r.provider.name,
        role: r.role,
        circuit: r.breaker.state,
        consecutiveFailures: r.breaker.consecutiveFailures,
        pricing: r.provider.pricing,
        ...totals,
        costUsd: Math.round(totals.costUsd * COST_DECIMALS) / COST_DECIMALS,
      };
    });
  }

  private async streamOnce(
    provider: LlmProvider,
    messages: readonly ChatMessage[],
    onToken: (text: string) => void,
    signal?: AbortSignal,
  ): Promise<{ text: string; usage: TokenUsage | null; ttftMs: number | null }> {
    const start = performance.now();
    const state: { text: string; usage: TokenUsage | null; ttftMs: number | null } = { text: '', usage: null, ttftMs: null };
    try {
      await forEachAsync(provider.stream(messages, signal), (part) => {
        if (part.kind === 'usage') {
          state.usage = part.usage;
          return;
        }
        if (state.ttftMs === null) state.ttftMs = roundMs(performance.now() - start);
        state.text += part.text;
        onToken(part.text);
      });
    } catch (err) {
      throw state.text ? new MidStreamError(err) : err;
    }
    if (state.ttftMs !== null) this.ttft.observe({ provider: provider.name }, state.ttftMs / MS_PER_SECOND);
    return state;
  }

  private async run(messages: readonly ChatMessage[], attempt: Attempt): Promise<GenerationResult> {
    const start = performance.now();
    const promptText = messages.map((m) => m.content).join('\n');
    return this.tryRoutes(0, [], async (route) => {
      const answer = await this.withRetries(route, attempt);
      const usage = answer.usage ?? { promptTokens: estimateTokens(promptText), completionTokens: estimateTokens(answer.text) };
      const costUsd = costOf(usage, route.provider.pricing);
      this.account(route, usage, costUsd);
      return { text: answer.text.trim(), usage, costUsd, ttftMs: answer.ttftMs, model: route.provider.name, ms: roundMs(performance.now() - start) };
    });
  }

  /** Tries each route in order until one answers; open circuits are skipped without a call. */
  private async tryRoutes(
    index: number,
    fallbacks: readonly string[],
    call: (route: Route) => Promise<Omit<GenerationResult, 'fallbacks'>>,
  ): Promise<GenerationResult> {
    const route = this.routes[index];
    if (!route) {
      throw new ProviderError('llm-router', `All LLM providers failed: ${fallbacks.join('; ')}`);
    }
    const name = route.provider.name;
    if (!route.breaker.canPass()) {
      this.requests.inc({ provider: name, outcome: 'circuit_open' });
      return this.tryRoutes(index + 1, [...fallbacks, `${name}: circuit open`], call);
    }
    try {
      return { ...(await call(route)), fallbacks };
    } catch (err) {
      if (err instanceof MidStreamError) throw err;
      return this.tryRoutes(index + 1, [...fallbacks, `${name}: ${errorMessage(err)}`], call);
    }
  }

  private async withRetries(route: Route, attempt: Attempt, retriesLeft: number = config.llm.retries): ReturnType<Attempt> {
    this.addTotals(route.provider.name, { requests: 1 });
    try {
      const result = await attempt(route.provider);
      route.breaker.recordSuccess();
      this.requests.inc({ provider: route.provider.name, outcome: 'success' });
      return result;
    } catch (err) {
      this.addTotals(route.provider.name, { failures: 1 });
      route.breaker.recordFailure();
      this.requests.inc({ provider: route.provider.name, outcome: 'error' });
      const retry = retriesLeft > 0 && route.breaker.canPass() && isRetryable(err) && !(err instanceof MidStreamError);
      if (!retry) throw err;
      return this.withRetries(route, attempt, retriesLeft - 1);
    }
  }

  private account(route: Route, usage: TokenUsage, costUsd: number): void {
    const provider = route.provider.name;
    this.addTotals(provider, { ...usage, costUsd });
    this.tokens.inc({ provider, kind: 'prompt' }, usage.promptTokens);
    this.tokens.inc({ provider, kind: 'completion' }, usage.completionTokens);
    this.cost.inc({ provider }, costUsd);
  }

  private totalsOf(provider: string): Totals {
    return this.totals.get(provider) ?? EMPTY_TOTALS;
  }

  private addTotals(provider: string, delta: Partial<Totals>): void {
    const current = this.totalsOf(provider);
    this.totals.set(provider, {
      requests: current.requests + (delta.requests ?? 0),
      failures: current.failures + (delta.failures ?? 0),
      promptTokens: current.promptTokens + (delta.promptTokens ?? 0),
      completionTokens: current.completionTokens + (delta.completionTokens ?? 0),
      costUsd: current.costUsd + (delta.costUsd ?? 0),
    });
  }
}
