import { extname } from 'node:path';
import { PDFParse } from 'pdf-parse';
import { UnsupportedFileError } from '../common/errors.js';

type Parser = (data: Buffer) => Promise<string>;

/** Pages are separated by a blank line, so the chunker treats a page break as a paragraph break. */
const PDF_PAGE_JOINER = '\n\n';

const parseUtf8: Parser = async (data) => data.toString('utf8');

const parsePdf: Parser = async (data) => {
  const parser = new PDFParse({ data: new Uint8Array(data) });
  try {
    const result = await parser.getText({ pageJoiner: PDF_PAGE_JOINER });
    return result.text;
  } finally {
    await parser.destroy();
  }
};

const parsersByExtension = Object.freeze({
  '.txt': parseUtf8,
  '.md': parseUtf8,
  '.markdown': parseUtf8,
  '.pdf': parsePdf,
} as const satisfies Record<string, Parser>);

type SupportedExtension = keyof typeof parsersByExtension;

const SUPPORTED_EXTENSIONS = Object.keys(parsersByExtension);

const isSupported = (extension: string): extension is SupportedExtension => extension in parsersByExtension;

/** Turns an uploaded file into plain text, picking the parser by file extension. */
export async function parseDocument(fileName: string, data: Buffer): Promise<string> {
  const extension = extname(fileName).toLowerCase();
  if (!isSupported(extension)) throw new UnsupportedFileError(fileName, SUPPORTED_EXTENSIONS);
  return parsersByExtension[extension](data);
}

/** File name without its extension, used as the document title. */
export const titleFromFileName = (fileName: string): string =>
  fileName.slice(0, fileName.length - extname(fileName).length) || fileName;
