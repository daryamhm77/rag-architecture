#!/usr/bin/env node
/**
 * Quality evaluation: does the system find the right passages, and are its
 * answers correct and grounded? Speed is measured by bench.mjs; this measures quality.
 *
 *   npm run eval                                   # monolith, chunk sizes 300/800/1500
 *   npm run eval -- --target=microservice --chunk-sizes=400,800 --no-judge
 *
 * Per chunk size: reset → ingest docs/sample with that chunking → for every
 * question in docs/eval/dataset.json:
 *   retrieval  Recall@1/3/5 and MRR (is an expected document among the top hits?)
 *   answer     keyword coverage, and faithfulness/relevance (1–5) judged by an LLM
 * Writes results/eval-latest.{json,md}.
 */
import 'dotenv/config';
import { mkdir, readdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';

const ROOT = join(import.meta.dirname, '..');
const SAMPLE_DIR = join(ROOT, 'docs', 'sample');
const DATASET = join(ROOT, 'docs', 'eval', 'dataset.json');
const RESULTS_DIR = join(ROOT, 'results');
const HOST = process.env.BENCH_HOST ?? 'localhost';
const PORTS = { monolith: 3001, queue: 3002, microservice: 3003, stream: 3006, grpc: 3007 };
const RECALL_AT = [1, 3, 5];
const OVERLAP_RATIO = 0.15;
const API_KEY = process.env.BENCH_API_KEY ?? process.env.API_KEYS?.split(',')[0] ?? '';

function parseArgs() {
  const args = Object.fromEntries(
    process.argv.slice(2).map((arg) => {
      const [key, value] = arg.replace(/^--/, '').split('=');
      return [key, value ?? 'true'];
    }),
  );
  return {
    target: args.target ?? 'monolith',
    chunkSizes: (args['chunk-sizes'] ?? '300,800,1500').split(',').map(Number),
    topK: Number(args['top-k'] ?? 5),
    answers: args['no-answers'] === undefined,
    judge: args['no-judge'] === undefined,
    limit: Number(args.limit ?? Infinity),
  };
}

const options = parseArgs();
const base = `http://${HOST}:${PORTS[options.target] ?? options.target}`;

async function api(path, body, method = body ? 'POST' : 'GET') {
  const res = await fetch(base + path, {
    method,
    headers: { 'content-type': 'application/json', ...(API_KEY ? { 'x-api-key': API_KEY } : {}) },
    body: body ? JSON.stringify(body) : undefined,
  });
  const json = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(`${path}: HTTP ${res.status} ${json.message ?? ''}`);
  return json;
}

async function ingestAll(size) {
  const files = (await readdir(SAMPLE_DIR)).filter((f) => f.endsWith('.md')).sort();
  const chunking = { size, overlap: Math.round(size * OVERLAP_RATIO) };
  const responses = await Promise.all(
    files.map(async (f) => api('/documents', { title: f, text: await readFile(join(SAMPLE_DIR, f), 'utf8'), chunking })),
  );
  await Promise.all(
    responses
      .filter((r) => r.status === 'queued')
      .map(async ({ jobId }) => {
        for (;;) {
          const job = await api(`/jobs/${jobId}`);
          if (job.state === 'completed') return;
          if (job.state === 'failed') throw new Error(`ingest job failed: ${job.failedReason}`);
          await sleep(200);
        }
      }),
  );
  return (await api('/stats')).chunks;
}

/** 1-based rank of the first hit whose document is expected, or 0 if none is in the list. */
const firstRelevantRank = (hits, expected) => hits.findIndex((h) => expected.includes(h.title)) + 1;

const keywordCoverage = (answer, keywords) => {
  const text = answer.toLowerCase();
  return keywords.filter((k) => text.includes(k.toLowerCase())).length / keywords.length;
};

// ── LLM-as-judge (uses the same OpenAI-compatible endpoint as the app, e.g. local Ollama) ──
const JUDGE = {
  baseUrl: (process.env.JUDGE_BASE_URL ?? process.env.LLM_BASE_URL ?? 'http://localhost:11434/v1').replace(/\/$/, ''),
  model: process.env.JUDGE_MODEL ?? process.env.LLM_MODEL ?? 'qwen2.5:3b',
  apiKey: process.env.JUDGE_API_KEY ?? process.env.LLM_API_KEY ?? 'ollama',
};

async function judge(question, sources, answer) {
  const context = sources.map((s, i) => `[${i + 1}] ${s.content}`).join('\n');
  const prompt = `You are grading a RAG system. Context passages:\n${context}\n\nQuestion: ${question}\nAnswer: ${answer}\n\n` +
    'Rate 1-5: faithfulness (is every claim in the answer supported by the passages?) and relevance (does it answer the question?). ' +
    'Reply with JSON only: {"faithfulness": n, "relevance": n}';
  const res = await fetch(`${JUDGE.baseUrl}/chat/completions`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', authorization: `Bearer ${JUDGE.apiKey}` },
    body: JSON.stringify({ model: JUDGE.model, temperature: 0, messages: [{ role: 'user', content: prompt }] }),
  });
  if (!res.ok) throw new Error(`judge HTTP ${res.status}`);
  const text = (await res.json()).choices?.[0]?.message?.content ?? '';
  const json = JSON.parse(text.match(/\{[\s\S]*\}/)?.[0] ?? '{}');
  return { faithfulness: Number(json.faithfulness) || null, relevance: Number(json.relevance) || null };
}

