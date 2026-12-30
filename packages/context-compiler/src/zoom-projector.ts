import type {
  DerivedIndexPort,
  FoldedSymbolState,
  MacroMap,
  ProjectedSpanView,
  PseudonymVaultPort,
  SearchHit,
  SymbolNode,
  ViewToken,
} from "@typibook/contracts";
import {
  DEFAULT_MASK_FALLBACK,
  resolvePovKnowing,
  resolvePovState,
  sanitizeMacroMapForView,
} from "./compiler";
import { projectSpanForEgress, projectTextForEgress } from "./egress-gate";

export interface ZoomProjectorOptions {
  index: DerivedIndexPort;
  viewToken: ViewToken;
  northStar: string;
  vault?: PseudonymVaultPort;
}

export class ZoomPullLimitError extends Error {
  readonly code = "ZOOM_PULL_LIMIT_EXCEEDED";
  readonly maxPulls: number;
  readonly toolName: string;

  constructor(maxPulls: number, toolName: string) {
    super(`Zoom pull limit exceeded: maxPulls=${maxPulls} reached on ${toolName}`);
    this.name = "ZoomPullLimitError";
    this.maxPulls = maxPulls;
    this.toolName = toolName;
  }
}

export class ZoomAccessDeniedError extends Error {
  readonly code = "ZOOM_ACCESS_DENIED";

  constructor(message: string) {
    super(message);
    this.name = "ZoomAccessDeniedError";
  }
}

/**
 * Multi-altitude mediated read projector bound to an immutable ViewToken:
 * - 10,000m: `inspectMacroMap(scope?)`
 * - 1,000m:  `traceSymbolArc(symbolIdOrName)`
 * - 10m:     `readProjectedSpans(docId, startIndex, endIndex)`
 *
 * Enforces `viewToken.maxTick`, `viewToken.maxPulls`, `transparencyMode`, and `EgressGate`.
 */
export class ZoomProjector {
  private readonly index: DerivedIndexPort;
  private readonly viewToken: ViewToken;
  private readonly northStar: string;
  private readonly vault?: PseudonymVaultPort;
  private _pullsUsed = 0;

  constructor(options: ZoomProjectorOptions) {
    this.index = options.index;
    this.viewToken = options.viewToken;
    this.northStar = options.northStar;
    this.vault = options.vault;
  }

  get pullsUsed(): number {
    return this._pullsUsed;
  }

  get maxPulls(): number {
    return this.viewToken.maxPulls;
  }

  get pullsRemaining(): number {
    return Math.max(0, this.viewToken.maxPulls - this._pullsUsed);
  }

  private consumePull(toolName: string): void {
    if (!this.viewToken.allowZoomPulls) {
      throw new ZoomAccessDeniedError(
        `Access denied: zoom pulls disabled by ViewToken (${toolName})`,
      );
    }
    if (this._pullsUsed >= this.viewToken.maxPulls) {
      throw new ZoomPullLimitError(this.viewToken.maxPulls, toolName);
    }
    this._pullsUsed += 1;
  }

  /**
   * 10,000m high-altitude view strictly clamped to `viewToken.maxTick`.
   */
  async inspectMacroMap(scope?: string): Promise<MacroMap> {
    this.consumePull("inspectMacroMap");

    const [rawMacroMap, foldedStates] = await Promise.all([
      this.index.computeMacroMap(this.viewToken.maxTick, this.northStar),
      this.index.foldAllStatesAsOf(this.viewToken.maxTick),
    ]);

    const povState = resolvePovState(foldedStates, this.viewToken);
    const { macroMap } = await sanitizeMacroMapForView({
      macroMap: rawMacroMap,
      foldedStates,
      povState,
      transparencyMode: this.viewToken.transparencyMode,
      privacyPolicy: this.viewToken.privacyPolicy,
      vault: this.vault,
    });

    const normalizedScope = scope?.trim();
    if (!normalizedScope || normalizedScope === "all" || normalizedScope === "full") {
      return macroMap;
    }

    const lower = normalizedScope.toLowerCase();
    const filteredChapters = macroMap.chapters.filter(
      (c) =>
        c.docId.toLowerCase().includes(lower) ||
        c.title.toLowerCase().includes(lower) ||
        c.summary.toLowerCase().includes(lower),
    );
    const filteredTrajectories = macroMap.trajectories.filter(
      (t) =>
        t.symbolId.toLowerCase().includes(lower) ||
        t.name.toLowerCase().includes(lower) ||
        t.kind.toLowerCase().includes(lower),
    );
    const filteredLoops = macroMap.openLoops.filter(
      (l) =>
        l.title.toLowerCase().includes(lower) ||
        l.description.toLowerCase().includes(lower),
    );
    const filteredMotifs = macroMap.dormantMotifs.filter(
      (m) =>
        m.name.toLowerCase().includes(lower) ||
        m.sampleQuote.toLowerCase().includes(lower),
    );

    const anyMatched =
      filteredChapters.length > 0 ||
      filteredTrajectories.length > 0 ||
      filteredLoops.length > 0 ||
      filteredMotifs.length > 0;

    if (!anyMatched) {
      return macroMap;
    }

    return {
      ...macroMap,
      chapters: filteredChapters.length > 0 ? filteredChapters : macroMap.chapters,
      trajectories: filteredTrajectories,
      openLoops: filteredLoops,
      dormantMotifs: filteredMotifs,
    };
  }

