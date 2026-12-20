import { Controller, Get, Header, Inject, Module, type DynamicModule } from '@nestjs/common';
import { config, describeProvider, type ArchMode, type ProcessRole } from '../config.js';
import { MetricsService } from './metrics.service.js';
import { Public } from './public.js';
import { ARCH, COLLECTION, PROCESS_ROLE } from './tokens.js';

export interface HealthInfo {
  readonly status: 'ok';
  readonly service: ProcessRole;
  readonly arch: ArchMode;
  readonly collection: string;
  readonly embedding: string;
  readonly llm: string;
  readonly vectorStore: string;
}

@Controller()
@Public()
class CoreController {
  constructor(
    private readonly metrics: MetricsService,
    @Inject(PROCESS_ROLE) private readonly role: ProcessRole,
    @Inject(ARCH) private readonly arch: ArchMode,
    @Inject(COLLECTION) private readonly collection: string,
  ) {}

  /** Prometheus scrape endpoint. */
  @Get('metrics')
  @Header('content-type', 'text/plain; version=0.0.4')
  async metricsText(): Promise<string> {
    return this.metrics.registry.metrics();
  }

  @Get('health')
  health(): HealthInfo {
    return {
      status: 'ok',
      service: this.role,
      arch: this.arch,
      collection: this.collection,
      embedding: describeProvider(config.embedding.provider, config.embedding.model),
      llm: describeProvider(config.llm.provider, config.llm.model),
      vectorStore: config.vectorStore.kind,
    };
  }
}

/** Process identity, metrics and health: imported once by every process. */
@Module({})
export class CoreModule {
  static forRole(role: ProcessRole, arch: ArchMode, collection: string): DynamicModule {
    return {
      module: CoreModule,
      global: true,
      controllers: [CoreController],
      providers: [
        { provide: PROCESS_ROLE, useValue: role },
        { provide: ARCH, useValue: arch },
        { provide: COLLECTION, useValue: collection },
        MetricsService,
      ],
      exports: [PROCESS_ROLE, ARCH, COLLECTION, MetricsService],
    };
  }
}
