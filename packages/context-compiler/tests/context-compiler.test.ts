import { describe, expect, test } from "bun:test";
import type {
  BiTemporalAssertion,
  DecisionRecord,
  DocumentFrontmatter,
  GenrePackManifest,
  ParsedDocument,
  PseudonymEntry,
  Span,
  StyleSpec,
  SymbolNode,
  ViewToken,
  WorkspaceConfig,
  WorkspaceStoragePort,
} from "@typibook/contracts";
import { InMemoryIndexAdapter } from "@typibook/core-index";
import {
  compileWorkspaceContext,
  DEFAULT_MASK_FALLBACK,
  estimateTokens,
  InMemoryPseudonymVault,
  PREFIX_CACHE_ORDER,
  projectSpanForEgress,
  ZoomAccessDeniedError,
  ZoomProjector,
  ZoomPullLimitError,
} from "../src/index";

function makeSpan(
  docId: string,
  index: number,
  text: string,
  opts?: Partial<Pick<Span, "isPrivate" | "lockedByHuman" | "keepSpans">>,
): Span {
  const spanId = `${docId}:s${index}`;
  return {
    spanId,
    docId,
    index,
    text,
    startOffset: index * 100,
    endOffset: index * 100 + text.length,
    isPrivate: opts?.isPrivate ?? false,
    lockedByHuman: opts?.lockedByHuman ?? false,
    keepSpans: opts?.keepSpans ?? [],
    anchor: {
      docId,
      ordinalHint: index,
      normHash: `nh_${spanId}`,
      simHash: `sh_${spanId}`,
      prevHash: "",
      nextHash: "",
    },
  };
}

function makeDoc(params: {
  docId: string;
  tick: number;
  title?: string;
  frontmatter?: DocumentFrontmatter;
  spans: Span[];
}): ParsedDocument {
  const bodyText = params.spans.map((s) => s.text).join("\n\n");
  return {
    meta: {
      docId: params.docId,
      path: `manuscript/${String(params.tick).padStart(2, "0")}-${params.docId}.md`,
      title: params.title ?? params.docId,
      tick: params.tick,
      wordCount: bodyText.length,
      contentHash: `hash_${params.docId}`,
      frontmatter: params.frontmatter ?? {},
      updatedAt: "2026-12-30T00:00:00Z",
    },
    rawText: bodyText,
    frontmatterRaw: "",
    bodyText,
    spans: params.spans,
  };
}

const defaultGenrePack: GenrePackManifest = {
  id: "long-fiction",
  name: "长篇小说",
  description: "长篇连载创作包",
  symbolKinds: ["character", "location", "item", "secret", "motif"],
  defaultTransparency: "authorial_irony",
  defaultPrivacy: "public",
  enableFactContradictionLint: true,
  enableBlindReader: true,
  enableQualityScoreCritic: true,
  enableCrossDocMotifResonance: true,
  tokenBudget: {
    total: 8000,
    styleSpec: 800,
    macroMap: 2400,
    epistemic: 1800,
    workingWindow: 3000,
  },
  writerGuidance: "保持视角一致与节奏克制",
  criticRubrics: ["epistemic_leak", "pacing"],
};

const defaultStyleSpec: StyleSpec = {
  stance: "冷静克制的第三人称限知视角",
  tabooPhrases: ["不由得", "嘴角勾起一抹冷笑"],
  voiceAnchors: ["雨声落进青石缝里，像旧账一页页翻过。"],
  rhythmGuidance: "铺垫章宜长短句交错，留白多于直白宣泄。",
};

