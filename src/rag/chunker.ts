import { config } from '../config.js';
import { InvalidInputError } from '../common/errors.js';

export interface ChunkOptions {
  /** Target maximum characters per chunk; a chunk can exceed it by at most `overlap`. */
  readonly size: number;
  /** Characters of the previous chunk repeated at the start of the next one, so context is not cut mid-thought. */
  readonly overlap: number;
}

interface PackState {
  readonly chunks: readonly string[];
  readonly current: string;
}

const SPACE = ' ';
const WINDOWS_NEWLINE = '\r\n';
const NEWLINE = '\n';
const NOT_FOUND = -1;

// Boundary after a sentence end (. ! ? and Persian ؟ ؛) or at a blank line.
// Splits "First sentence. Second one? سلام؟ دنیا" into 4 parts; "no-boundary-here" stays whole.
// https://regex101.com/?flavor=javascript&regex=(%3F%3C%3D%5B.!%3F%D8%9F%D8%9B%5D)%5Cs%2B%7C%5Cn%7B2%2C%7D&flags=gmu&testString=First%20sentence.%20Second%20one%3F%20%D8%B3%D9%84%D8%A7%D9%85%D8%9F%20%D8%AF%D9%86%DB%8C%D8%A7%0Ano-boundary-here
const SEGMENT_BOUNDARY = /(?<=[.!?؟؛])\s+|\n{2,}/u;

const defaultOptions = (): ChunkOptions => ({
  size: config.rag.chunkSize,
  overlap: config.rag.chunkOverlap,
});

/** A segment longer than one chunk is cut into fixed-size pieces. */
function hardSplit(segment: string, size: number): string[] {
  if (segment.length <= size) return [segment];
  const pieces = Math.ceil(segment.length / size);
  return Array.from({ length: pieces }, (_, i) => segment.slice(i * size, (i + 1) * size));
}

/** The last `overlap` characters of a chunk, starting at a word boundary. */
function overlapTail(text: string, overlap: number): string {
  if (!overlap) return '';
  if (text.length <= overlap) return text;
  const tail = text.slice(-overlap);
  const firstSpace = tail.indexOf(SPACE);
  return firstSpace === NOT_FOUND ? tail : tail.slice(firstSpace + 1);
}

/** Greedily packs sentences into chunks of at most `size` characters. */
function pack(segments: readonly string[], options: ChunkOptions): string[] {
  const initial: PackState = { chunks: [], current: '' };
  const final = segments.reduce<PackState>((state, segment) => {
    if (!state.current) return { ...state, current: segment };
    const joined = `${state.current}${SPACE}${segment}`;
    if (joined.length <= options.size) return { ...state, current: joined };
    const tail = overlapTail(state.current, options.overlap);
    return {
      chunks: [...state.chunks, state.current],
      current: tail ? `${tail}${SPACE}${segment}` : segment,
    };
  }, initial);
  return final.current ? [...final.chunks, final.current] : [...final.chunks];
}

/**
 * Splits a document into overlapping chunks along sentence boundaries.
 * Works for both English and Persian punctuation.
 */
export function chunkText(text: string, options: ChunkOptions = defaultOptions()): string[] {
  if (options.size < 1) throw new InvalidInputError('Chunk size must be positive');
  if (options.overlap >= options.size) throw new InvalidInputError('Chunk overlap must be smaller than chunk size');
  const segments = text
    .replaceAll(WINDOWS_NEWLINE, NEWLINE)
    .split(SEGMENT_BOUNDARY)
    .map((segment) => segment.trim())
    .filter(Boolean)
    .flatMap((segment) => hardSplit(segment, options.size));
  return pack(segments, options);
}
