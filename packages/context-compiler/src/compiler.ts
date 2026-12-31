import type {
  CompiledWorkspace,
  DerivedIndexPort,
  EpistemicBoundary,
  FoldedSymbolState,
  GenrePackManifest,
  KnowingLevel,
  MacroMap,
  ParsedDocument,
  PrivacyPolicy,
  ProjectedSpanView,
  PseudonymVaultPort,
  StyleSpec,
  TransparencyMode,
  ViewToken,
} from "@typibook/contracts";
import { projectSpanForEgress, projectTextForEgress } from "./egress-gate";

export const PREFIX_CACHE_ORDER = [
  "1_genre_and_style",
  "2_macro_topography",
  "3_epistemic_boundary",
  "4_working_window",
] as const;

export const DEFAULT_MASK_FALLBACK = "某项未揭晓设定（仅呈现外在表现）";
const PREVIOUS_TAIL_MAX_CHARS = 800;

const CJK_RE = /[\u4e00-\u9fff\u3400-\u4dbf\u3000-\u303f\uff00-\uffef]/g;

/**
 * Deterministic token estimator using CJK (~1.5 chars/token) + non-CJK (~4 chars/token) heuristic.
 */
export function estimateTokens(text: string): number {
  if (!text) return 0;
  const cjkMatches = text.match(CJK_RE);
  const cjkCount = cjkMatches ? cjkMatches.length : 0;
  const otherCount = Math.max(0, text.length - cjkCount);
  return Math.ceil(cjkCount / 1.5 + otherCount / 4);
}

function estimateJsonTokens(value: unknown): number {
  return estimateTokens(JSON.stringify(value));
}

export function resolvePovState(
  foldedStates: FoldedSymbolState[],
  viewToken: ViewToken,
  frontmatterPov?: string,
): FoldedSymbolState | undefined {
  if (viewToken.povSymbolId) {
    const byId = foldedStates.find((s) => s.symbol.id === viewToken.povSymbolId);
    if (byId) return byId;
  }

  const povRef = frontmatterPov?.trim();
  if (!povRef) return undefined;

  return foldedStates.find(
    (s) =>
      s.symbol.id === povRef ||
      s.symbol.canonicalName === povRef ||
      s.effectiveName === povRef ||
      s.symbol.aliases.some((a) => a.fromTick <= viewToken.maxTick && a.alias === povRef),
  );
}

export function resolvePovKnowing(
  povState: FoldedSymbolState | undefined,
  target: FoldedSymbolState,
): KnowingLevel {
  if (!povState) return "unaware";
  const explicit =
    povState.knowing[target.symbol.id] ?? povState.knowing[target.symbol.canonicalName];
  if (explicit) return explicit;
  if (povState.symbol.id === target.symbol.id) return "knows";
  return "unaware";
}

function extractSecretTruthText(state: FoldedSymbolState): string {
  const parts: string[] = [];
  if (state.symbol.description.trim()) {
    parts.push(state.symbol.description.trim());
  }
  for (const key of ["truth", "realIdentity", "secret", "trueNature"]) {
    const val = state.attributes[key];
    if (typeof val === "string" && val.trim() && !parts.includes(val.trim())) {
      parts.push(val.trim());
    }
  }
  if (parts.length === 0) {
    return `${state.symbol.canonicalName}（隐秘设定）`;
  }
  return parts.join("；");
}

function getStrictMaskedLabel(state: FoldedSymbolState): string {
  if (state.effectiveName !== state.symbol.canonicalName) {
    return state.effectiveName;
  }
  if (state.symbol.kind === "secret") {
    return `未揭晓事项(${state.symbol.id})`;
  }
  return state.effectiveName;
}

/**
 * Applies `strict_masking` protection to a MacroMap so `top_secret` truths never leak
 * through trajectories or openLoops when POV does not know them, and optionally projects
 * text fields through EgressGate.
 */
