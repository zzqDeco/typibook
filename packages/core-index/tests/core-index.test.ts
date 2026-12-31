import { describe, expect, test } from "bun:test";
import type {
  BiTemporalAssertion,
  DecisionRecord,
  DocumentFrontmatter,
  ParsedDocument,
  PseudonymEntry,
  Span,
  SymbolNode,
  WorkspaceConfig,
  WorkspaceStoragePort,
} from "@typibook/contracts";
import {
  buildMacroMap,
  detectTemporalContradictions,
  expandQueryWithActiveAliases,
  extractSearchTokens,
  foldSymbolState,
  InMemoryIndexAdapter,
  parseFuzzyTimeExpr,
  rebuildIndexFromStorage,
  SqliteIndexAdapter,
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
      prevHash: index > 0 ? `nh_${docId}:s${index - 1}` : "",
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
      contentHash: `hash_${params.docId}_${params.tick}`,
      frontmatter: params.frontmatter ?? {},
      updatedAt: "2026-12-30T00:00:00Z",
    },
    rawText: bodyText,
    frontmatterRaw: "",
    bodyText,
    spans: params.spans,
  };
}

function makeMockStorage(opts: {
  manuscripts: Record<string, string>;
  canon?: Record<string, string>;
  assertions?: BiTemporalAssertion[];
}): WorkspaceStoragePort {
  const assertions = [...(opts.assertions ?? [])];
  const decisions: DecisionRecord[] = [];
  let vault: PseudonymEntry[] = [];
  let config: WorkspaceConfig = {
    id: "ws_test",
    name: "Test Novel",
    genre: "long-fiction",
    privacy: "public",
    transparencyMode: "authorial_irony",
    agents: {},
  };

  return {
    workspaceId: "ws_test",
    storageKind: "memory",
    async readConfig() {
      return config;
    },
    async writeConfig(c) {
      config = c;
    },
    async listManuscriptFiles() {
      return Object.keys(opts.manuscripts);
    },
    async readManuscript(rel) {
      return opts.manuscripts[rel] ?? null;
    },
    async writeManuscript(rel, content) {
      opts.manuscripts[rel] = content;
    },
    async listCanonFiles() {
      return Object.keys(opts.canon ?? {});
    },
    async readCanonFile(rel) {
      return opts.canon?.[rel] ?? null;
    },
    async writeCanonFile(rel, content) {
      if (!opts.canon) opts.canon = {};
      opts.canon[rel] = content;
    },
    async readAssertionsLedger() {
      return [...assertions];
    },
    async appendAssertionsLedger(items) {
      assertions.push(...items);
    },
    async readDecisionsLedger() {
      return [...decisions];
    },
    async appendDecisionLedger(item) {
      decisions.push(item);
    },
    async readVaultEntries() {
      return [...vault];
    },
    async writeVaultEntries(entries) {
      vault = [...entries];
    },
  };
}

