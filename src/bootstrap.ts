import 'reflect-metadata';
import { Logger, type DynamicModule, type Type } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import type { NestExpressApplication } from '@nestjs/platform-express';
import type { NextFunction, Request, Response } from 'express';
import { join } from 'node:path';
import { performance } from 'node:perf_hooks';
import { config, describeProvider, portFor, type ProcessRole } from './config.js';
import { AppErrorFilter } from './common/error.filter.js';
import { MetricsService } from './common/metrics.service.js';

const JSON_BODY_LIMIT = '25mb';
const MS_PER_SECOND = 1000;
const METRICS_PATH = '/metrics';
const UNMATCHED_ROUTE = 'unmatched';
const PUBLIC_DIR = join(import.meta.dirname, '..', 'public');
const RESULTS_ROUTE = '/results';

/** Records every HTTP request (except Prometheus scrapes) by route template and status. */
function httpMetrics(metrics: MetricsService) {
  return (req: Request, res: Response, next: NextFunction): void => {
    if (req.path === METRICS_PATH) {
      next();
      return;
    }
    const start = performance.now();
    res.on('finish', () => {
      const routePath: unknown = req.route?.path;
      metrics.httpDuration.observe(
        {
          method: req.method,
          route: typeof routePath === 'string' ? routePath : UNMATCHED_ROUTE,
          status: String(res.statusCode),
        },
        (performance.now() - start) / MS_PER_SECOND,
      );
    });
    next();
  };
}

/** Creates any of the lab's processes as an HTTP app with CORS, the web UI, metrics and JSON errors. */
export async function createHttpApp(
  module: DynamicModule | Type,
  role: ProcessRole,
): Promise<NestExpressApplication> {
  const app = await NestFactory.create<NestExpressApplication>(module, { bufferLogs: false });
  app.enableCors();
  app.useBodyParser('json', { limit: JSON_BODY_LIMIT });
  app.useStaticAssets(PUBLIC_DIR);
  // Benchmark and evaluation reports, so the dashboard can chart them.
  app.useStaticAssets(config.resultsDir, { prefix: RESULTS_ROUTE });
  app.use(httpMetrics(app.get(MetricsService)));
  app.useGlobalFilters(new AppErrorFilter());
  app.enableShutdownHooks();
  Logger.log(
    `role=${role} store=${config.vectorStore.kind} embedding=${describeProvider(config.embedding.provider, config.embedding.model)} llm=${describeProvider(config.llm.provider, config.llm.model)}`,
    'Bootstrap',
  );
  return app;
}

export async function listen(app: NestExpressApplication, role: ProcessRole): Promise<void> {
  const port = portFor(role);
  await app.listen(port);
  Logger.log(`${role} listening on http://localhost:${port}`, 'Bootstrap');
}