describe("EgressGate & InMemoryPseudonymVault", () => {
  test("guarantees 0-byte private block leakage for isPrivate spans and private_none policy", async () => {
    const secretProse = "作者私密笔记：林清远真实银行卡密码与现实原型人物王大明";
    const privateSpan = makeSpan("ch1", 0, secretProse, {
      isPrivate: true,
      keepSpans: ["王大明"],
    });

    const res = await projectSpanForEgress(privateSpan, "public");
    expect(res.redacted).toBe(true);
    expect(res.pseudonymCount).toBe(0);
    expect(res.view.isPrivateFolded).toBe(true);
    expect(res.view.text).toBe(
      `[Span ch1:s0: 作者私密段已折叠，约 ${secretProse.length} 字]`,
    );
    expect(res.view.keepSpans).toEqual([]);
    // 0-byte leakage check
    const serialized = JSON.stringify(res.view);
    expect(serialized).not.toContain("林清远");
    expect(serialized).not.toContain("王大明");
    expect(serialized).not.toContain("银行卡");

    // `private_none` folds even non-private spans
    const publicSpan = makeSpan("ch1", 1, "普通公开段落内容，绝不可发送至云端");
    const privateNoneRes = await projectSpanForEgress(publicSpan, "private_none");
    expect(privateNoneRes.redacted).toBe(true);
    expect(privateNoneRes.view.isPrivateFolded).toBe(true);
    expect(privateNoneRes.view.text).not.toContain("普通公开段落");
  });

  test("longest-first pseudonymization and exact bidirectional roundtrip", async () => {
    const vault = new InMemoryPseudonymVault([
      { realName: "林清", alias: "人物甲", category: "person" },
      { realName: "林清远", alias: "人物乙", category: "person" },
      { realName: "青云书院", alias: "地点一", category: "location" },
      // Chain hazard: Alice -> Bob and Bob -> Charlie must not double-replace
      { realName: "Alice", alias: "Bob", category: "person" },
      { realName: "Bob", alias: "Charlie", category: "person" },
    ]);

    const original = "林清远与林清同赴青云书院，路上遇见Alice和Bob。";
    const { masked, appliedCount } = await vault.maskText(original);
    expect(masked).toBe("人物乙与人物甲同赴地点一，路上遇见Bob和Charlie。");
    expect(appliedCount).toBe(5);

    const restored = await vault.unmaskText(masked);
    expect(restored).toBe(original);

    // Span projection with pseudonymize masks both text and keepSpans
    const span = makeSpan("ch1", 0, "林清远低声唤了林清。", {
      keepSpans: ["林清远低声唤了林清"],
    });
    const projected = await projectSpanForEgress(span, "pseudonymize", vault);
    expect(projected.redacted).toBe(false);
    expect(projected.view.text).toBe("人物乙低声唤了人物甲。");
    expect(projected.view.keepSpans).toEqual(["人物乙低声唤了人物甲"]);
    expect(projected.pseudonymCount).toBe(4);
  });

  test("hydrates from and persists back to WorkspaceStoragePort", async () => {
    let stored: PseudonymEntry[] = [
      { realName: "陈旧名", alias: "代号零", category: "person" },
    ];
    const storage: WorkspaceStoragePort = {
      workspaceId: "ws_v",
      storageKind: "memory",
      async readConfig() {
        return {} as WorkspaceConfig;
      },
      async writeConfig() {},
      async listManuscriptFiles() {
        return [];
      },
      async readManuscript() {
        return null;
      },
      async writeManuscript() {},
      async listCanonFiles() {
        return [];
      },
      async readCanonFile() {
        return null;
      },
      async writeCanonFile() {},
      async readAssertionsLedger() {
        return [];
      },
      async appendAssertionsLedger() {},
      async readDecisionsLedger(): Promise<DecisionRecord[]> {
        return [];
      },
      async appendDecisionLedger() {},
      async readVaultEntries() {
        return [...stored];
      },
      async writeVaultEntries(entries) {
        stored = [...entries];
      },
    };

    const vault = await InMemoryPseudonymVault.fromStorage(storage);
    expect((await vault.listMappings()).length).toBe(1);
    await vault.upsertMapping({ realName: "新实名", alias: "代号一", category: "person" });
    expect(stored.length).toBe(2);
    expect(stored.some((e) => e.realName === "新实名")).toBe(true);
  });
});

