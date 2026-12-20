import { useEffect, useRef, useState, type ReactElement } from 'react';
import { ARCHS, EDGE_COLOR, postJson, SAMPLE_DOCS } from '../api';
import { errorText, Sources, TimingBars } from '../components';
import { EDGE_MODELS, type EdgeDevice, type EdgeRequest, type EdgeResponse } from '../edge/protocol';
import type { SearchHit } from '../../../src/rag/contracts';

type Phase = 'idle' | 'loading' | 'indexing' | 'ready' | 'asking';
type Done = Extract<EdgeResponse, { type: 'done' }>;

interface GpuNavigator {
  readonly gpu?: { readonly requestAdapter: () => Promise<unknown> };
}

const CHUNK_SIZE = 800;
const CHUNK_OVERLAP = 120;
const CHUNKING = { size: CHUNK_SIZE, overlap: CHUNK_OVERLAP };
const TOP_K = 4;
const PERCENT = 100;
const ROUND = 10;
const BENCH_QUESTIONS = [
  'معماری میکروسرویس چه مزایایی دارد؟',
  'تفاوت Edge AI و Cloud AI چیست؟',
  'الگوریتم HNSW چگونه کار می‌کند؟',
] as const;

async function detectDevice(): Promise<EdgeDevice> {
  const gpu = (navigator as GpuNavigator).gpu; // WebGPU is not in every TS DOM lib version yet
  if (!gpu) return 'wasm';
  try {
    return (await gpu.requestAdapter()) ? 'webgpu' : 'wasm';
  } catch {
    return 'wasm';
  }
}

const average = (values: readonly number[]): number =>
  values.length ? Math.round((values.reduce((a, b) => a + b, 0) / values.length) * ROUND) / ROUND : 0;

