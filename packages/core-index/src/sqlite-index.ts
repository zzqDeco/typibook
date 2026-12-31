import { Database } from "bun:sqlite";
import type {
  BiTemporalAssertion,
  ChapterDigest,
  DerivedIndexPort,
  DocumentFrontmatter,
  FoldedSymbolState,
  MacroMap,
  ParsedDocument,
  SearchHit,
  Span,
  SymbolNode,
  TemporalContradiction,
  WorkspaceStoragePort,
} from "@typibook/contracts";
import { buildMacroMap, foldSymbolState } from "./bitemporal-fold";
import {
  cosineSimilarity,
  extractSearchTokens,
  LocalHashEmbeddingProvider,
  type EmbeddingProvider,
} from "./embedder";
import { detectTemporalContradictions } from "./fuzzy-time";

export interface SqliteIndexOptions {
  workspaceId?: string;
  embedder?: EmbeddingProvider;
  embeddingDims?: number;
}

const RRF_K = 60;

function encodeFloat32LE(vec: Float32Array): Uint8Array {
  const buf = new ArrayBuffer(vec.length * 4);
  const view = new DataView(buf);
  for (let i = 0; i < vec.length; i++) {
    view.setFloat32(i * 4, vec[i], true);
  }
  return new Uint8Array(buf);
}

function decodeFloat32LE(blob: Uint8Array | ArrayBuffer): Float32Array {
  const bytes = blob instanceof Uint8Array ? blob : new Uint8Array(blob);
  const count = Math.floor(bytes.byteLength / 4);
  const view = new DataView(bytes.buffer, bytes.byteOffset, count * 4);
  const out = new Float32Array(count);
  for (let i = 0; i < count; i++) {
    out[i] = view.getFloat32(i * 4, true);
  }
  return out;
}

function buildSafeFtsQuery(query: string): string | null {
  const tokens = Array.from(new Set(extractSearchTokens(query))).filter((t) => t.length > 0);
  if (tokens.length === 0) return null;
  // Cap token clause count to keep FTS5 MATCH fast on very long queries
  const limited = tokens.slice(0, 64);
  return limited.map((tok) => `"${tok.replace(/"/g, '""')}"`).join(" OR ");
}

interface DocumentRow {
  doc_id: string;
  path: string;
  title: string;
  tick: number;
  word_count: number;
  content_hash: string;
  frontmatter_json: string;
  updated_at: string;
  raw_text: string;
  frontmatter_raw: string;
  body_text: string;
  spans_json: string;
}

interface SurvivorRow {
  span_id: string;
  doc_id: string;
  tick: number;
  text: string;
  vector: Uint8Array;
}

interface FtsRow {
  span_id: string;
  bm25_score: number;
}

interface ChapterDigestRow {
  doc_id: string;
  workspace_id: string;
  tick: number;
  content_hash: string;
  digest: string;
  key_beats_json: string;
  source: "checkpoint_agent" | "heuristic";
  updated_at: string;
}

/**
 * SQLite + FTS5 + Float32 BLOB vector implementation of DerivedIndexPort.
 * Enforces SQL filter-first (`WHERE tick <= ?`) before reading vectors or FTS ranks,
 * ensuring 0% future-tick leakage into candidate pools.
 */
export class SqliteIndexAdapter implements DerivedIndexPort {
  private readonly db: Database;
  private workspaceId: string;
  private readonly embedder: EmbeddingProvider;
  private closed = false;

  constructor(dbPath: string, options: SqliteIndexOptions = {}) {
    this.workspaceId = options.workspaceId ?? "default";
    this.embedder =
      options.embedder ?? new LocalHashEmbeddingProvider(options.embeddingDims ?? 128);
    this.db = new Database(dbPath, { create: true });

    if (dbPath !== ":memory:") {
      this.db.run("PRAGMA journal_mode = WAL;");
      this.db.run("PRAGMA synchronous = NORMAL;");
    }

    this.initSchema();
  }

