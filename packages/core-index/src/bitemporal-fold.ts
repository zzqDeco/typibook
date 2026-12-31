import type {
  ArcTrajectory,
  BiTemporalAssertion,
  ChapterDigest,
  DormantMotif,
  FoldedSymbolState,
  KnowingLevel,
  MacroChapterNode,
  MacroMap,
  NarrativePhase,
  OpenLoop,
  ParsedDocument,
  SymbolNode,
} from "@typibook/contracts";
import { detectTemporalContradictions } from "./fuzzy-time";

const SOURCE_PRECEDENCE: Record<BiTemporalAssertion["source"], number> = {
  canon: 1,
  extracted: 2,
  override: 3,
};

const VALID_KNOWING_LEVELS = new Set<KnowingLevel>([
  "knows",
  "suspects",
  "unaware",
  "misbelieves",
]);

function coerceKnowingLevel(value: unknown): KnowingLevel | null {
  if (typeof value === "string" && VALID_KNOWING_LEVELS.has(value as KnowingLevel)) {
    return value as KnowingLevel;
  }
  if (value === true) return "knows";
  if (value === false) return "unaware";
  return null;
}

function compareAssertionsChronologically(
  a: BiTemporalAssertion,
  b: BiTemporalAssertion,
): number {
  if (a.tick !== b.tick) return a.tick - b.tick;
  const rankDiff = SOURCE_PRECEDENCE[a.source] - SOURCE_PRECEDENCE[b.source];
  if (rankDiff !== 0) return rankDiff;
  const timeA = a.createdAt ?? "";
  const timeB = b.createdAt ?? "";
  if (timeA !== timeB) return timeA.localeCompare(timeB);
  return a.id.localeCompare(b.id);
}

interface FoldedSlot {
  tick: number;
  source: BiTemporalAssertion["source"];
}

function shouldOverwriteSlot(
  existing: FoldedSlot | undefined,
  incomingTick: number,
  incomingSource: BiTemporalAssertion["source"],
): boolean {
  if (!existing) return true;
  if (incomingSource === "override") {
    // Human overrides always win at same or later tick (and over non-overrides even if equal tick).
    return incomingTick >= existing.tick || existing.source !== "override";
  }
  if (existing.source === "override") {
    // Canon never overwrites a human override; extracted only advances on strictly later chapters.
    return incomingSource === "extracted" && incomingTick > existing.tick;
  }
  if (incomingTick > existing.tick) {
    // Canon never overwrites an extracted chapter fact unless both are canon.
    if (incomingSource === "canon" && existing.source === "extracted") {
      return false;
    }
    return true;
  }
  if (incomingTick === existing.tick) {
    return SOURCE_PRECEDENCE[incomingSource] >= SOURCE_PRECEDENCE[existing.source];
  }
  return false;
}

function formatValueBrief(value: unknown): string {
  if (typeof value === "string") return value;
  if (typeof value === "number" || typeof value === "boolean") return String(value);
  if (value === null || value === undefined) return "";
  try {
    const json = JSON.stringify(value);
    return json.length > 60 ? `${json.slice(0, 57)}...` : json;
  } catch {
    return String(value);
  }
}

function formatEventLine(a: BiTemporalAssertion): string {
  const valStr = formatValueBrief(a.value);
  return valStr ? `第${a.tick}章 ${a.predicate}：${valStr}` : `第${a.tick}章 ${a.predicate}`;
}

function deriveEffectiveName(
  symbol: SymbolNode,
  asOfTick: number,
  explicitOverrideName?: string,
): string {
  if (explicitOverrideName && explicitOverrideName.trim().length > 0) {
    return explicitOverrideName.trim();
  }
  const eligible = symbol.aliases
    .filter((entry) => entry.fromTick <= asOfTick && entry.alias.trim().length > 0)
    .sort((a, b) => a.fromTick - b.fromTick);

  if (eligible.length > 0) {
    return eligible[eligible.length - 1].alias;
  }
  return symbol.canonicalName;
}

function inferHorizonTrend(
  events: BiTemporalAssertion[],
  knowing: Record<string, KnowingLevel>,
): string {
  const knowingValues = Object.values(knowing);
  if (knowingValues.includes("suspects")) {
    return "疑点持续发酵，正逼近核心真相";
  }
  if (knowingValues.includes("misbelieves")) {
    return "存在认知错位，后续易引发强烈戏剧反差";
  }
  if (events.length === 0) {
    return "等待后续章节展开与推进";
  }
  const latest = events[events.length - 1];
  if (latest.predicate === "foreshadow_plant" || latest.predicate === "foreshadow_echo") {
    return "既有伏笔待回收，张力向上蓄积";
  }
  return `延续第${latest.tick}章「${latest.predicate}」后的局势演化`;
}

