import type {
  BiTemporalAssertion,
  ChapterDigest,
  DerivedIndexPort,
  FoldedSymbolState,
  MacroMap,
  ParsedDocument,
  SearchHit,
  SymbolNode,
  TemporalContradiction,
} from "@typibook/contracts";
import { buildMacroMap, foldSymbolState } from "./bitemporal-fold";
import {
  cosineSimilarity,
  extractSearchTokens,
  LocalHashEmbeddingProvider,
  type EmbeddingProvider,
} from "./embedder";
import { detectTemporalContradictions } from "./fuzzy-time";

interface IndexedSpanRecord {
  docId: string;
  spanId: string;
  tick: number;
  text: string;
  vector: Float32Array;
  tf: Map<string, number>;
  tokenCount: number;
}

export interface InMemoryIndexOptions {
  workspaceId?: string;
  embedder?: EmbeddingProvider;
  embeddingDims?: number;
}

const RRF_K = 60;
const BM25_K1 = 1.5;
const BM25_B = 0.75;

/**
 * Pure-TS in-memory DerivedIndexPort (100% cloud/serverless/browser safe).
 * Enforces strict filter-first temporal boundaries (`tick <= maxTick`) before
 * lexical BM25 and exact cosine vector scoring + RRF fusion.
 */
export class InMemoryIndexAdapter implements DerivedIndexPort {
  private workspaceId: string;
  private readonly embedder: EmbeddingProvider;
  private readonly documents = new Map<string, ParsedDocument>();
  private readonly spansByDoc = new Map<string, IndexedSpanRecord[]>();
  private readonly symbols = new Map<string, SymbolNode>();
  private readonly assertions = new Map<string, BiTemporalAssertion>();
  private readonly chapterDigests = new Map<string, ChapterDigest>();

  constructor(options: InMemoryIndexOptions = {}) {
    this.workspaceId = options.workspaceId ?? "default";
    this.embedder =
      options.embedder ?? new LocalHashEmbeddingProvider(options.embeddingDims ?? 128);
  }

  async upsertDocument(doc: ParsedDocument): Promise<void> {
    this.documents.set(doc.meta.docId, doc);

    const records: IndexedSpanRecord[] = [];
    for (const span of doc.spans) {
      const tokens = extractSearchTokens(span.text);
      const tf = new Map<string, number>();
      for (const tok of tokens) {
        tf.set(tok, (tf.get(tok) ?? 0) + 1);
      }
      const vector = await this.embedder.embed(span.text);
      records.push({
        docId: doc.meta.docId,
        spanId: span.spanId,
        tick: doc.meta.tick,
        text: span.text,
        vector,
        tf,
        tokenCount: tokens.length,
      });
    }

    this.spansByDoc.set(doc.meta.docId, records);
  }

  async deleteDocument(docId: string): Promise<void> {
    this.documents.delete(docId);
    this.spansByDoc.delete(docId);
    this.chapterDigests.delete(docId);
  }

  async upsertChapterDigest(digest: ChapterDigest): Promise<void> {
    this.chapterDigests.set(digest.docId, {
      ...digest,
      keyBeats: [...digest.keyBeats],
    });
  }

  async getChapterDigest(docId: string): Promise<ChapterDigest | null> {
    return this.chapterDigests.get(docId) ?? null;
  }

  async listChapterDigests(maxTick?: number): Promise<ChapterDigest[]> {
    const out: ChapterDigest[] = [];
    for (const d of this.chapterDigests.values()) {
      if (maxTick !== undefined && d.tick > maxTick) continue;
      out.push(d);
    }
    return out.sort((a, b) => a.tick - b.tick || a.docId.localeCompare(b.docId));
  }

  async getDocument(docId: string): Promise<ParsedDocument | null> {
    return this.documents.get(docId) ?? null;
  }

  async listDocuments(): Promise<ParsedDocument[]> {
    return Array.from(this.documents.values()).sort(
      (a, b) => a.meta.tick - b.meta.tick || a.meta.docId.localeCompare(b.meta.docId),
    );
  }

  async upsertSymbol(symbol: SymbolNode): Promise<void> {
    if (this.workspaceId === "default" && symbol.workspaceId) {
      this.workspaceId = symbol.workspaceId;
    }
    this.symbols.set(symbol.id, symbol);
  }

  async listSymbols(): Promise<SymbolNode[]> {
    return Array.from(this.symbols.values()).sort((a, b) => a.id.localeCompare(b.id));
  }

  async getSymbol(symbolId: string): Promise<SymbolNode | null> {
    return this.symbols.get(symbolId) ?? null;
  }

  async upsertAssertions(assertions: BiTemporalAssertion[]): Promise<void> {
    for (const a of assertions) {
      if (this.workspaceId === "default" && a.workspaceId) {
        this.workspaceId = a.workspaceId;
      }
      this.assertions.set(a.id, a);
    }
  }

