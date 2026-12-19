import { archFromArgs } from './config.js';
import { ApiModule } from './api/api.module.js';
import { createHttpApp, listen } from './bootstrap.js';

/** HTTP API. `--arch=monolith|queue|microservice` picks the architecture. */
const arch = archFromArgs();
const app = await createHttpApp(ApiModule.forArch(arch), arch);
await listen(app, arch);
