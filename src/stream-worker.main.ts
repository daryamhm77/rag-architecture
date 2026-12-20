import { createHttpApp, listen } from './bootstrap.js';
import { StreamWorkerModule } from './stream/stream.worker.js';

/** Kafka/Redpanda consumer of the event-streaming architecture. Its HTTP port only serves /health and /metrics. */
const app = await createHttpApp(StreamWorkerModule, 'stream-worker');
await listen(app, 'stream-worker');
