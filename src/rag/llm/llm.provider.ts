import { setTimeout as sleep } from 'node:timers/promises';
import { config, type ProviderKind } from '../../config.js';
import { ProviderError } from '../../common/errors.js';
import { isRecord, postJson, type OpenAiEndpoint } from '../openai-client.js';

export interface ChatMessage {
  readonly role: 'system' | 'user' | 'assistant';
  readonly content: string;
}

export interface LlmProvider {
  /** Human-readable id shown in answers and /health, e.g. "openai:qwen2.5:3b". */
  readonly name: string;
  complete(messages: readonly ChatMessage[]): Promise<string>;
}

export const LLM_PROVIDER = Symbol('LLM_PROVIDER');

const TEMPERATURE = 0.2;
const FAKE_EXCERPT_CHARS = 280;
const CONTEXT_MARKER = 'CONTEXT:';

function firstChoiceContent(body: unknown): string | undefined {
  if (!isRecord(body) || !Array.isArray(body.choices)) return undefined;
  const [first] = body.choices;
  const message = isRecord(first) ? first.message : undefined;
  return isRecord(message) && typeof message.content === 'string' ? message.content : undefined;
}

/** Any OpenAI-compatible /chat/completions endpoint: Ollama (local) or a cloud API. */
export function openAiChat(endpoint: OpenAiEndpoint, model: string): LlmProvider {
  return {
    name: `${endpoint.name}:${model}`,
    complete: async (messages) => {
      const body = await postJson(endpoint, '/chat/completions', {
        model,
        messages,
        temperature: TEMPERATURE,
        stream: false,
      });
      const content = firstChoiceContent(body);
      if (content === undefined) {
        throw new ProviderError(endpoint.name, `Unexpected /chat/completions response for model "${model}"`);
      }
      return content.trim();
    },
  };
}

/**
 * Offline stand-in for an LLM: waits `delayMs` (to mimic generation time in
 * load tests) and answers with an excerpt of the best retrieved chunk.
 */
export function fakeChat(delayMs: number): LlmProvider {
  return {
    name: `fake:extractive${delayMs ? `+${delayMs}ms` : ''}`,
    complete: async (messages) => {
      if (delayMs) await sleep(delayMs);
      const prompt = messages.at(-1)?.content ?? '';
      const markerAt = prompt.indexOf(CONTEXT_MARKER);
      const context = markerAt < 0 ? '' : prompt.slice(markerAt + CONTEXT_MARKER.length).trim();
      const excerpt = context.slice(0, FAKE_EXCERPT_CHARS);
      return excerpt
        ? `(Fake LLM — پاسخ آزمایشی) بر اساس منابع: ${excerpt}…`
        : '(Fake LLM) هیچ منبع مرتبطی پیدا نشد.';
    },
  };
}

const llmFactories = {
  openai: () =>
    openAiChat({ name: 'openai', baseUrl: config.llm.baseUrl, apiKey: config.llm.apiKey }, config.llm.model),
  fake: () => fakeChat(config.llm.fakeDelayMs),
} as const satisfies Record<ProviderKind, () => LlmProvider>;

export const createLlmProvider = (): LlmProvider => llmFactories[config.llm.provider]();