describe("fuzzy-time", () => {
  test("parses ISO dates, Chinese dates/seasons, ordinals, and relative offsets", () => {
    const iso = parseFuzzyTimeExpr("2026-12-31");
    expect(iso).not.toBeNull();
    expect(iso![0]).toBe(iso![1]);
    expect(iso![0]).toBe(Math.floor(Date.UTC(2026, 11, 31) / 86_400_000));

    expect(parseFuzzyTimeExpr("2026-02-30")).toBeNull();

    const shuangYue = parseFuzzyTimeExpr("霜月五日");
    expect(shuangYue).toEqual([305, 305]);

    expect(parseFuzzyTimeExpr("第一天")).toEqual([1, 1]);
    expect(parseFuzzyTimeExpr("第三日")).toEqual([3, 3]);

    const winter2024 = parseFuzzyTimeExpr("2024年冬");
    expect(winter2024).toEqual([
      Math.floor(Date.UTC(2024, 11, 1) / 86_400_000),
      Math.floor(Date.UTC(2025, 1, 28) / 86_400_000),
    ]);

    expect(parseFuzzyTimeExpr("三天后", [10, 10])).toEqual([13, 13]);
    expect(parseFuzzyTimeExpr("两日前", [10, 10])).toEqual([8, 8]);
    expect(parseFuzzyTimeExpr("次日", [10, 10])).toEqual([11, 11]);
    expect(parseFuzzyTimeExpr("半月后", [10, 10])).toEqual([24, 26]);
    expect(parseFuzzyTimeExpr("一年前", [1000, 1000])).toEqual([634, 635]);
    expect(parseFuzzyTimeExpr("yesterday", [20, 20])).toEqual([19, 19]);
    expect(parseFuzzyTimeExpr("3 days later", [20, 20])).toEqual([23, 23]);
  });

  test("STN detects explicit backward dates, contradictory relative jumps, and respects flashbacks", () => {
    // Monotonic timeline -> zero contradictions
    const ok = detectTemporalContradictions([
      { docId: "ch1", tick: 1, timeExpr: "2026-05-01" },
      { docId: "ch2", tick: 2, timeExpr: "三天后" },
      { docId: "ch3", tick: 3, timeExpr: "2026-05-06" },
      { docId: "ch4", tick: 4, timeExpr: "半月后" },
    ]);
    expect(ok).toHaveLength(0);

    // Relative jump + contradicting explicit date (May 10 + 3 days = May 13, so May 11 is impossible)
    const relConflict = detectTemporalContradictions([
      { docId: "ch1", tick: 1, timeExpr: "2026-05-10" },
      { docId: "ch2", tick: 2, timeExpr: "三天后" },
      { docId: "ch3", tick: 3, timeExpr: "2026-05-11" },
    ]);
    expect(relConflict).toHaveLength(1);
    expect(relConflict[0].docId).toBe("ch3");
    expect(relConflict[0].tick).toBe(3);
    expect(relConflict[0].conflictingTick).toBe(2);

    // Backward relative jump without flashback marker
    const backwardJump = detectTemporalContradictions([
      { docId: "ch1", tick: 1, timeExpr: "霜月五日" },
      { docId: "ch2", tick: 2, timeExpr: "两日前" },
    ]);
    expect(backwardJump).toHaveLength(1);
    expect(backwardJump[0].docId).toBe("ch2");

    // Explicit flashback does NOT trigger false contradiction or corrupt anchor
    const withFlashback = detectTemporalContradictions([
      { docId: "ch1", tick: 1, timeExpr: "2026-05-10" },
      { docId: "ch2", tick: 2, timeExpr: "闪回：2020-01-01" },
      { docId: "ch3", tick: 3, timeExpr: "2026-05-12" },
    ]);
    expect(withFlashback).toHaveLength(0);

    // Season contradiction (2024年冬 -> 2024年夏) vs compatible overlap (2024年冬 -> 2025-01-15)
    expect(
      detectTemporalContradictions([
        { docId: "ch1", tick: 1, timeExpr: "2024年冬" },
        { docId: "ch2", tick: 2, timeExpr: "2024年夏" },
      ]),
    ).toHaveLength(1);

    expect(
      detectTemporalContradictions([
        { docId: "ch1", tick: 1, timeExpr: "2024年冬" },
        { docId: "ch2", tick: 2, timeExpr: "2025-01-15" },
      ]),
    ).toHaveLength(0);
  });
});