describe("compileWorkspaceContext & ZoomProjector", () => {
  async function buildFixtureIndex() {
    const index = new InMemoryIndexAdapter({ workspaceId: "ws_novel" });

    const povHero: SymbolNode = {
      id: "sym_aqing",
      workspaceId: "ws_novel",
      kind: "character",
      canonicalName: "阿青",
      aliases: [],
      secretTier: "open",
      description: "客栈跑堂少年",
      attributes: {},
    };

    const disguisedPrince: SymbolNode = {
      id: "sym_prince",
      workspaceId: "ws_novel",
      kind: "character",
      canonicalName: "流亡皇子沈砚",
      aliases: [
        { alias: "灰衣客", fromTick: 1 },
        { alias: "北境世子", fromTick: 4 },
      ],
      secretTier: "top_secret",
      maskPresentation: "沉默寡言的灰衣旅人",
      description: "真实身份是失踪十年的前朝皇子，随身藏着半枚玉玺",
      attributes: { realIdentity: "前朝储君" },
    };

    const unnamedSecret: SymbolNode = {
      id: "sym_cipher",
      workspaceId: "ws_novel",
      kind: "secret",
      canonicalName: "地宫密道口令",
      aliases: [],
      secretTier: "top_secret",
      description: "密道入口在古井第三块青砖下",
      attributes: {},
    };

    const lanternMotif: SymbolNode = {
      id: "sym_lantern",
      workspaceId: "ws_novel",
      kind: "motif",
      canonicalName: "青铜风灯",
      aliases: [],
      secretTier: "open",
      description: "象征旧夜记忆",
      attributes: {},
    };

    await index.upsertSymbol(povHero);
    await index.upsertSymbol(disguisedPrince);
    await index.upsertSymbol(unnamedSecret);
    await index.upsertSymbol(lanternMotif);

    const assertions: BiTemporalAssertion[] = [
      {
        id: "as_1",
        workspaceId: "ws_novel",
        subjectIds: ["sym_aqing"],
        predicate: "knows:sym_prince",
        value: "unaware",
        tick: 1,
        source: "canon",
        confidence: 1,
        status: "active",
      },
      {
        id: "as_2",
        workspaceId: "ws_novel",
        subjectIds: ["sym_lantern"],
        predicate: "foreshadow_plant",
        value: { id: "loop_lantern", title: "熄灭的青铜风灯" },
        tick: 1,
        source: "extracted",
        confidence: 0.9,
        status: "active",
        quote: "檐下那盏青铜风灯在无风处骤然摇曳。",
      },
      {
        id: "as_3_future",
        workspaceId: "ws_novel",
        subjectIds: ["sym_aqing"],
        predicate: "knows:sym_prince",
        value: "knows",
        tick: 4,
        source: "extracted",
        confidence: 1,
        status: "active",
      },
    ];
    await index.upsertAssertions(assertions);

    const doc1 = makeDoc({
      docId: "ch1",
      tick: 1,
      title: "第一章 雨落青石",
      frontmatter: { pov: "阿青", phase: "accumulate", tension: 0.25 },
      spans: [
        makeSpan("ch1", 0, "私密草稿：这里记录着作者自己的私人日记内容", {
          isPrivate: true,
        }),
        makeSpan(
          "ch1",
          1,
          "檐下青铜风灯摇曳。阿青替灰衣客添了热茶，只觉得这客人指节有旧茧。",
        ),
      ],
    });

    const doc2 = makeDoc({
      docId: "ch2",
      tick: 2,
      title: "第二章 渡口夜雾",
      frontmatter: { pov: "阿青", phase: "accumulate", tension: 0.3 },
      spans: [
        makeSpan("ch2", 0, "阿青提着灯笼走到渡口，看见灰衣客独自望江。"),
        makeSpan("ch2", 1, "作者私密备忘：此处伏笔呼应第四章大反转", {
          isPrivate: true,
        }),
        makeSpan("ch2", 2, "江面起雾，远岸传来一声闷雷。"),
      ],
    });

    const doc3Future = makeDoc({
      docId: "ch3",
      tick: 3,
      title: "第三章 玉玺现世",
      frontmatter: { pov: "阿青", phase: "climax", tension: 0.9 },
      spans: [
        makeSpan("ch3", 0, "灰衣客亮出半枚玉玺，坦白自己正是失踪十年的前朝皇子。"),
      ],
    });

    await index.upsertDocument(doc1);
    await index.upsertDocument(doc2);
    await index.upsertDocument(doc3Future);

    return { index, doc1, doc2, doc3Future };
  }

  test("authorial_irony vs strict_masking epistemic boundaries and Prefix-Cache Stability Order", async () => {
    const { index, doc2 } = await buildFixtureIndex();

    const ironyToken: ViewToken = {
      tokenId: "vt_irony",
      workspaceId: "ws_novel",
      maxTick: 2,
      povSymbolId: "sym_aqing",
      transparencyMode: "authorial_irony",
      privacyPolicy: "public",
      allowZoomPulls: true,
      maxPulls: 4,
    };

    const ironyCompiled = await compileWorkspaceContext({
      taskId: "t1",
      workspaceId: "ws_novel",
      genrePack: defaultGenrePack,
      targetDoc: doc2,
      index,
      styleSpec: defaultStyleSpec,
      northStar: "在雾夜中铺陈身份悬念",
      viewToken: ironyToken,
    });

    // Prefix-cache stability order verified verbatim
    expect(ironyCompiled.prefixCacheOrder).toEqual([...PREFIX_CACHE_ORDER]);
    expect(ironyCompiled.targetTick).toBe(2);

    // Authorial irony provides secret truth + explicit prohibitions + appellation rule
    expect(ironyCompiled.epistemicBoundary.mode).toBe("authorial_irony");
    const princeSecretIrony = ironyCompiled.epistemicBoundary.authorSecrets.find(
      (s) => s.symbolId === "sym_prince",
    );
    expect(princeSecretIrony).toBeDefined();
    expect(princeSecretIrony!.povKnows).toBe("unaware");
    expect(princeSecretIrony!.truthOrMask).toContain("前朝皇子");

    const princeAppellation = ironyCompiled.epistemicBoundary.appellationTable.find(
      (a) => a.referredAs === "灰衣客",
    );
    expect(princeAppellation?.targetLabel).toBe("流亡皇子沈砚");
    expect(
      ironyCompiled.epistemicBoundary.hardProhibitions.some(
        (p) => p.includes("灰衣客") && p.includes("流亡皇子沈砚"),
      ),
    ).toBe(true);

    // Private spans folded in both previousTailText and targetSpans
    expect(ironyCompiled.previousTailText).not.toContain("私人日记内容");
    expect(ironyCompiled.previousTailText).toContain("作者私密段已折叠");
    expect(ironyCompiled.targetSpans[1].isPrivateFolded).toBe(true);
    expect(ironyCompiled.targetSpans[1].text).not.toContain("第四章大反转");
    expect(ironyCompiled.privacyRedactionsCount).toBeGreaterThanOrEqual(2);

    // Now compile in strict_masking mode
    const strictToken: ViewToken = {
      ...ironyToken,
      tokenId: "vt_strict",
      transparencyMode: "strict_masking",
    };

    const strictCompiled = await compileWorkspaceContext({
      taskId: "t2",
      workspaceId: "ws_novel",
      genrePack: defaultGenrePack,
      targetDoc: doc2,
      index,
      styleSpec: defaultStyleSpec,
      northStar: "在雾夜中铺陈身份悬念",
      viewToken: strictToken,
    });

    expect(strictCompiled.epistemicBoundary.mode).toBe("strict_masking");
    const princeSecretStrict = strictCompiled.epistemicBoundary.authorSecrets.find(
      (s) => s.symbolId === "sym_prince",
    );
    expect(princeSecretStrict?.truthOrMask).toBe("沉默寡言的灰衣旅人");

    const cipherSecretStrict = strictCompiled.epistemicBoundary.authorSecrets.find(
      (s) => s.symbolId === "sym_cipher",
    );
    expect(cipherSecretStrict?.truthOrMask).toBe(DEFAULT_MASK_FALLBACK);

    // ZERO leakage of top_secret truths anywhere in strict_masking CompiledWorkspace!
    const serializedStrict = JSON.stringify(strictCompiled);
    expect(serializedStrict).not.toContain("前朝皇子");
    expect(serializedStrict).not.toContain("前朝储君");
    expect(serializedStrict).not.toContain("流亡皇子沈砚");
    expect(serializedStrict).not.toContain("古井第三块青砖");
  });

  test("deterministic token budget trimmer trims lowest-priority sections and records omittedSections", async () => {
    const { index, doc2 } = await buildFixtureIndex();

    const tightGenrePack: GenrePackManifest = {
      ...defaultGenrePack,
      tokenBudget: {
        total: 420,
        styleSpec: 80,
        macroMap: 120,
        epistemic: 400,
        workingWindow: 120,
      },
    };

    const compiled = await compileWorkspaceContext({
      taskId: "t_budget",
      workspaceId: "ws_novel",
      genrePack: tightGenrePack,
      targetDoc: doc2,
      index,
      styleSpec: defaultStyleSpec,
      northStar: "预算裁剪测试",
      viewToken: {
        tokenId: "vt_budget",
        workspaceId: "ws_novel",
        maxTick: 2,
        povSymbolId: "sym_aqing",
        transparencyMode: "authorial_irony",
        privacyPolicy: "public",
        allowZoomPulls: true,
        maxPulls: 3,
      },
    });

    expect(estimateTokens("测试中英文123")).toBeGreaterThan(0);
    expect(compiled.omittedSections.length).toBeGreaterThan(0);
    expect(compiled.omittedSections).toContain("macroMap.dormantMotifs");
    // Epistemic prohibitions remain intact
    expect(compiled.epistemicBoundary.hardProhibitions.length).toBeGreaterThan(0);
  });

  test("ZoomProjector rejects future-tick reads, masks/folds via EgressGate, and enforces maxPulls", async () => {
    const { index } = await buildFixtureIndex();
    const vault = new InMemoryPseudonymVault([
      { realName: "阿青", alias: "视角甲", category: "person" },
    ]);

    const projector = new ZoomProjector({
      index,
      northStar: "北极星",
      vault,
      viewToken: {
        tokenId: "vt_zoom",
        workspaceId: "ws_novel",
        maxTick: 2,
        povSymbolId: "sym_aqing",
        transparencyMode: "strict_masking",
        privacyPolicy: "pseudonymize",
        allowZoomPulls: true,
        maxPulls: 3,
      },
    });

    // Pull 1: 10,000m macro map clamped to maxTick=2
    const map = await projector.inspectMacroMap();
    expect(map.chapters.map((c) => c.docId)).toEqual(["ch1", "ch2"]);
    expect(JSON.stringify(map)).not.toContain("阿青"); // pseudonymized
    expect(JSON.stringify(map)).not.toContain("前朝皇子"); // strict_masking

    // Pull 2: 1,000m symbol arc resolved by active alias "灰衣客" (<= maxTick)
    const arc = await projector.traceSymbolArc("灰衣客");
    expect(arc.symbol).not.toBeNull();
    expect(arc.folded?.effectiveName).toBe("灰衣客");
    expect(arc.mentions.every((m) => m.tick <= 2)).toBe(true);
    expect(arc.mentions.some((m) => m.docId === "ch3")).toBe(false);
    expect(JSON.stringify(arc)).not.toContain("前朝皇子");
    expect(JSON.stringify(arc)).not.toContain("阿青");

    // Pull 3: 10m ground-level read on allowed chapter folds private span and pseudonymizes
    const spansRes = await projector.readProjectedSpans("ch2", 0, 2);
    expect(spansRes.spans).toHaveLength(3);
    expect(spansRes.spans[0].text).toContain("视角甲");
    expect(spansRes.spans[0].text).not.toContain("阿青");
    expect(spansRes.spans[1].isPrivateFolded).toBe(true);
    expect(spansRes.spans[1].text).not.toContain("第四章大反转");

    // Pull 4: exceeds maxPulls=3 -> MUST reject with ZoomPullLimitError
    expect(projector.pullsUsed).toBe(3);
    expect(projector.pullsRemaining).toBe(0);
    await expect(projector.inspectMacroMap()).rejects.toThrow(ZoomPullLimitError);

    // Separate projector with fresh quota attempting future-tick read -> exact error message!
    const futureTestProjector = new ZoomProjector({
      index,
      northStar: "北极星",
      viewToken: {
        tokenId: "vt_future",
        workspaceId: "ws_novel",
        maxTick: 2,
        transparencyMode: "authorial_irony",
        privacyPolicy: "public",
        allowZoomPulls: true,
        maxPulls: 3,
      },
    });

    await expect(
      futureTestProjector.readProjectedSpans("ch3", 0, 1),
    ).rejects.toThrow("Access denied: document exceeds ViewToken maxTick");

    await expect(
      futureTestProjector.readProjectedSpans("ch3", 0, 1),
    ).rejects.toBeInstanceOf(ZoomAccessDeniedError);

    // Future alias ("北境世子" has fromTick: 4) MUST NOT resolve at maxTick: 2
    const futureAliasArc = await futureTestProjector.traceSymbolArc("北境世子");
    expect(futureAliasArc.symbol).toBeNull();
  });

  test("pseudonymizes rolling ChapterDigest summary and keyBeats inside compiled MacroMap", async () => {
    const { index, doc2 } = await buildFixtureIndex();
    await index.upsertChapterDigest({
      docId: "ch1",
      workspaceId: "ws_novel",
      tick: 1,
      contentHash: "hash_ch1",
      digest: "阿青在客栈廊下偶遇灰衣客并收起青玉。",
      keyBeats: ["阿青雨夜入客栈", "阿青暗藏疑虑"],
      source: "checkpoint_agent",
      updatedAt: "2026-12-31T00:00:00Z",
    });

    const vault = new InMemoryPseudonymVault([
      { realName: "阿青", alias: "林某", category: "person" },
    ]);

    const compiled = await compileWorkspaceContext({
      taskId: "t_digest_mask",
      workspaceId: "ws_novel",
      genrePack: defaultGenrePack,
      targetDoc: doc2,
      index,
      styleSpec: defaultStyleSpec,
      northStar: "北极星",
      vault,
      viewToken: {
        tokenId: "vt_digest_mask",
        workspaceId: "ws_novel",
        maxTick: 2,
        povSymbolId: "sym_aqing",
        transparencyMode: "authorial_irony",
        privacyPolicy: "pseudonymize",
        allowZoomPulls: true,
        maxPulls: 3,
      },
    });

    const ch1Node = compiled.macroMap.chapters.find((c) => c.docId === "ch1");
    expect(ch1Node).toBeDefined();
    expect(ch1Node?.digestSource).toBe("checkpoint_agent");
    expect(ch1Node?.summary).toContain("林某");
    expect(ch1Node?.summary).not.toContain("阿青");
    expect(ch1Node?.keyBeats?.every((b) => !b.includes("阿青"))).toBe(true);
    expect(ch1Node?.keyBeats?.[0]).toContain("林某");
  });
});
