// Unit tests for the provider-independent parts. Run with: npm test (builds first).
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { chunkText } from '../dist/rag/chunker.js';
import { fakeEmbeddings } from '../dist/rag/embeddings/embedding.provider.js';
import { memoryStore } from '../dist/rag/vector-store/memory.store.js';
import { cosineSimilarity } from '../dist/rag/vector-store/vector-store.js';
import { buildPrompt } from '../dist/rag/llm/prompt.js';
import { CircuitBreaker } from '../dist/rag/llm/circuit-breaker.js';
import { fakeChat } from '../dist/rag/llm/llm.provider.js';
import { parseAskBody, parseIngestBody, parseVectorSearchBody } from '../dist/api/validation.js';

describe('chunkText', () => {
  it('keeps short text in one chunk', () => {
    assert.deepEqual(chunkText('Hello world. Second sentence.', { size: 100, overlap: 10 }), ['Hello world. Second sentence.']);
  });

  it('splits on English and Persian sentence ends and respects the size limit', () => {
    const text = Array.from({ length: 30 }, (_, i) => (i % 2 ? `جمله‌ی شماره ${i} است؟` : `Sentence number ${i}.`)).join(' ');
    const chunks = chunkText(text, { size: 120, overlap: 20 });
    assert.ok(chunks.length > 1);
    chunks.forEach((c) => assert.ok(c.length <= 120 + 20, `chunk too long: ${c.length}`));
  });

  it('repeats the tail of the previous chunk (overlap)', () => {
    const chunks = chunkText('Alpha beta gamma. Delta epsilon zeta. Eta theta iota.', { size: 40, overlap: 15 });
    assert.ok(chunks.length >= 2);
    assert.ok(chunks[1].includes('gamma') || chunks[1].includes('zeta'));
  });

  it('hard-splits a segment longer than one chunk', () => {
    const chunks = chunkText('x'.repeat(250), { size: 100, overlap: 0 });
    assert.deepEqual(chunks.map((c) => c.length), [100, 100, 50]);
  });

  it('rejects overlap >= size', () => {
    assert.throws(() => chunkText('abc', { size: 10, overlap: 10 }));
  });
});

describe('fake embeddings + memory store', () => {
  it('produces normalized vectors of a fixed size', async () => {
    const [v] = await fakeEmbeddings(64).embed(['vector database']);
    assert.equal(v.length, 64);
    assert.ok(Math.abs(Math.hypot(...v) - 1) < 1e-9);
  });

  it('retrieves the most similar chunk first', async () => {
    const embed = fakeEmbeddings();
    const store = memoryStore();
    const texts = ['GPU clusters train large models', 'Redis queues decouple workers', 'پایگاه داده برداری'];
    const vectors = await embed.embed(texts);
    await store.upsert('t', texts.map((content, i) => ({
      id: String(i), documentId: 'd', title: 't', chunkIndex: i, content, embedding: vectors[i],
    })));
    const [query] = await embed.embed(['which queues decouple workers?']);
    const hits = await store.search('t', query, 2);
    assert.equal(hits[0].content, 'Redis queues decouple workers');
    assert.equal(await store.count('t'), 3);
    await store.reset('t');
    assert.equal(await store.count('t'), 0);
  });

  it('cosine similarity of identical vectors is 1', () => {
    assert.equal(cosineSimilarity([1, 2, 3], [1, 2, 3]).toFixed(6), '1.000000');
  });
});

describe('prompt and validation', () => {
  it('numbers the passages so the model can cite them', () => {
    const [, user] = buildPrompt('q?', [{ id: '1', documentId: 'd', title: 'T', chunkIndex: 0, content: 'ctx', score: 1 }]);
    assert.match(user.content, /\[1\] \(T\) ctx/);
  });

  it('validates request bodies', () => {
    assert.throws(() => parseAskBody({ question: '' }));
    assert.throws(() => parseAskBody({ question: 'x', topK: 99 }));
    assert.equal(parseAskBody({ question: ' hi ' }).question, 'hi');
    assert.equal(parseIngestBody({ text: 'abc' }).title, 'untitled');
    assert.equal(parseAskBody({ question: 'q', cache: false }).useCache, false);
    assert.deepEqual(parseIngestBody({ text: 'abc', chunking: { size: 300, overlap: 30 } }).chunking, { size: 300, overlap: 30 });
    assert.throws(() => parseIngestBody({ text: 'abc', chunking: { size: 10 } }));
    assert.throws(() => parseVectorSearchBody({ vector: [] }));
  });
});

describe('circuit breaker', () => {
  it('opens after N failures, half-opens after the cool-down, closes on success', () => {
    let now = 0;
    const breaker = new CircuitBreaker(2, 1000, () => now);
    breaker.recordFailure();
    assert.equal(breaker.state, 'closed');
    breaker.recordFailure();
    assert.equal(breaker.state, 'open');
    assert.equal(breaker.canPass(), false);
    now = 1000;
    assert.equal(breaker.state, 'half-open');
    breaker.recordFailure();
    assert.equal(breaker.state, 'open', 'a failed trial re-opens the circuit');
    now = 2000;
    breaker.recordSuccess();
    assert.equal(breaker.state, 'closed');
  });
});

describe('fake LLM', () => {
  it('streams the same text it completes', async () => {
    const llm = fakeChat(0, 0);
    const messages = buildPrompt('q', [{ id: '1', documentId: 'd', title: 'T', chunkIndex: 0, content: 'hello world', score: 1 }]);
    const { text } = await llm.complete(messages);
    let streamed = '';
    for await (const part of llm.stream(messages)) if (part.kind === 'token') streamed += part.text;
    assert.equal(streamed, text);
  });
});

describe('semantic cache', async () => {
  const { SemanticCache } = await import('../dist/api/semantic-cache.js');
  const { MetricsService } = await import('../dist/common/metrics.service.js');
  const answer = (text) => ({ answer: text, sources: [], timings: {}, model: 'fake', cached: false, usage: { promptTokens: 0, completionTokens: 0 }, costUsd: 0, fallbacks: [] });
  const newCache = () => new SemanticCache(new MetricsService('monolith', 'monolith'));

  it('returns a stored answer for the same question and misses an unrelated one', () => {
    const cache = newCache();
    cache.store([1, 0, 0], 'q', 4, answer('a'));
    assert.equal(cache.lookup([1, 0, 0], 4)?.answer.answer, 'a');
    assert.equal(cache.lookup([0, 1, 0], 4), null);
    assert.equal(cache.lookup([1, 0, 0], 8), null, 'a different topK is a different question');
  });

  it('keeps one entry per question when the same question is stored repeatedly', () => {
    const cache = newCache();
    Array.from({ length: 50 }).forEach((_, i) => cache.store([1, 0, 0], 'q', 4, answer(`a${i}`)));
    assert.equal(cache.stats().entries, 1);
    assert.equal(cache.lookup([1, 0, 0], 4)?.answer.answer, 'a49', 'the newest answer wins');
  });
});