describe("bitemporal-fold and MacroMap", () => {
  const prince: SymbolNode = {
    id: "sym_prince",
    workspaceId: "ws1",
    kind: "character",
    canonicalName: "沈砚",
    aliases: [
      { alias: "灰衣客", fromTick: 1 },
      { alias: "沈世子", fromTick: 4 },
    ],
    secretTier: "top_secret",
    maskPresentation: "沉默寡言的灰衣旅人",
    description: "隐姓埋名的流亡皇子",
    attributes: { weapon: "木杖" },
  };

  const jadeMotif: SymbolNode = {
    id: "sym_jade",
    workspaceId: "ws1",
    kind: "motif",
    canonicalName: "碎玉坠",
    aliases: [],
    secretTier: "open",
    description: "旧朝信物",
    attributes: {},
  };

  const assertions: BiTemporalAssertion[] = [
    {
      id: "a1",
      workspaceId: "ws1",
      subjectIds: ["sym_prince"],
      predicate: "location",
      value: "青石镇",
      tick: 1,
      source: "canon",
      confidence: 1,
      status: "active",
    },
    {
      id: "a2",
      workspaceId: "ws1",
      subjectIds: ["sym_prince"],
      predicate: "location",
      value: "客栈二楼",
      tick: 2,
      source: "extracted",
      confidence: 0.9,
      status: "active",
    },
    {
      id: "a3",
      workspaceId: "ws1",
      subjectIds: ["sym_prince"],
      predicate: "location",
      value: "城北破庙",
      tick: 2,
      source: "override",
      confidence: 1,
      status: "active",
      quote: "作者人工修正：沈砚在第二章藏身城北破庙",
    },
    {
      id: "a4",
      workspaceId: "ws1",
      subjectIds: ["sym_prince"],
      predicate: "knows:secret_seal",
      value: "suspects",
      tick: 2,
      source: "extracted",
      confidence: 0.85,
      status: "active",
    },
    {
      id: "a5",
      workspaceId: "ws1",
      subjectIds: ["sym_prince"],
      predicate: "knowing",
      value: { secretId: "secret_betrayer", level: "misbelieves" },
      tick: 2,
      source: "override",
      confidence: 1,
      status: "active",
    },
    {
      id: "a6_future",
      workspaceId: "ws1",
      subjectIds: ["sym_prince"],
      predicate: "location",
      value: "皇城大殿",
      tick: 5,
      source: "override",
      confidence: 1,
      status: "active",
    },
    {
      id: "a7_retracted",
      workspaceId: "ws1",
      subjectIds: ["sym_prince"],
      predicate: "weapon",
      value: "断刀",
      tick: 2,
      source: "override",
      confidence: 1,
      status: "retracted",
    },
    {
      id: "a8_plant",
      workspaceId: "ws1",
      subjectIds: ["sym_jade"],
      predicate: "foreshadow_plant",
      value: { id: "loop_jade", title: "半枚碎玉坠" },
      tick: 1,
      source: "extracted",
      confidence: 0.9,
      status: "active",
      quote: "他袖口滑落半枚碎玉坠，裂口齐整如刀切。",
    },
    {
      id: "a9_resolve_future",
      workspaceId: "ws1",
      subjectIds: ["sym_jade"],
      predicate: "foreshadow_resolve",
      value: { id: "loop_jade", title: "半枚碎玉坠" },
      tick: 4,
      source: "extracted",
      confidence: 1,
      status: "active",
    },
  ];

  test("foldSymbolState enforces asOfTick, alias timeline, knowing, and source precedence", () => {
    const atTick0 = foldSymbolState(prince, assertions, 0);
    expect(atTick0.effectiveName).toBe("沈砚");
    expect(atTick0.attributes.weapon).toBe("木杖");
    expect(atTick0.attributes.location).toBeUndefined();

    const atTick2 = foldSymbolState(prince, assertions, 2);
    expect(atTick2.effectiveName).toBe("灰衣客");
    expect(atTick2.attributes.location).toBe("城北破庙"); // override beats extracted at tick 2
    expect(atTick2.attributes.weapon).toBe("木杖"); // retracted override ignored
    expect(atTick2.knowing.secret_seal).toBe("suspects");
    expect(atTick2.knowing.secret_betrayer).toBe("misbelieves");
    expect(atTick2.recentEvents.every((e) => e.tick <= 2)).toBe(true);
    expect(atTick2.trajectory.originState).toContain("青石镇");
    expect(atTick2.trajectory.currentState).toBeTruthy();

    const atTick5 = foldSymbolState(prince, assertions, 5);
    expect(atTick5.effectiveName).toBe("沈世子");
    expect(atTick5.attributes.location).toBe("皇城大殿");
  });

  test("buildMacroMap filters future ticks, warns against Local Climax Syndrome, tracks loops & dormant motifs", () => {
    const doc1 = makeDoc({
      docId: "ch1",
      tick: 1,
      title: "第一章 雨夜初逢",
      frontmatter: { phase: "accumulate", tension: 0.25, time_expr: "霜月五日" },
      spans: [
        makeSpan("ch1", 0, "私密大纲：这里藏着未来反转剧透", { isPrivate: true }),
        makeSpan("ch1", 1, "秋雨敲打客栈窗棂，半枚碎玉坠在桌角微光闪烁。"),
      ],
    });
    const doc2 = makeDoc({
      docId: "ch2",
      tick: 2,
      title: "第二章 暗潮",
      frontmatter: { phase: "accumulate", tension: 0.3, time_expr: "次日" },
      spans: [makeSpan("ch2", 0, "灰衣客默然饮茶，未提旧事。")],
    });
    const doc3Future = makeDoc({
      docId: "ch3",
      tick: 3,
      title: "第三章 未来决战",
      frontmatter: { phase: "climax", tension: 0.95, time_expr: "两日前" },
      spans: [makeSpan("ch3", 0, "未来章节的剧透内容")],
    });

    const mapAt2 = buildMacroMap({
      workspaceId: "ws1",
      asOfTick: 2,
      northStar: "在克制与暗流中揭开旧朝真相",
      docs: [doc1, doc2, doc3Future],
      symbols: [prince, jadeMotif],
      assertions,
    });

    expect(mapAt2.chapters).toHaveLength(2);
    expect(mapAt2.chapters.map((c) => c.docId)).toEqual(["ch1", "ch2"]);
    // Private span must NEVER leak into chapter summary
    expect(mapAt2.chapters[0].summary).not.toContain("私密大纲");
    expect(mapAt2.chapters[0].summary).toContain("秋雨敲打客栈窗棂");
    // Local Climax Syndrome warning present in accumulate phase
    expect(mapAt2.currentPhaseAdvice).toContain("Local Climax Syndrome");
    // Open loop is still open at tick 2 (resolved at tick 4 is invisible)
    const jadeLoop = mapAt2.openLoops.find((l) => l.id === "loop_jade");
    expect(jadeLoop?.status).toBe("open");
    // Dormant motif last seen at tick 1 when asOfTick is 2 (>= 1 tick ago)
    const dormantJade = mapAt2.dormantMotifs.find((m) => m.symbolId === "sym_jade");
    expect(dormantJade).toBeDefined();
    expect(dormantJade?.lastSeenTick).toBe(1);
    expect(dormantJade?.sampleQuote).toContain("碎玉坠");
    // No temporal contradiction at tick 2 (contradictory doc3 is > asOfTick)
    expect(mapAt2.temporalContradictions).toHaveLength(0);

    // At tick 3, doc3's backward time_expr ("两日前") IS detected
    const mapAt3 = buildMacroMap({
      workspaceId: "ws1",
      asOfTick: 3,
      northStar: "测试",
      docs: [doc1, doc2, doc3Future],
      symbols: [prince, jadeMotif],
      assertions,
    });
    expect(mapAt3.temporalContradictions).toHaveLength(1);
    expect(mapAt3.temporalContradictions[0].docId).toBe("ch3");
  });
});

