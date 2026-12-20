import { config } from '../config.js';
import { InvalidInputError } from '../common/errors.js';
import type { ChunkOptions, IngestRequest, VectorSearchRequest } from '../rag/contracts.js';
import { isRecord } from '../rag/openai-client.js';

export const MAX_TOP_K = 20;
const MAX_TEXT_CHARS = 5_000_000;
const MAX_TITLE_CHARS = 200;
const MIN_CHUNK_SIZE = 50;
const MAX_CHUNK_SIZE = 8000;
const DEFAULT_TITLE = 'untitled';

function requiredString(body: Record<string, unknown>, field: string): string {
  const value = body[field];
  if (typeof value !== 'string' || !value.trim()) {
    throw new InvalidInputError(`"${field}" must be a non-empty string`);
  }
  return value.trim();
}

function intInRange(value: unknown, field: string, min: number, max: number): number {
  if (typeof value !== 'number' || !Number.isInteger(value) || value < min || value > max) {
    throw new InvalidInputError(`"${field}" must be an integer between ${min} and ${max}`);
  }
  return value;
}

function topKFrom(body: Record<string, unknown>): number {
  return body.topK === undefined ? config.rag.topK : intInRange(body.topK, 'topK', 1, MAX_TOP_K);
}

function asRecord(body: unknown): Record<string, unknown> {
  if (!isRecord(body)) throw new InvalidInputError('Request body must be a JSON object');
  return body;
}

function chunkingFrom(value: unknown): ChunkOptions | undefined {
  if (value === undefined || value === null) return undefined;
  const record = asRecord(value);
  const size = intInRange(record.size, 'chunking.size', MIN_CHUNK_SIZE, MAX_CHUNK_SIZE);
  const overlap = intInRange(record.overlap ?? 0, 'chunking.overlap', 0, size - 1);
  return { size, overlap };
}

export function parseIngestBody(body: unknown): IngestRequest {
  const record = asRecord(body);
  const text = requiredString(record, 'text');
  if (text.length > MAX_TEXT_CHARS) throw new InvalidInputError(`"text" is longer than ${MAX_TEXT_CHARS} characters`);
  const title = typeof record.title === 'string' && record.title.trim() ? record.title.trim() : DEFAULT_TITLE;
  const chunking = chunkingFrom(record.chunking);
  return { title: title.slice(0, MAX_TITLE_CHARS), text, ...(chunking ? { chunking } : {}) };
}

export function parseSearchBody(body: unknown): { readonly query: string; readonly topK: number } {
  const record = asRecord(body);
  return { query: requiredString(record, 'query'), topK: topKFrom(record) };
}

export function parseAskBody(body: unknown): { readonly question: string; readonly topK: number; readonly useCache: boolean } {
  const record = asRecord(body);
  return { question: requiredString(record, 'question'), topK: topKFrom(record), useCache: record.cache !== false };
}

export function parseEmbedBody(body: unknown): { readonly text: string } {
  return { text: requiredString(asRecord(body), 'text') };
}

export function parseVectorSearchBody(body: unknown): VectorSearchRequest {
  const record = asRecord(body);
  const vector = record.vector;
  if (!Array.isArray(vector) || !vector.length || !vector.every((n) => typeof n === 'number')) {
    throw new InvalidInputError('"vector" must be a non-empty array of numbers');
  }
  return { vector, topK: topKFrom(record) };
}
