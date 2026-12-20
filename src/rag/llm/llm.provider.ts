import { setTimeout as sleep } from 'node:timers/promises';
import { config, type Pricing, type ProviderKind } from '../../config.js';
import { ProviderError } from '../../common/errors.js';
import type { TokenUsage } from '../contracts.js';
import { isRecord, postEventStream, postJson, type OpenAiEndpoint } from '../openai-client.js';

export interface ChatMessage {
  readonly role: 'system' | 'user' | 'assistant';
  readonly content: string;
}

export interface Completion {
  readonly text: string;
  /** Null when the API did not report usage; the router then estimates it. */
  readonly usage: TokenUsage | null;
}

/** A streamed answer arrives as tokens, optionally followed by the usage the API reports. */
export type StreamPart =
  | { readonly kind: 'token'; readonly text: string }
  | { readonly kind: 'usage'; readonly usage: TokenUsage };

export interface LlmProvider {
  /** Human-readable id shown in answers and /health, e.g. "openai:qwen2.5:3b". */
  readonly name: string;
  readonly pricing: Pricing;
  complete(messages: readonly ChatMessage[], signal?: AbortSignal): Promise<Completion>;
  stream(messages: readonly ChatMessage[], signal?: AbortSignal): AsyncGenerator<StreamPart>;
}

export interface ProviderSettings {
  readonly provider: ProviderKind;
  readonly baseUrl: string;
  readonly model: string;
  readonly apiKey: string;
  readonly pricing: Pricing;
}

const TEMPERATURE = 0.2;
const FAKE_EXCERPT_CHARS = 280;
const CONTEXT_MARKER = 'CONTEXT:';
const WORD_SEPARATOR = ' ';
const FREE: Pricing = { inputPerMillion: 0, outputPerMillion: 0 };

function usageFrom(body: unknown): TokenUsage | null {
  const usage = isRecord(body) ? body.usage : undefined;
  if (!isRecord(usage)) return null;
  const { prompt_tokens: promptTokens, completion_tokens: completionTokens } = usage;
  return typeof promptTokens === 'number' && typeof completionTokens === 'number'
    ? { promptTokens, completionTokens }
    : null;
}

function firstChoice(body: unknown): Record<string, unknown> | undefined {
  if (!isRecord(body) || !Array.isArray(body.choices)) return undefined;
  const [first] = body.choices;
  return isRecord(first) ? first : undefined;
}

function messageContent(body: unknown): string | undefined {
  const message = firstChoice(body)?.message;
  return isRecord(message) && typeof message.content === 'string' ? message.content : undefined;
}

function deltaContent(body: unknown): string {
  const delta = firstChoice(body)?.delta;
  return isRecord(delta) && typeof delta.content === 'string' ? delta.content : '';
}

/** Turns one streamed chunk into zero, one or two parts (a token and/or the final usage). */
function partsOf(chunk: unknown): StreamPart[] {
  const text = deltaContent(chunk);
  const usage = usageFrom(chunk);
  return [
    ...(text ? [{ kind: 'token', text } as const] : []),
    ...(usage ? [{ kind: 'usage', usage } as const] : []),
  ];
}

async function* mapParts(chunks: AsyncGenerator<unknown>): AsyncGenerator<StreamPart> {
  const next = await chunks.next();
  if (next.done) return;
  yield* partsOf(next.value);
  yield* mapParts(chunks);
}

/** Any OpenAI-compatible /chat/completions endpoint: Ollama (local) or a cloud API. */
export function openAiChat(endpoint: OpenAiEndpoint, model: string, pricing: Pricing): LlmProvider {
  const request = (messages: readonly ChatMessage[], stream: boolean): Record<string, unknown> => ({
    model,
    messages,
    temperature: TEMPERATURE,
    stream,
    ...(stream ? { stream_options: { include_usage: true } } : {}),
  });
  return {
    name: `${endpoint.name}:${model}`,
    pricing,
    complete: async (messages, signal) => {
      const body = await postJson(endpoint, '/chat/completions', request(messages, false), signal);
      const content = messageContent(body);
      if (content === undefined) {
        throw new ProviderError(endpoint.name, `Unexpected /chat/completions response for model "${model}"`);
      }
      return { text: content.trim(), usage: usageFrom(body) };
    },
    stream: (messages, signal) =>
      mapParts(postEventStream(endpoint, '/chat/completions', request(messages, true), signal)),
  };
}

function fakeAnswer(messages: readonly ChatMessage[]): string {
  const prompt = messages.at(-1)?.content ?? '';
  const markerAt = prompt.indexOf(CONTEXT_MARKER);
  const context = markerAt < 0 ? '' : prompt.slice(markerAt + CONTEXT_MARKER.length).trim();
  const excerpt = context.slice(0, FAKE_EXCERPT_CHARS);
  return excerpt
    ? `(Fake LLM — پاسخ آزمایشی) بر اساس منابع: ${excerpt}…`
    : '(Fake LLM) هیچ منبع مرتبطی پیدا نشد.';
}

async function* fakeTokens(words: readonly string[], tokenDelayMs: number): AsyncGenerator<StreamPart> {
  const [word, ...rest] = words;
  if (word === undefined) return;
  if (tokenDelayMs) await sleep(tokenDelayMs);
  yield { kind: 'token', text: rest.length ? `${word}${WORD_SEPARATOR}` : word };
  yield* fakeTokens(rest, tokenDelayMs);
}

/**
 * Offline stand-in for an LLM: waits `delayMs` (prefill), then emits an
 * excerpt of the best retrieved chunk word by word (`tokenDelayMs` each).
 * Lets the whole lab, including streaming and fallback, run without a model.
 */
export function fakeChat(delayMs: number, tokenDelayMs: number): LlmProvider {
  return {
    name: `fake:extractive${delayMs ? `+${delayMs}ms` : ''}`,
    pricing: FREE,
    complete: async (messages) => {
      if (delayMs) await sleep(delayMs);
      return { text: fakeAnswer(messages), usage: null };
    },
    stream: async function* (messages) {
      if (delayMs) await sleep(delayMs);
      yield* fakeTokens(fakeAnswer(messages).split(WORD_SEPARATOR), tokenDelayMs);
    },
  };
}

const llmFactories = {
  openai: (settings: ProviderSettings, name: string) =>
    openAiChat(
      { name, baseUrl: settings.baseUrl, apiKey: settings.apiKey, timeoutMs: config.llm.timeoutMs },
      settings.model,
      settings.pricing,
    ),
  fake: () => fakeChat(config.llm.fakeDelayMs, config.llm.fakeTokenDelayMs),
} as const satisfies Record<ProviderKind, (settings: ProviderSettings, name: string) => LlmProvider>;

export const createLlmProvider = (settings: ProviderSettings, name: string): LlmProvider =>
  llmFactories[settings.provider](settings, name);
