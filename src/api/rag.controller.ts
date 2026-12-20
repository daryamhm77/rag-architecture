import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  HttpStatus,
  Inject,
  Logger,
  Param,
  Post,
  Req,
  Res,
  UploadedFile,
  UseInterceptors,
} from '@nestjs/common';
import { FileInterceptor } from '@nestjs/platform-express';
import type { Request, Response } from 'express';
import { errorMessage } from '../common/errors.js';
import { parseDocument, titleFromFileName } from '../rag/document-parser.js';
import type {
  AskResult,
  AskStreamEvents,
  IngestRequest,
  IngestResponse,
  JobStatus,
  SearchResult,
  StoreStats,
} from '../rag/contracts.js';
import { AskPipeline } from './ask-pipeline.js';
import { RETRIEVAL_PORT, type RetrievalPort } from './retrieval-port.js';
import { parseAskBody, parseIngestBody, parseSearchBody } from './validation.js';

const MAX_UPLOAD_BYTES = 20_971_520; // 20 MiB
const UTF8 = 'utf8';
const LATIN1 = 'latin1';

/** Same HTTP contract for every architecture; only the injected RetrievalPort differs. */
@Controller()
export class RagController {
  private readonly logger = new Logger(RagController.name);

  constructor(
    private readonly pipeline: AskPipeline,
    @Inject(RETRIEVAL_PORT) private readonly retrieval: RetrievalPort,
  ) {}

  /**
   * Index a document. Send either multipart/form-data with a `file`
   * (.txt, .md, .pdf), or JSON `{ "title", "text", "chunking"? }`.
   * Returns 201 when indexed in the request, 202 when queued (queue, stream).
   */
  @Post('documents')
  @UseInterceptors(FileInterceptor('file', { limits: { fileSize: MAX_UPLOAD_BYTES } }))
  async ingest(
    @UploadedFile() file: Express.Multer.File | undefined,
    @Body() body: unknown,
    @Res({ passthrough: true }) res: Response,
  ): Promise<IngestResponse> {
    const request = file ? await this.fromFile(file) : parseIngestBody(body);
    const result = await this.pipeline.ingest(request);
    res.status(result.status === 'queued' ? HttpStatus.ACCEPTED : HttpStatus.CREATED);
    return result;
  }

  @Get('jobs/:id')
  async job(@Param('id') id: string): Promise<JobStatus> {
    return this.retrieval.jobStatus(id);
  }

  /** Retrieval only, no LLM: isolates the infrastructure cost in benchmarks. */
  @Post('search')
  @HttpCode(HttpStatus.OK)
  async search(@Body() body: unknown): Promise<SearchResult> {
    const { query, topK } = parseSearchBody(body);
    return this.pipeline.search(query, topK);
  }

  /** Full RAG answer in one JSON response. Body: `{ "question", "topK"?, "cache"? }`. */
  @Post('ask')
  @HttpCode(HttpStatus.OK)
  async ask(@Body() body: unknown): Promise<AskResult> {
    return this.pipeline.ask(parseAskBody(body));
  }

  /**
   * Streaming RAG answer as Server-Sent Events: `meta` (sources), then
   * `token` events as the LLM writes, then `done` (timings incl. ttft, cost).
   */
  @Post('ask/stream')
  async askStream(@Body() body: unknown, @Req() req: Request, @Res() res: Response): Promise<void> {
    const options = parseAskBody(body);
    const abort = new AbortController();
    res.on('close', () => {
      if (!res.writableEnded) abort.abort();
    });
    res.status(HttpStatus.OK);
    res.setHeader('content-type', 'text/event-stream; charset=utf-8');
    res.setHeader('cache-control', 'no-cache, no-transform');
    res.setHeader('x-accel-buffering', 'no');
    res.flushHeaders();
    const emit = <TEvent extends keyof AskStreamEvents>(event: TEvent, data: AskStreamEvents[TEvent]): void => {
      if (!res.writableEnded) res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
    };
    try {
      await this.pipeline.askStream(options, emit, abort.signal);
    } catch (err) {
      if (!abort.signal.aborted) {
        this.logger.error(`stream ${req.ip}: ${errorMessage(err)}`);
        emit('error', { message: errorMessage(err) });
      }
    } finally {
      res.end();
    }
  }

  @Get('stats')
  async stats(): Promise<StoreStats> {
    return this.retrieval.stats();
  }

  /** Deletes every indexed chunk of this architecture's collection (used before each benchmark). */
  @Delete('documents')
  async reset(): Promise<StoreStats> {
    return this.pipeline.reset();
  }

  private async fromFile(file: Express.Multer.File): Promise<IngestRequest> {
    // Multer decodes multipart file names as latin1; re-decode so Persian names survive.
    const fileName = Buffer.from(file.originalname, LATIN1).toString(UTF8);
    const text = await parseDocument(fileName, file.buffer);
    return parseIngestBody({ title: titleFromFileName(fileName), text });
  }
}
