import pg from 'pg';
import { VectorStoreError, errorMessage } from '../../common/errors.js';
import type { SearchHit } from '../contracts.js';
import type { ChunkRecord, VectorStore } from './vector-store.js';

const STORE = 'pgvector';
const COLUMNS_PER_ROW = 6;

// A plain lower-case SQL identifier; table names cannot be bound as parameters, so they are whitelisted.
// Accepts "rag_monolith"; rejects "Rag-Table" and "1abc".
// https://regex101.com/?flavor=javascript&regex=%5E%5Ba-z_%5D%5Ba-z0-9_%5D*%24&flags=gm&testString=rag_monolith%0ARag-Table%0A1abc
const SAFE_IDENTIFIER = /^[a-z_][a-z0-9_]*$/;

interface HitRow {
  readonly id: string;
  readonly document_id: string;
  readonly title: string;
  readonly chunk_index: number;
  readonly content: string;
  readonly score: number;
}

const toVectorLiteral = (vector: readonly number[]): string => `[${vector.join(',')}]`;

function tableName(collection: string): string {
  if (!SAFE_IDENTIFIER.test(collection)) {
    throw new VectorStoreError(STORE, `Invalid collection name "${collection}"`);
  }
  return collection;
}

/** `($1,$2,...,$6),($7,...)` for a multi-row insert. */
const placeholders = (rows: number): string =>
  Array.from({ length: rows }, (_, row) => {
    const params = Array.from({ length: COLUMNS_PER_ROW }, (_, col) => `$${row * COLUMNS_PER_ROW + col + 1}`);
    return `(${params.join(',')})`;
  }).join(',');

/**
 * Vectors stored inside PostgreSQL with the pgvector extension and an HNSW
 * index: the "one database for everything" architecture.
 */
export function pgvectorStore(databaseUrl: string): VectorStore {
  const pool = new pg.Pool({ connectionString: databaseUrl });
  const readyTables = new Map<string, Promise<void>>();

  const run = async <TRow extends pg.QueryResultRow>(sql: string, params: readonly unknown[] = []): Promise<TRow[]> => {
    try {
      const result = await pool.query<TRow>(sql, [...params]);
      return result.rows;
    } catch (err) {
      throw new VectorStoreError(STORE, errorMessage(err), { cause: err });
    }
  };

  const tableExists = async (table: string): Promise<boolean> => {
    const rows = await run<{ readonly exists: string | null }>('SELECT to_regclass($1) AS exists', [table]);
    return Boolean(rows[0]?.exists);
  };

  const createTable = async (table: string, dimensions: number): Promise<void> => {
    await run('CREATE EXTENSION IF NOT EXISTS vector');
    await run(
      `CREATE TABLE IF NOT EXISTS ${table} (
        id uuid PRIMARY KEY,
        document_id uuid NOT NULL,
        title text NOT NULL,
        chunk_index int NOT NULL,
        content text NOT NULL,
        embedding vector(${dimensions}) NOT NULL
      )`,
    );
    await run(`CREATE INDEX IF NOT EXISTS ${table}_embedding_hnsw ON ${table} USING hnsw (embedding vector_cosine_ops)`);
  };

  /**
   * Concurrent CREATE ... IF NOT EXISTS statements can still collide in
   * PostgreSQL, so each table is created by one shared promise per process.
   */
  const ensureTable = async (table: string, dimensions: number): Promise<void> => {
    const pending = readyTables.get(table) ?? createTable(table, dimensions);
    readyTables.set(table, pending);
    try {
      await pending;
    } catch (err) {
      readyTables.delete(table);
      throw err;
    }
  };

  return {
    kind: 'pgvector',
    upsert: async (collection, records: readonly ChunkRecord[]) => {
      const [first] = records;
      if (!first) return;
      const table = tableName(collection);
      await ensureTable(table, first.embedding.length);
      const params = records.flatMap((r) => [
        r.id,
        r.documentId,
        r.title,
        r.chunkIndex,
        r.content,
        toVectorLiteral(r.embedding),
      ]);
      await run(
        `INSERT INTO ${table} (id, document_id, title, chunk_index, content, embedding)
         VALUES ${placeholders(records.length)}
         ON CONFLICT (id) DO UPDATE SET content = EXCLUDED.content, embedding = EXCLUDED.embedding`,
        params,
      );
    },
    search: async (collection, vector, topK) => {
      const table = tableName(collection);
      if (!(await tableExists(table))) return [];
      const rows = await run<HitRow>(
        `SELECT id, document_id, title, chunk_index, content, 1 - (embedding <=> $1::vector) AS score
         FROM ${table} ORDER BY embedding <=> $1::vector LIMIT $2`,
        [toVectorLiteral(vector), topK],
      );
      return rows.map(
        (row): SearchHit => ({
          id: row.id,
          documentId: row.document_id,
          title: row.title,
          chunkIndex: row.chunk_index,
          content: row.content,
          score: Number(row.score),
        }),
      );
    },
    count: async (collection) => {
      const table = tableName(collection);
      if (!(await tableExists(table))) return 0;
      const rows = await run<{ readonly count: string }>(`SELECT count(*) AS count FROM ${table}`);
      return Number(rows[0]?.count ?? 0);
    },
    reset: async (collection) => {
      const table = tableName(collection);
      await run(`DROP TABLE IF EXISTS ${table}`);
      readyTables.delete(table);
    },
    close: async () => {
      await pool.end();
    },
  };
}
