import { config } from '../config.js';
import { InvalidInputError } from '../common/errors.js';
import type { IngestRequest } from '../rag/contracts.js';
import { isRecord } from '../rag/openai-client.js';

export const MAX_TOP_K = 20;
const MAX_TEXT_CHARS = 5_000_000;
const MAX_TITLE_CHARS = 200;
const DEFAULT_TITLE = 'untitled';

function requiredString(body: Record<string, unknown>, field: string): string {
  const value = body[field];
  if (typeof value !== 'string' || !value.trim()) {
    throw new InvalidInputError(`"${field}" must be a non-empty string`);
  }
  return value.trim();
}

function topKFrom(body: Record<string, unknown>): number {
  const value = body.topK;
  if (value === undefined) return config.rag.topK;
  if (typeof value !== 'number' || !Number.isInteger(value) || value < 1 || value > MAX_TOP_K) {
    throw new InvalidInputError(`"topK" must be an integer between 1 and ${MAX_TOP_K}`);
  }
  return value;
}

function asRecord(body: unknown): Record<string, unknown> {
  if (!isRecord(body)) throw new InvalidInputError('Request body must be a JSON object');
  return body;
}

export function parseIngestBody(body: unknown): IngestRequest {
  const record = asRecord(body);
  const text = requiredString(record, 'text');
  if (text.length > MAX_TEXT_CHARS) throw new InvalidInputError(`"text" is longer than ${MAX_TEXT_CHARS} characters`);
  const title = typeof record.title === 'string' && record.title.trim() ? record.title.trim() : DEFAULT_TITLE;
  return { title: title.slice(0, MAX_TITLE_CHARS), text };
}

export function parseSearchBody(body: unknown): { readonly query: string; readonly topK: number } {
  const record = asRecord(body);
  return { query: requiredString(record, 'query'), topK: topKFrom(record) };
}

export function parseAskBody(body: unknown): { readonly question: string; readonly topK: number } {
  const record = asRecord(body);
  return { question: requiredString(record, 'question'), topK: topKFrom(record) };
}
