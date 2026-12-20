import { ProviderError, errorMessage } from '../common/errors.js';

/**
 * Minimal client for the OpenAI-compatible HTTP API. Ollama serves the same
 * API at http://localhost:11434/v1, so switching between a local model and a
 * cloud provider (local vs cloud vs hybrid) is only a change of base URL.
 */
export interface OpenAiEndpoint {
  readonly name: string;
  readonly baseUrl: string;
  readonly apiKey: string;
  readonly timeoutMs?: number;
}

const DEFAULT_TIMEOUT_MS = 180_000;
const TRAILING_SLASH = '/';
const SSE_DATA_PREFIX = 'data:';
const SSE_DONE = '[DONE]';
const LINE_BREAK = '\n';

export const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

const joinUrl = (base: string, path: string): string =>
  `${base.endsWith(TRAILING_SLASH) ? base.slice(0, -1) : base}${path}`;

function signalFor(endpoint: OpenAiEndpoint, outer?: AbortSignal): AbortSignal {
  const timeout = AbortSignal.timeout(endpoint.timeoutMs ?? DEFAULT_TIMEOUT_MS);
  return outer ? AbortSignal.any([timeout, outer]) : timeout;
}

async function send(endpoint: OpenAiEndpoint, path: string, body: unknown, signal?: AbortSignal): Promise<Response> {
  const url = joinUrl(endpoint.baseUrl, path);
  const response = await fetchOrExplain(endpoint, url, body, signal);
  if (!response.ok) {
    throw new ProviderError(endpoint.name, `HTTP ${response.status} from ${url}: ${await response.text()}`, {
      cause: { status: response.status },
    });
  }
  return response;
}

async function fetchOrExplain(
  endpoint: OpenAiEndpoint,
  url: string,
  body: unknown,
  signal?: AbortSignal,
): Promise<Response> {
  try {
    return await fetch(url, {
      method: 'POST',
      headers: { 'content-type': 'application/json', authorization: `Bearer ${endpoint.apiKey}` },
      body: JSON.stringify(body),
      signal: signalFor(endpoint, signal),
    });
  } catch (err) {
    throw new ProviderError(
      endpoint.name,
      `Cannot reach ${url} (${errorMessage(err)}). Is Ollama running? Try: ollama serve`,
      { cause: err },
    );
  }
}

export async function postJson(
  endpoint: OpenAiEndpoint,
  path: string,
  body: unknown,
  signal?: AbortSignal,
): Promise<unknown> {
  const response = await send(endpoint, path, body, signal);
  const text = await response.text();
  try {
    const parsed: unknown = JSON.parse(text);
    return parsed;
  } catch (err) {
    throw new ProviderError(endpoint.name, `Invalid JSON from ${path}`, { cause: err });
  }
}

/** Lines of a byte stream, read chunk by chunk; the last partial line is carried into the next read. */
async function* readLines(
  reader: ReadableStreamDefaultReader<Uint8Array>,
  decoder: TextDecoder,
  carried: string,
): AsyncGenerator<string> {
  const { done, value } = await reader.read();
  if (done) {
    if (carried) yield carried;
    return;
  }
  const lines = `${carried}${decoder.decode(value, { stream: true })}`.split(LINE_BREAK);
  const rest = lines.pop() ?? '';
  yield* lines;
  yield* readLines(reader, decoder, rest);
}

function parseSseLine(line: string): unknown[] {
  const trimmed = line.trim();
  if (!trimmed.startsWith(SSE_DATA_PREFIX)) return [];
  const data = trimmed.slice(SSE_DATA_PREFIX.length).trim();
  if (!data || data === SSE_DONE) return [];
  try {
    const parsed: unknown = JSON.parse(data);
    return [parsed];
  } catch (err) {
    throw new ProviderError('sse', `Invalid stream chunk: ${data}`, { cause: err });
  }
}

async function* ssePayloads(lines: AsyncGenerator<string>): AsyncGenerator<unknown> {
  const next = await lines.next();
  if (next.done) return;
  yield* parseSseLine(next.value);
  yield* ssePayloads(lines);
}

/** Yields the JSON payload of every `data:` line of a Server-Sent Events response. */
export async function* postEventStream(
  endpoint: OpenAiEndpoint,
  path: string,
  body: unknown,
  signal?: AbortSignal,
): AsyncGenerator<unknown> {
  const response = await send(endpoint, path, body, signal);
  if (!response.body) throw new ProviderError(endpoint.name, `Empty stream from ${path}`);
  const reader = response.body.getReader();
  try {
    yield* ssePayloads(readLines(reader, new TextDecoder(), ''));
  } finally {
    reader.releaseLock();
  }
}