  private initSchema(): void {
    this.db.run(`
      CREATE TABLE IF NOT EXISTS documents (
        doc_id TEXT PRIMARY KEY,
        path TEXT NOT NULL,
        title TEXT NOT NULL,
        tick INTEGER NOT NULL,
        word_count INTEGER NOT NULL,
        content_hash TEXT NOT NULL,
        frontmatter_json TEXT NOT NULL,
        updated_at TEXT NOT NULL,
        raw_text TEXT NOT NULL,
        frontmatter_raw TEXT NOT NULL,
        body_text TEXT NOT NULL,
        spans_json TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_documents_tick ON documents(tick);

      CREATE TABLE IF NOT EXISTS spans (
        span_id TEXT PRIMARY KEY,
        doc_id TEXT NOT NULL,
        tick INTEGER NOT NULL,
        span_index INTEGER NOT NULL,
        text TEXT NOT NULL,
        tokenized_text TEXT NOT NULL,
        is_private INTEGER NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_spans_tick_doc ON spans(tick, doc_id);

      CREATE VIRTUAL TABLE IF NOT EXISTS spans_fts USING fts5(
        span_id UNINDEXED,
        doc_id UNINDEXED,
        tick UNINDEXED,
        tokenized_text
      );

      CREATE TABLE IF NOT EXISTS span_vectors (
        span_id TEXT PRIMARY KEY,
        doc_id TEXT NOT NULL,
        tick INTEGER NOT NULL,
        dims INTEGER NOT NULL,
        vector BLOB NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_span_vectors_tick ON span_vectors(tick);

      CREATE TABLE IF NOT EXISTS symbols (
        id TEXT PRIMARY KEY,
        workspace_id TEXT NOT NULL,
        kind TEXT NOT NULL,
        canonical_name TEXT NOT NULL,
        payload_json TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS assertions (
        id TEXT PRIMARY KEY,
        workspace_id TEXT NOT NULL,
        tick INTEGER NOT NULL,
        source TEXT NOT NULL,
        status TEXT NOT NULL,
        subject_ids_json TEXT NOT NULL,
        payload_json TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_assertions_tick ON assertions(tick);

      CREATE TABLE IF NOT EXISTS chapter_digests (
        doc_id TEXT PRIMARY KEY,
        workspace_id TEXT NOT NULL,
        tick INTEGER NOT NULL,
        content_hash TEXT NOT NULL,
        digest TEXT NOT NULL,
        key_beats_json TEXT NOT NULL,
        source TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_chapter_digests_tick ON chapter_digests(tick);
    `);
  }

  private rowToDocument(row: DocumentRow): ParsedDocument {
    return {
      meta: {
        docId: row.doc_id,
        path: row.path,
        title: row.title,
        tick: row.tick,
        wordCount: row.word_count,
        contentHash: row.content_hash,
        frontmatter: JSON.parse(row.frontmatter_json) as DocumentFrontmatter,
        updatedAt: row.updated_at,
      },
      rawText: row.raw_text,
      frontmatterRaw: row.frontmatter_raw,
      bodyText: row.body_text,
      spans: JSON.parse(row.spans_json) as Span[],
    };
  }

