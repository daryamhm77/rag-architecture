import { Injectable, NotFoundException } from '@nestjs/common';
import type { Timed } from '../../common/metrics.service.js';
import type { IngestRequest, IngestResponse, JobStatus, SearchHit, StoreStats } from '../../rag/contracts.js';
import { RagService } from '../../rag/rag.service.js';
import { localReads, type LocalReads, type RetrievalPort } from '../retrieval-port.js';

/** Monolith: chunking, embedding, storage and search all run inside the API process. */
@Injectable()
export class LocalRetrieval implements RetrievalPort {
  private readonly reads: LocalReads;

  constructor(private readonly rag: RagService) {
    this.reads = localReads(rag);
  }

  async ingest(request: IngestRequest): Promise<IngestResponse> {
    return { status: 'indexed', ...(await this.rag.ingest(request)) };
  }

  async jobStatus(jobId: string): Promise<JobStatus> {
    throw new NotFoundException(`No job ${jobId}: the monolith indexes documents synchronously, there are no jobs`);
  }

  async embed(text: string): Promise<Timed<number[]>> {
    return this.reads.embed(text);
  }

  async searchByVector(vector: readonly number[], topK: number): Promise<Timed<SearchHit[]>> {
    return this.reads.searchByVector(vector, topK);
  }

  async stats(): Promise<StoreStats> {
    return this.reads.stats();
  }

  async reset(): Promise<StoreStats> {
    return this.rag.reset();
  }
}