/** Edge AI architecture: embedding, search and generation all run in this browser tab. */
export function EdgeTab(): ReactElement {
  const worker = useRef<Worker | null>(null);
  const pending = useRef(new Map<string, (done: Done) => void>());
  const [device, setDevice] = useState<EdgeDevice | null>(null);
  const [phase, setPhase] = useState<Phase>('idle');
  const [progress, setProgress] = useState<Readonly<Record<string, number>>>({});
  const [info, setInfo] = useState<readonly string[]>([]);
  const [question, setQuestion] = useState('Edge AI چه مزایایی نسبت به ابر دارد؟');
  const [answer, setAnswer] = useState('');
  const [sources, setSources] = useState<readonly SearchHit[]>([]);
  const [last, setLast] = useState<Done | null>(null);
  const [error, setError] = useState('');
  const [benchNote, setBenchNote] = useState('');

  const note = (line: string): void => setInfo((l) => [...l, line]);

  useEffect(() => {
    void (async () => setDevice(await detectDevice()))();
    return () => worker.current?.terminate();
  }, []);

  const handlers: { readonly [TType in EdgeResponse['type']]: (m: Extract<EdgeResponse, { type: TType }>) => void } = {
    progress: (m) => setProgress((p) => ({ ...p, [m.file]: m.progress })),
    ready: (m) => {
      note(`مدل‌ها روی ${m.device} آماده شدند (${Math.round(m.ms)} ms)`);
      setPhase('indexing');
    },
    indexed: (m) => {
      note(`${m.chunks} chunk در مرورگر ایندکس شد (${Math.round(m.ms)} ms)`);
      setPhase('ready');
    },
    token: (m) => setAnswer((a) => a + m.text),
    done: (m) => {
      setLast(m);
      setSources(m.sources);
      setPhase('ready');
      pending.current.get(m.id)?.(m);
      pending.current.delete(m.id);
    },
    error: (m) => {
      setError(m.message);
      setPhase((p) => (p === 'asking' ? 'ready' : 'idle'));
    },
  };

  const post = (request: EdgeRequest): void => worker.current?.postMessage(request);

  const start = (chosen: EdgeDevice): void => {
    worker.current?.terminate();
    const w = new Worker(new URL('../edge/edge.worker.ts', import.meta.url), { type: 'module' });
    w.onmessage = (event: MessageEvent<EdgeResponse>) => {
      const m = event.data;
      (handlers[m.type] as (msg: EdgeResponse) => void)(m); // the mapped type above pairs each handler with its own variant
    };
    worker.current = w;
    setError('');
    setInfo([]);
    setPhase('loading');
    post({ type: 'load', device: chosen });
    post({ type: 'index', docs: SAMPLE_DOCS, chunking: CHUNKING });
  };

  const ask = (q: string): Promise<Done> =>
    new Promise((resolve) => {
      const id = crypto.randomUUID();
      pending.current.set(id, resolve);
      setAnswer('');
      setSources([]);
      setPhase('asking');
      post({ type: 'ask', id, question: q, topK: TOP_K });
    });

  /** Runs a few fixed questions, then saves the averages so the Results tab and bench report can compare Edge with the servers. */
  const runBenchmark = async (): Promise<void> => {
    setBenchNote('در حال اجرا…');
    try {
      const runs = await BENCH_QUESTIONS.reduce<Promise<Done[]>>(async (acc, q) => [...(await acc), await ask(q)], Promise.resolve([]));
      const timing = (key: string): number => average(runs.map((r) => r.timings[key] ?? 0));
      const report = {
        savedAt: new Date().toISOString(),
        device: device ?? 'wasm',
        userAgent: navigator.userAgent,
        models: { embedding: EDGE_MODELS.embedding, llm: EDGE_MODELS.llm },
        questions: runs.length,
        summary: {
          embedMs: timing('embed'),
          searchMs: timing('search'),
          ttftMs: timing('ttft'),
          totalMs: timing('total'),
          tokensPerSecond: average(runs.map((r) => r.tokensPerSecond)),
        },
      };
      await postJson(ARCHS[0]!, '/edge/results', report);
      setBenchNote(`ذخیره شد: میانگین ${report.summary.totalMs} ms، ${report.summary.tokensPerSecond} توکن در ثانیه`);
    } catch (err) {
      setBenchNote(`ذخیره نشد (${errorText(err)}). Monolith باید روی :${ARCHS[0]!.port} در حال اجرا باشد.`);
    }
  };

  /** Ends the worker: frees the models' memory and GPU so nothing keeps running on the laptop. */
  const unload = (): void => {
    worker.current?.terminate();
    worker.current = null;
    pending.current.clear();
    setPhase('idle');
    setProgress({});
    note('مدل‌ها از حافظه آزاد شدند');
  };

  const files = Object.entries(progress);
  const busy = phase === 'loading' || phase === 'indexing' || phase === 'asking';

  return (
    <div className="grid">
      <section className="card span-12">
        <h2>Edge AI — کل RAG داخل مرورگر</h2>
        <p className="note">
          بدون سرور: مدل embedding ({EDGE_MODELS.embedding}) و مدل زبانی ({EDGE_MODELS.llm}) یک بار دانلود (حدود ۵۰۰ مگابایت) و در مرورگر cache می‌شوند،
          سپس روی {device === 'webgpu' ? 'GPU (WebGPU)' : 'CPU (WebAssembly)'} همین لپ‌تاپ اجرا می‌شوند. داده‌ها از دستگاه خارج نمی‌شوند.
        </p>
        <div className="row">
          <span className="pill">device: {device ?? '…'}</span>
          <span className="pill">phase: {phase}</span>
          <div className="grow" />
          {device === 'webgpu' && (
            <button className="btn ghost" disabled={busy} onClick={() => start('wasm')}>
              اجرا روی CPU (wasm)
            </button>
          )}
          {phase !== 'idle' && (
            <button className="btn danger" onClick={unload}>
              آزاد کردن حافظه
            </button>
          )}
          <button className="btn" disabled={busy || !device} onClick={() => device && start(device)}>
            {phase === 'idle' ? 'بارگذاری مدل‌ها' : 'بارگذاری دوباره'}
          </button>
        </div>
        {phase === 'loading' &&
          files.map(([file, p]) => (
            <div key={file} className="bar">
              <span className="mono">{file.split('/').pop()}</span>
              <div className="track">
                <div className="fill" style={{ width: `${p}%`, background: EDGE_COLOR }} />
              </div>
              <span className="val">{Math.round(p)}%</span>
            </div>
          ))}
        {!!info.length && <div className="log">{info.join('\n')}</div>}
        {error && <p className="error">{error}</p>}
      </section>

      <section className="card span-8">
        <h2>پرسش</h2>
        <div className="row">
          <input className="grow" value={question} onChange={(e) => setQuestion(e.target.value)} />
          <button className="btn" disabled={phase !== 'ready'} onClick={() => void ask(question)}>
            بپرس
          </button>
          <button className="btn ghost" disabled={phase !== 'ready'} onClick={() => void runBenchmark()}>
            سنجش ({BENCH_QUESTIONS.length} سؤال)
          </button>
        </div>
        {benchNote && <p className="muted">{benchNote}</p>}
        <h3>پاسخ</h3>
        <div className={`answer ${phase === 'asking' ? 'cursor' : ''}`}>{answer}</div>
        {last && (
          <div className="row mt">
            <span className="pill">{last.tokens} tokens</span>
            <span className="pill">{last.tokensPerSecond} tok/s</span>
            <span className="pill">$0 · بدون سرور</span>
          </div>
        )}
      </section>
      <section className="card span-4">
        <h2>زمان هر مرحله</h2>
        <TimingBars timings={last?.timings} color={EDGE_COLOR} />
        {last && (
          <p className="muted">
            سهم تولید پاسخ از کل زمان:{' '}
            <span className="num">{Math.round(((last.timings.generate ?? 0) / (last.timings.total || 1)) * PERCENT)}%</span>
          </p>
        )}
      </section>
      <section className="card span-12">
        <h2>منابع</h2>
        <Sources hits={[...sources]} />
      </section>
    </div>
  );
}
