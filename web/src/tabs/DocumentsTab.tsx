import { useCallback, useEffect, useState, type ReactElement } from 'react';
import { setTimeout as sleep } from '../sleep';
import { ARCHS, call, SAMPLE_DOCS, type Arch, type IngestResponse, type JobStatus, type StoreStats } from '../api';
import type { Health } from '../App';
import { errorText } from '../components';

const JOB_POLL_MS = 500;
const SHORT_ID_CHARS = 8;
const shortId = (id: string): string => id.slice(0, SHORT_ID_CHARS);
const MAX_POLLS = 600;

type Target = 'current' | 'all';

async function waitForJob(arch: Arch, jobId: string, polls = 0): Promise<JobStatus> {
  const job = await call<JobStatus>(arch, `/jobs/${jobId}`);
  if (job.state === 'completed' || job.state === 'failed' || polls >= MAX_POLLS) return job;
  await sleep(JOB_POLL_MS);
  return waitForJob(arch, jobId, polls + 1);
}

export function DocumentsTab({ arch, health }: { readonly arch: Arch; readonly health: Health }): ReactElement {
  const [stats, setStats] = useState<Readonly<Record<string, StoreStats | string>>>({});
  const [title, setTitle] = useState('');
  const [text, setText] = useState('');
  const [file, setFile] = useState<File | null>(null);
  const [target, setTarget] = useState<Target>('current');
  const [busy, setBusy] = useState(false);
  const [log, setLog] = useState<readonly string[]>([]);
  const running = ARCHS.filter((a) => health[a.id]);

  const write = (line: string): void => setLog((l) => [`${new Date().toLocaleTimeString()}  ${line}`, ...l]);

  const refresh = useCallback(async (): Promise<void> => {
    const entries = await Promise.all(
      ARCHS.map(async (a) => [a.id, await call<StoreStats>(a, '/stats').catch((err: unknown) => errorText(err))] as const),
    );
    setStats(Object.fromEntries(entries));
  }, []);

  useEffect(() => {
    void refresh();
  }, [refresh, health]);

  const ingestOne = async (a: Arch, body: BodyInit, label: string): Promise<void> => {
    const started = performance.now();
    const res = await call<IngestResponse>(a, '/documents', { method: 'POST', body });
    const accepted = Math.round(performance.now() - started);
    if (res.status === 'indexed') {
      write(`${a.name}: «${label}» → ${res.chunks} chunks در ${accepted} ms`);
      return;
    }
    write(`${a.name}: «${label}» در صف (job ${shortId(res.jobId)}) — پاسخ API در ${accepted} ms`);
    const job = await waitForJob(a, res.jobId);
    const total = Math.round(performance.now() - started);
    write(`${a.name}: job ${shortId(res.jobId)} → ${job.state}${job.result ? ` · ${job.result.chunks} chunks` : ''} · قابل جست‌وجو پس از ${total} ms`);
  };

  /** One ingest per store: gateways sharing a Retrieval service would otherwise index every document twice. */
  const targets = (): readonly Arch[] => {
    if (target !== 'all') return [arch];
    const ids = running.map((a) => a.id);
    return running.filter((a) => !a.sharesStoreWith || !ids.includes(a.sharesStoreWith));
  };

  const run = async (fn: () => Promise<void>): Promise<void> => {
    setBusy(true);
    try {
      await fn();
    } catch (err) {
      write(`✗ ${errorText(err)}`);
    } finally {
      setBusy(false);
      void refresh();
    }
  };

  const ingest = (): Promise<void> =>
    run(async () => {
      await Promise.all(
        targets().map(async (a) => {
          if (file) {
            const form = new FormData();
            form.append('file', file);
            return ingestOne(a, form, file.name);
          }
          return ingestOne(a, JSON.stringify({ title: title || 'untitled', text }), title || 'untitled');
        }),
      );
      setFile(null);
    });

  const loadSamples = (): Promise<void> =>
    run(async () => {
      await Promise.all(
        targets().flatMap((a) => SAMPLE_DOCS.map((doc) => ingestOne(a, JSON.stringify(doc), doc.title))),
      );
    });

  const reset = (a: Arch): Promise<void> =>
    run(async () => {
      if (!confirm(`همه‌ی اسناد ${a.name} پاک شود؟`)) return;
      await call(a, '/documents', { method: 'DELETE' });
      write(`${a.name}: همه‌ی اسناد پاک شد`);
    });

  return (
    <div className="grid">
      <section className="card span-6">
        <h2>افزودن سند</h2>
        <label htmlFor="file">فایل (txt, md, pdf)</label>
        <input id="file" type="file" accept=".txt,.md,.markdown,.pdf" onChange={(e) => setFile(e.target.files?.[0] ?? null)} />
        <label htmlFor="title">یا متن — عنوان</label>
        <input id="title" value={title} onChange={(e) => setTitle(e.target.value)} />
        <label htmlFor="text">متن</label>
        <textarea id="text" value={text} onChange={(e) => setText(e.target.value)} />
        <label htmlFor="target">مقصد</label>
        <select id="target" value={target} onChange={(e) => setTarget(e.target.value === 'all' ? 'all' : 'current')}>
          <option value="current">فقط {arch.name}</option>
          <option value="all">همه‌ی معماری‌های در حال اجرا ({running.length})</option>
        </select>
        <div className="row mt">
          <button className="btn" disabled={busy || (!file && !text.trim())} onClick={() => void ingest()}>
            ایندکس کن
          </button>
          <button className="btn ghost" disabled={busy} onClick={() => void loadSamples()}>
            بارگذاری {SAMPLE_DOCS.length} سند نمونه
          </button>
        </div>
      </section>

      <section className="card span-6">
        <h2>وضعیت ذخیره‌سازی</h2>
        <table>
          <thead>
            <tr>
              <th>معماری</th>
              <th>store</th>
              <th className="num">chunks</th>
              <th />
            </tr>
          </thead>
          <tbody>
            {ARCHS.map((a) => {
              const s = stats[a.id];
              return (
                <tr key={a.id}>
                  <td style={{ color: a.color }}>
                    {a.name}
                    {a.sharesStoreWith && <small className="muted"> (store مشترک با {a.sharesStoreWith})</small>}
                  </td>
                  {typeof s === 'object' ? (
                    <>
                      <td className="mono">{s.store}</td>
                      <td className="num">{s.chunks}</td>
                      <td>
                        <button className="btn danger" disabled={busy} onClick={() => void reset(a)}>
                          پاک کردن
                        </button>
                      </td>
                    </>
                  ) : (
                    <td colSpan={3} className="muted">
                      در دسترس نیست
                    </td>
                  )}
                </tr>
              );
            })}
          </tbody>
        </table>
        <h3>گزارش</h3>
        <div className="log">{log.join('\n')}</div>
      </section>
    </div>
  );
}

