import { Logger } from '@nestjs/common';
import { Transport, type MicroserviceOptions } from '@nestjs/microservices';
import { config } from './config.js';
import { createHttpApp, listen } from './bootstrap.js';
import { RetrievalModule } from './retrieval/retrieval.module.js';

const ALL_INTERFACES = '0.0.0.0';

/** Retrieval microservice: TCP for the gateway, HTTP for /health and /metrics. */
const app = await createHttpApp(RetrievalModule, 'retrieval');
app.connectMicroservice<MicroserviceOptions>({
  transport: Transport.TCP,
  options: { host: ALL_INTERFACES, port: config.retrieval.tcpPort },
});
await app.startAllMicroservices();
Logger.log(`retrieval TCP listening on :${config.retrieval.tcpPort}`, 'Bootstrap');
await listen(app, 'retrieval');
