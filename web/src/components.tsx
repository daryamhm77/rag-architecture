import type { ReactElement } from 'react';
import type { SearchResult } from './api';

const PERCENT = 100;
const MS_DECIMALS = 1;
const SCORE_DECIMALS = 3;

/** Persian labels for the pipeline stages reported in `timings`. */
export const STAGE_LABELS: Readonly<Record<string, string>> = {
  chunk: 'تقسیم متن',
  embed: 'Embedding',
  store: 'ذخیره',
  search: 'جست‌وجو',
  cache: 'کش',
  ttft: 'اولین توکن',
  generate: 'تولید پاسخ',
  total: 'کل',
};

export function TimingBars({ timings, color = 'var(--accent)' }: { readonly timings?: Readonly<Record<string, number>>; readonly color?: string }): ReactElement | null {
  const entries = Object.entries(timings ?? {});
  if (!entries.length) return null;
  const max = Math.max(...entries.map(([, v]) => v), 1);
  return (
    <div className="bars">
      {entries.map(([stage, ms]) => (
        <div className="bar" key={stage}>
          <span>{STAGE_LABELS[stage] ?? stage}</span>
          <div className="track">
            <div className="fill" style={{ width: `${(ms / max) * PERCENT}%`, background: color }} />
          </div>
          <span className="val">{ms.toFixed(MS_DECIMALS)} ms</span>
        </div>
      ))}
    </div>
  );
}

export function Sources({ hits }: { readonly hits: SearchResult['hits'] }): ReactElement {
  if (!hits.length) return <p className="muted">منبعی نیست.</p>;
  return (
    <div>
      {hits.map((hit, i) => (
        <div className="source" key={hit.id}>
          <div className="meta">
            [{i + 1}] {hit.title} · chunk {hit.chunkIndex} · score {hit.score.toFixed(SCORE_DECIMALS)}
          </div>
          {hit.content}
        </div>
      ))}
    </div>
  );
}

export function Kpi({ label, value }: { readonly label: string; readonly value: string | number }): ReactElement {
  return (
    <div className="kpi">
      <div className="l">{label}</div>
      <div className="v">{value}</div>
    </div>
  );
}

export interface BarDatum {
  readonly label: string;
  readonly value: number;
  readonly color?: string;
}

const CHART_WIDTH = 520;
const BAR_HEIGHT = 22;
const BAR_GAP = 8;
const LABEL_WIDTH = 170;
const VALUE_ROOM = 90;
const TITLE_HEIGHT = 26;
const TEXT_NUDGE = 15;
const VALUE_GAP = 6;
const VALUE_DECIMALS = 2;
const CORNER = 4;

/** Horizontal bar chart (SVG, no chart library) for benchmark and evaluation results. */
export function BarChart({ title, unit, data }: { readonly title: string; readonly unit: string; readonly data: readonly BarDatum[] }): ReactElement {
  const max = Math.max(...data.map((d) => d.value), Number.EPSILON);
  const height = TITLE_HEIGHT + data.length * (BAR_HEIGHT + BAR_GAP);
  return (
    <svg viewBox={`0 0 ${CHART_WIDTH} ${height}`} width="100%" style={{ direction: 'ltr' }} role="img" aria-label={title}>
      <text x={0} y={TEXT_NUDGE} fontWeight={600} fontSize={13}>
        {title}
      </text>
      {data.map((d, i) => {
        const y = TITLE_HEIGHT + i * (BAR_HEIGHT + BAR_GAP);
        const width = ((CHART_WIDTH - LABEL_WIDTH - VALUE_ROOM) * d.value) / max;
        return (
          <g key={d.label}>
            <text x={LABEL_WIDTH - VALUE_GAP} y={y + TEXT_NUDGE} textAnchor="end" fontSize={12}>
              {d.label}
            </text>
            <rect x={LABEL_WIDTH} y={y} width={width} height={BAR_HEIGHT} rx={CORNER} fill={d.color ?? 'var(--accent)'} />
            <text x={LABEL_WIDTH + width + VALUE_GAP} y={y + TEXT_NUDGE} fontSize={12}>
              {Number.isInteger(d.value) ? d.value : d.value.toFixed(VALUE_DECIMALS)} {unit}
            </text>
          </g>
        );
      })}
    </svg>
  );
}

export const errorText = (err: unknown): string => (err instanceof Error ? err.message : String(err));