describe("lexical-tokens & alias-expanded BM25", () => {
  test("extracts CJK unigrams/bigrams and Latin tokens deterministically and expands active aliases without future leakage", async () => {
    const tokens = extractSearchTokens("玄铁断剑与 OldHarbor 01");
    expect(tokens).toContain("玄铁");
    expect(tokens).toContain("断剑");
    expect(tokens).toContain("oldharbor");
    expect(tokens).toContain("01");

    const openSym: SymbolNode = {
      id: "sym_blade",
      workspaceId: "ws1",
      kind: "item",
      canonicalName: "青玉玦",
      aliases: [
        { alias: "残玉", fromTick: 1 },
        { alias: "皇陵印信", fromTick: 4 },
      ],
      secretTier: "open",
      description: "旧朝信物",
      attributes: {},
    };

    const secretSym: SymbolNode = {
      id: "sym_hidden",
      workspaceId: "ws1",
      kind: "character",
      canonicalName: "萧承昭",
      aliases: [{ alias: "灰衣客", fromTick: 1 }],
      secretTier: "top_secret",
      description: "隐姓埋名",
      attributes: {},
    };

    // At maxTick=2: open symbol expands active alias ("残玉"), NOT future alias ("皇陵印信")
    const expandedOpen = expandQueryWithActiveAliases("青玉玦", [openSym, secretSym], 2);
    expect(expandedOpen).toContain("残玉");
    expect(expandedOpen).not.toContain("皇陵");

    // Secret alias query MUST NOT expand into top_secret canonicalName
    const expandedSecret = expandQueryWithActiveAliases("灰衣客", [openSym, secretSym], 2);
    expect(expandedSecret).toContain("灰衣");
    expect(expandedSecret).not.toContain("承昭");

    // Verify end-to-end alias-expanded BM25 recall on both SQLite and InMemory
    for (const idx of [
      new SqliteIndexAdapter(":memory:", { workspaceId: "ws_alias" }),
      new InMemoryIndexAdapter({ workspaceId: "ws_alias" }),
    ]) {
      try {
        await idx.upsertSymbol(openSym);
        await idx.upsertDocument(
          makeDoc({
            docId: "ch1",
            tick: 1,
            title: "第一章",
            spans: [makeSpan("ch1", 0, "他贴身藏着一枚温热的残玉。")],
          }),
        );
        const hits = await idx.searchAsOf("青玉玦", { maxTick: 2 });
        expect(hits.length).toBeGreaterThanOrEqual(1);
        expect(hits[0].docId).toBe("ch1");
        expect(hits[0].bm25Rank).toBe(1);
      } finally {
        await idx.close();
      }
    }
  });
});

