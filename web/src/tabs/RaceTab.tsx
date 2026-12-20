import { useState, type ReactElement } from 'react';
import { ARCHS, askStream, postJson, type Arch } from '../api';
import type { Health } from '../App';
import { BarChart, errorText } from '../components';

type LaneStatus = 'waiting' | 'streaming' | 'done' | 'error';

interface Lane {
  readonly status: LaneStatus;
  readonly text: string;
  readonly tokens: number;
  readonly ttftMs?: number;
  readonly totalMs?: number;
  readonly serverTimings?: Readonly<Record<string, number>>;
  readonly error?: string;
}

const SEARCH_ROUNDS = 20;
const TOP_K = 4;
const PERCENT = 100;
const STATUS_BADGE: Readonly<Record<LaneStatus, string>> = { waiting: 'warn', streaming: 'warn', done: 'ok', error: 'err' };
const FRESH_LANE: Lane = { status: 'waiting', text: '', tokens: 0 };

async function searchRound(arch: Arch, query: string): Promise<number> {
  const start = performance.now();
  await postJson(arch, '/search', { query, topK: TOP_K });
  return performance.now() - start;
}

/** Sends one question to every running architecture at the same time and shows them side by side. */
export function RaceTab({ health }: { readonly health: Health }): ReactElement {
  const [question, setQuestion] = useState('تفاوت Edge AI و Cloud AI چیست؟');
  const [lanes, setLanes] = useState<Readonly<Record<string, Lane>>>({});
  const [searchMs, setSearchMs] = useState<Readonly<Record<string, number>>>({});
  const [running, setRunning] = useState(false);
  const contenders = ARCHS.filter((a) => health[a.id]);

  const update = (id: string, patch: Partial<Lane>): void =>
    setLanes((all) => ({ ...all, [id]: { ...(all[id] ?? FRESH_LANE), ...patch } }));

  const runLane = async (arch: Arch, started: number): Promise<void> => {
    try {
      await askStream(arch, { question, topK: TOP_K, cache: false }, {
        token: ({ text }) =>
          setLanes((all) => {
            const lane = all[arch.id] ?? FRESH_LANE;
            return {
              ...all,
              [arch.id]: { ...lane, status: 'streaming', text: lane.text + text, tokens: lane.tokens + 1, ttftMs: lane.ttftMs ?? performance.now() - started },
            };
          }),
        done: (result) => update(arch.id, { status: 'done', totalMs: performance.now() - started, serverTimings: result.timings }),
        error: ({ message }) => update(arch.id, { status: 'error', error: message }),
      });
    } catch (err) {
      update(arch.id, { status: 'error', error: errorText(err) });
    }
  };

  const raceAsk = async (): Promise<void> => {
    setRunning(true);
    setLanes(Object.fromEntries(contenders.map((a) => [a.id, FRESH_LANE])));
    const started = performance.now();
    await Promise.all(contenders.map((a) => runLane(a, started)));
    setRunning(false);
  };

  const raceSearch = async (): Promise<void> => {
    setRunning(true);
    const results = await Promise.all(
      contenders.map(async (a) => {
        const rounds = await Array.from({ length: SEARCH_ROUNDS }).reduce<Promise<number[]>>(
          async (acc) => [...(await acc), await searchRound(a, question).catch(() => Number.NaN)],
          Promise.resolve([]),
        );
        const ok = rounds.filter((ms) => !Number.isNaN(ms));
        return [a.id, ok.length ? ok.reduce((x, y) => x + y, 0) / ok.length : Number.NaN] as const;
      }),
    );
    setSearchMs(Object.fromEntries(results));
    setRunning(false);
  };

  const slowest = Math.max(...Object.values(lanes).map((l) => l.totalMs ?? 0), 1);

  return (
    <div className="grid">
      <section className="card span-12">
        <h2>مسابقه‌ی زنده</h2>
        <p className="note">
          یک سؤال هم‌زمان به همه‌ی معماری‌های در حال اجرا ({contenders.length} از {ARCHS.length}) فرستاده می‌شود. کش خاموش است تا مقایسه منصفانه باشد.
        </p>
        <div className="row">
          <input className="grow" value={question} onChange={(e) => setQuestion(e.target.value)} />
          <button className="btn" disabled={running || !contenders.length} onClick={() => void raceAsk()}>
            شروع مسابقه (پاسخ کامل)
          </button>
          <button className="btn ghost" disabled={running || !contenders.length} onClick={() => void raceSearch()}>
            فقط جست‌وجو × {SEARCH_ROUNDS}
          </button>
        </div>
      </section>

      {contenders.map((a) => {
        const lane = lanes[a.id];
        return (
          <section className="card span-6 lane" key={a.id}>
            <div className="row">
              <b style={{ color: a.color }}>{a.name}</b>
              <div className="grow" />
              {lane && <span className={`badge ${STATUS_BADGE[lane.status]}`}>{lane.status}</span>}
            </div>
            <div className="progress">
              <div style={{ width: `${lane?.totalMs ? (lane.totalMs / slowest) * PERCENT : 0}%`, background: a.color }} />
            </div>
            <div className="row muted">
              <span>
                اولین توکن: <span className="num">{lane?.ttftMs ? `${Math.round(lane.ttftMs)} ms` : '—'}</span>
              </span>
              <span>
                کل: <span className="num">{lane?.totalMs ? `${Math.round(lane.totalMs)} ms` : '—'}</span>
              </span>
              <span>
                توکن: <span className="num">{lane?.tokens ?? 0}</span>
              </span>
            </div>
            <div className="text">{lane?.error ?? lane?.text}</div>
          </section>
        );
      })}

      {!!Object.keys(searchMs).length && (
        <section className="card span-12">
          <BarChart
            title={`/search average latency over ${SEARCH_ROUNDS} sequential requests (lower is better)`}
            unit="ms"
            data={contenders.map((a) => ({ label: a.name, value: searchMs[a.id] ?? 0, color: a.color }))}
          />
        </section>
      )}
    </div>
  );
}