/**
 * Deterministically folds all active assertions for `symbol` up to `asOfTick`.
 * Source precedence at same or earlier tick: `"canon"` < `"extracted"` < `"override"`.
 */
export function foldSymbolState(
  symbol: SymbolNode,
  assertions: BiTemporalAssertion[],
  asOfTick: number,
): FoldedSymbolState {
  const relevant = assertions
    .filter(
      (a) =>
        a.tick <= asOfTick &&
        a.status === "active" &&
        a.subjectIds.includes(symbol.id),
    )
    .sort(compareAssertionsChronologically);

  const attributes: Record<string, unknown> = { ...symbol.attributes };
  const attrSlots = new Map<string, FoldedSlot>();
  for (const key of Object.keys(attributes)) {
    attrSlots.set(key, { tick: Number.NEGATIVE_INFINITY, source: "canon" });
  }

  const knowing: Record<string, KnowingLevel> = {};
  const knowingSlots = new Map<string, FoldedSlot>();
  let explicitEffectiveName: string | undefined;
  let effectiveNameSlot: FoldedSlot | undefined;

  for (const a of relevant) {
    if (a.predicate.startsWith("knows:")) {
      const secretId = a.predicate.slice("knows:".length).trim();
      const level = coerceKnowingLevel(a.value);
      if (secretId && level && shouldOverwriteSlot(knowingSlots.get(secretId), a.tick, a.source)) {
        knowing[secretId] = level;
        knowingSlots.set(secretId, { tick: a.tick, source: a.source });
      }
      continue;
    }

    if (a.predicate === "knowing" && a.value && typeof a.value === "object") {
      const entries = Array.isArray(a.value) ? a.value : [a.value];
      for (const item of entries) {
        if (item && typeof item === "object") {
          const rec = item as Record<string, unknown>;
          const secretId = typeof rec.secretId === "string" ? rec.secretId.trim() : "";
          const level = coerceKnowingLevel(rec.level);
          if (secretId && level && shouldOverwriteSlot(knowingSlots.get(secretId), a.tick, a.source)) {
            knowing[secretId] = level;
            knowingSlots.set(secretId, { tick: a.tick, source: a.source });
          }
        }
      }
      continue;
    }

    if (a.predicate === "effectiveName" && typeof a.value === "string") {
      if (shouldOverwriteSlot(effectiveNameSlot, a.tick, a.source)) {
        explicitEffectiveName = a.value;
        effectiveNameSlot = { tick: a.tick, source: a.source };
      }
      continue;
    }

    if (shouldOverwriteSlot(attrSlots.get(a.predicate), a.tick, a.source)) {
      attributes[a.predicate] = a.value;
      attrSlots.set(a.predicate, { tick: a.tick, source: a.source });
    }
  }

  const effectiveName = deriveEffectiveName(symbol, asOfTick, explicitEffectiveName);

  const recentEvents = relevant.slice(-12).map((a) => ({
    assertionId: a.id,
    tick: a.tick,
    predicate: a.predicate,
    value: a.value,
    source: a.source,
    ...(a.quote !== undefined ? { quote: a.quote } : {}),
  }));

  let originState: string;
  let turningPoint: string;
  let currentState: string;

  if (relevant.length === 0) {
    originState = symbol.description || `${symbol.canonicalName}（初始设定）`;
    turningPoint = "尚未出现明显转折";
    const attrKeys = Object.keys(attributes);
    currentState =
      attrKeys.length > 0
        ? attrKeys.slice(0, 3).map((k) => `${k}=${formatValueBrief(attributes[k])}`).join("；")
        : symbol.description || "维持初始状态";
  } else if (relevant.length === 1) {
    const first = relevant[0];
    originState = symbol.description
      ? `${symbol.description}（${formatEventLine(first)}）`
      : formatEventLine(first);
    turningPoint = "暂未形成明显转折点";
    currentState = formatEventLine(first);
  } else {
    const first = relevant[0];
    const last = relevant[relevant.length - 1];
    originState = formatEventLine(first);

    // Pick a pivotal middle turning point: prefer an override or predicate change in the interior
    const interior = relevant.slice(1, relevant.length - 1);
    const pivot =
      interior.find((e) => e.source === "override") ??
      interior.find((e) => e.predicate === last.predicate) ??
      (interior.length > 0 ? interior[Math.floor(interior.length / 2)] : first);

    turningPoint = formatEventLine(pivot);
    currentState = formatEventLine(last);
  }

  return {
    symbol,
    asOfTick,
    effectiveName,
    attributes,
    knowing,
    recentEvents,
    trajectory: {
      originState,
      turningPoint,
      currentState,
      horizonTrend: inferHorizonTrend(relevant, knowing),
    },
  };
}

