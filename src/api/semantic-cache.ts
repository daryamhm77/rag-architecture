import { Injectable } from '@nestjs/common';
import { Counter } from 'prom-client';
import { config } from '../config.js';
import { MetricsService } from '../common/metrics.service.js';
import type { AskResult } from '../rag/contracts.js';
import { cosineSimilarity } from '../rag/vector-store/vector-store.js';

export interface CacheHit {
  readonly answer: AskResult;
  readonly similarity: number;
  readonly question: string;
}

export interface CacheStats {
  readonly enabled: boolean;
  readonly entries: number;
  readonly hits: number;
  readonly misses: number;
  readonly hitRatio: number;
  readonly similarityThreshold: number;
  readonly ttlSeconds: number;
}

interface CacheEntry {
  readonly vector: readonly number[];
  readonly question: string;
  readonly topK: number;
  readonly answer: AskResult;
  readonly createdAt: number;
}

const MS_PER_SECOND = 1000;
const RATIO_DECIMALS = 1000;

/**
 * Semantic cache in front of the LLM: a new question whose embedding is close
 * enough (cosine ≥ CACHE_SIMILARITY) to an earlier one reuses that answer,
 * skipping retrieval and generation entirely.
 *
 * Kept in process memory (bounded, with TTL) to stay laptop-friendly; each API
 * replica has its own cache. It is cleared whenever this API ingests or resets
 * documents, so answers never outlive the data they were built from.
 */
@Injectable()
export class SemanticCache {
  private entries: readonly CacheEntry[] = [];
  private hits = 0;
  private misses = 0;
  private readonly requests: Counter<'result'>;

  constructor(metrics: MetricsService) {
    this.requests = new Counter({
      name: 'rag_cache_requests_total',
      help: 'Semantic cache lookups by result (hit/miss)',
      labelNames: ['result'],
      registers: [metrics.registry],
    });
  }

  get enabled(): boolean {
    return config.cache.enabled;
  }

  /**
   * One pass over the entries, no allocation per entry: this runs on every
   * question, so it must stay far cheaper than the LLM call it saves.
   * Expired entries are skipped here and dropped on the next store.
   */
  lookup(vector: readonly number[], topK: number): CacheHit | null {
    const oldest = Date.now() - config.cache.ttlSeconds * MS_PER_SECOND;
    const best = this.entries.reduce<{ entry: CacheEntry; similarity: number } | null>((top, entry) => {
      if (entry.topK !== topK || entry.createdAt < oldest) return top;
      const similarity = cosineSimilarity(vector, entry.vector);
      return !top || similarity > top.similarity ? { entry, similarity } : top;
    }, null);
    const hit = best && best.similarity >= config.cache.similarity ? best : null;
    this.record(hit ? 'hit' : 'miss');
    return hit ? { answer: hit.entry.answer, similarity: hit.similarity, question: hit.entry.question } : null;
  }

  /**
   * Adds an answer, replacing any entry for an equivalent question: concurrent
   * misses for the same question would otherwise fill the cache with copies
   * and make every later lookup slower.
   */
  store(vector: readonly number[], question: string, topK: number, answer: AskResult): void {
    const now = Date.now();
    const oldest = now - config.cache.ttlSeconds * MS_PER_SECOND;
    const kept = this.entries.filter(
      (entry) => entry.createdAt >= oldest && !(entry.topK === topK && cosineSimilarity(vector, entry.vector) >= config.cache.similarity),
    );
    const entry: CacheEntry = { vector, question, topK, answer, createdAt: now };
    this.entries = [...kept, entry].slice(-config.cache.maxEntries);
  }

  clear(): void {
    this.entries = [];
  }

  stats(): CacheStats {
    const total = this.hits + this.misses;
    return {
      enabled: this.enabled,
      entries: this.entries.length,
      hits: this.hits,
      misses: this.misses,
      hitRatio: total ? Math.round((this.hits / total) * RATIO_DECIMALS) / RATIO_DECIMALS : 0,
      similarityThreshold: config.cache.similarity,
      ttlSeconds: config.cache.ttlSeconds,
    };
  }

  private record(result: 'hit' | 'miss'): void {
    if (result === 'hit') this.hits += 1;
    else this.misses += 1;
    this.requests.inc({ result });
  }
}
