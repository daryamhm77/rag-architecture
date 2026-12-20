import { useRef, useState, type ReactElement } from 'react';
import { askStream, postJson, type Arch, type AskResult, type SearchResult } from '../api';
import { errorText, Sources, TimingBars } from '../components';

const DEFAULT_TOP_K = 4;
const COST_DECIMALS = 6;

interface ChatState {
  readonly answer: string;
  readonly sources: SearchResult['hits'];
  readonly timings?: Readonly<Record<string, number>>;
  readonly result?: AskResult;
  readonly streaming: boolean;
  readonly error?: string;
  /** Measured in the browser: from sending the question to the first token on screen. */
  readonly clientTtftMs?: number;
}

const EMPTY: ChatState = { answer: '', sources: [], streaming: false };

export function ChatTab({ arch }: { readonly arch: Arch }): ReactElement {
  const [question, setQuestion] = useState('معماری میکروسرویس چه مزایا و معایبی دارد؟');
  const [topK, setTopK] = useState(DEFAULT_TOP_K);
  const [useCache, setUseCache] = useState(true);
  const [state, setState] = useState<ChatState>(EMPTY);
  const abort = useRef<AbortController | null>(null);

  const ask = async (): Promise<void> => {
    abort.current?.abort();
    const controller = new AbortController();
    abort.current = controller;
    const started = performance.now();
    setState({ ...EMPTY, streaming: true });
    try {
      await askStream(
        arch,
        { question, topK, cache: useCache },
        {
          meta: (meta) => setState((s) => ({ ...s, sources: meta.sources, timings: meta.timings })),
          token: ({ text }) =>
            setState((s) => ({
              ...s,
              answer: s.answer + text,
              clientTtftMs: s.clientTtftMs ?? performance.now() - started,
            })),
          done: (result) => setState((s) => ({ ...s, result, timings: result.timings, streaming: false })),
          error: ({ message }) => setState((s) => ({ ...s, error: message, streaming: false })),
        },
        controller.signal,
      );
    } catch (err) {
      if (!controller.signal.aborted) setState((s) => ({ ...s, error: errorText(err) }));
    } finally {
      setState((s) => ({ ...s, streaming: false }));
    }
  };

  const searchOnly = async (): Promise<void> => {
    setState({ ...EMPTY, streaming: true });
    try {
      const r = await postJson<SearchResult>(arch, '/search', { query: question, topK });
      setState({ ...EMPTY, answer: '(فقط بازیابی — LLM فراخوانی نشد)', sources: r.hits, timings: r.timings });
    } catch (err) {
      setState({ ...EMPTY, error: errorText(err) });
    }
  };

  const r = state.result;
  return (
    <div className="grid">
      <section className="card span-8">
        <h2>پرسش از معماری {arch.name}</h2>
        <textarea value={question} onChange={(e) => setQuestion(e.target.value)} />
        <div className="row">
          <label className="row inline">
            <input type="checkbox" className="auto" checked={useCache} onChange={(e) => setUseCache(e.target.checked)} />
            کش معنایی
          </label>
          <label htmlFor="topk" className="inline">
            تعداد منابع
          </label>
          <input id="topk" type="number" min={1} max={20} value={topK} onChange={(e) => setTopK(Number(e.target.value))} className="small-input" />
          <div className="grow" />
          <button className="btn ghost" onClick={() => void searchOnly()} disabled={state.streaming}>
            فقط جست‌وجو
          </button>
          {state.streaming ? (
            <button className="btn danger" onClick={() => abort.current?.abort()}>
              توقف
            </button>
          ) : (
            <button className="btn" onClick={() => void ask()}>
              بپرس
            </button>
          )}
        </div>
        <h3>پاسخ</h3>
        <div className={`answer ${state.streaming ? 'cursor' : ''}`}>{state.answer}</div>
        {state.error && <p className="error">{state.error}</p>}
        {r && (
          <div className="row mt">
            <span className="pill">{r.model}</span>
            {r.cached && <span className="badge ok">cache hit</span>}
            {!!r.fallbacks.length && <span className="badge warn" title={r.fallbacks.join('\n')}>fallback ×{r.fallbacks.length}</span>}
            <span className="pill">
              tokens {r.usage.promptTokens}+{r.usage.completionTokens}
            </span>
            <span className="pill">${r.costUsd.toFixed(COST_DECIMALS)}</span>
          </div>
        )}
      </section>
      <section className="card span-4">
        <h2>زمان هر مرحله</h2>
        <TimingBars timings={state.timings} color={arch.color} />
        {state.clientTtftMs !== undefined && (
          <p className="muted">
            اولین توکن در مرورگر: <span className="num">{Math.round(state.clientTtftMs)} ms</span>
          </p>
        )}
      </section>
      <section className="card span-12">
        <h2>منابع بازیابی‌شده</h2>
        <Sources hits={state.sources} />
      </section>
    </div>
  );
}
