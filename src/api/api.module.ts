import { BullModule } from '@nestjs/bullmq';
import { Module, type DynamicModule, type ModuleMetadata, type Type } from '@nestjs/common';
import { APP_GUARD } from '@nestjs/core';
import { ClientsModule, Transport, type ClientsModuleOptions } from '@nestjs/microservices';
import { collectionFor, config, type ArchMode } from '../config.js';
import { CoreModule } from '../common/core.module.js';
import { INGEST_QUEUE } from '../rag/contracts.js';
import { GenerationModule, RetrievalCoreModule } from '../rag/rag.modules.js';
import { StreamInfraModule } from '../stream/stream-infra.js';
import { AskPipeline } from './ask-pipeline.js';
import { GatewayController } from './gateway.controller.js';
import { GatewayGuard } from './gateway.guard.js';
import { LocalRetrieval } from './ports/local.port.js';
import { QueueRetrieval } from './ports/queue.port.js';
import { GRPC_PACKAGE, GrpcRetrieval, PROTO_PATH, RETRIEVAL_CLIENT, TcpRetrieval } from './ports/remote.port.js';
import { StreamRetrieval } from './ports/stream.port.js';
import { RagController } from './rag.controller.js';
import { RETRIEVAL_PORT, type RetrievalPort } from './retrieval-port.js';
import { SemanticCache } from './semantic-cache.js';

type ArchWiring = Required<Pick<ModuleMetadata, 'imports' | 'providers'>>;

export const redisConnection = (): { readonly host: string; readonly port: number } => ({
  host: config.redis.host,
  port: config.redis.port,
});

/** proto-loader options shared by the gRPC client (gateway) and server (retrieval). */
export const GRPC_LOADER = Object.freeze({ keepCase: true, defaults: true, arrays: true, objects: true });

const tcpClient: ClientsModuleOptions = [
  {
    name: RETRIEVAL_CLIENT,
    transport: Transport.TCP,
    options: { host: config.retrieval.host, port: config.retrieval.tcpPort },
  },
];

const grpcClient: ClientsModuleOptions = [
  {
    name: RETRIEVAL_CLIENT,
    transport: Transport.GRPC,
    options: {
      package: GRPC_PACKAGE,
      protoPath: PROTO_PATH,
      url: `${config.retrieval.host}:${config.retrieval.grpcPort}`,
      loader: GRPC_LOADER,
    },
  },
];

const port = (useClass: Type<RetrievalPort>): ArchWiring['providers'] => [{ provide: RETRIEVAL_PORT, useClass }];

/** What each architecture plugs in behind the same controller, pipeline and gateway. */
const wiringByArch = {
  monolith: () => ({ imports: [RetrievalCoreModule], providers: port(LocalRetrieval) }),
  queue: () => ({
    imports: [
      RetrievalCoreModule,
      BullModule.forRoot({ connection: redisConnection() }),
      BullModule.registerQueue({ name: INGEST_QUEUE }),
    ],
    providers: port(QueueRetrieval),
  }),
  stream: () => ({ imports: [RetrievalCoreModule, StreamInfraModule], providers: port(StreamRetrieval) }),
  microservice: () => ({ imports: [ClientsModule.register(tcpClient)], providers: port(TcpRetrieval) }),
  grpc: () => ({ imports: [ClientsModule.register(grpcClient)], providers: port(GrpcRetrieval) }),
} as const satisfies Record<ArchMode, () => ArchWiring>;

/** The public HTTP API, built for one of the architectures. */
@Module({})
export class ApiModule {
  static forArch(arch: ArchMode): DynamicModule {
    const wiring = wiringByArch[arch]();
    return {
      module: ApiModule,
      imports: [CoreModule.forRole(arch, arch, collectionFor(arch)), GenerationModule, ...wiring.imports],
      controllers: [RagController, GatewayController],
      providers: [...wiring.providers, AskPipeline, SemanticCache, { provide: APP_GUARD, useClass: GatewayGuard }],
    };
  }
}
