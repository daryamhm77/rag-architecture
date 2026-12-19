import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  HttpStatus,
  Inject,
  Param,
  Post,
  Res,
  UploadedFile,
  UseInterceptors,
} from '@nestjs/common';
import { FileInterceptor } from '@nestjs/platform-express';
import type { Response } from 'express';
import { parseDocument, titleFromFileName } from '../rag/document-parser.js';
import type { AskResult, IngestRequest, IngestResponse, JobStatus, SearchResult, StoreStats } from '../rag/contracts.js';
import { RAG_GATEWAY, type RagGateway } from './rag-gateway.js';
import { parseAskBody, parseIngestBody, parseSearchBody } from './validation.js';

const MAX_UPLOAD_BYTES = 20_971_520; // 20 MiB
const UTF8 = 'utf8';
const LATIN1 = 'latin1';

/** Same HTTP contract for all three architectures; only the injected RagGateway differs. */
@Controller()
export class RagController {
  constructor(@Inject(RAG_GATEWAY) private readonly gateway: RagGateway) {}

  /**
   * Index a document. Send either multipart/form-data with a `file`
   * (.txt, .md, .pdf), or JSON `{ "title": "...", "text": "..." }`.
   * Returns 201 when indexed in the request, 202 when queued (event-driven).
   */
  @Post('documents')
  @UseInterceptors(FileInterceptor('file', { limits: { fileSize: MAX_UPLOAD_BYTES } }))
  async ingest(
    @UploadedFile() file: Express.Multer.File | undefined,
    @Body() body: unknown,
    @Res({ passthrough: true }) res: Response,
  ): Promise<IngestResponse> {
    const request = file ? await this.fromFile(file) : parseIngestBody(body);
    const result = await this.gateway.ingest(request);
    res.status(result.status === 'queued' ? HttpStatus.ACCEPTED : HttpStatus.CREATED);
    return result;
  }

  @Get('jobs/:id')
  async job(@Param('id') id: string): Promise<JobStatus> {
    return this.gateway.jobStatus(id);
  }

  /** Retrieval only, no LLM: isolates the infrastructure cost in benchmarks. */
  @Post('search')
  @HttpCode(HttpStatus.OK)
  async search(@Body() body: unknown): Promise<SearchResult> {
    return this.gateway.search(parseSearchBody(body));
  }

  @Post('ask')
  @HttpCode(HttpStatus.OK)
  async ask(@Body() body: unknown): Promise<AskResult> {
    const { question, topK } = parseAskBody(body);
    return this.gateway.ask(question, topK);
  }

  @Get('stats')
  async stats(): Promise<StoreStats> {
    return this.gateway.stats();
  }

  /** Deletes every indexed chunk of this architecture's collection (used before each benchmark). */
  @Delete('documents')
  async reset(): Promise<StoreStats> {
    return this.gateway.reset();
  }

  private async fromFile(file: Express.Multer.File): Promise<IngestRequest> {
    // Multer decodes multipart file names as latin1; re-decode so Persian names survive.
    const fileName = Buffer.from(file.originalname, LATIN1).toString(UTF8);
    const text = await parseDocument(fileName, file.buffer);
    return parseIngestBody({ title: titleFromFileName(fileName), text });
  }
}