function estimateTensionHeuristic(doc: ParsedDocument): number {
  const publicText = doc.spans
    .filter((s) => !s.isPrivate)
    .map((s) => s.text)
    .join("\n");

  if (!publicText.trim()) return 0.2;

  const length = Math.max(publicText.length, 1);
  const exclamations = (publicText.match(/[!！?？]/g) ?? []).length;
  const dialogueQuotes = (publicText.match(/[“”「」『』"]/g) ?? []).length;
  const intenseKeywords =
    (
      publicText.match(
        /(杀|血|死|逃|剑|刀|枪|惊|骤然|冷笑|危机|真相|秘密|背叛|质问|崩溃|怒|吼|scream|blood|kill|betray|secret)/gi,
      ) ?? []
    ).length;

  const sentences = publicText
    .split(/[。！？!?\n]+/)
    .map((s) => s.trim())
    .filter(Boolean);
  const avgSentenceLen =
    sentences.length > 0 ? length / sentences.length : length;
  const pacingBoost = avgSentenceLen < 22 ? 0.15 : avgSentenceLen < 35 ? 0.08 : 0;

  const punctScore = Math.min(0.3, (exclamations / Math.max(length / 80, 1)) * 0.12);
  const dialogueScore = Math.min(0.2, (dialogueQuotes / Math.max(length / 100, 1)) * 0.06);
  const keywordScore = Math.min(0.3, (intenseKeywords / Math.max(length / 120, 1)) * 0.1);

  const raw = 0.2 + punctScore + dialogueScore + keywordScore + pacingBoost;
  return Math.round(Math.min(0.95, Math.max(0.1, raw)) * 100) / 100;
}

function normalizeTension(score: number): number {
  if (score <= 1) return Math.max(0, score);
  if (score <= 10) return score / 10;
  return Math.min(1, score / 100);
}

function inferNarrativePhase(
  tensionScore: number,
  prevPhase?: NarrativePhase,
): NarrativePhase {
  const norm = normalizeTension(tensionScore);
  if (norm >= 0.75) return "climax";
  if (prevPhase === "climax" && norm < 0.55) return "release";
  if (norm >= 0.45) return "advance";
  return "accumulate";
}

function extractSentenceFromText(source: string, maxLen = 90): string {
  const trimmed = source.trim();
  if (!trimmed) return "";
  const match = trimmed.match(/^[^。！？!?\n]+[。！？!?]?/);
  const sentence = (match ? match[0] : trimmed).trim();
  return sentence.length > maxLen ? `${sentence.slice(0, maxLen - 3)}...` : sentence;
}

/**
 * Deterministically synthesizes a middle-ground rolling chapter digest strictly from
 * non-private spans and same-tick active assertions (0% private block leakage).
 */
export function synthesizeHeuristicChapterDigest(
  doc: ParsedDocument,
  assertions: BiTemporalAssertion[] = [],
): { digest: string; keyBeats: string[] } {
  const publicSpans = doc.spans.filter((s) => !s.isPrivate && s.text.trim().length > 0);
  if (publicSpans.length === 0) {
    const fallback = doc.meta.title || doc.meta.docId;
    return { digest: fallback, keyBeats: [] };
  }

  const opening = extractSentenceFromText(publicSpans[0].text, 90);
  const keyBeats: string[] = [];
  if (opening) keyBeats.push(opening);

  if (publicSpans.length >= 3) {
    const mid = extractSentenceFromText(
      publicSpans[Math.floor(publicSpans.length / 2)].text,
      70,
    );
    if (mid && !keyBeats.includes(mid)) {
      keyBeats.push(mid);
    }
  }

  if (publicSpans.length >= 2) {
    const closing = extractSentenceFromText(
      publicSpans[publicSpans.length - 1].text,
      70,
    );
    if (closing && !keyBeats.includes(closing)) {
      keyBeats.push(closing);
    }
  }

  const tickAssertions = assertions
    .filter((a) => a.tick === doc.meta.tick && a.status === "active")
    .sort(compareAssertionsChronologically)
    .slice(0, 3);

  for (const a of tickAssertions) {
    const val = formatValueBrief(a.value);
    const beat = val ? `${a.predicate}：${val}` : a.predicate;
    if (beat && !keyBeats.includes(beat) && keyBeats.length < 4) {
      keyBeats.push(beat);
    }
  }

  const joined = keyBeats.slice(0, 3).join(" ");
  const digest = joined.length > 220 ? `${joined.slice(0, 217)}...` : joined || opening;
  return { digest, keyBeats: keyBeats.slice(0, 4) };
}

function buildPhaseAdvice(chapters: MacroChapterNode[]): string {
  if (chapters.length === 0) {
    return "当前处于开篇蓄力阶段（accumulate）：请注重世界质感、人物视角与暗线埋设，警惕局部高潮症（Local Climax Syndrome），切忌在开篇过早透支核心冲突。";
  }

  const latest = chapters[chapters.length - 1];
  const recentHighCount = chapters
    .slice(-3)
    .filter((c) => normalizeTension(c.tensionScore) >= 0.7).length;

  if (latest.phase === "accumulate") {
    return "当前处于蓄力铺垫阶段（accumulate）：请克制冲突升级，警惕局部高潮症（Local Climax Syndrome），不要在铺垫章强行制造大爆发或提前揭晓核心底牌；优先以细节、潜台词与暗流积累张力。";
  }
  if (latest.phase === "release") {
    return "当前处于余波回落阶段（release）：警惕局部高潮症（Local Climax Syndrome），避免在高潮刚落时立即拉起新一轮激烈对抗；留出情绪呼吸空间，消化前文后果并悄然埋下下一阶段钩子。";
  }
  if (latest.phase === "advance") {
    if (recentHighCount >= 2) {
      return "当前处于推进阶段（advance），但近几章张力偏高：注意防范局部高潮症（Local Climax Syndrome）导致读者疲劳，稳步推进阻力与线索，将最终爆点留待高潮章释放。";
    }
    return "当前处于推进升级阶段（advance）：稳步提高信息密度与行动阻力，让既有伏笔产生因果牵引，同时克制提前摊牌，把决定性转折留给高潮章。";
  }
  return "当前处于高潮爆发阶段（climax）：集中兑现前期蓄力与伏笔张力，聚焦核心冲突与不可逆抉择，确保所有爆发都紧扣前文因果。";
}

function buildOpenLoops(
  symbols: SymbolNode[],
  assertions: BiTemporalAssertion[],
): OpenLoop[] {
  const loops = new Map<string, OpenLoop>();
  const coveredSymbolIds = new Set<string>();

  const foreshadowAssertions = assertions
    .filter(
      (a) =>
        a.predicate === "foreshadow_plant" ||
        a.predicate === "foreshadow_echo" ||
        a.predicate === "foreshadow_resolve",
    )
    .sort(compareAssertionsChronologically);

  for (const a of foreshadowAssertions) {
    let loopKey: string;
    let title: string;
    let description: string;

    if (a.value && typeof a.value === "object") {
      const rec = a.value as Record<string, unknown>;
      loopKey =
        (typeof rec.id === "string" && rec.id) ||
        (typeof rec.loopId === "string" && rec.loopId) ||
        (typeof rec.title === "string" && rec.title) ||
        (a.subjectIds[0] ?? a.id);
      title =
        (typeof rec.title === "string" && rec.title) ||
        loopKey;
      description =
        (typeof rec.description === "string" && rec.description) ||
        a.quote ||
        title;
    } else {
      const valText = formatValueBrief(a.value);
      loopKey = a.subjectIds.length > 0 ? `sym:${a.subjectIds[0]}` : `loop:${valText || a.id}`;
      title = valText || a.subjectIds[0] || a.id;
      description = a.quote || valText || title;
    }

    for (const sid of a.subjectIds) {
      coveredSymbolIds.add(sid);
    }

    const existing = loops.get(loopKey);
    const nextStatus: OpenLoop["status"] =
      a.predicate === "foreshadow_resolve"
        ? "resolved"
        : a.predicate === "foreshadow_echo"
          ? existing?.status === "resolved"
            ? "resolved"
            : "echoed"
          : existing?.status ?? "open";

    if (!existing) {
      loops.set(loopKey, {
        id: loopKey,
        title,
        plantedAtTick: a.tick,
        lastMentionedTick: a.tick,
        status: nextStatus,
        description,
        relatedSymbolIds: [...a.subjectIds],
      });
    } else {
      existing.plantedAtTick = Math.min(existing.plantedAtTick, a.tick);
      existing.lastMentionedTick = Math.max(existing.lastMentionedTick, a.tick);
      existing.status = nextStatus;
      if (description && description.length > existing.description.length) {
        existing.description = description;
      }
      for (const sid of a.subjectIds) {
        if (!existing.relatedSymbolIds.includes(sid)) {
          existing.relatedSymbolIds.push(sid);
        }
      }
    }
  }

  for (const sym of symbols) {
    if ((sym.kind !== "secret" && sym.kind !== "item") || coveredSymbolIds.has(sym.id)) {
      continue;
    }
    const symAssertions = assertions
      .filter((a) => a.subjectIds.includes(sym.id))
      .sort(compareAssertionsChronologically);

    const isResolved = symAssertions.some(
      (a) =>
        (a.predicate === "resolved" || a.predicate === "revealed") &&
        Boolean(a.value),
    );
    const distinctTicks = new Set(symAssertions.map((a) => a.tick));
    const status: OpenLoop["status"] = isResolved
      ? "resolved"
      : distinctTicks.size >= 2
        ? "echoed"
        : "open";

    const plantedAtTick = symAssertions.length > 0 ? symAssertions[0].tick : 0;
    const lastMentionedTick =
      symAssertions.length > 0 ? symAssertions[symAssertions.length - 1].tick : 0;

    loops.set(`sym:${sym.id}`, {
      id: `loop_${sym.id}`,
      title: sym.canonicalName,
      plantedAtTick,
      lastMentionedTick,
      status,
      description: sym.description || sym.canonicalName,
      relatedSymbolIds: [sym.id],
    });
  }

  return Array.from(loops.values()).sort(
    (a, b) => a.plantedAtTick - b.plantedAtTick || a.id.localeCompare(b.id),
  );
}

function buildDormantMotifs(
  symbols: SymbolNode[],
  foldedById: Map<string, FoldedSymbolState>,
  visibleDocs: ParsedDocument[],
  visibleAssertions: BiTemporalAssertion[],
  asOfTick: number,
): DormantMotif[] {
  const result: DormantMotif[] = [];

  for (const sym of symbols) {
    if (sym.kind !== "motif" && sym.kind !== "item") continue;

    let lastSeenTick: number | null = null;
    let sampleQuote = "";

    // Check assertions up to asOfTick
    for (const a of visibleAssertions) {
      if (!a.subjectIds.includes(sym.id)) continue;
      if (lastSeenTick === null || a.tick >= lastSeenTick) {
        lastSeenTick = a.tick;
        if (a.quote && a.quote.trim().length > 0) {
          sampleQuote = a.quote.trim();
        } else if (!sampleQuote) {
          sampleQuote = formatEventLine(a);
        }
      }
    }

    // Check public spans in docs up to asOfTick
    const terms = new Set<string>([sym.canonicalName]);
    for (const al of sym.aliases) {
      if (al.fromTick <= asOfTick && al.alias.trim().length > 0) {
        terms.add(al.alias.trim());
      }
    }
    const termList = Array.from(terms).filter((t) => t.length > 0);

    for (const doc of visibleDocs) {
      for (const span of doc.spans) {
        if (span.isPrivate) continue;
        const matched = termList.some((term) => span.text.includes(term));
        if (matched) {
          if (lastSeenTick === null || doc.meta.tick >= lastSeenTick) {
            lastSeenTick = doc.meta.tick;
            const snippet = span.text.trim();
            sampleQuote = snippet.length > 90 ? `${snippet.slice(0, 87)}...` : snippet;
          }
        }
      }
    }

    if (lastSeenTick !== null && asOfTick - lastSeenTick >= 1) {
      const folded = foldedById.get(sym.id);
      result.push({
        symbolId: sym.id,
        name: folded?.effectiveName ?? sym.canonicalName,
        lastSeenTick,
        sampleQuote: sampleQuote || sym.description || sym.canonicalName,
      });
    }
  }

  return result.sort(
    (a, b) => a.lastSeenTick - b.lastSeenTick || a.symbolId.localeCompare(b.symbolId),
  );
}

/**
 * Builds a complete high-altitude MacroMap strictly bounded to `<= asOfTick`.
 */
export function buildMacroMap(params: {
  workspaceId: string;
  asOfTick: number;
  northStar: string;
  docs: ParsedDocument[];
  symbols: SymbolNode[];
  assertions: BiTemporalAssertion[];
  digests?: ChapterDigest[];
}): MacroMap {
  const { workspaceId, asOfTick, northStar, docs, symbols, assertions, digests } = params;

  const visibleDocs = docs
    .filter((d) => d.meta.tick <= asOfTick)
    .sort((a, b) => a.meta.tick - b.meta.tick || a.meta.docId.localeCompare(b.meta.docId));

  const visibleAssertions = assertions.filter(
    (a) => a.tick <= asOfTick && a.status === "active",
  );

  const digestByDocId = new Map<string, ChapterDigest>();
  for (const d of digests ?? []) {
    if (d.tick <= asOfTick) {
      digestByDocId.set(d.docId, d);
    }
  }

  const chapters: MacroChapterNode[] = [];
  let prevPhase: NarrativePhase | undefined;

  for (const doc of visibleDocs) {
    const fm = doc.meta.frontmatter;
    const tensionScore =
      typeof fm.tension === "number" && Number.isFinite(fm.tension)
        ? fm.tension
        : estimateTensionHeuristic(doc);
    const phase: NarrativePhase = fm.phase ?? inferNarrativePhase(tensionScore, prevPhase);

    let summary: string;
    let digestSource: "frontmatter" | "checkpoint_agent" | "heuristic";
    let keyBeats: string[] | undefined;

    if (fm.summary && fm.summary.trim().length > 0) {
      summary = fm.summary.trim();
      digestSource = "frontmatter";
      const stored = digestByDocId.get(doc.meta.docId);
      if (stored && stored.keyBeats.length > 0) {
        keyBeats = stored.keyBeats;
      }
    } else if (digestByDocId.has(doc.meta.docId)) {
      const stored = digestByDocId.get(doc.meta.docId)!;
      summary = stored.digest;
      digestSource = stored.source;
      keyBeats = stored.keyBeats;
    } else {
      const synthesized = synthesizeHeuristicChapterDigest(doc, visibleAssertions);
      summary = synthesized.digest;
      digestSource = "heuristic";
      keyBeats = synthesized.keyBeats;
    }

    chapters.push({
      docId: doc.meta.docId,
      title: doc.meta.title,
      tick: doc.meta.tick,
      summary,
      digestSource,
      ...(keyBeats && keyBeats.length > 0 ? { keyBeats } : {}),
      wordCount: doc.meta.wordCount,
      tensionScore,
      phase,
      ...(fm.time_expr ? { timeExpr: fm.time_expr } : {}),
    });
    prevPhase = phase;
  }

  const foldedById = new Map<string, FoldedSymbolState>();
  for (const sym of symbols) {
    foldedById.set(sym.id, foldSymbolState(sym, visibleAssertions, asOfTick));
  }

  const trajectories: ArcTrajectory[] = symbols.map((sym) => {
    const folded = foldedById.get(sym.id)!;
    return {
      symbolId: sym.id,
      name: folded.effectiveName,
      kind: sym.kind,
      originState: folded.trajectory.originState,
      turningPoint: folded.trajectory.turningPoint,
      currentState: folded.trajectory.currentState,
      horizonTrend: folded.trajectory.horizonTrend,
    };
  });

  const openLoops = buildOpenLoops(symbols, visibleAssertions);
  const dormantMotifs = buildDormantMotifs(
    symbols,
    foldedById,
    visibleDocs,
    visibleAssertions,
    asOfTick,
  );
  const temporalContradictions = detectTemporalContradictions(
    visibleDocs.map((d) => ({
      docId: d.meta.docId,
      tick: d.meta.tick,
      timeExpr: d.meta.frontmatter.time_expr,
    })),
  );

  return {
    workspaceId,
    asOfTick,
    northStar,
    chapters,
    currentPhaseAdvice: buildPhaseAdvice(chapters),
    trajectories,
    openLoops,
    dormantMotifs,
    temporalContradictions,
  };
}
