import { InjectQueue } from '@nestjs/bullmq';
import { Injectable, NotFoundException, type OnModuleInit } from '@nestjs/common';
import type { Queue } from 'bullmq';
import { Gauge } from 'prom-client';
import { MetricsService, type Timed } from '../../common/metrics.service.js';
import {
  INGEST_JOB,
  INGEST_QUEUE,
  type IngestRequest,
  type IngestResponse,
  type IngestResult,
  type JobStatus,
  type SearchHit,
  type StoreStats,
} from '../../rag/contracts.js';
import { isRecord } from '../../rag/openai-client.js';
import { RagService } from '../../rag/rag.service.js';
import { localReads, type LocalReads, type RetrievalPort } from '../retrieval-port.js';

const JOB_ATTEMPTS = 3;
const BACKOFF_MS = 1000;
const KEEP_FINISHED_JOBS = 1000;
const QUEUE_STATES = ['waiting', 'active', 'completed', 'failed', 'delayed'] as const;

export const isIngestResult = (value: unknown): value is IngestResult =>
  isRecord(value) && typeof value.documentId === 'string' && typeof value.chunks === 'number';

/**
 * Event-driven (task queue): an upload only puts a job on a Redis queue and
 * returns 202. Worker processes do the slow chunk → embed → store work, with
 * retries, so the API stays fast under bursts and workers scale independently.
 */
@Injectable()
export class QueueRetrieval implements RetrievalPort, OnModuleInit {
  private readonly reads: LocalReads;

  constructor(
    @InjectQueue(INGEST_QUEUE) private readonly queue: Queue<IngestRequest, IngestResult>,
    private readonly rag: RagService,
    private readonly metrics: MetricsService,
  ) {
    this.reads = localReads(rag);
  }

  /** Exposes queue depth to Prometheus at scrape time. */
  onModuleInit(): void {
    const queue = this.queue;
    new Gauge({
      name: 'rag_queue_jobs',
      help: 'Ingest jobs in the BullMQ queue, by state',
      labelNames: ['state'],
      registers: [this.metrics.registry],
      async collect(): Promise<void> {
        const counts = await queue.getJobCounts(...QUEUE_STATES);
        Object.entries(counts).forEach(([state, count]) => this.set({ state }, count));
      },
    });
  }

  async ingest(request: IngestRequest): Promise<IngestResponse> {
    const job = await this.queue.add(INGEST_JOB, request, {
      attempts: JOB_ATTEMPTS,
      backoff: { type: 'exponential', delay: BACKOFF_MS },
      removeOnComplete: { count: KEEP_FINISHED_JOBS },
      removeOnFail: { count: KEEP_FINISHED_JOBS },
    });
    this.metrics.ingestTotal.inc({ status: 'queued' });
    return { status: 'queued', jobId: String(job.id) };
  }

  async jobStatus(jobId: string): Promise<JobStatus> {
    const job = await this.queue.getJob(jobId);
    if (!job) throw new NotFoundException(`No job ${jobId}`);
    const returned: unknown = job.returnvalue;
    return {
      jobId,
      state: await job.getState(),
      result: isIngestResult(returned) ? returned : null,
      failedReason: job.failedReason || null,
    };
  }

  async embed(text: string): Promise<Timed<number[]>> {
    return this.reads.embed(text);
  }

  async searchByVector(vector: readonly number[], topK: number): Promise<Timed<SearchHit[]>> {
    return this.reads.searchByVector(vector, topK);
  }

  async stats(): Promise<StoreStats> {
    return this.reads.stats();
  }

  async reset(): Promise<StoreStats> {
    await this.queue.drain();
    return this.rag.reset();
  }
}
