import { BullModule } from '@nestjs/bullmq';
import { Module, type DynamicModule, type ModuleMetadata } from '@nestjs/common';
import { ClientsModule, Transport } from '@nestjs/microservices';
import { collectionFor, config, type ArchMode } from '../config.js';
import { CoreModule } from '../common/core.module.js';
import { INGEST_QUEUE } from '../rag/contracts.js';
import { GenerationModule, RetrievalCoreModule } from '../rag/rag.modules.js';
import { LocalRagGateway } from './gateways/local.gateway.js';
import { QueueRagGateway } from './gateways/queue.gateway.js';
import { RemoteRagGateway, RETRIEVAL_CLIENT } from './gateways/remote.gateway.js';
import { RAG_GATEWAY } from './rag-gateway.js';
import { RagController } from './rag.controller.js';

type ArchWiring = Required<Pick<ModuleMetadata, 'imports' | 'providers'>>;

export const redisConnection = (): { readonly host: string; readonly port: number } => ({
  host: config.redis.host,
  port: config.redis.port,
});

/** What each architecture plugs in behind the same controller. */
const wiringByArch = {
  monolith: () => ({
    imports: [RetrievalCoreModule],
    providers: [{ provide: RAG_GATEWAY, useClass: LocalRagGateway }],
  }),
  queue: () => ({
    imports: [
      RetrievalCoreModule,
      BullModule.forRoot({ connection: redisConnection() }),
      BullModule.registerQueue({ name: INGEST_QUEUE }),
    ],
    providers: [{ provide: RAG_GATEWAY, useClass: QueueRagGateway }],
  }),
  microservice: () => ({
    imports: [
      ClientsModule.register([
        {
          name: RETRIEVAL_CLIENT,
          transport: Transport.TCP,
          options: { host: config.retrieval.host, port: config.retrieval.tcpPort },
        },
      ]),
    ],
    providers: [{ provide: RAG_GATEWAY, useClass: RemoteRagGateway }],
  }),
} as const satisfies Record<ArchMode, () => ArchWiring>;

/** The public HTTP API, built for one of the three architectures. */
@Module({})
export class ApiModule {
  static forArch(arch: ArchMode): DynamicModule {
    const wiring = wiringByArch[arch]();
    return {
      module: ApiModule,
      imports: [CoreModule.forRole(arch, arch, collectionFor(arch)), GenerationModule, ...wiring.imports],
      controllers: [RagController],
      providers: wiring.providers,
    };
  }
}