export async function sanitizeMacroMapForView(params: {
  macroMap: MacroMap;
  foldedStates: FoldedSymbolState[];
  povState?: FoldedSymbolState;
  transparencyMode: TransparencyMode;
  privacyPolicy: PrivacyPolicy;
  vault?: PseudonymVaultPort;
}): Promise<{ macroMap: MacroMap; redactions: number; pseudonyms: number }> {
  const { macroMap, foldedStates, povState, transparencyMode, privacyPolicy, vault } = params;
  const stateById = new Map(foldedStates.map((s) => [s.symbol.id, s]));

  const maskedSecretIds = new Map<string, { label: string; presentation: string }>();
  if (transparencyMode === "strict_masking") {
    for (const st of foldedStates) {
      if (st.symbol.secretTier === "top_secret" && resolvePovKnowing(povState, st) !== "knows") {
        maskedSecretIds.set(st.symbol.id, {
          label: getStrictMaskedLabel(st),
          presentation: st.symbol.maskPresentation ?? DEFAULT_MASK_FALLBACK,
        });
      }
    }
  }

  let redactions = 0;
  let pseudonyms = 0;

  const proj = async (text: string, label: string): Promise<string> => {
    const res = await projectTextForEgress(text, privacyPolicy, vault, label);
    if (res.redacted) redactions += 1;
    pseudonyms += res.pseudonymCount;
    return res.text;
  };

  const northStar = await proj(macroMap.northStar, "北极星主题");
  const currentPhaseAdvice = await proj(macroMap.currentPhaseAdvice, "节奏建议");

  const chapters = [];
  for (const ch of macroMap.chapters) {
    let projectedBeats: string[] | undefined;
    if (ch.keyBeats && ch.keyBeats.length > 0) {
      projectedBeats = [];
      for (const beat of ch.keyBeats) {
        projectedBeats.push(await proj(beat, "章节节拍"));
      }
    }
    chapters.push({
      ...ch,
      title: await proj(ch.title, "章节标题"),
      summary: await proj(ch.summary, "章节摘要"),
      ...(projectedBeats ? { keyBeats: projectedBeats } : {}),
    });
  }

  const trajectories = [];
  for (const tr of macroMap.trajectories) {
    const masked = maskedSecretIds.get(tr.symbolId);
    if (masked) {
      trajectories.push({
        ...tr,
        name: await proj(masked.label, "角色称谓"),
        originState: await proj(masked.presentation, "外在表现"),
        turningPoint: "受视角遮蔽（仅呈外在变化）",
        currentState: await proj(masked.presentation, "外在表现"),
        horizonTrend: "暗线潜伏，待剧情揭晓",
      });
    } else {
      trajectories.push({
        ...tr,
        name: await proj(tr.name, "符号名称"),
        originState: await proj(tr.originState, "初始状态"),
        turningPoint: await proj(tr.turningPoint, "转折状态"),
        currentState: await proj(tr.currentState, "当前状态"),
        horizonTrend: await proj(tr.horizonTrend, "走势预测"),
      });
    }
  }

  const openLoops = [];
  for (const loop of macroMap.openLoops) {
    const hiddenSymId = loop.relatedSymbolIds.find((id) => maskedSecretIds.has(id));
    if (hiddenSymId) {
      const masked = maskedSecretIds.get(hiddenSymId)!;
      openLoops.push({
        ...loop,
        title: await proj(masked.label, "未解悬念"),
        description: await proj(masked.presentation, "悬念表象"),
      });
    } else {
      openLoops.push({
        ...loop,
        title: await proj(loop.title, "伏笔标题"),
        description: await proj(loop.description, "伏笔说明"),
      });
    }
  }

  const dormantMotifs = [];
  for (const motif of macroMap.dormantMotifs) {
    const symState = stateById.get(motif.symbolId);
    const masked = symState ? maskedSecretIds.get(symState.symbol.id) : undefined;
    dormantMotifs.push({
      ...motif,
      name: await proj(masked ? masked.label : motif.name, "意象名称"),
      sampleQuote: await proj(masked ? masked.presentation : motif.sampleQuote, "意象引文"),
    });
  }

  return {
    macroMap: {
      ...macroMap,
      northStar,
      currentPhaseAdvice,
      chapters,
      trajectories,
      openLoops,
      dormantMotifs,
    },
    redactions,
    pseudonyms,
  };
}