describe("SqliteIndexAdapter & InMemoryIndexAdapter 0% future leakage", () => {
  const docs = [
    makeDoc({
      docId: "ch1",
      tick: 1,
      title: "第一章",
      spans: [makeSpan("ch1", 0, "雨夜客栈里，灰衣客放下青瓷茶盏，一言不发。")],
    }),
    makeDoc({
      docId: "ch2",
      tick: 2,
      title: "第二章",
      spans: [makeSpan("ch2", 0, "阿青在渡口遇见老船夫，打听南渡船期与青瓷茶盏。")],
    }),
    makeDoc({
      docId: "ch3",
      tick: 3,
      title: "第三章",
      spans: [
        makeSpan(
          "ch3",
          0,
          "星陨玉佩密室真相骤然揭晓，quantum_codex_reveal 照亮整个地宫。",
        ),
      ],
    }),
    makeDoc({
      docId: "ch4",
      tick: 4,
      title: "第四章",
      spans: [makeSpan("ch4", 0, "星陨玉佩密室真相传遍京城，青瓷茶盏也碎成粉末。")],
    }),
  ];

  test("SqliteIndexAdapter.searchAsOf guarantees 0% future-tick leakage", async () => {
    const idx = new SqliteIndexAdapter(":memory:", { workspaceId: "ws_sql" });
    try {
      for (const d of docs) {
        await idx.upsertDocument(d);
      }

      // Exact unique keyword that ONLY exists in tick 3 & 4 must return ZERO hits at maxTick 2
      const leakedCn = await idx.searchAsOf("星陨玉佩密室真相", { maxTick: 2 });
      expect(leakedCn.every((h) => h.tick <= 2)).toBe(true);
      expect(leakedCn.some((h) => h.text.includes("星陨玉佩密室真相"))).toBe(false);

      const leakedEn = await idx.searchAsOf("quantum_codex_reveal", { maxTick: 2 });
      expect(leakedEn).toHaveLength(0);

      // Shared term present in tick 1, 2, 4 must NEVER return tick 4 when maxTick is 2
      const sharedAt2 = await idx.searchAsOf("青瓷茶盏", { maxTick: 2, limit: 10 });
      expect(sharedAt2.length).toBeGreaterThanOrEqual(2);
      expect(sharedAt2.every((h) => h.tick <= 2)).toBe(true);
      expect(sharedAt2.some((h) => h.docId === "ch4")).toBe(false);

      // Querying at maxTick 3 now finds tick 3 (and still never tick 4!)
      const at3 = await idx.searchAsOf("星陨玉佩密室真相", { maxTick: 3 });
      expect(at3.length).toBeGreaterThanOrEqual(1);
      expect(at3[0].docId).toBe("ch3");
      expect(at3[0].bm25Rank).toBe(1);
      expect(at3.every((h) => h.tick <= 3)).toBe(true);
      expect(at3.some((h) => h.docId === "ch4")).toBe(false);

      // docId filter works strictly
      const docOnly = await idx.searchAsOf("青瓷茶盏", { maxTick: 4, docId: "ch1" });
      expect(docOnly.every((h) => h.docId === "ch1")).toBe(true);
    } finally {
      await idx.close();
    }
  });

  test("InMemoryIndexAdapter.searchAsOf guarantees 0% future-tick leakage", async () => {
    const idx = new InMemoryIndexAdapter({ workspaceId: "ws_mem" });
    for (const d of docs) {
      await idx.upsertDocument(d);
    }

    const leakedEn = await idx.searchAsOf("quantum_codex_reveal", { maxTick: 2 });
    expect(leakedEn).toHaveLength(0);

    const sharedAt2 = await idx.searchAsOf("青瓷茶盏", { maxTick: 2 });
    expect(sharedAt2.length).toBeGreaterThanOrEqual(2);
    expect(sharedAt2.every((h) => h.tick <= 2)).toBe(true);

    const at3 = await idx.searchAsOf("星陨玉佩密室真相", { maxTick: 3 });
    expect(at3[0].docId).toBe("ch3");
    expect(at3.every((h) => h.tick <= 3)).toBe(true);
  });

  test("rebuildIndexFromStorage preserves human override assertions 100% after cache wipe", async () => {
    const overrideAssertion: BiTemporalAssertion = {
      id: "ovr_1",
      workspaceId: "ws_test",
      subjectIds: ["sym_hero"],
      predicate: "eye_color",
      value: "琥珀色（人工覆写）",
      tick: 1,
      source: "override",
      confidence: 1,
      status: "active",
      quote: "人工台账确认",
    };

    const storage = makeMockStorage({
      manuscripts: {
        "01-arrival.md": "第一章正文：沈砚步入渡口。",
        "02-storm.md": "第二章正文：暴雨倾盆而下。",
      },
      canon: {
        "characters.md": "hero: 沈砚",
      },
      assertions: [overrideAssertion],
    });

    const parseDoc = (docId: string, path: string, raw: string, tick: number): ParsedDocument =>
      makeDoc({
        docId,
        tick,
        title: docId,
        spans: [makeSpan(docId, 0, raw)],
      });

    const parseCanon = (_files: Array<{ path: string; content: string }>) => ({
      symbols: [
        {
          id: "sym_hero",
          workspaceId: "ws_test",
          kind: "character" as const,
          canonicalName: "沈砚",
          aliases: [],
          secretTier: "open" as const,
          description: "主角",
          attributes: { eye_color: "黑色" },
        },
      ],
      assertions: [
        {
          id: "canon_eye",
          workspaceId: "ws_test",
          subjectIds: ["sym_hero"],
          predicate: "eye_color",
          value: "墨黑（设定集）",
          tick: 1,
          source: "canon" as const,
          confidence: 1,
          status: "active" as const,
        },
      ],
    });

    const idx = new SqliteIndexAdapter(":memory:", { workspaceId: "ws_test" });
    try {
      const first = await rebuildIndexFromStorage(idx, storage, parseDoc, parseCanon);
      expect(first).toEqual({ documentCount: 2, symbolCount: 1, assertionCount: 2 });

      // Simulate `rm -rf .typibook/cache/index.sqlite` by clearing and rebuilding
      await idx.clearAll();
      expect(await idx.listDocuments()).toHaveLength(0);
      expect(await idx.listAssertions()).toHaveLength(0);

      const rebuilt = await rebuildIndexFromStorage(idx, storage, parseDoc, parseCanon);
      expect(rebuilt).toEqual({ documentCount: 2, symbolCount: 1, assertionCount: 2 });

      const folded = await idx.foldSymbolStateAsOf("sym_hero", 2);
      expect(folded).not.toBeNull();
      expect(folded!.attributes.eye_color).toBe("琥珀色（人工覆写）");
      expect((await idx.listAssertions({ source: "override" })).length).toBe(1);
    } finally {
      await idx.close();
    }
  });

  test("rolling chapter digests enforce 0% future leakage, precedence, and deleteDocument cleanup on SQLite & InMemory", async () => {
    const adapters = [
      new SqliteIndexAdapter(":memory:", { workspaceId: "ws_digest" }),
      new InMemoryIndexAdapter({ workspaceId: "ws_digest" }),
    ];

    const docWithFm = makeDoc({
      docId: "ch1",
      tick: 1,
      title: "第一章",
      frontmatter: { summary: "作者手写精炼摘要" },
      spans: [makeSpan("ch1", 0, "开篇正文第一句。")],
    });
    const docWithDigest = makeDoc({
      docId: "ch2",
      tick: 2,
      title: "第二章",
      spans: [
        makeSpan("ch2", 0, "第二章开端下雨了。"),
        makeSpan("ch2", 1, "第二章结尾发现了旧账本。"),
      ],
    });
    const docFuture = makeDoc({
      docId: "ch3",
      tick: 3,
      title: "第三章",
      spans: [makeSpan("ch3", 0, "未来章节剧透：真凶现身。")],
    });

    for (const idx of adapters) {
      try {
        await idx.upsertDocument(docWithFm);
        await idx.upsertDocument(docWithDigest);
        await idx.upsertDocument(docFuture);

        await idx.upsertChapterDigest({
          docId: "ch1",
          workspaceId: "ws_digest",
          tick: 1,
          contentHash: docWithFm.meta.contentHash,
          digest: "被人工摘要覆盖的结算摘要",
          keyBeats: ["节拍A"],
          source: "checkpoint_agent",
          updatedAt: "2026-12-31T00:00:00Z",
        });
        await idx.upsertChapterDigest({
          docId: "ch2",
          workspaceId: "ws_digest",
          tick: 2,
          contentHash: docWithDigest.meta.contentHash,
          digest: "雨夜发现关键旧账本，暗流进一步汇聚。",
          keyBeats: ["雨夜入屋", "发现旧账本"],
          source: "checkpoint_agent",
          updatedAt: "2026-12-31T00:00:00Z",
        });
        await idx.upsertChapterDigest({
          docId: "ch3",
          workspaceId: "ws_digest",
          tick: 3,
          contentHash: docFuture.meta.contentHash,
          digest: "未来剧透摘要：真凶正是掌柜。",
          keyBeats: ["真凶揭晓"],
          source: "checkpoint_agent",
          updatedAt: "2026-12-31T00:00:00Z",
        });

        // 0% future leakage in listChapterDigests(2) and computeMacroMap(2)
        const digestsAt2 = await idx.listChapterDigests(2);
        expect(digestsAt2.map((d) => d.docId)).toEqual(["ch1", "ch2"]);

        const macroAt2 = await idx.computeMacroMap(2, "北极星");
        expect(macroAt2.chapters).toHaveLength(2);
        // Precedence: frontmatter summary > checkpoint_agent digest
        expect(macroAt2.chapters[0].summary).toBe("作者手写精炼摘要");
        expect(macroAt2.chapters[0].digestSource).toBe("frontmatter");
        // Checkpoint agent digest used when frontmatter.summary absent
        expect(macroAt2.chapters[1].summary).toBe("雨夜发现关键旧账本，暗流进一步汇聚。");
        expect(macroAt2.chapters[1].digestSource).toBe("checkpoint_agent");
        expect(macroAt2.chapters[1].keyBeats).toEqual(["雨夜入屋", "发现旧账本"]);
        expect(JSON.stringify(macroAt2)).not.toContain("真凶正是掌柜");

        // deleteDocument removes doc, spans, search hits, and digest atomically
        await idx.deleteDocument("ch2");
        expect(await idx.getDocument("ch2")).toBeNull();
        expect(await idx.getChapterDigest("ch2")).toBeNull();
        const hits = await idx.searchAsOf("旧账本", { maxTick: 3 });
        expect(hits.some((h) => h.docId === "ch2")).toBe(false);
      } finally {
        await idx.close();
      }
    }
  });
});
