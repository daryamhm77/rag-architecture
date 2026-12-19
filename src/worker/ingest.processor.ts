import { Processor, WorkerHost } from '@nestjs/bullmq';
import { Logger } from '@nestjs/common';
import type { Job } from 'bullmq';
import { MetricsService } from '../common/metrics.service.js';
import { INGEST_QUEUE, type IngestRequest, type IngestResult } from '../rag/contracts.js';
import { RagService } from '../rag/rag.service.js';

const DEFAULT_CONCURRENCY = 2;
const DECIMAL = 10;

/** How many documents one worker process indexes at once (env WORKER_CONCURRENCY). */
const concurrency = Number.parseInt(process.env.WORKER_CONCURRENCY ?? '', DECIMAL) || DEFAULT_CONCURRENCY;

/** Consumes the ingest queue: the slow half of the event-driven architecture. */
@Processor(INGEST_QUEUE, { concurrency })
export class IngestProcessor extends WorkerHost {
  private readonly logger = new Logger(IngestProcessor.name);

  constructor(
    private readonly rag: RagService,
    private readonly metrics: MetricsService,
  ) {
    super();
  }

  async process(job: Job<IngestRequest, IngestResult>): Promise<IngestResult> {
    try {
      const result = await this.rag.ingest(job.data);
      this.logger.log(`job ${job.id}: "${result.title}" → ${result.chunks} chunks in ${result.timings.total} ms`);
      return result;
    } catch (err) {
      this.metrics.ingestTotal.inc({ status: 'failed' });
      throw err;
    }
  }
}