async function buildEpistemicBoundary(params: {
  foldedStates: FoldedSymbolState[];
  viewToken: ViewToken;
  frontmatterPov?: string;
  vault?: PseudonymVaultPort;
}): Promise<{ boundary: EpistemicBoundary; pseudonymCount: number }> {
  const { foldedStates, viewToken, frontmatterPov, vault } = params;
  const povState = resolvePovState(foldedStates, viewToken, frontmatterPov);
  const povSymbolId = povState?.symbol.id ?? viewToken.povSymbolId;
  const rawPovName = povState?.effectiveName ?? frontmatterPov;

  const authorSecrets: EpistemicBoundary["authorSecrets"] = [];
  const appellationTable: EpistemicBoundary["appellationTable"] = [];
  const hardProhibitions: string[] = [];

  for (const st of foldedStates) {
    const povKnows = resolvePovKnowing(povState, st);
    const isSecretBearing =
      st.symbol.secretTier === "top_secret" ||
      st.symbol.secretTier === "confidential" ||
      st.symbol.kind === "secret";

    if (isSecretBearing) {
      if (viewToken.transparencyMode === "strict_masking") {
        const shouldMaskTopSecret =
          st.symbol.secretTier === "top_secret" && povKnows !== "knows";
        const shouldMaskConfidential =
          st.symbol.secretTier === "confidential" && povKnows !== "knows";

        if (shouldMaskTopSecret) {
          const maskedLabel = getStrictMaskedLabel(st);
          const maskPresentation = st.symbol.maskPresentation ?? DEFAULT_MASK_FALLBACK;
          authorSecrets.push({
            symbolId: st.symbol.id,
            label: maskedLabel,
            truthOrMask: maskPresentation,
            povKnows,
          });
          hardProhibitions.push(
            `对「${maskedLabel}」仅呈现外在表现（${maskPresentation}），严禁推测或提前揭露未揭示的隐秘真相。`,
          );
        } else if (shouldMaskConfidential) {
          const maskPresentation =
            st.symbol.maskPresentation ?? "受限机密信息（当前视角未知，仅呈现表象）";
          authorSecrets.push({
            symbolId: st.symbol.id,
            label: st.effectiveName,
            truthOrMask: maskPresentation,
            povKnows,
          });
          hardProhibitions.push(
            `POV 当前对「${st.effectiveName}」知情级别为 ${povKnows}，仅可按外在表象描写。`,
          );
        } else {
          // Open or already known by POV
          authorSecrets.push({
            symbolId: st.symbol.id,
            label: st.effectiveName,
            truthOrMask: extractSecretTruthText(st),
            povKnows,
          });
        }
      } else {
        // "authorial_irony" (宽进严验): give author-level truth for dramatic irony + strict POV prohibitions
        const truthText = extractSecretTruthText(st);
        authorSecrets.push({
          symbolId: st.symbol.id,
          label: st.symbol.canonicalName,
          truthOrMask: truthText,
          povKnows,
        });

        if (povKnows === "unaware") {
          const surface = st.symbol.maskPresentation ?? st.effectiveName;
          hardProhibitions.push(
            `【戏剧反讽约束】POV（${rawPovName ?? "当前视角"}）对「${st.symbol.canonicalName}」毫不知情（unaware）：作者知晓真相「${truthText}」以营造潜台词，但严禁在 POV 内心独白或台词中泄露真相，只可写其外在表象「${surface}」。`,
          );
        } else if (povKnows === "suspects") {
          hardProhibitions.push(
            `【戏剧反讽约束】POV（${rawPovName ?? "当前视角"}）对「${st.symbol.canonicalName}」仅有怀疑（suspects）：不可确证真相，只可表现疑虑与试探。`,
          );
        } else if (povKnows === "misbelieves") {
          hardProhibitions.push(
            `【戏剧反讽约束】POV（${rawPovName ?? "当前视角"}）对「${st.symbol.canonicalName}」存在误判（misbelieves）：必须依其错误认知行文，严禁无铺垫直接揭穿。`,
          );
        }
      }
    }

    // Appellation table: enforce effective alias vs canonical name
    if (st.effectiveName !== st.symbol.canonicalName) {
      if (
        viewToken.transparencyMode === "strict_masking" &&
        st.symbol.secretTier === "top_secret" &&
        povKnows !== "knows"
      ) {
        const maskPresentation = st.symbol.maskPresentation ?? DEFAULT_MASK_FALLBACK;
        appellationTable.push({
          referredAs: st.effectiveName,
          targetLabel: maskPresentation,
          note: `当前视角统一称呼为「${st.effectiveName}」`,
        });
      } else {
        appellationTable.push({
          referredAs: st.effectiveName,
          targetLabel: st.symbol.canonicalName,
          note:
            povKnows !== "knows"
              ? `POV 必须称呼为「${st.effectiveName}」，严禁直呼真名「${st.symbol.canonicalName}」`
              : `当前章节惯用称谓为「${st.effectiveName}」`,
        });
        if (povKnows !== "knows") {
          hardProhibitions.push(
            `称谓禁令：在当前视角下必须将「${st.symbol.canonicalName}」称作「${st.effectiveName}」，严禁直接写出「${st.symbol.canonicalName}」。`,
          );
        }
      }
    }
  }

  let pseudonymCount = 0;
  const maskIfNeeded = async (text: string): Promise<string> => {
    if (viewToken.privacyPolicy === "pseudonymize" && vault) {
      const res = await vault.maskText(text);
      pseudonymCount += res.appliedCount;
      return res.masked;
    }
    return text;
  };

  const maskedPovName = rawPovName ? await maskIfNeeded(rawPovName) : undefined;
  const maskedSecrets = [];
  for (const s of authorSecrets) {
    maskedSecrets.push({
      ...s,
      label: await maskIfNeeded(s.label),
      truthOrMask: await maskIfNeeded(s.truthOrMask),
    });
  }

  const maskedAppellations = [];
  for (const row of appellationTable) {
    maskedAppellations.push({
      referredAs: await maskIfNeeded(row.referredAs),
      targetLabel: await maskIfNeeded(row.targetLabel),
      note: await maskIfNeeded(row.note),
    });
  }

  const maskedProhibitions: string[] = [];
  for (const p of hardProhibitions) {
    maskedProhibitions.push(await maskIfNeeded(p));
  }

  return {
    boundary: {
      mode: viewToken.transparencyMode,
      ...(povSymbolId !== undefined ? { povSymbolId } : {}),
      ...(maskedPovName !== undefined ? { povName: maskedPovName } : {}),
      authorSecrets: maskedSecrets,
      appellationTable: maskedAppellations,
      hardProhibitions: maskedProhibitions,
    },
    pseudonymCount,
  };
}

