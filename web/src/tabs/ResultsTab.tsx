import { useEffect, useState, type ReactElement } from 'react';
import { ARCHS, EDGE_COLOR, selfUrl } from '../api';
import { BarChart, type BarDatum } from '../components';

interface LoadSummary {
  readonly rps: number;
  readonly latencyP50Ms: number;
  readonly latencyP99Ms: number;
}

interface BenchResult {
  readonly arch: string;
  readonly name: string;
  readonly ingest: { readonly allSearchableMs: number; readonly apiResponseAvgMs: number };
  readonly search: LoadSummary;
  readonly ask: LoadSummary | null;
  readonly askCached: LoadSummary | null;
}

interface BenchRun {
  readonly startedAt: string;
  readonly results: readonly BenchResult[];
}

interface EvalSummary {
  readonly chunkSize: number;
  readonly 'recall@1': number;
  readonly 'recall@5': number;
  readonly mrr: number;
  readonly keywordCoverage: number | null;
  readonly faithfulness: number | null;
}

interface EvalRun {
  readonly startedAt: string;
  readonly health: { readonly embedding: string; readonly llm: string };
  readonly results: readonly { readonly summary: EvalSummary }[];
}

interface EdgeRun {
  readonly savedAt: string;
  readonly device: string;
  readonly models: { readonly embedding: string; readonly llm: string };
  readonly summary: { readonly embedMs: number; readonly searchMs: number; readonly ttftMs: number; readonly totalMs: number; readonly tokensPerSecond: number };
}

async function load<TResult>(file: string): Promise<TResult | null> {
  try {
    const res = await fetch(`${selfUrl()}/results/${file}?t=${Date.now()}`);
    return res.ok ? ((await res.json()) as TResult) : null; // files written by scripts/bench.mjs, eval.mjs and the Edge tab
  } catch {
    return null;
  }
}

const colorOf = (arch: string): string => ARCHS.find((a) => a.id === arch)?.color ?? 'var(--accent)';

export function ResultsTab(): ReactElement {
  const [bench, setBench] = useState<BenchRun | null>(null);
  const [evaluation, setEvaluation] = useState<EvalRun | null>(null);
  const [edge, setEdge] = useState<EdgeRun | null>(null);

  useEffect(() => {
    void (async () => {
      setBench(await load<BenchRun>('latest.json'));
      setEvaluation(await load<EvalRun>('eval-latest.json'));
      setEdge(await load<EdgeRun>('edge-latest.json'));
    })();
  }, []);

  const series = (pick: (r: BenchResult) => number | undefined): BarDatum[] =>
    (bench?.results ?? []).flatMap((r) => {
      const value = pick(r);
      return value === undefined ? [] : [{ label: r.name, value, color: colorOf(r.arch) }];
    });

  const edgeAsk: BarDatum[] = edge ? [{ label: `Edge (${edge.device})`, value: Math.round(edge.summary.totalMs), color: EDGE_COLOR }] : [];

  return (
    <div className="grid">
      {!bench && !evaluation && !edge && (
        <section className="card span-12 note">
          هنوز نتیجه‌ای نیست. اجرا کنید: <span className="mono">npm run bench</span> و <span className="mono">npm run eval</span>، و در تب Edge AI دکمه‌ی «سنجش» را بزنید.
        </section>
      )}

      {bench && (
        <>
          <section className="card span-12">
            <h2>Benchmark — {new Date(bench.startedAt).toLocaleString()}</h2>
          </section>
          <section className="card span-6">
            <BarChart title="Time until all documents searchable (lower is better)" unit="ms" data={series((r) => r.ingest.allSearchableMs)} />
          </section>
          <section className="card span-6">
            <BarChart title="Ingest API response, avg (lower is better)" unit="ms" data={series((r) => r.ingest.apiResponseAvgMs)} />
          </section>
          <section className="card span-6">
            <BarChart title="/search throughput (higher is better)" unit="req/s" data={series((r) => r.search.rps)} />
          </section>
          <section className="card span-6">
            <BarChart title="/search latency p99 (lower is better)" unit="ms" data={series((r) => r.search.latencyP99Ms)} />
          </section>
          <section className="card span-6">
            <BarChart title="/ask latency p50, no cache (lower is better)" unit="ms" data={[...series((r) => r.ask?.latencyP50Ms), ...edgeAsk]} />
          </section>
          <section className="card span-6">
            <BarChart title="/ask latency p50 with semantic cache (lower is better)" unit="ms" data={series((r) => r.askCached?.latencyP50Ms)} />
          </section>
        </>
      )}

      {evaluation && (
        <section className="card span-12">
          <h2>
            کیفیت — embedding: <span className="mono">{evaluation.health.embedding}</span> · LLM: <span className="mono">{evaluation.health.llm}</span>
          </h2>
          <table>
            <thead>
              <tr>
                <th className="num">chunk size</th>
                <th className="num">Recall@1</th>
                <th className="num">Recall@5</th>
                <th className="num">MRR</th>
                <th className="num">پوشش کلیدواژه</th>
                <th className="num">وفاداری (۱–۵)</th>
              </tr>
            </thead>
            <tbody>
              {evaluation.results.map(({ summary: s }) => (
                <tr key={s.chunkSize}>
                  <td className="num">{s.chunkSize}</td>
                  <td className="num">{s['recall@1']}</td>
                  <td className="num">{s['recall@5']}</td>
                  <td className="num">{s.mrr}</td>
                  <td className="num">{s.keywordCoverage ?? '—'}</td>
                  <td className="num">{s.faithfulness ?? '—'}</td>
                </tr>
              ))}
            </tbody>
          </table>
          <BarChart
            title="MRR by chunk size (higher is better)"
            unit=""
            data={evaluation.results.map(({ summary: s }) => ({ label: `chunk ${s.chunkSize}`, value: s.mrr }))}
          />
        </section>
      )}

      {edge && (
        <section className="card span-12">
          <h2>
            Edge AI — <span className="mono">{edge.device}</span> · {edge.models.embedding} · {edge.models.llm}
          </h2>
          <BarChart
            title="Edge AI average per question (ms)"
            unit="ms"
            data={[
              { label: 'embed', value: edge.summary.embedMs, color: EDGE_COLOR },
              { label: 'search', value: edge.summary.searchMs, color: EDGE_COLOR },
              { label: 'first token', value: edge.summary.ttftMs, color: EDGE_COLOR },
              { label: 'total', value: edge.summary.totalMs, color: EDGE_COLOR },
            ]}
          />
          <p className="muted">
            سرعت تولید: <span className="num">{edge.summary.tokensPerSecond} tokens/s</span>
          </p>
        </section>
      )}
    </div>
  );
}
