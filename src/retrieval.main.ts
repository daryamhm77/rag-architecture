import { Logger } from '@nestjs/common';
import { Transport, type MicroserviceOptions } from '@nestjs/microservices';
import { config } from './config.js';
import { GRPC_LOADER } from './api/api.module.js';
import { GRPC_PACKAGE, PROTO_PATH } from './api/ports/remote.port.js';
import { createHttpApp, listen } from './bootstrap.js';
import { RetrievalModule } from './retrieval/retrieval.module.js';

const ALL_INTERFACES = '0.0.0.0';

/** Retrieval microservice: TCP and gRPC for the two gateways, HTTP for /health and /metrics. */
const app = await createHttpApp(RetrievalModule, 'retrieval');
app.connectMicroservice<MicroserviceOptions>({
  transport: Transport.TCP,
  options: { host: ALL_INTERFACES, port: config.retrieval.tcpPort },
});
app.connectMicroservice<MicroserviceOptions>({
  transport: Transport.GRPC,
  options: {
    package: GRPC_PACKAGE,
    protoPath: PROTO_PATH,
    url: `${ALL_INTERFACES}:${config.retrieval.grpcPort}`,
    loader: GRPC_LOADER,
  },
});
await app.startAllMicroservices();
Logger.log(`retrieval TCP :${config.retrieval.tcpPort} · gRPC :${config.retrieval.grpcPort}`, 'Bootstrap');
await listen(app, 'retrieval');