const mean = (values) => {
  const nums = values.filter((v) => typeof v === 'number' && !Number.isNaN(v));
  return nums.length ? Math.round((nums.reduce((a, b) => a + b, 0) / nums.length) * 1000) / 1000 : null;
};

async function evaluateChunkSize(size, questions, useJudge) {
  await api('/documents', undefined, 'DELETE');
  const chunks = await ingestAll(size);
  console.log(`\n▶ chunk size ${size}: ${chunks} chunks`);
  const rows = [];
  for (const q of questions) {
    const search = await api('/search', { query: q.question, topK: options.topK });
    const rank = firstRelevantRank(search.hits, q.expected);
    const row = { id: q.id, rank, retrievedTitles: search.hits.map((h) => h.title) };
    if (options.answers) {
      const ask = await api('/ask', { question: q.question, topK: 4, cache: false });
      row.answer = ask.answer;
      row.askMs = ask.timings.total;
      row.keywordCoverage = keywordCoverage(ask.answer, q.keywords);
      if (useJudge) Object.assign(row, await judge(q.question, ask.sources, ask.answer).catch(() => ({})));
    }
    rows.push(row);
    process.stdout.write(rank ? '✓' : '·');
  }
  const summary = {
    chunkSize: size,
    chunks,
    ...Object.fromEntries(RECALL_AT.map((k) => [`recall@${k}`, mean(rows.map((r) => (r.rank && r.rank <= k ? 1 : 0)))])),
    mrr: mean(rows.map((r) => (r.rank ? 1 / r.rank : 0))),
    keywordCoverage: mean(rows.map((r) => r.keywordCoverage)),
    faithfulness: mean(rows.map((r) => r.faithfulness)),
    relevance: mean(rows.map((r) => r.relevance)),
    askMsAvg: mean(rows.map((r) => r.askMs)),
  };
  console.log(`\n  Recall@1 ${summary['recall@1']} · Recall@5 ${summary['recall@5']} · MRR ${summary.mrr}` +
    (options.answers ? ` · keywords ${summary.keywordCoverage} · faithfulness ${summary.faithfulness ?? '—'}` : ''));
  return { summary, rows };
}

function markdown(run) {
  const cols = ['chunkSize', 'chunks', 'recall@1', 'recall@3', 'recall@5', 'mrr', 'keywordCoverage', 'faithfulness', 'relevance', 'askMsAvg'];
  const head = ['Chunk size', 'Chunks', 'Recall@1', 'Recall@3', 'Recall@5', 'MRR', 'Keyword coverage', 'Faithfulness (1–5)', 'Relevance (1–5)', 'Ask avg (ms)'];
  return [
    `# Quality evaluation — ${run.startedAt}`,
    '',
    `Target: ${run.target} · embedding: ${run.health.embedding} · llm: ${run.health.llm} · judge: ${run.judge ?? 'off'} · ${run.questions} questions`,
    '',
    `| ${head.join(' | ')} |`,
    `| ${head.map(() => '---:').join(' | ')} |`,
    ...run.results.map((r) => `| ${cols.map((c) => r.summary[c] ?? '—').join(' | ')} |`),
    '',
  ].join('\n');
}

const dataset = JSON.parse(await readFile(DATASET, 'utf8'));
const questions = dataset.questions.slice(0, options.limit);
const health = await api('/health');
const useJudge = options.answers && options.judge && health.llm !== 'fake';
if (options.judge && !useJudge) console.log('ℹ LLM judge skipped (fake LLM or --no-answers)');

const run = { startedAt: new Date().toISOString(), target: options.target, health, judge: useJudge ? JUDGE.model : null, questions: questions.length, results: [] };
for (const size of options.chunkSizes) run.results.push(await evaluateChunkSize(size, questions, useJudge));

await mkdir(RESULTS_DIR, { recursive: true });
await writeFile(join(RESULTS_DIR, 'eval-latest.json'), JSON.stringify(run, null, 2));
await writeFile(join(RESULTS_DIR, 'eval-latest.md'), markdown(run));
console.log('\n✓ results/eval-latest.md, results/eval-latest.json');
