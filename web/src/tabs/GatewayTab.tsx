import { useState, type ReactElement } from 'react';
import { usePolling } from '../usePolling';
import { ApiError, call, postJson, type Arch } from '../api';
import { errorText, Kpi } from '../components';

interface ProviderStatus {
  readonly name: string;
  readonly role: 'primary' | 'fallback';
  readonly circuit: 'closed' | 'open' | 'half-open';
  readonly consecutiveFailures: number;
  readonly requests: number;
  readonly failures: number;
  readonly promptTokens: number;
  readonly completionTokens: number;
  readonly costUsd: number;
  readonly pricing: { readonly inputPerMillion: number; readonly outputPerMillion: number };
}

interface GatewayStatus {
  readonly providers: readonly ProviderStatus[];
  readonly cache: { readonly enabled: boolean; readonly entries: number; readonly hits: number; readonly misses: number; readonly hitRatio: number; readonly similarityThreshold: number };
  readonly auth: boolean;
  readonly rateLimit: { readonly rps: number; readonly burst: number };
}

const POLL_MS = 5000;
const BURST_REQUESTS = 30;
const PERCENT = 100;
const COST_DECIMALS = 6;
const TOO_MANY_REQUESTS = 429;
const UNAUTHORIZED = 401;

interface BurstResult {
  readonly ok: number;
  readonly limited: number;
  readonly unauthorized: number;
  readonly other: number;
}

const BURST_BUCKET: Readonly<Record<number, keyof BurstResult>> = { [TOO_MANY_REQUESTS]: 'limited', [UNAUTHORIZED]: 'unauthorized' };

/** Circuit breakers, fallback, token cost, semantic cache and rate limiting of the selected architecture's gateway. */
export function GatewayTab({ arch }: { readonly arch: Arch }): ReactElement {
  const [status, setStatus] = useState<GatewayStatus | null>(null);
  const [error, setError] = useState('');
  const [burst, setBurst] = useState<BurstResult | null>(null);

  usePolling(
    async () => {
      try {
        setStatus(await call<GatewayStatus>(arch, '/gateway/status'));
        setError('');
      } catch (err) {
        setError(errorText(err));
      }
    },
    POLL_MS,
    [arch],
  );

  const fireBurst = async (): Promise<void> => {
    const outcomes = await Promise.all(
      Array.from({ length: BURST_REQUESTS }, async () => {
        try {
          await postJson(arch, '/search', { query: 'rate limit test' });
          return 'ok' as const;
        } catch (err) {
          return err instanceof ApiError ? (BURST_BUCKET[err.status] ?? 'other') : 'other';
        }
      }),
    );
    setBurst(
      outcomes.reduce<BurstResult>((acc, key) => ({ ...acc, [key]: acc[key] + 1 }), { ok: 0, limited: 0, unauthorized: 0, other: 0 }),
    );
  };

  if (!status) return <div className="card">{error || 'در حال بارگذاری…'}</div>;
  const { cache } = status;

  return (
    <div className="grid">
      <section className="card span-12">
        <h2>مسیریابی LLM — {arch.name}</h2>
        <p className="note">
          درخواست‌ها به ترتیب به provider ها می‌روند. اگر provider اصلی پشت سر هم خطا بدهد، circuit breaker آن را «باز» می‌کند و درخواست‌ها بدون صبر به
          fallback می‌روند (مثلاً ابر → مدل محلی، یعنی معماری Hybrid).
        </p>
        <table>
          <thead>
            <tr>
              <th>provider</th>
              <th>نقش</th>
              <th>circuit</th>
              <th className="num">درخواست</th>
              <th className="num">خطا</th>
              <th className="num">توکن (ورودی+خروجی)</th>
              <th className="num">هزینه (USD)</th>
              <th className="num">قیمت / ۱M توکن</th>
            </tr>
          </thead>
          <tbody>
            {status.providers.map((p) => (
              <tr key={p.name}>
                <td className="mono">{p.name}</td>
                <td>{p.role}</td>
                <td>
                  <span className={`badge ${p.circuit}`}>{p.circuit}</span>
                </td>
                <td className="num">{p.requests}</td>
                <td className="num">{p.failures}</td>
                <td className="num">
                  {p.promptTokens}+{p.completionTokens}
                </td>
                <td className="num">${p.costUsd.toFixed(COST_DECIMALS)}</td>
                <td className="num">
                  ${p.pricing.inputPerMillion} / ${p.pricing.outputPerMillion}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </section>

      <section className="card span-6">
        <div className="row">
          <h2>کش معنایی</h2>
          <div className="grow" />
          <button className="btn ghost" onClick={() => void call(arch, '/gateway/cache', { method: 'DELETE' })}>
            پاک کردن کش
          </button>
        </div>
        <div className="kpis">
          <Kpi label="وضعیت" value={cache.enabled ? 'ON' : 'OFF'} />
          <Kpi label="تعداد پاسخ‌ها" value={cache.entries} />
          <Kpi label="hit / miss" value={`${cache.hits} / ${cache.misses}`} />
          <Kpi label="نرخ hit" value={`${Math.round(cache.hitRatio * PERCENT)}%`} />
          <Kpi label="آستانه‌ی شباهت" value={cache.similarityThreshold} />
        </div>
      </section>

      <section className="card span-6">
        <h2>احراز هویت و محدودیت نرخ</h2>
        <div className="kpis">
          <Kpi label="API key" value={status.auth ? 'الزامی' : 'خاموش'} />
          <Kpi label="درخواست در ثانیه" value={status.rateLimit.rps || 'نامحدود'} />
          <Kpi label="burst" value={status.rateLimit.burst} />
        </div>
        <div className="row mt">
          <button className="btn ghost" onClick={() => void fireBurst()}>
            ارسال {BURST_REQUESTS} درخواست هم‌زمان
          </button>
          {burst && (
            <span className="muted">
              موفق <span className="num">{burst.ok}</span> · ۴۲۹ <span className="num">{burst.limited}</span> · ۴۰۱{' '}
              <span className="num">{burst.unauthorized}</span>
            </span>
          )}
        </div>
      </section>
    </div>
  );
}
