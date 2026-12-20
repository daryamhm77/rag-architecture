/// <reference lib="webworker" />
/**
 * Edge AI architecture: the whole RAG pipeline inside the browser, in a Web
 * Worker so the page stays responsive. No server is involved: the models are
 * downloaded once from Hugging Face, cached by the browser, and run on the
 * user's GPU (WebGPU) or CPU (WebAssembly).
 *
 * The chunker, prompt and cosine similarity are imported from the server code,
 * so Edge and server architectures run the same RAG logic.
 */
import {
  pipeline,
  TextStreamer,
  type FeatureExtractionPipeline,
  type ProgressInfo,
  type TextGenerationPipeline,
} from '@huggingface/transformers';
import { chunkText } from '../../../src/rag/chunker';
import { buildPrompt } from '../../../src/rag/llm/prompt';
import { cosineSimilarity } from '../../../src/rag/vector-store/vector-store';
import type { SearchHit } from '../../../src/rag/contracts';
import { EDGE_MODELS, type EdgeDevice, type EdgeRequest, type EdgeResponse } from './protocol';

interface IndexedChunk {
  readonly hit: Omit<SearchHit, 'score'>;
  readonly vector: readonly number[];
}

const EMBED_BATCH = 16;
const MAX_NEW_TOKENS = 256;
const MS_PER_SECOND = 1000;
const ROUND = 10;
/** multilingual-e5 was trained with these prefixes; without them retrieval quality drops. */
const QUERY_PREFIX = 'query: ';
const PASSAGE_PREFIX = 'passage: ';

const ctx = self as unknown as DedicatedWorkerGlobalScope; // the worker's own global scope
const send = (message: EdgeResponse): void => ctx.postMessage(message);
const round = (ms: number): number => Math.round(ms * ROUND) / ROUND;

const models: { embedder?: FeatureExtractionPipeline; generator?: TextGenerationPipeline; device?: EdgeDevice } = {};
let index: readonly IndexedChunk[] = [];

const onProgress = (info: ProgressInfo): void => {
  if (info.status === 'progress') send({ type: 'progress', file: info.file, progress: info.progress });
};

async function load(device: EdgeDevice): Promise<void> {
  const started = performance.now();
  models.embedder = await pipeline('feature-extraction', EDGE_MODELS.embedding, {
    device,
    dtype: 'q8',
    progress_callback: onProgress,
  });
  models.generator = await pipeline('text-generation', EDGE_MODELS.llm, {
    device,
    dtype: EDGE_MODELS.llmDtype[device],
    progress_callback: onProgress,
  });
  models.device = device;
  send({ type: 'ready', device, ms: round(performance.now() - started) });
}

async function embed(texts: readonly string[], prefix: string): Promise<number[][]> {
  if (!models.embedder) throw new Error('Models are not loaded yet');
  const embedder = models.embedder;
  const batches = Array.from({ length: Math.ceil(texts.length / EMBED_BATCH) }, (_, i) =>
    texts.slice(i * EMBED_BATCH, (i + 1) * EMBED_BATCH).map((t) => `${prefix}${t}`),
  );
  return batches.reduce<Promise<number[][]>>(async (acc, batch) => {
    const tensor = await embedder(batch, { pooling: 'mean', normalize: true });
    return [...(await acc), ...(tensor.tolist() as number[][])]; // a [batch, dims] tensor
  }, Promise.resolve([]));
}

async function indexDocs(request: Extract<EdgeRequest, { type: 'index' }>): Promise<void> {
  const started = performance.now();
  const chunks = request.docs.flatMap((doc, docIndex) =>
    chunkText(doc.text, request.chunking).map((content, chunkIndex) => ({
      id: `${docIndex}-${chunkIndex}`,
      documentId: String(docIndex),
      title: doc.title,
      chunkIndex,
      content,
    })),
  );
  const vectors = await embed(chunks.map((c) => c.content), PASSAGE_PREFIX);
  index = chunks.map((hit, i) => ({ hit, vector: vectors[i] ?? [] }));
  send({ type: 'indexed', chunks: index.length, ms: round(performance.now() - started) });
}

async function ask(request: Extract<EdgeRequest, { type: 'ask' }>): Promise<void> {
  if (!models.generator) throw new Error('Models are not loaded yet');
  const generator = models.generator;
  const started = performance.now();
  const [queryVector] = await embed([request.question], QUERY_PREFIX);
  const embedded = performance.now();
  const sources: SearchHit[] = index
    .map(({ hit, vector }) => ({ ...hit, score: cosineSimilarity(queryVector ?? [], vector) }))
    .sort((a, b) => b.score - a.score)
    .slice(0, request.topK);
  const searched = performance.now();

  const stream = { firstTokenAt: 0, tokens: 0, text: '' };
  const streamer = new TextStreamer(generator.tokenizer, {
    skip_prompt: true,
    skip_special_tokens: true,
    callback_function: (text: string) => {
      if (!stream.firstTokenAt) stream.firstTokenAt = performance.now();
      stream.text += text;
      send({ type: 'token', id: request.id, text });
    },
    token_callback_function: () => {
      stream.tokens += 1;
    },
  });
  await generator([...buildPrompt(request.question, sources)], { max_new_tokens: MAX_NEW_TOKENS, do_sample: false, streamer });
  const finished = performance.now();
  const generationSeconds = (finished - (stream.firstTokenAt || searched)) / MS_PER_SECOND;

  send({
    type: 'done',
    id: request.id,
    answer: stream.text.trim(),
    sources,
    tokens: stream.tokens,
    tokensPerSecond: round(generationSeconds ? stream.tokens / generationSeconds : 0),
    timings: {
      embed: round(embedded - started),
      search: round(searched - embedded),
      ttft: round((stream.firstTokenAt || finished) - started),
      generate: round(finished - searched),
      total: round(finished - started),
    },
  });
}

const handlers: { readonly [TType in EdgeRequest['type']]: (request: Extract<EdgeRequest, { type: TType }>) => Promise<void> } = {
  load: (request) => load(request.device),
  index: indexDocs,
  ask,
};

/**
 * Requests run one at a time in arrival order: the page sends `load` and
 * `index` back to back, and `index` must wait until the models exist.
 */
let queue: Promise<void> = Promise.resolve();

async function handle(request: EdgeRequest): Promise<void> {
  try {
    // TypeScript cannot correlate the looked-up handler with the request's own variant; the mapped type above guarantees it.
    await (handlers[request.type] as (r: EdgeRequest) => Promise<void>)(request);
  } catch (err) {
    send({ type: 'error', message: err instanceof Error ? err.message : String(err) });
  }
}

ctx.onmessage = (event: MessageEvent<EdgeRequest>): void => {
  const previous = queue;
  queue = (async () => {
    await previous;
    await handle(event.data);
  })();
};
