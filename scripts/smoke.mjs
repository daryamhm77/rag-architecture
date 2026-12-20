#!/usr/bin/env node
/**
 * Functional check of every running architecture: health → ingest → (wait for job) → search → ask.
 *   npm run smoke
 */
import { setTimeout as sleep } from 'node:timers/promises';

const HOST = process.env.BENCH_HOST ?? 'localhost';
const API_KEY = process.env.BENCH_API_KEY ?? '';
const ARCHS = [
  { id: 'monolith', port: 3001 },
  { id: 'queue', port: 3002 },
  { id: 'stream', port: 3006 },
  { id: 'microservice', port: 3003 },
  { id: 'grpc', port: 3007 },
];
const DOC = {
  title: 'smoke-test',
  text: 'Kubernetes schedules GPU workloads across a cluster. پایگاه داده برداری بردارهای معنایی را ذخیره می‌کند.',
};
const MAX_POLLS = 120;

async function call(arch, path, body, method = body ? 'POST' : 'GET') {
  const res = await fetch(`http://${HOST}:${arch.port}${path}`, {
    method,
    headers: { 'content-type': 'application/json', ...(API_KEY ? { 'x-api-key': API_KEY } : {}) },
    body: body ? JSON.stringify(body) : undefined,
  });
  const json = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(`${path} → HTTP ${res.status}: ${json.message ?? ''}`);
  return json;
}

async function waitForJob(arch, jobId) {
  for (let i = 0; i < MAX_POLLS; i += 1) {
    const job = await call(arch, `/jobs/${jobId}`);
    if (job.state === 'completed') return job.result;
    if (job.state === 'failed') throw new Error(`job ${jobId} failed: ${job.failedReason}`);
    await sleep(500);
  }
  throw new Error(`job ${jobId} did not finish`);
}

let failures = 0;
for (const arch of ARCHS) {
  try {
    const health = await call(arch, '/health');
    const ingest = await call(arch, '/documents', DOC);
    const indexed = ingest.status === 'queued' ? await waitForJob(arch, ingest.jobId) : ingest;
    const search = await call(arch, '/search', { query: 'GPU workloads', topK: 2 });
    if (!search.hits.length) throw new Error('search returned no hits');
    const ask = await call(arch, '/ask', { question: 'What schedules GPU workloads?', topK: 2 });
    console.log(`✓ ${arch.id.padEnd(12)} ${health.vectorStore}/${health.llm} · ${ingest.status} · ${indexed.chunks} chunks · ask ${ask.timings.total} ms`);
  } catch (err) {
    failures += 1;
    console.log(`✗ ${arch.id.padEnd(12)} ${err.message}`);
  }
}
process.exit(failures ? 1 : 0);