/**
 * Compiles a prefix-cache-ordered, epistemically-bounded, privacy-projected,
 * token-budgeted workspace context brief for an AI agent turn.
 */
export async function compileWorkspaceContext(params: {
  taskId: string;
  workspaceId: string;
  genrePack: GenrePackManifest;
  targetDoc: ParsedDocument;
  index: DerivedIndexPort;
  styleSpec: StyleSpec;
  northStar: string;
  viewToken: ViewToken;
  vault?: PseudonymVaultPort;
}): Promise<CompiledWorkspace> {
  const {
    taskId,
    workspaceId,
    genrePack,
    targetDoc,
    index,
    styleSpec,
    northStar,
    viewToken,
    vault,
  } = params;

  const effectiveTick = Math.min(targetDoc.meta.tick, viewToken.maxTick);
  let privacyRedactionsCount = 0;
  let pseudonymReplacementsCount = 0;

  // 1. StyleSpec (Section 1: highest KV prefix-cache stability)
  const projectedStyleSpec: StyleSpec = {
    stance: styleSpec.stance,
    tabooPhrases: [...styleSpec.tabooPhrases],
    voiceAnchors: [...styleSpec.voiceAnchors],
    rhythmGuidance: styleSpec.rhythmGuidance,
  };
  if (viewToken.privacyPolicy === "pseudonymize" && vault) {
    const maskedAnchors: string[] = [];
    for (const anchor of projectedStyleSpec.voiceAnchors) {
      const res = await vault.maskText(anchor);
      maskedAnchors.push(res.masked);
      pseudonymReplacementsCount += res.appliedCount;
    }
    projectedStyleSpec.voiceAnchors = maskedAnchors;
  }

  // 2. Macro Topography (Section 2) + Folded States for Epistemic Boundary (Section 3)
  const [rawMacroMap, foldedStates, allDocs] = await Promise.all([
    index.computeMacroMap(effectiveTick, northStar),
    index.foldAllStatesAsOf(effectiveTick),
    index.listDocuments(),
  ]);

  const povState = resolvePovState(foldedStates, viewToken, targetDoc.meta.frontmatter.pov);

  const sanitizedMacro = await sanitizeMacroMapForView({
    macroMap: rawMacroMap,
    foldedStates,
    povState,
    transparencyMode: viewToken.transparencyMode,
    privacyPolicy: viewToken.privacyPolicy,
    vault,
  });
  let macroMap = sanitizedMacro.macroMap;
  privacyRedactionsCount += sanitizedMacro.redactions;
  pseudonymReplacementsCount += sanitizedMacro.pseudonyms;

  // 3. Epistemic Boundary (Section 3)
  const epistemicRes = await buildEpistemicBoundary({
    foldedStates,
    viewToken,
    frontmatterPov: targetDoc.meta.frontmatter.pov,
    vault,
  });
  const epistemicBoundary = epistemicRes.boundary;
  pseudonymReplacementsCount += epistemicRes.pseudonymCount;

  // 4. Working Window (Section 4): previous chapter tail (~800 chars) + target spans via EgressGate
  const prevDocs = allDocs
    .filter((d) => d.meta.tick < effectiveTick && d.meta.docId !== targetDoc.meta.docId)
    .sort((a, b) => b.meta.tick - a.meta.tick || b.meta.docId.localeCompare(a.meta.docId));

  let previousTailText = "";
  if (prevDocs.length > 0) {
    const prevDoc = prevDocs[0];
    const collectedChunks: string[] = [];
    let collectedLen = 0;

    // Project from the tail backwards so we only touch/count spans contributing to the ~800 char tail
    for (let i = prevDoc.spans.length - 1; i >= 0; i--) {
      const span = prevDoc.spans[i];
      const projected = await projectSpanForEgress(span, viewToken.privacyPolicy, vault);
      if (projected.redacted) privacyRedactionsCount += 1;
      pseudonymReplacementsCount += projected.pseudonymCount;
      collectedChunks.unshift(projected.view.text);
      collectedLen += projected.view.text.length + 2;
      if (collectedLen >= PREVIOUS_TAIL_MAX_CHARS) {
        break;
      }
    }

    const joined = collectedChunks.join("\n\n");
    previousTailText =
      joined.length > PREVIOUS_TAIL_MAX_CHARS
        ? joined.slice(-PREVIOUS_TAIL_MAX_CHARS)
        : joined;
  }

  let targetSpans: ProjectedSpanView[] = [];
  for (const span of targetDoc.spans) {
    const projected = await projectSpanForEgress(span, viewToken.privacyPolicy, vault);
    if (projected.redacted) privacyRedactionsCount += 1;
    pseudonymReplacementsCount += projected.pseudonymCount;
    targetSpans.push(projected.view);
  }

  // 5. Deterministic Token Budget Trimmer (lowest priority first)
  const omittedSections: string[] = [];
  const markOmitted = (name: string): void => {
    if (!omittedSections.includes(name)) {
      omittedSections.push(name);
    }
  };

  const budget = genrePack.tokenBudget;
  const computeTotalTokens = (): number =>
    estimateJsonTokens(projectedStyleSpec) +
    estimateJsonTokens(macroMap) +
    estimateJsonTokens(epistemicBoundary) +
    estimateTokens(previousTailText) +
    estimateJsonTokens(targetSpans);

  const isMacroOver = (): boolean =>
    estimateJsonTokens(macroMap) > budget.macroMap || computeTotalTokens() > budget.total;

  // Priority 1 (lowest): dormantMotifs
  if (isMacroOver() && macroMap.dormantMotifs.length > 0) {
    macroMap = { ...macroMap, dormantMotifs: [] };
    markOmitted("macroMap.dormantMotifs");
  }

  // Priority 2: openLoops (drop resolved first, then remaining if still over)
  if (isMacroOver() && macroMap.openLoops.length > 0) {
    const unresolved = macroMap.openLoops.filter((l) => l.status !== "resolved");
    if (unresolved.length < macroMap.openLoops.length) {
      macroMap = { ...macroMap, openLoops: unresolved };
      markOmitted("macroMap.openLoops.resolved");
    }
    if (isMacroOver() && macroMap.openLoops.length > 0) {
      macroMap = { ...macroMap, openLoops: [] };
      markOmitted("macroMap.openLoops");
    }
  }

  // Priority 3: trajectories (trim non-POV extras, then all if still over)
  if (isMacroOver() && macroMap.trajectories.length > 0) {
    const keepIds = new Set<string>(
      [epistemicBoundary.povSymbolId].filter((id): id is string => Boolean(id)),
    );
    const trimmed = macroMap.trajectories.filter((t) => keepIds.has(t.symbolId));
    if (trimmed.length < macroMap.trajectories.length) {
      macroMap = { ...macroMap, trajectories: trimmed };
      markOmitted("macroMap.trajectories");
    }
    if (isMacroOver() && macroMap.trajectories.length > 0) {
      macroMap = { ...macroMap, trajectories: [] };
      markOmitted("macroMap.trajectories");
    }
  }

  // Priority 4: oldest chapter summaries in macroMap
  while (isMacroOver() && macroMap.chapters.length > 1) {
    macroMap = { ...macroMap, chapters: macroMap.chapters.slice(1) };
    markOmitted("macroMap.chapters.older");
  }

  // Priority 5: previousTailText
  const isWorkingOver = (): boolean =>
    estimateTokens(previousTailText) + estimateJsonTokens(targetSpans) > budget.workingWindow ||
    computeTotalTokens() > budget.total;

  if (isWorkingOver() && previousTailText.length > 400) {
    previousTailText = previousTailText.slice(-400);
    markOmitted("previousTailText.head");
  }
  if (isWorkingOver() && previousTailText.length > 0) {
    previousTailText = "";
    markOmitted("previousTailText");
  }

  // Priority 6: styleSpec.voiceAnchors
  if (
    (estimateJsonTokens(projectedStyleSpec) > budget.styleSpec ||
      computeTotalTokens() > budget.total) &&
    projectedStyleSpec.voiceAnchors.length > 0
  ) {
    projectedStyleSpec.voiceAnchors = [];
    markOmitted("styleSpec.voiceAnchors");
  }

  // Priority 7: earliest targetSpans (always preserve at least the latest 2 spans when available)
  while (isWorkingOver() && targetSpans.length > 2) {
    targetSpans = targetSpans.slice(1);
    markOmitted("targetSpans.head");
  }

  const estimatedTokens = computeTotalTokens();

  return {
    taskId,
    workspaceId,
    genre: genrePack.id,
    targetDocId: targetDoc.meta.docId,
    targetTick: effectiveTick,
    prefixCacheOrder: [...PREFIX_CACHE_ORDER],
    styleSpec: projectedStyleSpec,
    macroMap,
    epistemicBoundary,
    previousTailText,
    targetSpans,
    omittedSections,
    estimatedTokens,
    privacyRedactionsCount,
    pseudonymReplacementsCount,
  };
}
