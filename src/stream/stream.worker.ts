import { Injectable, Logger, Module, type OnModuleDestroy, type OnModuleInit } from '@nestjs/common';
import type { Consumer, Kafka } from 'kafkajs';
import { setTimeout as sleep } from 'node:timers/promises';
import { collectionFor } from '../config.js';
import { CoreModule } from '../common/core.module.js';
import { errorMessage } from '../common/errors.js';
import { MetricsService } from '../common/metrics.service.js';
import { parseIngestBody } from '../api/validation.js';
import { INGEST_TOPIC, type IngestResult } from '../rag/contracts.js';
import { isRecord } from '../rag/openai-client.js';
import { RagService } from '../rag/rag.service.js';
import { RetrievalCoreModule } from '../rag/rag.modules.js';
import { InjectKafka, JobStore, STREAM_GROUP, StreamInfraModule } from './stream-infra.js';

const MAX_ATTEMPTS = 3;
const BACKOFF_MS = 1000;
const DEFAULT_CONCURRENCY = 2;
const DECIMAL = 10;
const BACKOFF_FACTOR = 2;
const LOG_PREVIEW_CHARS = 120;

/** Partitions this process consumes at once (env WORKER_CONCURRENCY). */
const concurrency = Number.parseInt(process.env.WORKER_CONCURRENCY ?? '', DECIMAL) || DEFAULT_CONCURRENCY;

/** Consumer-group member that indexes documents published to the ingest topic. */
@Injectable()
export class StreamWorker implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(StreamWorker.name);
  private readonly consumer: Consumer;

  constructor(
    @InjectKafka() kafka: Kafka,
    private readonly jobs: JobStore,
    private readonly rag: RagService,
    private readonly metrics: MetricsService,
  ) {
    this.consumer = kafka.consumer({ groupId: STREAM_GROUP });
  }

  async onModuleInit(): Promise<void> {
    await this.consumer.connect();
    await this.consumer.subscribe({ topic: INGEST_TOPIC, fromBeginning: true });
    await this.consumer.run({
      partitionsConsumedConcurrently: concurrency,
      eachMessage: async ({ message }) => this.handle(message.value?.toString() ?? ''),
    });
  }

  async onModuleDestroy(): Promise<void> {
    await this.consumer.disconnect();
  }

  private async handle(raw: string): Promise<void> {
    const parsed: unknown = JSON.parse(raw);
    if (!isRecord(parsed) || typeof parsed.jobId !== 'string') {
      this.logger.warn(`skipping malformed message: ${raw.slice(0, LOG_PREVIEW_CHARS)}`);
      return;
    }
    const jobId = parsed.jobId;
    await this.jobs.set(jobId, 'active');
    try {
      const result = await this.ingestWithRetry(parsed.request, 1);
      await this.jobs.set(jobId, 'completed', { result });
      this.logger.log(`job ${jobId}: "${result.title}" → ${result.chunks} chunks in ${result.timings.total} ms`);
    } catch (err) {
      this.metrics.ingestTotal.inc({ status: 'failed' });
      await this.jobs.set(jobId, 'failed', { failedReason: errorMessage(err) });
    }
  }

  /** Kafka does not retry a processed message, so retries with exponential backoff live here. */
  private async ingestWithRetry(request: unknown, attempt: number): Promise<IngestResult> {
    try {
      return await this.rag.ingest(parseIngestBody(request));
    } catch (err) {
      if (attempt >= MAX_ATTEMPTS) throw err;
      await sleep(BACKOFF_MS * BACKOFF_FACTOR ** (attempt - 1));
      return this.ingestWithRetry(request, attempt + 1);
    }
  }
}

/** Stream worker process of the event-streaming architecture; writes into the stream API's collection. */
@Module({
  imports: [CoreModule.forRole('stream-worker', 'stream', collectionFor('stream')), RetrievalCoreModule, StreamInfraModule],
  providers: [StreamWorker],
})
export class StreamWorkerModule {}
