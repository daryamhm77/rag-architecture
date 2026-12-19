import { BullModule } from '@nestjs/bullmq';
import { Module } from '@nestjs/common';
import { collectionFor } from '../config.js';
import { redisConnection } from '../api/api.module.js';
import { CoreModule } from '../common/core.module.js';
import { INGEST_QUEUE } from '../rag/contracts.js';
import { RetrievalCoreModule } from '../rag/rag.modules.js';
import { IngestProcessor } from './ingest.processor.js';

/** Queue worker of the event-driven architecture; writes into the queue API's collection. */
@Module({
  imports: [
    CoreModule.forRole('worker', 'queue', collectionFor('queue')),
    RetrievalCoreModule,
    BullModule.forRoot({ connection: redisConnection() }),
    BullModule.registerQueue({ name: INGEST_QUEUE }),
  ],
  providers: [IngestProcessor],
})
export class WorkerModule {}