  async upsertDocument(doc: ParsedDocument): Promise<void> {
    const preparedSpans: Array<{
      span: Span;
      tokenized: string;
      encodedVec: Uint8Array;
      dims: number;
    }> = [];

    for (const span of doc.spans) {
      const tokenized = extractSearchTokens(span.text).join(" ");
      const vec = await this.embedder.embed(span.text);
      preparedSpans.push({
        span,
        tokenized,
        encodedVec: encodeFloat32LE(vec),
        dims: vec.length,
      });
    }

    const tx = this.db.transaction(() => {
      this.db.run("DELETE FROM spans_fts WHERE doc_id = ?", [doc.meta.docId]);
      this.db.run("DELETE FROM span_vectors WHERE doc_id = ?", [doc.meta.docId]);
      this.db.run("DELETE FROM spans WHERE doc_id = ?", [doc.meta.docId]);

      this.db.run(
        `INSERT OR REPLACE INTO documents (
          doc_id, path, title, tick, word_count, content_hash,
          frontmatter_json, updated_at, raw_text, frontmatter_raw, body_text, spans_json
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        [
          doc.meta.docId,
          doc.meta.path,
          doc.meta.title,
          doc.meta.tick,
          doc.meta.wordCount,
          doc.meta.contentHash,
          JSON.stringify(doc.meta.frontmatter),
          doc.meta.updatedAt,
          doc.rawText,
          doc.frontmatterRaw,
          doc.bodyText,
          JSON.stringify(doc.spans),
        ],
      );

      const insertSpan = this.db.prepare(
        `INSERT INTO spans (span_id, doc_id, tick, span_index, text, tokenized_text, is_private)
         VALUES (?, ?, ?, ?, ?, ?, ?)`,
      );
      const insertFts = this.db.prepare(
        `INSERT INTO spans_fts (span_id, doc_id, tick, tokenized_text)
         VALUES (?, ?, ?, ?)`,
      );
      const insertVec = this.db.prepare(
        `INSERT INTO span_vectors (span_id, doc_id, tick, dims, vector)
         VALUES (?, ?, ?, ?, ?)`,
      );

      for (const item of preparedSpans) {
        insertSpan.run(
          item.span.spanId,
          doc.meta.docId,
          doc.meta.tick,
          item.span.index,
          item.span.text,
          item.tokenized,
          item.span.isPrivate ? 1 : 0,
        );
        insertFts.run(item.span.spanId, doc.meta.docId, doc.meta.tick, item.tokenized);
        insertVec.run(
          item.span.spanId,
          doc.meta.docId,
          doc.meta.tick,
          item.dims,
          item.encodedVec,
        );
      }
    });

    tx();
  }

  async deleteDocument(docId: string): Promise<void> {
    const tx = this.db.transaction(() => {
      this.db.run("DELETE FROM spans_fts WHERE doc_id = ?", [docId]);
      this.db.run("DELETE FROM span_vectors WHERE doc_id = ?", [docId]);
      this.db.run("DELETE FROM spans WHERE doc_id = ?", [docId]);
      this.db.run("DELETE FROM chapter_digests WHERE doc_id = ?", [docId]);
      this.db.run("DELETE FROM documents WHERE doc_id = ?", [docId]);
    });
    tx();
  }

  private rowToChapterDigest(row: ChapterDigestRow): ChapterDigest {
    return {
      docId: row.doc_id,
      workspaceId: row.workspace_id,
      tick: row.tick,
      contentHash: row.content_hash,
      digest: row.digest,
      keyBeats: JSON.parse(row.key_beats_json) as string[],
      source: row.source,
      updatedAt: row.updated_at,
    };
  }

  async upsertChapterDigest(digest: ChapterDigest): Promise<void> {
    this.db.run(
      `INSERT OR REPLACE INTO chapter_digests (
        doc_id, workspace_id, tick, content_hash, digest, key_beats_json, source, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
      [
        digest.docId,
        digest.workspaceId,
        digest.tick,
        digest.contentHash,
        digest.digest,
        JSON.stringify(digest.keyBeats),
        digest.source,
        digest.updatedAt,
      ],
    );
  }

  async getChapterDigest(docId: string): Promise<ChapterDigest | null> {
    const row = this.db
      .query<ChapterDigestRow, [string]>("SELECT * FROM chapter_digests WHERE doc_id = ?")
      .get(docId);
    return row ? this.rowToChapterDigest(row) : null;
  }

  async listChapterDigests(maxTick?: number): Promise<ChapterDigest[]> {
    const rows =
      maxTick !== undefined
        ? this.db
            .query<ChapterDigestRow, [number]>(
              "SELECT * FROM chapter_digests WHERE tick <= ? ORDER BY tick ASC, doc_id ASC",
            )
            .all(maxTick)
        : this.db
            .query<ChapterDigestRow, []>(
              "SELECT * FROM chapter_digests ORDER BY tick ASC, doc_id ASC",
            )
            .all();
    return rows.map((r) => this.rowToChapterDigest(r));
  }

  async getDocument(docId: string): Promise<ParsedDocument | null> {
    const row = this.db
      .query<DocumentRow, [string]>("SELECT * FROM documents WHERE doc_id = ?")
      .get(docId);
    return row ? this.rowToDocument(row) : null;
  }

  async listDocuments(): Promise<ParsedDocument[]> {
    const rows = this.db
      .query<DocumentRow, []>("SELECT * FROM documents ORDER BY tick ASC, doc_id ASC")
      .all();
    return rows.map((r) => this.rowToDocument(r));
  }

  async upsertSymbol(symbol: SymbolNode): Promise<void> {
    if (this.workspaceId === "default" && symbol.workspaceId) {
      this.workspaceId = symbol.workspaceId;
    }
    this.db.run(
      `INSERT OR REPLACE INTO symbols (id, workspace_id, kind, canonical_name, payload_json)
       VALUES (?, ?, ?, ?, ?)`,
      [
        symbol.id,
        symbol.workspaceId,
        symbol.kind,
        symbol.canonicalName,
        JSON.stringify(symbol),
      ],
    );
  }

  async listSymbols(): Promise<SymbolNode[]> {
    const rows = this.db
      .query<{ payload_json: string }, []>("SELECT payload_json FROM symbols ORDER BY id ASC")
      .all();
    return rows.map((r) => JSON.parse(r.payload_json) as SymbolNode);
  }

  async getSymbol(symbolId: string): Promise<SymbolNode | null> {
    const row = this.db
      .query<{ payload_json: string }, [string]>("SELECT payload_json FROM symbols WHERE id = ?")
      .get(symbolId);
    return row ? (JSON.parse(row.payload_json) as SymbolNode) : null;
  }

  async upsertAssertions(assertions: BiTemporalAssertion[]): Promise<void> {
    if (assertions.length === 0) return;

    const tx = this.db.transaction(() => {
      const stmt = this.db.prepare(
        `INSERT OR REPLACE INTO assertions (
          id, workspace_id, tick, source, status, subject_ids_json, payload_json
        ) VALUES (?, ?, ?, ?, ?, ?, ?)`,
      );
      for (const a of assertions) {
        if (this.workspaceId === "default" && a.workspaceId) {
          this.workspaceId = a.workspaceId;
        }
        stmt.run(
          a.id,
          a.workspaceId,
          a.tick,
          a.source,
          a.status,
          JSON.stringify(a.subjectIds),
          JSON.stringify(a),
        );
      }
    });

    tx();
  }

  async listAssertions(filter?: {
    maxTick?: number;
    subjectId?: string;
    source?: "canon" | "extracted" | "override";
    status?: "active" | "conflict_pending" | "retracted";
  }): Promise<BiTemporalAssertion[]> {
    const clauses: string[] = [];
    const params: Array<string | number> = [];

    if (filter?.maxTick !== undefined) {
      clauses.push("tick <= ?");
      params.push(filter.maxTick);
    }
    if (filter?.source !== undefined) {
      clauses.push("source = ?");
      params.push(filter.source);
    }
    if (filter?.status !== undefined) {
      clauses.push("status = ?");
      params.push(filter.status);
    }

    const where = clauses.length > 0 ? `WHERE ${clauses.join(" AND ")}` : "";
    const rows = this.db
      .query<{ payload_json: string }, Array<string | number>>(
        `SELECT payload_json FROM assertions ${where} ORDER BY tick ASC, id ASC`,
      )
      .all(...params);

    const parsed = rows.map((r) => JSON.parse(r.payload_json) as BiTemporalAssertion);
    if (filter?.subjectId !== undefined) {
      return parsed.filter((a) => a.subjectIds.includes(filter.subjectId!));
    }
    return parsed;
  }

  async foldSymbolStateAsOf(
    symbolId: string,
    asOfTick: number,
  ): Promise<FoldedSymbolState | null> {
    const sym = await this.getSymbol(symbolId);
    if (!sym) return null;
    const assertions = await this.listAssertions({ maxTick: asOfTick, subjectId: symbolId });
    return foldSymbolState(sym, assertions, asOfTick);
  }

  async foldAllStatesAsOf(asOfTick: number): Promise<FoldedSymbolState[]> {
    const syms = await this.listSymbols();
    const assertions = await this.listAssertions({ maxTick: asOfTick });
    return syms.map((sym) => foldSymbolState(sym, assertions, asOfTick));
  }

  async searchAsOf(
    query: string,
    options: { maxTick: number; limit?: number; docId?: string },
  ): Promise<SearchHit[]> {
    const trimmed = query.trim();
    const limit = options.limit ?? 10;
    if (!trimmed || limit <= 0) return [];

    // CRITICAL INVARIANT: SQL WHERE tick <= ? filters FIRST before reading surviving vectors & FTS matches.
    const survivorRows =
      options.docId !== undefined
        ? this.db
            .query<SurvivorRow, [number, string]>(
              `SELECT s.span_id, s.doc_id, s.tick, s.text, v.vector
               FROM spans s
               JOIN span_vectors v ON v.span_id = s.span_id
               WHERE s.tick <= ? AND s.doc_id = ?`,
            )
            .all(options.maxTick, options.docId)
        : this.db
            .query<SurvivorRow, [number]>(
              `SELECT s.span_id, s.doc_id, s.tick, s.text, v.vector
               FROM spans s
               JOIN span_vectors v ON v.span_id = s.span_id
               WHERE s.tick <= ?`,
            )
            .all(options.maxTick);

    if (survivorRows.length === 0) return [];

    const survivorById = new Map<string, SurvivorRow>();
    for (const row of survivorRows) {
      survivorById.set(row.span_id, row);
    }

    // FTS5 BM25 query ALSO strictly filtered by WHERE s.tick <= ?
    const bm25RankMap = new Map<string, number>();
    const ftsQuery = buildSafeFtsQuery(trimmed);
    if (ftsQuery) {
      const ftsRows =
        options.docId !== undefined
          ? this.db
              .query<FtsRow, [number, string, string]>(
                `SELECT s.span_id, bm25(spans_fts) AS bm25_score
                 FROM spans_fts
                 JOIN spans s ON s.span_id = spans_fts.span_id
                 WHERE s.tick <= ? AND s.doc_id = ? AND spans_fts MATCH ?
                 ORDER BY bm25_score ASC`,
              )
              .all(options.maxTick, options.docId, ftsQuery)
          : this.db
              .query<FtsRow, [number, string]>(
                `SELECT s.span_id, bm25(spans_fts) AS bm25_score
                 FROM spans_fts
                 JOIN spans s ON s.span_id = spans_fts.span_id
                 WHERE s.tick <= ? AND spans_fts MATCH ?
                 ORDER BY bm25_score ASC`,
              )
              .all(options.maxTick, ftsQuery);

      let rank = 1;
      for (const row of ftsRows) {
        if (!survivorById.has(row.span_id)) continue;
        if (!bm25RankMap.has(row.span_id)) {
          bm25RankMap.set(row.span_id, rank++);
        }
      }
    }

    // Exact cosine similarity computed strictly on the pre-filtered survivor set
    const queryVec = await this.embedder.embed(trimmed);
    const vecScored: Array<{ spanId: string; score: number }> = [];
    for (const row of survivorRows) {
      const vec = decodeFloat32LE(row.vector);
      const sim = cosineSimilarity(queryVec, vec);
      if (sim > 0) {
        vecScored.push({ spanId: row.span_id, score: sim });
      }
    }
    vecScored.sort((a, b) => b.score - a.score || a.spanId.localeCompare(b.spanId));

    const vecRankMap = new Map<string, number>();
    const vecSimMap = new Map<string, number>();
    vecScored.forEach((item, idx) => {
      vecRankMap.set(item.spanId, idx + 1);
      vecSimMap.set(item.spanId, item.score);
    });

    const candidateIds = new Set<string>([
      ...bm25RankMap.keys(),
      ...vecRankMap.keys(),
    ]);

    const hits: SearchHit[] = [];
    for (const spanId of candidateIds) {
      const row = survivorById.get(spanId);
      if (!row) continue;

      const bm25Rank = bm25RankMap.get(spanId);
      const vectorRank = vecRankMap.get(spanId);
      if (bm25Rank === undefined && (vecSimMap.get(spanId) ?? 0) < 0.22) {
        continue;
      }

      const rrfScore =
        (bm25Rank !== undefined ? 1 / (RRF_K + bm25Rank) : 0) +
        (vectorRank !== undefined ? 1 / (RRF_K + vectorRank) : 0);

      hits.push({
        docId: row.doc_id,
        spanId: row.span_id,
        tick: row.tick,
        text: row.text,
        score: rrfScore,
        ...(bm25Rank !== undefined ? { bm25Rank } : {}),
        ...(vectorRank !== undefined ? { vectorRank } : {}),
      });
    }

    hits.sort(
      (a, b) =>
        b.score - a.score ||
        (vecSimMap.get(b.spanId) ?? 0) - (vecSimMap.get(a.spanId) ?? 0) ||
        a.tick - b.tick ||
        a.spanId.localeCompare(b.spanId),
    );

    return hits.slice(0, limit);
  }

  async detectTemporalContradictions(maxTick?: number): Promise<TemporalContradiction[]> {
    const docs = await this.listDocuments();
    const filtered = maxTick !== undefined ? docs.filter((d) => d.meta.tick <= maxTick) : docs;
    return detectTemporalContradictions(
      filtered.map((d) => ({
        docId: d.meta.docId,
        tick: d.meta.tick,
        timeExpr: d.meta.frontmatter.time_expr,
      })),
    );
  }

  async computeMacroMap(asOfTick: number, northStar: string): Promise<MacroMap> {
    const docs = await this.listDocuments();
    const syms = await this.listSymbols();
    const assertions = await this.listAssertions({ maxTick: asOfTick });
    const digests = await this.listChapterDigests(asOfTick);

    return buildMacroMap({
      workspaceId: this.workspaceId,
      asOfTick,
      northStar,
      docs,
      symbols: syms,
      assertions,
      digests,
    });
  }

  async clearAll(): Promise<void> {
    const tx = this.db.transaction(() => {
      this.db.run("DELETE FROM spans_fts;");
      this.db.run("DELETE FROM span_vectors;");
      this.db.run("DELETE FROM spans;");
      this.db.run("DELETE FROM chapter_digests;");
      this.db.run("DELETE FROM documents;");
      this.db.run("DELETE FROM symbols;");
      this.db.run("DELETE FROM assertions;");
    });
    tx();
  }

  async close(): Promise<void> {
    if (!this.closed) {
      this.closed = true;
      this.db.close();
    }
  }
}

function deriveDocIdFromPath(relativePath: string): string {
  const base = relativePath.split("/").pop() ?? relativePath;
  const withoutExt = base.replace(/\.[^.]+$/, "");
  return withoutExt || base;
}

function deriveTickFromPath(relativePath: string, fallbackIndex: number): number {
  const base = relativePath.split("/").pop() ?? relativePath;
  const match = base.match(/^(\d+)(?:[-_.\s]|$)/);
  if (match) {
    return Number.parseInt(match[1], 10);
  }
  return fallbackIndex;
}

/**
 * Rebuilds a derived index cleanly from authoritative workspace storage
 * (manuscripts, canon files, and ledger/assertions.jsonl human overrides).
 * Ensures deleting `.typibook/cache/` loses zero human edits.
 */
export async function rebuildIndexFromStorage(
  index: DerivedIndexPort,
  storage: WorkspaceStoragePort,
  parseDoc: (docId: string, path: string, raw: string, tick: number) => ParsedDocument,
  parseCanonEntities?: (
    files: Array<{ path: string; content: string }>,
  ) => { symbols: SymbolNode[]; assertions: BiTemporalAssertion[] },
): Promise<{ documentCount: number; symbolCount: number; assertionCount: number }> {
  await index.clearAll();

  // 1. Load and index all manuscripts
  const manuscriptPaths = (await storage.listManuscriptFiles()).slice().sort();
  let documentCount = 0;
  for (let i = 0; i < manuscriptPaths.length; i++) {
    const path = manuscriptPaths[i];
    const raw = await storage.readManuscript(path);
    if (raw === null) continue;
    const docId = deriveDocIdFromPath(path);
    const tick = deriveTickFromPath(path, i + 1);
    const parsed = parseDoc(docId, path, raw, tick);
    await index.upsertDocument(parsed);
    documentCount += 1;
  }

  // 2. Load canon entities (symbols & baseline assertions)
  let symbolCount = 0;
  if (parseCanonEntities) {
    const canonPaths = (await storage.listCanonFiles()).slice().sort();
    const canonFiles: Array<{ path: string; content: string }> = [];
    for (const path of canonPaths) {
      const content = await storage.readCanonFile(path);
      if (content !== null) {
        canonFiles.push({ path, content });
      }
    }
    const { symbols, assertions: canonAssertions } = parseCanonEntities(canonFiles);
    for (const sym of symbols) {
      await index.upsertSymbol(sym);
      symbolCount += 1;
    }
    if (canonAssertions.length > 0) {
      await index.upsertAssertions(canonAssertions);
    }
  }

  // 3. Reload authoritative human overrides & ledger assertions (always preserved across rebuilds)
  const ledgerAssertions = await storage.readAssertionsLedger();
  if (ledgerAssertions.length > 0) {
    await index.upsertAssertions(ledgerAssertions);
  }

  const totalAssertions = (await index.listAssertions()).length;
  return {
    documentCount,
    symbolCount,
    assertionCount: totalAssertions,
  };
}
