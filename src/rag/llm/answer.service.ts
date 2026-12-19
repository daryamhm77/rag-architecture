import { Inject, Injectable } from '@nestjs/common';
import { MetricsService, type Timed } from '../../common/metrics.service.js';
import type { SearchHit } from '../contracts.js';
import { LLM_PROVIDER, type ChatMessage, type LlmProvider } from './llm.provider.js';

const SYSTEM_PROMPT = [
  'You are a helpful university teaching assistant.',
  'Answer ONLY from the numbered context passages. Cite passages like [1], [2].',
  'If the context does not contain the answer, say you do not know.',
  'Reply in the same language as the question (Persian questions get Persian answers).',
].join(' ');

const NO_CONTEXT = '(no relevant passages were found)';

/** Formats retrieved chunks as numbered passages. The fake LLM reads text after "CONTEXT:". */
export function buildPrompt(question: string, hits: readonly SearchHit[]): readonly ChatMessage[] {
  const context = hits.length
    ? hits.map((hit, i) => `[${i + 1}] (${hit.title}) ${hit.content}`).join('\n\n')
    : NO_CONTEXT;
  return [
    { role: 'system', content: SYSTEM_PROMPT },
    { role: 'user', content: `QUESTION: ${question}\n\nCONTEXT:\n${context}` },
  ];
}

/** The generation half of RAG: turns a question plus retrieved passages into an answer. */
@Injectable()
export class AnswerService {
  constructor(
    @Inject(LLM_PROVIDER) private readonly llm: LlmProvider,
    private readonly metrics: MetricsService,
  ) {}

  get model(): string {
    return this.llm.name;
  }

  async generate(question: string, hits: readonly SearchHit[]): Promise<Timed<string>> {
    return this.metrics.time('generate', async () => this.llm.complete(buildPrompt(question, hits)));
  }
}
