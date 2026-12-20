export const CIRCUIT_STATES = ['closed', 'open', 'half-open'] as const;
export type CircuitState = (typeof CIRCUIT_STATES)[number];

const HALF_OPEN_GAUGE = 0.5;

/** Gauge value per state, so Grafana can draw the breaker as a step line. */
export const CIRCUIT_GAUGE_VALUE = Object.freeze({
  closed: 0,
  'half-open': HALF_OPEN_GAUGE,
  open: 1,
} as const satisfies Record<CircuitState, number>);

/**
 * Classic circuit breaker. After `threshold` consecutive failures the circuit
 * opens and calls skip this provider (so the router falls back immediately
 * instead of waiting for timeouts). After `openMs` one trial call is let
 * through (half-open); success closes the circuit, failure re-opens it.
 */
export class CircuitBreaker {
  private failures = 0;
  private openedAt: number | null = null;

  constructor(
    private readonly threshold: number,
    private readonly openMs: number,
    private readonly now: () => number = Date.now,
  ) {}

  get state(): CircuitState {
    if (this.openedAt === null) return 'closed';
    return this.now() - this.openedAt >= this.openMs ? 'half-open' : 'open';
  }

  get consecutiveFailures(): number {
    return this.failures;
  }

  canPass(): boolean {
    return this.state !== 'open';
  }

  recordSuccess(): void {
    this.failures = 0;
    this.openedAt = null;
  }

  recordFailure(): void {
    this.failures += 1;
    if (this.state === 'half-open' || this.failures >= this.threshold) this.openedAt = this.now();
  }
}
