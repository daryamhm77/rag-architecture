#!/usr/bin/env node
/**
 * Benchmark: runs the same scenario against each architecture and writes
 * results/bench-<time>.json, results/latest.md (table) and results/latest.html (charts).
 *
 *   npm run bench                         # every running architecture, short laptop-friendly run
 *   npm run bench -- --duration=30 --connections=20 --ask-connections=4 --copies=5
 *   npm run bench -- --targets=monolith,queue --no-ask
 *
 * Architectures that are not running are skipped, so start only what you want to compare.
 *
 * Phases per architecture:
 *   1. reset its collection
 *   2. ingest: send every sample document `copies` times at once; measure API response
 *      time and the time until everything is searchable (queue: until all jobs finish)
 *   3. /search load test  (retrieval only → pure infrastructure cost)
 *   4. /ask load test     (retrieval + LLM, semantic cache off)
 *   5. /ask load test with the semantic cache on (repeated questions)
 * LLM tokens and estimated cost per phase come from /gateway/status.
 * If the Edge AI tab saved results/edge-latest.json, it is added to the report.
 */
import autocannon from 'autocannon';
import { mkdir, readdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';

const ROOT = join(import.meta.dirname, '..');
const SAMPLE_DIR = join(ROOT, 'docs', 'sample');
const RESULTS_DIR = join(ROOT, 'results');
const HOST = process.env.BENCH_HOST ?? 'localhost';
const POLL_MS = 250;
const INGEST_TIMEOUT_MS = 600_000;

const API_KEY = process.env.BENCH_API_KEY ?? '';

const ARCHS = [
  { id: 'monolith', name: 'Monolith', port: 3001, color: '#3b5bdb' },
  { id: 'queue', name: 'Event-driven (BullMQ)', port: 3002, color: '#2b8a3e' },
  { id: 'stream', name: 'Event-driven (Kafka)', port: 3006, color: '#e67700' },
  { id: 'microservice', name: 'Microservices (TCP)', port: 3003, color: '#ae3ec9' },
  { id: 'grpc', name: 'Microservices (gRPC)', port: 3007, color: '#0c8599' },
];

const QUESTIONS = [
  'معماری میکروسرویس چه مزایا و معایبی دارد؟',
  'تفاوت Edge AI و Cloud AI چیست؟',
  'پایگاه داده برداری در RAG چه کاری انجام می‌دهد؟',
  'چرا در معماری رویدادمحور از صف استفاده می‌شود؟',
  'What is HNSW used for?',
];

function parseArgs() {
  const args = Object.fromEntries(
    process.argv.slice(2).map((arg) => {
      const [key, value] = arg.replace(/^--/, '').split('=');
      return [key, value ?? 'true'];
    }),
  );
  return {
    targets: (args.targets ?? ARCHS.map((a) => a.id).join(',')).split(','),
    duration: Number(args.duration ?? 10),
    connections: Number(args.connections ?? 10),
    askConnections: Number(args['ask-connections'] ?? 2),
    askDuration: Number(args['ask-duration'] ?? args.duration ?? 10),
    copies: Number(args.copies ?? 3),
    ask: args['no-ask'] === undefined,
  };
}

const url = (arch, path) => `http://${HOST}:${arch.port}${path}`;

async function json(arch, path, options = {}) {
  const res = await fetch(url(arch, path), {
    ...options,
    headers: { 'content-type': 'application/json', ...(API_KEY ? { 'x-api-key': API_KEY } : {}), ...(options.headers ?? {}) },
  });
  const body = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(`${arch.id} ${path}: HTTP ${res.status} ${body.message ?? ''}`);
  return body;
}

async function isUp(arch) {
  try {
    await json(arch, '/health');
    return true;
  } catch {
    return false;
  }
}

async function loadSamples() {
  const files = (await readdir(SAMPLE_DIR)).filter((f) => f.endsWith('.md') || f.endsWith('.txt')).sort();
  return Promise.all(files.map(async (f) => ({ title: f, text: await readFile(join(SAMPLE_DIR, f), 'utf8') })));
}

async function waitForJobs(arch, jobIds) {
  const deadline = Date.now() + INGEST_TIMEOUT_MS;
  const pending = new Set(jobIds);
  let failed = 0;
  while (pending.size && Date.now() < deadline) {
    await Promise.all(
      [...pending].map(async (id) => {
        const job = await json(arch, `/jobs/${id}`);
        if (job.state === 'completed') pending.delete(id);
        if (job.state === 'failed') {
          failed += 1;
          pending.delete(id);
        }
      }),
    );
    if (pending.size) await sleep(POLL_MS);
  }
  if (pending.size) throw new Error(`${arch.id}: ${pending.size} ingest jobs did not finish in time`);
  return failed;
}

async function ingestPhase(arch, samples, copies) {
  const docs = Array.from({ length: copies }, (_, i) => samples.map((s) => ({ ...s, title: `${s.title} #${i + 1}` }))).flat();
  const start = performance.now();
  const responseTimes = [];
  const responses = await Promise.all(
    docs.map(async (doc) => {
      const t = performance.now();
      const body = await json(arch, '/documents', { method: 'POST', body: JSON.stringify(doc) });
      responseTimes.push(performance.now() - t);
      return body;
    }),
  );
  const acceptedMs = performance.now() - start;
  const jobIds = responses.filter((r) => r.status === 'queued').map((r) => r.jobId);
  const failedJobs = jobIds.length ? await waitForJobs(arch, jobIds) : 0;
  const searchableMs = performance.now() - start;
  const stats = await json(arch, '/stats');
  responseTimes.sort((a, b) => a - b);
  return {
    documents: docs.length,
    chunks: stats.chunks,
    failedJobs,
    apiResponseAvgMs: round(responseTimes.reduce((a, b) => a + b, 0) / responseTimes.length),
    apiResponseMaxMs: round(responseTimes.at(-1)),
    allAcceptedMs: round(acceptedMs),
    allSearchableMs: round(searchableMs),
    docsPerSecond: round(docs.length / (searchableMs / 1000)),
  };
}

function load(arch, path, bodyFor, connections, duration) {
  return autocannon({
    url: url(arch, path),
    connections,
    duration,
    timeout: 300,
    requests: QUESTIONS.map((q) => ({
      method: 'POST',
      headers: { 'content-type': 'application/json', ...(API_KEY ? { 'x-api-key': API_KEY } : {}) },
      body: JSON.stringify(bodyFor(q)),
    })),
  });
}

const round = (n) => Math.round(n * 100) / 100;

function summarize(result) {
  return {
    rps: round(result.requests.average),
    latencyAvgMs: round(result.latency.average),
    latencyP50Ms: result.latency.p50,
    latencyP90Ms: result.latency.p90,
    latencyP99Ms: result.latency.p99,
    total: result.requests.total,
    errors: result.errors + result.timeouts,
    non2xx: result.non2xx,
  };
}

/** Sum of LLM tokens and cost across providers, read from the gateway; deltas give the cost of one phase. */
async function llmTotals(arch) {
  try {
    const { providers } = await json(arch, '/gateway/status');
    return providers.reduce(
      (acc, p) => ({ requests: acc.requests + p.requests, tokens: acc.tokens + p.promptTokens + p.completionTokens, costUsd: acc.costUsd + p.costUsd }),
      { requests: 0, tokens: 0, costUsd: 0 },
    );
  } catch {
    return { requests: 0, tokens: 0, costUsd: 0 };
  }
}

async function askPhase(arch, options, cache) {
  const before = await llmTotals(arch);
  const result = summarize(await load(arch, '/ask', (q) => ({ question: q, cache }), options.askConnections, options.askDuration));
  const after = await llmTotals(arch);
  const llmCalls = after.requests - before.requests;
  return {
    ...result,
    llmCalls,
    tokens: after.tokens - before.tokens,
    costUsd: after.costUsd - before.costUsd,
    costPer1kQuestionsUsd: result.total ? round(((after.costUsd - before.costUsd) / result.total) * 1000) : 0,
  };
}

async function benchArch(arch, samples, options) {
  console.log(`\n▶ ${arch.name} (:${arch.port})`);
  const health = await json(arch, '/health');
  await json(arch, '/documents', { method: 'DELETE' });
  const ingest = await ingestPhase(arch, samples, options.copies);
  console.log(`  ingest: ${ingest.documents} docs → ${ingest.chunks} chunks, searchable after ${ingest.allSearchableMs} ms`);

  const search = summarize(await load(arch, '/search', (q) => ({ query: q }), options.connections, options.duration));
  console.log(`  /search: ${search.rps} req/s, p50 ${search.latencyP50Ms} ms, p99 ${search.latencyP99Ms} ms`);

  let ask = null;
  let askCached = null;
  if (options.ask) {
    await json(arch, '/gateway/cache', { method: 'DELETE' }).catch(() => undefined);
    ask = await askPhase(arch, options, false);
    console.log(`  /ask:    ${ask.rps} req/s, p50 ${ask.latencyP50Ms} ms, p99 ${ask.latencyP99Ms} ms, ${ask.llmCalls} LLM calls`);
    askCached = await askPhase(arch, options, true);
    console.log(`  /ask+cache: ${askCached.rps} req/s, p50 ${askCached.latencyP50Ms} ms, ${askCached.llmCalls} LLM calls`);
  }
  return { arch: arch.id, name: arch.name, color: arch.color, health, ingest, search, ask, askCached };
}

// ───────────────────────── reports ─────────────────────────

function markdownReport(run) {
  const rows = run.results;
  const line = (cells) => `| ${cells.join(' | ')} |`;
  const table = (title, header, cells) =>
    [`### ${title}`, '', line(['Architecture', ...header]), line(['---', ...header.map(() => '---:')]), ...rows.map((r) => line([r.name, ...cells(r)])), ''].join('\n');
  const opt = (r, key, field) => (r[key] ? r[key][field] : '—');
  return [
    `# Benchmark results — ${run.startedAt}`,
    '',
    `Settings: store=${rows[0]?.health.vectorStore}, embedding=${rows[0]?.health.embedding}, llm=${rows[0]?.health.llm}, ` +
      `search ${run.options.connections} connections × ${run.options.duration}s, ask ${run.options.askConnections} connections × ${run.options.askDuration}s, ${run.options.copies} copies of each sample document.`,
    '',
    table('Ingestion', ['Docs', 'Chunks', 'API avg (ms)', 'All accepted (ms)', 'All searchable (ms)', 'Docs/s'], (r) => [
      r.ingest.documents, r.ingest.chunks, r.ingest.apiResponseAvgMs, r.ingest.allAcceptedMs, r.ingest.allSearchableMs, r.ingest.docsPerSecond,
    ]),
    table('/search — retrieval only', ['Req/s', 'p50 (ms)', 'p90 (ms)', 'p99 (ms)', 'Errors'], (r) => [
      r.search.rps, r.search.latencyP50Ms, r.search.latencyP90Ms, r.search.latencyP99Ms, r.search.errors + r.search.non2xx,
    ]),
    table('/ask — retrieval + LLM (cache off)', ['Req/s', 'p50 (ms)', 'p90 (ms)', 'p99 (ms)', 'Errors', 'LLM tokens', 'Cost / 1k questions (USD)'], (r) => [
      opt(r, 'ask', 'rps'), opt(r, 'ask', 'latencyP50Ms'), opt(r, 'ask', 'latencyP90Ms'), opt(r, 'ask', 'latencyP99Ms'),
      r.ask ? r.ask.errors + r.ask.non2xx : '—', opt(r, 'ask', 'tokens'), opt(r, 'ask', 'costPer1kQuestionsUsd'),
    ]),
    table('/ask — with semantic cache', ['Req/s', 'p50 (ms)', 'p99 (ms)', 'LLM calls', 'Answers'], (r) => [
      opt(r, 'askCached', 'rps'), opt(r, 'askCached', 'latencyP50Ms'), opt(r, 'askCached', 'latencyP99Ms'),
      opt(r, 'askCached', 'llmCalls'), opt(r, 'askCached', 'total'),
    ]),
    ...(run.edge
      ? [
          '### Edge AI — in the browser, no server',
          '',
          `Device: ${run.edge.device} · ${run.edge.models.embedding} + ${run.edge.models.llm} · saved ${run.edge.savedAt}`,
          '',
          '| Embed (ms) | Search (ms) | First token (ms) | Total (ms) | Tokens/s | Cost |',
          '| ---: | ---: | ---: | ---: | ---: | ---: |',
          `| ${run.edge.summary.embedMs} | ${run.edge.summary.searchMs} | ${run.edge.summary.ttftMs} | ${run.edge.summary.totalMs} | ${run.edge.summary.tokensPerSecond} | $0 |`,
          '',
        ]
      : []),
  ].join('\n');
}

function barChart(title, unit, rows, value) {
  const width = 560, barH = 28, gap = 12, left = 170, top = 34;
  const values = rows.map(value);
  const max = Math.max(...values, 1);
  const bars = rows.map((r, i) => {
    const y = top + i * (barH + gap);
    const w = ((width - left - 80) * values[i]) / max;
    return `<text x="${left - 10}" y="${y + barH / 2 + 5}" text-anchor="end">${r.name}</text>
      <rect x="${left}" y="${y}" width="${w}" height="${barH}" rx="4" fill="${r.color ?? '#3b5bdb'}"/>
      <text x="${left + w + 8}" y="${y + barH / 2 + 5}">${values[i]} ${unit}</text>`;
  });
  const height = top + rows.length * (barH + gap);
  return `<figure><svg viewBox="0 0 ${width} ${height}" width="${width}" font-family="system-ui" font-size="13">
    <text x="0" y="18" font-weight="600" font-size="14">${title}</text>${bars.join('')}</svg></figure>`;
}

function htmlReport(run) {
  const rows = run.results;
  const charts = [
    barChart('Time until all documents searchable (lower is better)', 'ms', rows, (r) => r.ingest.allSearchableMs),
    barChart('Ingest API response, average (lower is better)', 'ms', rows, (r) => r.ingest.apiResponseAvgMs),
    barChart('/search throughput (higher is better)', 'req/s', rows, (r) => r.search.rps),
    barChart('/search latency p99 (lower is better)', 'ms', rows, (r) => r.search.latencyP99Ms),
    ...(rows.every((r) => r.ask)
      ? [
          barChart('/ask throughput (higher is better)', 'req/s', rows, (r) => r.ask.rps),
          barChart('/ask latency p50 (lower is better)', 'ms', rows, (r) => r.ask.latencyP50Ms),
          barChart('/ask latency p50 with semantic cache (lower is better)', 'ms', rows, (r) => r.askCached.latencyP50Ms),
        ]
      : []),
  ];
  return `<!DOCTYPE html><html><head><meta charset="utf-8"><title>Benchmark ${run.startedAt}</title>
<style>body{font-family:system-ui;margin:32px;max-width:1240px}main{display:grid;grid-template-columns:1fr 1fr;gap:24px}figure{margin:0;border:1px solid #e4e7ec;border-radius:10px;padding:16px}</style>
</head><body><h1>RAG Infra Lab — benchmark</h1><p>${run.startedAt} · ${rows[0]?.health.vectorStore} · ${rows[0]?.health.embedding} · ${rows[0]?.health.llm}</p>
<main>${charts.join('')}</main></body></html>`;
}

// ───────────────────────── main ─────────────────────────

const options = parseArgs();
const samples = await loadSamples();
const selected = ARCHS.filter((a) => options.targets.includes(a.id));
const up = [];
for (const arch of selected) {
  if (await isUp(arch)) up.push(arch);
  else console.warn(`⚠ ${arch.name} is not reachable on :${arch.port} — skipped`);
}
if (!up.length) {
  console.error('No architecture is running. Start them with `docker compose up -d` or `npm run start:all`.');
  process.exit(1);
}

const edge = JSON.parse(await readFile(join(RESULTS_DIR, 'edge-latest.json'), 'utf8').catch(() => 'null'));
const run = { startedAt: new Date().toISOString(), options, edge, results: [] };
for (const arch of up) run.results.push(await benchArch(arch, samples, options));

await mkdir(RESULTS_DIR, { recursive: true });
const stamp = run.startedAt.replace(/[:.]/g, '-');
await writeFile(join(RESULTS_DIR, `bench-${stamp}.json`), JSON.stringify(run, null, 2));
await writeFile(join(RESULTS_DIR, 'latest.json'), JSON.stringify(run, null, 2));
await writeFile(join(RESULTS_DIR, 'latest.md'), markdownReport(run));
await writeFile(join(RESULTS_DIR, 'latest.html'), htmlReport(run));
console.log(`\n✓ results/latest.md, results/latest.html, results/latest.json, results/bench-${stamp}.json`);