  async listAssertions(filter?: {
    maxTick?: number;
    subjectId?: string;
    source?: "canon" | "extracted" | "override";
    status?: "active" | "conflict_pending" | "retracted";
  }): Promise<BiTemporalAssertion[]> {
    const out: BiTemporalAssertion[] = [];
    for (const a of this.assertions.values()) {
      if (filter?.maxTick !== undefined && a.tick > filter.maxTick) continue;
      if (filter?.subjectId !== undefined && !a.subjectIds.includes(filter.subjectId)) continue;
      if (filter?.source !== undefined && a.source !== filter.source) continue;
      if (filter?.status !== undefined && a.status !== filter.status) continue;
      out.push(a);
    }
    return out.sort((a, b) => a.tick - b.tick || a.id.localeCompare(b.id));
  }

  async foldSymbolStateAsOf(
    symbolId: string,
    asOfTick: number,
  ): Promise<FoldedSymbolState | null> {
    const sym = this.symbols.get(symbolId);
    if (!sym) return null;
    return foldSymbolState(sym, Array.from(this.assertions.values()), asOfTick);
  }

  async foldAllStatesAsOf(asOfTick: number): Promise<FoldedSymbolState[]> {
    const allAssertions = Array.from(this.assertions.values());
    const syms = await this.listSymbols();
    return syms.map((sym) => foldSymbolState(sym, allAssertions, asOfTick));
  }

  async searchAsOf(
    query: string,
    options: { maxTick: number; limit?: number; docId?: string },
  ): Promise<SearchHit[]> {
    const trimmed = query.trim();
    const limit = options.limit ?? 10;
    if (!trimmed || limit <= 0) return [];

    // FILTER-FIRST INVARIANT: collect ONLY spans with tick <= maxTick before any scoring or stats.
    const survivors: IndexedSpanRecord[] = [];
    for (const [dId, records] of this.spansByDoc.entries()) {
      if (options.docId !== undefined && dId !== options.docId) continue;
      for (const rec of records) {
        if (rec.tick <= options.maxTick) {
          survivors.push(rec);
        }
      }
    }

    if (survivors.length === 0) return [];

    const queryTokens = Array.from(new Set(extractSearchTokens(trimmed)));
    const queryVec = await this.embedder.embed(trimmed);

    // Compute BM25 lexical scores strictly within the filtered survivor corpus
    const survivorCount = survivors.length;
    const avgDocLen =
      survivors.reduce((acc, s) => acc + s.tokenCount, 0) / Math.max(survivorCount, 1);

    const dfMap = new Map<string, number>();
    for (const qTok of queryTokens) {
      let df = 0;
      for (const s of survivors) {
        if (s.tf.has(qTok)) df += 1;
      }
      dfMap.set(qTok, df);
    }

    const bm25Scored: Array<{ spanId: string; score: number }> = [];
    const vecScored: Array<{ spanId: string; score: number }> = [];
    const survivorById = new Map<string, IndexedSpanRecord>();

    for (const s of survivors) {
      survivorById.set(s.spanId, s);

      let bm25 = 0;
      for (const qTok of queryTokens) {
        const tf = s.tf.get(qTok) ?? 0;
        if (tf === 0) continue;
        const df = dfMap.get(qTok) ?? 0;
        const idf = Math.log(1 + (survivorCount - df + 0.5) / (df + 0.5));
        const denom = tf + BM25_K1 * (1 - BM25_B + BM25_B * (s.tokenCount / Math.max(avgDocLen, 1)));
        bm25 += idf * ((tf * (BM25_K1 + 1)) / denom);
      }
      if (bm25 > 0) {
        bm25Scored.push({ spanId: s.spanId, score: bm25 });
      }

      const sim = cosineSimilarity(queryVec, s.vector);
      if (sim > 0) {
        vecScored.push({ spanId: s.spanId, score: sim });
      }
    }

    bm25Scored.sort((a, b) => b.score - a.score || a.spanId.localeCompare(b.spanId));
    vecScored.sort((a, b) => b.score - a.score || a.spanId.localeCompare(b.spanId));

    const bm25RankMap = new Map<string, number>();
    bm25Scored.forEach((item, idx) => bm25RankMap.set(item.spanId, idx + 1));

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
      const rec = survivorById.get(spanId);
      if (!rec) continue;
      const bm25Rank = bm25RankMap.get(spanId);
      const vectorRank = vecRankMap.get(spanId);

      // Skip weak pure-hash noise if there is no lexical overlap and cosine is low
      if (bm25Rank === undefined && (vecSimMap.get(spanId) ?? 0) < 0.22) {
        continue;
      }

      const rrfScore =
        (bm25Rank !== undefined ? 1 / (RRF_K + bm25Rank) : 0) +
        (vectorRank !== undefined ? 1 / (RRF_K + vectorRank) : 0);

      hits.push({
        docId: rec.docId,
        spanId: rec.spanId,
        tick: rec.tick,
        text: rec.text,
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
    return buildMacroMap({
      workspaceId: this.workspaceId,
      asOfTick,
      northStar,
      docs: await this.listDocuments(),
      symbols: await this.listSymbols(),
      assertions: Array.from(this.assertions.values()),
      digests: await this.listChapterDigests(asOfTick),
    });
  }

  async clearAll(): Promise<void> {
    this.documents.clear();
    this.spansByDoc.clear();
    this.symbols.clear();
    this.assertions.clear();
    this.chapterDigests.clear();
  }

  async close(): Promise<void> {
    // No external resources to dispose
  }
}
