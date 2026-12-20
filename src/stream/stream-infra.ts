import { Inject, Injectable, Module, type OnModuleDestroy } from '@nestjs/common';
import { Redis } from 'ioredis';
import { Kafka, logLevel, type Admin } from 'kafkajs';
import { config } from '../config.js';
import { INGEST_TOPIC, type IngestRequest, type IngestResult, type JobState, type JobStatus } from '../rag/contracts.js';
import { isRecord } from '../rag/openai-client.js';

export const KAFKA = Symbol('KAFKA');
export const STREAM_GROUP = 'rag-indexers';

const JOB_TTL_SECONDS = 86_400;
const JOB_KEY_PREFIX = 'rag:stream:job:';
const CLIENT_ID = 'rag-infra-lab';

/** A message on the ingest topic. */
export interface StreamJob {
  readonly jobId: string;
  readonly request: IngestRequest;
}

export function createKafka(): Kafka {
  return new Kafka({ clientId: CLIENT_ID, brokers: [...config.stream.brokers], logLevel: logLevel.WARN });
}

/** Creates the ingest topic with several partitions, so several consumers can work in parallel. */
export async function ensureTopic(admin: Admin): Promise<void> {
  const topics = await admin.listTopics();
  if (topics.includes(INGEST_TOPIC)) return;
  await admin.createTopics({
    waitForLeaders: true,
    topics: [{ topic: INGEST_TOPIC, numPartitions: config.stream.partitions, replicationFactor: 1 }],
  });
}

const isIngestResult = (value: unknown): value is IngestResult =>
  isRecord(value) &&
  typeof value.documentId === 'string' &&
  typeof value.title === 'string' &&
  typeof value.chunks === 'number' &&
  isRecord(value.timings);

const parseResult = (raw: string | undefined): IngestResult | null => {
  if (!raw) return null;
  const parsed: unknown = JSON.parse(raw);
  return isIngestResult(parsed) ? parsed : null;
};

/**
 * Kafka has no "job" concept (it is a log of messages), so job status for
 * GET /jobs/:id is kept in Redis hashes that expire after a day.
 */
@Injectable()
export class JobStore implements OnModuleDestroy {
  private readonly redis = new Redis({ host: config.redis.host, port: config.redis.port, lazyConnect: true });

  async set(jobId: string, state: JobState, extra: { result?: IngestResult; failedReason?: string } = {}): Promise<void> {
    const key = `${JOB_KEY_PREFIX}${jobId}`;
    await this.redis.hset(key, {
      state,
      ...(extra.result ? { result: JSON.stringify(extra.result) } : {}),
      ...(extra.failedReason ? { failedReason: extra.failedReason } : {}),
    });
    await this.redis.expire(key, JOB_TTL_SECONDS);
  }

  async get(jobId: string): Promise<JobStatus | null> {
    const fields = await this.redis.hgetall(`${JOB_KEY_PREFIX}${jobId}`);
    if (!fields.state) return null;
    return { jobId, state: fields.state, result: parseResult(fields.result), failedReason: fields.failedReason ?? null };
  }

  async onModuleDestroy(): Promise<void> {
    this.redis.disconnect();
  }
}

/** Kafka client + job store, shared by the stream API and the stream worker. */
@Module({
  providers: [{ provide: KAFKA, useFactory: createKafka }, JobStore],
  exports: [KAFKA, JobStore],
})
export class StreamInfraModule {}

export const InjectKafka = (): ParameterDecorator => Inject(KAFKA);
