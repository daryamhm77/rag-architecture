import type { SearchHit } from '../contracts.js';
import type { ChatMessage } from './llm.provider.js';

const SYSTEM_PROMPT = [
  'You are a helpful university teaching assistant.',
  'Answer ONLY from the numbered context passages. Cite passages like [1], [2].',
  'If the context does not contain the answer, say you do not know.',
  'Reply in the same language as the question (Persian questions get Persian answers).',
].join(' ');

const NO_CONTEXT = '(no relevant passages were found)';

/** Formats retrieved chunks as numbered passages. The fake LLM reads the text after "CONTEXT:". */
export function buildPrompt(question: string, hits: readonly SearchHit[]): readonly ChatMessage[] {
  const context = hits.length
    ? hits.map((hit, i) => `[${i + 1}] (${hit.title}) ${hit.content}`).join('\n\n')
    : NO_CONTEXT;
  return [
    { role: 'system', content: SYSTEM_PROMPT },
    { role: 'user', content: `QUESTION: ${question}\n\nCONTEXT:\n${context}` },
  ];
}
