import { Injectable, NotFoundException, type OnModuleDestroy, type OnModuleInit } from '@nestjs/common';
import type { Admin, Kafka, Producer } from 'kafkajs';
import { randomUUID } from 'node:crypto';
import { Gauge } from 'prom-client';
import { MetricsService, type Timed } from '../../common/metrics.service.js';
import {
  INGEST_TOPIC,
  type IngestRequest,
  type IngestResponse,
  type JobStatus,
  type SearchHit,
  type StoreStats,
} from '../../rag/contracts.js';
import { RagService } from '../../rag/rag.service.js';
import { ensureTopic, InjectKafka, JobStore, STREAM_GROUP, type StreamJob } from '../../stream/stream-infra.js';
import { localReads, type LocalReads, type RetrievalPort } from '../retrieval-port.js';

const UNCOMMITTED = -1;

/**
 * Event streaming: an upload is published to a partitioned Kafka topic
 * (Redpanda locally) and a consumer group of stream workers indexes it.
 * Unlike the BullMQ task queue, the topic is a durable, replayable log, and
 * ordering/parallelism come from partitions.
 */
@Injectable()
export class StreamRetrieval implements RetrievalPort, OnModuleInit, OnModuleDestroy {
  private readonly reads: LocalReads;
  private readonly producer: Producer;
  private readonly admin: Admin;

  constructor(
    @InjectKafka() kafka: Kafka,
    private readonly jobs: JobStore,
    private readonly rag: RagService,
    private readonly metrics: MetricsService,
  ) {
    this.reads = localReads(rag);
    this.producer = kafka.producer({ allowAutoTopicCreation: false });
    this.admin = kafka.admin();
  }

  async onModuleInit(): Promise<void> {
    await this.admin.connect();
    await ensureTopic(this.admin);
    await this.producer.connect();
    const admin = this.admin;
    new Gauge({
      name: 'rag_stream_lag',
      help: 'Messages on the ingest topic not yet consumed by the indexer group',
      registers: [this.metrics.registry],
      async collect(): Promise<void> {
        const [latest, committed] = await Promise.all([
          admin.fetchTopicOffsets(INGEST_TOPIC),
          admin.fetchOffsets({ groupId: STREAM_GROUP, topics: [INGEST_TOPIC] }),
        ]);
        const committedByPartition = new Map(
          (committed[0]?.partitions ?? []).map((p) => [p.partition, Number(p.offset)]),
        );
        const lag = latest.reduce((sum, p) => {
          const done = committedByPartition.get(p.partition) ?? UNCOMMITTED;
          const start = done === UNCOMMITTED ? Number(p.low) : done;
          return sum + Math.max(0, Number(p.high) - start);
        }, 0);
        this.set(lag);
      },
    });
  }

  async onModuleDestroy(): Promise<void> {
    await this.producer.disconnect();
    await this.admin.disconnect();
  }

  async ingest(request: IngestRequest): Promise<IngestResponse> {
    const job: StreamJob = { jobId: randomUUID(), request };
    await this.jobs.set(job.jobId, 'queued');
    await this.producer.send({ topic: INGEST_TOPIC, messages: [{ key: job.jobId, value: JSON.stringify(job) }] });
    this.metrics.ingestTotal.inc({ status: 'queued' });
    return { status: 'queued', jobId: job.jobId };
  }

  async jobStatus(jobId: string): Promise<JobStatus> {
    const status = await this.jobs.get(jobId);
    if (!status) throw new NotFoundException(`No job ${jobId}`);
    return status;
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
    return this.rag.reset();
  }
}
