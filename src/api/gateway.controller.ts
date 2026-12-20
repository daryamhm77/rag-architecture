import { Body, Controller, Delete, Get, HttpCode, HttpStatus, Post } from '@nestjs/common';
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { config } from '../config.js';
import { InvalidInputError } from '../common/errors.js';
import { isRecord } from '../rag/openai-client.js';
import { LlmRouter, type ProviderStatus } from '../rag/llm/llm.router.js';
import { SemanticCache, type CacheStats } from './semantic-cache.js';

export interface GatewayStatus {
  readonly providers: readonly ProviderStatus[];
  readonly cache: CacheStats;
  readonly auth: boolean;
  readonly rateLimit: { readonly rps: number; readonly burst: number };
}

const EDGE_RESULTS_FILE = 'edge-latest.json';
const JSON_INDENT = 2;

/** Observability of the AI gateway, and the upload point for browser (Edge AI) benchmark results. */
@Controller()
export class GatewayController {
  constructor(
    private readonly router: LlmRouter,
    private readonly cache: SemanticCache,
  ) {}

  @Get('gateway/status')
  status(): GatewayStatus {
    return {
      providers: this.router.status(),
      cache: this.cache.stats(),
      auth: Boolean(config.gateway.apiKeys.length),
      rateLimit: { rps: config.gateway.rateLimitRps, burst: config.gateway.rateLimitBurst },
    };
  }

  @Delete('gateway/cache')
  clearCache(): CacheStats {
    this.cache.clear();
    return this.cache.stats();
  }

  /**
   * The Edge AI page runs the RAG pipeline in the browser; it posts its
   * measurements here so `npm run bench` can put them next to the server architectures.
   */
  @Post('edge/results')
  @HttpCode(HttpStatus.CREATED)
  async saveEdgeResults(@Body() body: unknown): Promise<{ readonly saved: string }> {
    if (!isRecord(body) || !Array.isArray(body.runs)) throw new InvalidInputError('Expected { runs: [...] }');
    await mkdir(config.resultsDir, { recursive: true });
    const path = join(config.resultsDir, EDGE_RESULTS_FILE);
    await writeFile(path, JSON.stringify({ ...body, savedAt: new Date().toISOString() }, null, JSON_INDENT));
    return { saved: path };
  }
}
