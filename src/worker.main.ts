import { createHttpApp, listen } from './bootstrap.js';
import { WorkerModule } from './worker/worker.module.js';

/** BullMQ worker of the event-driven architecture. Its HTTP port only serves /health and /metrics. */
const app = await createHttpApp(WorkerModule, 'worker');
await listen(app, 'worker');
