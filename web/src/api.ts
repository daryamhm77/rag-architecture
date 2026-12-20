/** Client for the lab's HTTP API, shared by every dashboard tab. */
import type { AskResult, AskStreamEvents, IngestResponse, JobStatus, SearchResult, StoreStats } from '../../src/rag/contracts';

export type { AskResult, AskStreamEvents, IngestResponse, JobStatus, SearchResult, StoreStats };

export interface Arch {
  readonly id: string;
  readonly name: string;
  readonly port: number;
  readonly desc: string;
  readonly color: string;
  /** Set when this gateway talks to another architecture's Retrieval service, so both see the same documents. */
  readonly sharesStoreWith?: string;
}

// Same defaults as DEFAULT_PORTS in src/config.ts (that module reads process.env, so it cannot run in the browser).
const MONOLITH_PORT = 3001;
const QUEUE_PORT = 3002;
const GATEWAY_PORT = 3003;
const STREAM_PORT = 3006;
const GRPC_GATEWAY_PORT = 3007;

export const ARCHS: readonly Arch[] = [
  { id: 'monolith', name: 'Monolith', port: MONOLITH_PORT, desc: 'همه‌چیز در یک سرویس', color: 'var(--a-monolith)' },
  { id: 'queue', name: 'Event-driven · Queue', port: QUEUE_PORT, desc: 'Redis/BullMQ + workers', color: 'var(--a-queue)' },
  { id: 'stream', name: 'Event-driven · Stream', port: STREAM_PORT, desc: 'Kafka (Redpanda) + consumer group', color: 'var(--a-stream)' },
  { id: 'microservice', name: 'Microservices · TCP', port: GATEWAY_PORT, desc: 'Gateway + Retrieval (TCP)', color: 'var(--a-microservice)' },
  { id: 'grpc', name: 'Microservices · gRPC', port: GRPC_GATEWAY_PORT, desc: 'Gateway + Retrieval (gRPC)', color: 'var(--a-grpc)', sharesStoreWith: 'microservice' },
];

export const EDGE_COLOR = 'var(--a-edge)';
const API_KEY_STORAGE = 'rag-lab-api-key';
const PROTOCOL_FILE = 'file:';
const HTTP = 'http:';
const EVENT_PREFIX = 'event:';
const DATA_PREFIX = 'data:';
const EVENT_SEPARATOR = '\n\n';
const LINE_BREAK = '\n';

export const getApiKey = (): string => localStorage.getItem(API_KEY_STORAGE) ?? '';
export const setApiKey = (key: string): void => localStorage.setItem(API_KEY_STORAGE, key);

const host = (): string => location.hostname || 'localhost';
const protocol = (): string => (location.protocol === PROTOCOL_FILE ? HTTP : location.protocol);

export const baseUrl = (arch: Arch): string => `${protocol()}//${host()}:${arch.port}`;

/** The process that served this page, so relative assets (/results) come from it. */
export const selfUrl = (): string => (location.protocol === PROTOCOL_FILE ? baseUrl(ARCHS[0]!) : location.origin);

function headers(json: boolean): HeadersInit {
  const key = getApiKey();
  return { ...(json ? { 'content-type': 'application/json' } : {}), ...(key ? { 'x-api-key': key } : {}) };
}

export class ApiError extends Error {
  constructor(readonly status: number, message: string) {
    super(message);
    this.name = 'ApiError';
  }
}

/** fetch() only rejects when nothing answered: say which service is down instead of "Failed to fetch". */
async function reach(arch: Arch, path: string, init: RequestInit): Promise<Response> {
  try {
    return await fetch(`${baseUrl(arch)}${path}`, init);
  } catch (err) {
    if (init.signal?.aborted) throw err;
    throw new ApiError(0, `${arch.name} روی پورت ${arch.port} در دسترس نیست — این معماری اجرا نشده است (راهنما: README).`);
  }
}

export async function call<TResult>(arch: Arch, path: string, init: RequestInit = {}): Promise<TResult> {
  const isJson = typeof init.body === 'string';
  const res = await reach(arch, path, { ...init, headers: { ...headers(isJson), ...init.headers } });
  const body: unknown = await res.json().catch(() => ({}));
  if (!res.ok) {
    const message = typeof body === 'object' && body && 'message' in body ? String(body.message) : `HTTP ${res.status}`;
    throw new ApiError(res.status, message);
  }
  return body as TResult; // the server's own contract types (src/rag/contracts.ts)
}

export const postJson = <TResult>(arch: Arch, path: string, data: unknown): Promise<TResult> =>
  call<TResult>(arch, path, { method: 'POST', body: JSON.stringify(data) });

export async function isUp(arch: Arch): Promise<boolean> {
  try {
    const res = await fetch(`${baseUrl(arch)}/health`);
    return res.ok;
  } catch {
    return false;
  }
}

export type StreamHandlers = { readonly [TEvent in keyof AskStreamEvents]?: (data: AskStreamEvents[TEvent]) => void };

function dispatch(block: string, handlers: StreamHandlers): void {
  const lines = block.split(LINE_BREAK);
  const event = lines.find((l) => l.startsWith(EVENT_PREFIX))?.slice(EVENT_PREFIX.length).trim();
  const data = lines.find((l) => l.startsWith(DATA_PREFIX))?.slice(DATA_PREFIX.length).trim();
  if (!event || !data) return;
  const handler = handlers[event as keyof AskStreamEvents] as ((d: unknown) => void) | undefined; // keyed by the server's event names
  handler?.(JSON.parse(data));
}

async function pump(reader: ReadableStreamDefaultReader<Uint8Array>, decoder: TextDecoder, carried: string, handlers: StreamHandlers): Promise<void> {
  const { done, value } = await reader.read();
  if (done) return;
  const blocks = `${carried}${decoder.decode(value, { stream: true })}`.split(EVENT_SEPARATOR);
  const rest = blocks.pop() ?? '';
  blocks.forEach((block) => dispatch(block, handlers));
  await pump(reader, decoder, rest, handlers);
}

/** POST /ask/stream and dispatch each Server-Sent Event to its handler. */
export async function askStream(
  arch: Arch,
  body: { question: string; topK: number; cache: boolean },
  handlers: StreamHandlers,
  signal?: AbortSignal,
): Promise<void> {
  const res = await reach(arch, '/ask/stream', { method: 'POST', headers: headers(true), body: JSON.stringify(body), signal });
  if (!res.ok || !res.body) {
    const err: unknown = await res.json().catch(() => ({}));
    throw new ApiError(res.status, typeof err === 'object' && err && 'message' in err ? String(err.message) : `HTTP ${res.status}`);
  }
  await pump(res.body.getReader(), new TextDecoder(), '', handlers);
}

/** Sample documents bundled into the page (docs/sample), for one-click loading and for Edge AI. */
const SAMPLE_FILES = import.meta.glob('../../docs/sample/*.md', { query: '?raw', import: 'default', eager: true });
const PATH_SEPARATOR = '/';

export const SAMPLE_DOCS: readonly { readonly title: string; readonly text: string }[] = Object.entries(SAMPLE_FILES)
  .map(([path, text]) => ({ title: path.split(PATH_SEPARATOR).pop() ?? path, text: String(text) }))
  .sort((a, b) => a.title.localeCompare(b.title));
