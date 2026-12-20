import type { ChunkOptions, SearchHit } from '../../../src/rag/contracts';

export type EdgeDevice = 'webgpu' | 'wasm';

/**
 * Small, laptop-friendly models (first download ≈ 500 MB, then cached by the browser):
 *  - multilingual-e5-small: 118M-parameter multilingual embedding model (Persian included), 8-bit
 *  - Qwen2.5-0.5B-Instruct: 0.5B-parameter chat model, 4-bit
 */
export const EDGE_MODELS = Object.freeze({
  embedding: 'Xenova/multilingual-e5-small',
  llm: 'onnx-community/Qwen2.5-0.5B-Instruct',
  // q4 = 4-bit weights with fp32 math. q4f16 (fp16 math) is faster but produced garbage text on some Apple GPUs.
  llmDtype: { webgpu: 'q4', wasm: 'q4' },
} as const satisfies { embedding: string; llm: string; llmDtype: Record<EdgeDevice, string> });

export type EdgeRequest =
  | { readonly type: 'load'; readonly device: EdgeDevice }
  | { readonly type: 'index'; readonly docs: readonly { readonly title: string; readonly text: string }[]; readonly chunking: ChunkOptions }
  | { readonly type: 'ask'; readonly id: string; readonly question: string; readonly topK: number };

export type EdgeResponse =
  | { readonly type: 'progress'; readonly file: string; readonly progress: number }
  | { readonly type: 'ready'; readonly device: EdgeDevice; readonly ms: number }
  | { readonly type: 'indexed'; readonly chunks: number; readonly ms: number }
  | { readonly type: 'token'; readonly id: string; readonly text: string }
  | {
      readonly type: 'done';
      readonly id: string;
      readonly answer: string;
      readonly sources: readonly SearchHit[];
      readonly tokens: number;
      readonly tokensPerSecond: number;
      readonly timings: Readonly<Record<string, number>>;
    }
  | { readonly type: 'error'; readonly message: string };
