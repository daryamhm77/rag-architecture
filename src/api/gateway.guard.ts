import {
  HttpException,
  HttpStatus,
  Injectable,
  UnauthorizedException,
  type CanActivate,
  type ExecutionContext,
} from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import type { Request, Response } from 'express';
import { Counter } from 'prom-client';
import { config } from '../config.js';
import { MetricsService } from '../common/metrics.service.js';
import { PUBLIC_KEY } from '../common/public.js';

const API_KEY_HEADER = 'x-api-key';
const BEARER_PREFIX = 'Bearer ';
const MS_PER_SECOND = 1000;
const MAX_TRACKED_CLIENTS = 10_000;

interface Bucket {
  readonly tokens: number;
  readonly updatedAt: number;
}

function apiKeyOf(req: Request): string | undefined {
  const header = req.headers[API_KEY_HEADER];
  if (typeof header === 'string' && header) return header;
  const auth = req.headers.authorization;
  return auth?.startsWith(BEARER_PREFIX) ? auth.slice(BEARER_PREFIX.length) : undefined;
}

/**
 * The HTTP half of the AI gateway, in front of every architecture:
 *  - API keys (env API_KEYS; empty = open, so local experiments need no key)
 *  - per-client token-bucket rate limiting (env RATE_LIMIT_RPS / RATE_LIMIT_BURST; 0 = off)
 * Clients are identified by API key, or by IP address when auth is off.
 */
@Injectable()
export class GatewayGuard implements CanActivate {
  private readonly buckets = new Map<string, Bucket>();
  private readonly rejected: Counter<'reason'>;

  constructor(
    private readonly reflector: Reflector,
    metrics: MetricsService,
  ) {
    this.rejected = new Counter({
      name: 'rag_gateway_rejected_total',
      help: 'Requests rejected by the gateway, by reason',
      labelNames: ['reason'],
      registers: [metrics.registry],
    });
  }

  canActivate(context: ExecutionContext): boolean {
    const open = this.reflector.getAllAndOverride<boolean>(PUBLIC_KEY, [context.getHandler(), context.getClass()]);
    if (open || context.getType() !== 'http') return true;
    const http = context.switchToHttp();
    const req = http.getRequest<Request>();
    const client = this.authenticate(req);
    this.rateLimit(client, http.getResponse<Response>());
    return true;
  }

  private authenticate(req: Request): string {
    const keys = config.gateway.apiKeys;
    const key = apiKeyOf(req);
    if (!keys.length) return key ?? req.ip ?? 'anonymous';
    if (!key || !keys.includes(key)) {
      this.rejected.inc({ reason: 'unauthorized' });
      throw new UnauthorizedException(`Missing or invalid API key (send "${API_KEY_HEADER}" or "Authorization: Bearer")`);
    }
    return key;
  }

  /** Token bucket: refills at RATE_LIMIT_RPS per second up to RATE_LIMIT_BURST; each request costs one token. */
  private rateLimit(client: string, res: Response): void {
    const { rateLimitRps: rate, rateLimitBurst: burst } = config.gateway;
    if (!rate) return;
    const now = Date.now();
    const previous = this.buckets.get(client) ?? { tokens: burst, updatedAt: now };
    const refilled = Math.min(burst, previous.tokens + ((now - previous.updatedAt) / MS_PER_SECOND) * rate);
    if (refilled < 1) {
      this.buckets.set(client, { tokens: refilled, updatedAt: now });
      this.rejected.inc({ reason: 'rate_limited' });
      res.setHeader('retry-after', String(Math.ceil((1 - refilled) / rate)));
      throw new HttpException(`Rate limit: ${rate} requests/s, burst ${burst}`, HttpStatus.TOO_MANY_REQUESTS);
    }
    if (this.buckets.size >= MAX_TRACKED_CLIENTS) this.buckets.clear();
    this.buckets.set(client, { tokens: refilled - 1, updatedAt: now });
    res.setHeader('x-ratelimit-remaining', String(Math.floor(refilled - 1)));
  }
}
