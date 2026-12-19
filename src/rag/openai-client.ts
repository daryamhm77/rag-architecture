import { ProviderError, errorMessage } from '../common/errors.js';

/**
 * Minimal client for the OpenAI-compatible HTTP API. Ollama serves the same
 * API at http://localhost:11434/v1, so switching between a local model and a
 * cloud provider (local vs cloud architecture) is only a change of base URL.
 */
export interface OpenAiEndpoint {
  readonly name: string;
  readonly baseUrl: string;
  readonly apiKey: string;
}

const REQUEST_TIMEOUT_MS = 180_000;
const TRAILING_SLASH = '/';

export const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

const joinUrl = (base: string, path: string): string =>
  `${base.endsWith(TRAILING_SLASH) ? base.slice(0, -1) : base}${path}`;

async function send(endpoint: OpenAiEndpoint, url: string, body: unknown): Promise<Response> {
  try {
    return await fetch(url, {
      method: 'POST',
      headers: { 'content-type': 'application/json', authorization: `Bearer ${endpoint.apiKey}` },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    });
  } catch (err) {
    throw new ProviderError(
      endpoint.name,
      `Cannot reach ${url} (${errorMessage(err)}). Is Ollama running? Try: ollama serve`,
      { cause: err },
    );
  }
}

export async function postJson(endpoint: OpenAiEndpoint, path: string, body: unknown): Promise<unknown> {
  const url = joinUrl(endpoint.baseUrl, path);
  const response = await send(endpoint, url, body);
  const text = await response.text();
  if (!response.ok) {
    throw new ProviderError(endpoint.name, `HTTP ${response.status} from ${url}: ${text}`);
  }
  try {
    const parsed: unknown = JSON.parse(text);
    return parsed;
  } catch (err) {
    throw new ProviderError(endpoint.name, `Invalid JSON from ${url}`, { cause: err });
  }
}