  /**
   * 1,000m mid-altitude symbol arc trace:
   * resolves symbol by id, canonicalName, or alias with `fromTick <= maxTick`,
   * folds state strictly `<= maxTick`, and returns EgressGate-projected `searchAsOf` mentions.
   */
  async traceSymbolArc(symbolIdOrName: string): Promise<{
    symbol: SymbolNode | null;
    folded: FoldedSymbolState | null;
    mentions: SearchHit[];
  }> {
    this.consumePull("traceSymbolArc");

    const maxTick = this.viewToken.maxTick;
    const rawQuery = symbolIdOrName.trim();
    if (!rawQuery) {
      return { symbol: null, folded: null, mentions: [] };
    }

    // If caller passes a pseudonymized alias, unmask it first so internal lookup works seamlessly
    const unmaskedQuery =
      this.viewToken.privacyPolicy === "pseudonymize" && this.vault
        ? await this.vault.unmaskText(rawQuery)
        : rawQuery;

    const queryCandidates = new Set<string>([rawQuery, unmaskedQuery]);
    const symbols = await this.index.listSymbols();

    const matchedSymbol =
      symbols.find((s) => queryCandidates.has(s.id)) ??
      symbols.find((s) =>
        s.aliases.some(
          (al) => al.fromTick <= maxTick && queryCandidates.has(al.alias),
        ),
      ) ??
      symbols.find((s) => queryCandidates.has(s.canonicalName)) ??
      null;

    if (!matchedSymbol) {
      return { symbol: null, folded: null, mentions: [] };
    }

    const [folded, allFolded] = await Promise.all([
      this.index.foldSymbolStateAsOf(matchedSymbol.id, maxTick),
      this.index.foldAllStatesAsOf(maxTick),
    ]);

    if (!folded) {
      return { symbol: null, folded: null, mentions: [] };
    }

    const povState = resolvePovState(allFolded, this.viewToken);
    const povKnows = resolvePovKnowing(povState, folded);
    const hideTopSecret =
      this.viewToken.transparencyMode === "strict_masking" &&
      matchedSymbol.secretTier === "top_secret" &&
      povKnows !== "knows";

    // Only search visible names (avoid searching hidden canonicalName under strict_masking)
    const searchTerms = hideTopSecret
      ? folded.effectiveName
      : folded.effectiveName === matchedSymbol.canonicalName
        ? matchedSymbol.canonicalName
        : `${folded.effectiveName} ${matchedSymbol.canonicalName}`;

    const rawHits = await this.index.searchAsOf(searchTerms, { maxTick, limit: 10 });

    // Project every search hit via EgressGate (checking source span's isPrivate flag!)
    const docCache = new Map<string, Awaited<ReturnType<DerivedIndexPort["getDocument"]>>>();
    const projectedMentions: SearchHit[] = [];

    for (const hit of rawHits) {
      if (hit.tick > maxTick) continue; // Defensive belt-and-suspenders guard

      let doc = docCache.get(hit.docId);
      if (doc === undefined) {
        doc = await this.index.getDocument(hit.docId);
        docCache.set(hit.docId, doc);
      }

      const sourceSpan = doc?.spans.find((s) => s.spanId === hit.spanId);
      let projectedText: string;

      if (sourceSpan) {
        const res = await projectSpanForEgress(
          sourceSpan,
          this.viewToken.privacyPolicy,
          this.vault,
        );
        projectedText = res.view.text;
      } else {
        const res = await projectTextForEgress(
          hit.text,
          this.viewToken.privacyPolicy,
          this.vault,
          "检索片段",
        );
        projectedText = res.text;
      }

      projectedMentions.push({
        ...hit,
        text: projectedText,
      });
    }

    // Build projected symbol & folded state respecting strict_masking + EgressGate
    const proj = async (text: string, label: string): Promise<string> => {
      const res = await projectTextForEgress(
        text,
        this.viewToken.privacyPolicy,
        this.vault,
        label,
      );
      return res.text;
    };

    const maskPresentation = matchedSymbol.maskPresentation ?? DEFAULT_MASK_FALLBACK;
    const visibleAliases = matchedSymbol.aliases.filter((a) => a.fromTick <= maxTick);

    const projectedSymbol: SymbolNode = hideTopSecret
      ? {
          ...matchedSymbol,
          canonicalName: await proj(folded.effectiveName, "角色称谓"),
          aliases: await Promise.all(
            visibleAliases.map(async (al) => ({
              ...al,
              alias: await proj(al.alias, "别名"),
            })),
          ),
          description: await proj(maskPresentation, "外在表现"),
          attributes: {},
        }
      : {
          ...matchedSymbol,
          canonicalName: await proj(matchedSymbol.canonicalName, "符号名称"),
          aliases: await Promise.all(
            visibleAliases.map(async (al) => ({
              ...al,
              alias: await proj(al.alias, "别名"),
            })),
          ),
          description: await proj(matchedSymbol.description, "符号描述"),
        };

    const projectedAttrs: Record<string, unknown> = {};
    if (!hideTopSecret) {
      for (const [k, v] of Object.entries(folded.attributes)) {
        projectedAttrs[k] = typeof v === "string" ? await proj(v, "属性值") : v;
      }
    }

    const projectedFolded: FoldedSymbolState = hideTopSecret
      ? {
          symbol: projectedSymbol,
          asOfTick: maxTick,
          effectiveName: await proj(folded.effectiveName, "角色称谓"),
          attributes: {},
          knowing: {},
          recentEvents: [],
          trajectory: {
            originState: await proj(maskPresentation, "外在表现"),
            turningPoint: "受视角遮蔽（仅呈外在变化）",
            currentState: await proj(maskPresentation, "外在表现"),
            horizonTrend: "暗线潜伏，待剧情揭晓",
          },
        }
      : {
          symbol: projectedSymbol,
          asOfTick: maxTick,
          effectiveName: await proj(folded.effectiveName, "角色称谓"),
          attributes: projectedAttrs,
          knowing: folded.knowing,
          recentEvents: await Promise.all(
            folded.recentEvents.map(async (ev) => ({
              ...ev,
              value:
                typeof ev.value === "string"
                  ? await proj(ev.value, "事件值")
                  : ev.value,
              ...(ev.quote !== undefined
                ? { quote: await proj(ev.quote, "事件引文") }
                : {}),
            })),
          ),
          trajectory: {
            originState: await proj(folded.trajectory.originState, "初始状态"),
            turningPoint: await proj(folded.trajectory.turningPoint, "转折点"),
            currentState: await proj(folded.trajectory.currentState, "当前状态"),
            horizonTrend: await proj(folded.trajectory.horizonTrend, "走势"),
          },
        };

    return {
      symbol: projectedSymbol,
      folded: projectedFolded,
      mentions: projectedMentions,
    };
  }

  /**
   * 10m ground-level span reader.
   * Rejects any document with `tick > viewToken.maxTick` and projects every span via EgressGate.
   */
  async readProjectedSpans(
    docId: string,
    startIndex: number,
    endIndex: number,
  ): Promise<{ docId: string; spans: ProjectedSpanView[] }> {
    this.consumePull("readProjectedSpans");

    const doc = await this.index.getDocument(docId);
    if (!doc) {
      throw new ZoomAccessDeniedError(`Document not found: ${docId}`);
    }

    if (doc.meta.tick > this.viewToken.maxTick) {
      throw new ZoomAccessDeniedError(
        "Access denied: document exceeds ViewToken maxTick",
      );
    }

    const start = Math.max(0, startIndex);
    const end = Math.max(start, endIndex);
    const selected = doc.spans.filter((s) => s.index >= start && s.index <= end);

    const projectedSpans: ProjectedSpanView[] = [];
    for (const span of selected) {
      const res = await projectSpanForEgress(
        span,
        this.viewToken.privacyPolicy,
        this.vault,
      );
      projectedSpans.push(res.view);
    }

    return {
      docId: doc.meta.docId,
      spans: projectedSpans,
    };
  }
}
