import { Inject, Injectable } from '@nestjs/common';
import { Counter, Histogram, Registry, collectDefaultMetrics, exponentialBuckets } from 'prom-client';
import { performance } from 'node:perf_hooks';
import type { ArchMode, ProcessRole } from '../config.js';
import { ARCH, PROCESS_ROLE } from './tokens.js';

export interface Timed<TResult> {
  readonly result: TResult;
  readonly ms: number;
}

// Histogram buckets from 5 ms doubling up to ~80 s: covers a vector search and a slow CPU LLM.
const BUCKET_START_SECONDS = 0.005;
const BUCKET_FACTOR = 2;
const BUCKET_COUNT = 15;
const MS_PER_SECOND = 1000;
const MS_DECIMALS = 100;

export const roundMs = (ms: number): number => Math.round(ms * MS_DECIMALS) / MS_DECIMALS;

/**
 * Prometheus metrics for one process. Every series carries `service` and
 * `arch` labels, so Grafana can put the three architectures side by side.
 */
@Injectable()
export class MetricsService {
  readonly registry = new Registry();
  /** Shared by every latency histogram so they can be compared bucket for bucket. */
  readonly latencyBuckets = exponentialBuckets(BUCKET_START_SECONDS, BUCKET_FACTOR, BUCKET_COUNT);
  readonly httpDuration: Histogram<'method' | 'route' | 'status'>;
  readonly stageDuration: Histogram<'stage'>;
  readonly ingestTotal: Counter<'status'>;

  constructor(@Inject(PROCESS_ROLE) role: ProcessRole, @Inject(ARCH) arch: ArchMode) {
    this.registry.setDefaultLabels({ service: role, arch });
    collectDefaultMetrics({ register: this.registry });
    const buckets = this.latencyBuckets;
    this.httpDuration = new Histogram({
      name: 'http_request_duration_seconds',
      help: 'HTTP request latency',
      labelNames: ['method', 'route', 'status'],
      buckets,
      registers: [this.registry],
    });
    this.stageDuration = new Histogram({
      name: 'rag_stage_duration_seconds',
      help: 'Duration of each RAG pipeline stage (chunk, embed, store, search, generate, cache, rpc)',
      labelNames: ['stage'],
      buckets,
      registers: [this.registry],
    });
    this.ingestTotal = new Counter({
      name: 'rag_ingest_documents_total',
      help: 'Documents ingested, by outcome',
      labelNames: ['status'],
      registers: [this.registry],
    });
  }

  /** Runs `fn`, records its duration under `stage`, and returns the result with the duration in ms. */
  async time<TResult>(stage: string, fn: () => Promise<TResult>): Promise<Timed<TResult>> {
    const start = performance.now();
    try {
      const result = await fn();
      return { result, ms: roundMs(performance.now() - start) };
    } finally {
      this.stageDuration.observe({ stage }, (performance.now() - start) / MS_PER_SECOND);
    }
  }
}
