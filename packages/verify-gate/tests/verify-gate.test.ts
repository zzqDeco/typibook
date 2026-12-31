import { describe, expect, it } from "bun:test";
import type {
  BiTemporalAssertion,
  DecisionRecord,
  PseudonymEntry,
  WorkspaceConfig,
  WorkspaceStoragePort,
} from "@typibook/contracts";
import {
  buildSpanPatchHunk,
  parseDocument,
  runDeterministicHardGate,
} from "@typibook/core-text";
import {
  applyDecisionsAndStaleness,
  computeDiagnosticStableKey,
  createIntentionalIgnoreDecision,
  ProposalManager,
  runStaticProseLinter,
  verifyAndFilterDiagnostics,
} from "../src/index";

function createMemoryStorage(
  initialManuscripts: Record<string, string>,
  workspaceId = "ws_test",
): WorkspaceStoragePort & {
  manuscripts: Map<string, string>;
  writeCount: number;
} {
  const manuscripts = new Map<string, string>(Object.entries(initialManuscripts));
  const canon = new Map<string, string>();
  const assertions: BiTemporalAssertion[] = [];
  const decisions: DecisionRecord[] = [];
  let vault: PseudonymEntry[] = [];
  let config: WorkspaceConfig = {
    id: workspaceId,
    name: "Test Workspace",
    genre: "long-fiction",
    privacy: "public",
    transparencyMode: "strict_masking",
    agents: {},
  };

  const storage = {
    workspaceId,
    storageKind: "memory" as const,
    manuscripts,
    writeCount: 0,

    async readConfig() {
      return config;
    },
    async writeConfig(next: WorkspaceConfig) {
      config = next;
    },
    async listManuscriptFiles() {
      return Array.from(manuscripts.keys());
    },
    async readManuscript(relativePath: string) {
      return manuscripts.get(relativePath) ?? null;
    },
    async writeManuscript(relativePath: string, content: string) {
      storage.writeCount += 1;
      manuscripts.set(relativePath, content);
    },
    async listCanonFiles() {
      return Array.from(canon.keys());
    },
    async readCanonFile(relativePath: string) {
      return canon.get(relativePath) ?? null;
    },
    async writeCanonFile(relativePath: string, content: string) {
      canon.set(relativePath, content);
    },
    async readAssertionsLedger() {
      return [...assertions];
    },
    async appendAssertionsLedger(items: BiTemporalAssertion[]) {
      assertions.push(...items);
    },
    async readDecisionsLedger() {
      return [...decisions];
    },
    async appendDecisionLedger(item: DecisionRecord) {
      decisions.push(item);
    },
    async readVaultEntries() {
      return [...vault];
    },
    async writeVaultEntries(entries: PseudonymEntry[]) {
      vault = [...entries];
    },
  };

  return storage;
}

describe("static-linter", () => {
  it("detects Chinese AI clichés, extra taboo phrases, POV drift outside dialogue, and rhythm stats", () => {
    const raw = [
      "---",
      "title: 试探",
      "pov: 我",
      "---",
      "",
      "不仅如此，他眼中闪过一丝犹豫，我不由得停住了脚步。",
      "",
      "「他心想这件事绝不能泄密，」老周压低声音说，\"她暗自思忖许久。\"",
      "",
      "对面的陈墨没有抬头，他心想这封信早该烧掉，而他不知道的是门外早已有人驻足。",
    ].join("\n");

    const doc = parseDocument("ch01", "chapters/ch01.md", raw, 1);
    const { diagnostics, rhythmStats } = runStaticProseLinter(doc, {
      extraTabooPhrases: ["压低声音"],
      workspaceId: "ws_1",
    });

    const cliches = diagnostics.filter((d) => d.rubric === "ai_cliche");
    expect(cliches.some((d) => d.quote.includes("不仅如此"))).toBe(true);
    expect(cliches.some((d) => d.quote.includes("眼中闪过一丝"))).toBe(true);
    expect(cliches.some((d) => d.quote.includes("不由得"))).toBe(true);
    expect(cliches.some((d) => d.quote.includes("压低声音"))).toBe(true);
    expect(cliches.every((d) => d.layer === "rule" && d.severity === "hint" && d.quoteVerified)).toBe(
      true,
    );

    // POV drift: must flag span 2 (narration) and NOT span 1 (inside dialogue quotes)
    const povDrifts = diagnostics.filter((d) => d.rubric === "pov_drift");
    expect(povDrifts.length).toBe(2);
    expect(povDrifts.every((d) => d.spanId === "ch01:p2" && d.severity === "warning")).toBe(
      true,
    );

    // Every emitted diagnostic quote also passes QuoteVerifier cleanly (even 3-char "不由得" / "他心想")
    const recheck = verifyAndFilterDiagnostics(
      diagnostics.map(({ quoteVerified: _q, stableKey: _k, ...rest }) => rest),
      doc,
    );
    expect(recheck.discardedHallucinations).toBe(0);
    expect(recheck.verified).toHaveLength(diagnostics.length);

    // Rhythm stats
    expect(rhythmStats.spanCount).toBe(3);
    expect(rhythmStats.avgSpanLength).toBeGreaterThan(20);
    expect(rhythmStats.dialogueRatio).toBeGreaterThan(0.15);
    expect(rhythmStats.dialogueRatio).toBeLessThan(0.6);

    // Disabling POV check suppresses pov_drift
    const disabled = runStaticProseLinter(doc, { disablePovCheck: true });
    expect(disabled.diagnostics.some((d) => d.rubric === "pov_drift")).toBe(false);

    // Works with English `pov: first-person` as well
    const fpDoc = parseDocument(
      "ch01_fp",
      "ch01_fp.md",
      "---\npov: first-person\n---\n\n她暗自思忖着今晚的脱身之计。",
      1,
    );
    const fpRes = runStaticProseLinter(fpDoc);
    expect(fpRes.diagnostics.some((d) => d.rubric === "pov_drift")).toBe(true);
  });
});

describe("quote-verifier", () => {
  it("verifies real quotes (including ±1 neighbor relocation) and discards 100% of hallucinations and short quotes", () => {
    const raw = [
      "---",
      "title: 码头",
      "---",
      "",
      "零号段：清晨的渡口飘着浓雾，铁链哗啦作响。",
      "",
      "一号段：林渊把银色怀表塞进大衣内袋，转身离开。",
      "",
      "二号段：汽笛拉响第三声时，船舷已经离岸三丈。",
      "",
      "三号段：岸边只剩下一个拎着雨伞的陌生人。",
    ].join("\n");

    const doc = parseDocument("ch02", "chapters/ch02.md", raw, 2);
    const now = "2026-01-01T00:00:00Z";

    const result = verifyAndFilterDiagnostics(
      [
        // 1. Valid exact quote in target span (even with punctuation difference)
        {
          id: "d1",
          workspaceId: "ws_1",
          docId: "ch02",
          spanId: "ch02:p1",
          layer: "fact_narrow",
          severity: "error",
          rubric: "continuity",
          quote: "银色怀表，塞进大衣内袋",
          message: "怀表在前章已遗失",
          status: "active",
          createdAt: now,
        },
        // 2. Valid quote actually in +1 adjacent span -> should relocate spanId to ch02:p2
        {
          id: "d2",
          workspaceId: "ws_1",
          docId: "ch02",
          spanId: "ch02:p1",
          layer: "soft_critic",
          severity: "hint",
          rubric: "rhythm",
          quote: "船舷已经离岸三丈",
          message: "距离描写与后文呼应",
          status: "active",
          createdAt: now,
        },
        // 2b. Valid quote actually in -1 adjacent span -> should relocate spanId to ch02:p0
        {
          id: "d2b",
          workspaceId: "ws_1",
          docId: "ch02",
          spanId: "ch02:p1",
          layer: "soft_critic",
          severity: "hint",
          rubric: "imagery",
          quote: "铁链哗啦作响",
          message: "声响意象清晰",
          status: "active",
          createdAt: now,
        },
        // 3. Too-short quote (< 4 normalized chars) -> discarded
        {
          id: "d3",
          workspaceId: "ws_1",
          docId: "ch02",
          spanId: "ch02:p1",
          layer: "soft_critic",
          severity: "hint",
          rubric: "wording",
          quote: "林渊，",
          message: "过短引用应丢弃",
          status: "active",
          createdAt: now,
        },
        // 4. Hallucinated quote not in document -> discarded
        {
          id: "d4",
          workspaceId: "ws_1",
          docId: "ch02",
          spanId: "ch02:p1",
          layer: "fact_narrow",
          severity: "error",
          rubric: "hallucination",
          quote: "林渊拔出左轮手枪指向船长",
          message: "幻觉诊断",
          status: "active",
          createdAt: now,
        },
        // 5. Quote in non-adjacent span (±2 away: p3 while targeting p0) -> discarded
        {
          id: "d5",
          workspaceId: "ws_1",
          docId: "ch02",
          spanId: "ch02:p0",
          layer: "fact_narrow",
          severity: "warning",
          rubric: "far_span",
          quote: "拎着雨伞的陌生人",
          message: "跨度过远",
          status: "active",
          createdAt: now,
        },
        // 6. Nonexistent spanId -> discarded
        {
          id: "d6",
          workspaceId: "ws_1",
          docId: "ch02",
          spanId: "ch02:p99",
          layer: "fact_narrow",
          severity: "error",
          rubric: "bad_span",
          quote: "铁链哗啦作响",
          message: "不存在的 spanId",
          status: "active",
          createdAt: now,
        },
      ],
      doc,
    );

    expect(result.discardedHallucinations).toBe(4);
    expect(result.verified).toHaveLength(3);

    expect(result.verified[0].id).toBe("d1");
    expect(result.verified[0].spanId).toBe("ch02:p1");
    expect(result.verified[0].quoteVerified).toBe(true);
    expect(result.verified[0].stableKey).toBe(
      computeDiagnosticStableKey("ch02", "fact_narrow", "continuity", "银色怀表，塞进大衣内袋"),
    );

    expect(result.verified[1].id).toBe("d2");
    expect(result.verified[1].spanId).toBe("ch02:p2");
    expect(result.verified[1].quoteVerified).toBe(true);

    expect(result.verified[2].id).toBe("d2b");
    expect(result.verified[2].spanId).toBe("ch02:p0");
    expect(result.verified[2].quoteVerified).toBe(true);
  });
});

describe("decision-ledger", () => {
  it("marks intentional ignores and detects stale diagnostics after manuscript edit", () => {
    const rawV1 = "第一段：不仅如此，夜色沉沉。\n\n第二段：他深吸一口气推开了铁门。";
    const docV1 = parseDocument("ch01", "chapters/ch01.md", rawV1, 1);
    const { diagnostics } = runStaticProseLinter(docV1, { workspaceId: "ws_1" });
    expect(diagnostics.length).toBe(2);

    const firstDiag = diagnostics.find((d) => d.quote.includes("不仅如此"))!;
    const secondDiag = diagnostics.find((d) => d.quote.includes("深吸一口气"))!;

    const ignoreDecision = createIntentionalIgnoreDecision(
      "ws_1",
      firstDiag,
      "此处有意保留口语衔接节奏",
    );
    expect(ignoreDecision.kind).toBe("intentional_ignore");
    expect(ignoreDecision.targetKey).toBe(firstDiag.stableKey);

    // Apply on V1 -> first is intentional_ignored, second stays active
    const projectedV1 = applyDecisionsAndStaleness(diagnostics, [ignoreDecision], docV1);
    expect(projectedV1.find((d) => d.id === firstDiag.id)?.status).toBe("intentional_ignored");
    expect(projectedV1.find((d) => d.id === secondDiag.id)?.status).toBe("active");

    // Author edits paragraph 2 to remove "深吸一口气"
    const rawV2 = "第一段：不仅如此，夜色沉沉。\n\n第二段：他抬手推开了沉重的铁门。";
    const docV2 = parseDocument("ch01", "chapters/ch01.md", rawV2, 2);

    const projectedV2 = applyDecisionsAndStaleness(diagnostics, [ignoreDecision], docV2);
    expect(projectedV2.find((d) => d.id === firstDiag.id)?.status).toBe("intentional_ignored");
    expect(projectedV2.find((d) => d.id === secondDiag.id)?.status).toBe("stale");
  });
});

describe("ProposalManager", () => {
  it("blocks proposals targeting human-locked spans or failing hard gate", async () => {
    const raw = [
      "---",
      "title: 锁定测试",
      "locked_spans:",
      "  - ch01:p0",
      "keep_spans:",
      "  - 铜钥匙",
      "---",
      "",
      "第零段已被作者人工锁定，不允许改写。",
      "",
      "第一段包含铜钥匙，可以被修订。",
    ].join("\n");

    const storage = createMemoryStorage({ "chapters/ch01.md": raw });
    const pm = new ProposalManager({ storage });
    const doc = parseDocument("ch01", "chapters/ch01.md", raw, 1);

    // 1. Targeting human-locked span -> rejected immediately
    const lockedHunk = buildSpanPatchHunk({
      span: doc.spans[0],
      mode: "replace",
      newText: "尝试擅自篡改锁定段落。",
    });
    const lockedProp = pm.createProseProposal({
      doc,
      hunks: [lockedHunk],
      title: "修改锁定段",
      agentId: "writer",
      traceId: "tr_1",
      hardGateReport: runDeterministicHardGate(lockedHunk.newText),
    });

    expect(lockedProp.status).toBe("rejected");
    expect(lockedProp.hardGateReport.passed).toBe(false);
    expect(lockedProp.hardGateReport.reasons.some((r) => r.includes("locked"))).toBe(true);

    const acceptLocked = await pm.acceptProposal(lockedProp.id);
    expect(acceptLocked.updatedDoc).toBeNull();
    expect(storage.writeCount).toBe(0);

    // 2. Failing hardGateReport (missing keepSpan) -> rejected immediately
    const badKeepText = "第一段丢失了关键物品，只剩空桌。";
    const badKeepHunk = buildSpanPatchHunk({
      span: doc.spans[1],
      mode: "replace",
      newText: badKeepText,
    });
    const badGateProp = pm.createProseProposal({
      doc,
      hunks: [badKeepHunk],
      title: "破坏 keep_spans 的提案",
      agentId: "writer",
      traceId: "tr_2",
      hardGateReport: runDeterministicHardGate(badKeepText, {
        keepSpans: doc.spans[1].keepSpans,
      }),
    });

    expect(badGateProp.status).toBe("rejected");
    expect(badGateProp.hardGateReport.keepSpansPassed).toBe(false);
    expect(badGateProp.hardGateReport.missingKeepSpans).toEqual(["铜钥匙"]);
  });

  it("supports selective hunk accept, 1-step atomic revert, and baselineHash conflict protection", async () => {
    const rawV0 = [
      "---",
      "title: 驿站之夜",
      "pov: 我",
      "---",
      "",
      "第一段：驿站屋檐下的风灯摇曳不定。",
      "",
      "第二段：掌柜低头拨弄着算盘珠子。",
      "",
      "第三段：门外雪势渐大，马蹄声由远及近。",
    ].join("\n");

    const storage = createMemoryStorage({ "chapters/ch01.md": rawV0 });
    const pm = new ProposalManager({ storage });
    const doc0 = parseDocument("ch01", "chapters/ch01.md", rawV0, 1);

    const hunkA = buildSpanPatchHunk({
      hunkId: "hunk_A",
      span: doc0.spans[0],
      mode: "replace",
      newText: "第一段：驿站屋檐下的风灯被北风吹得剧烈摇晃。",
    });
    const hunkB = buildSpanPatchHunk({
      hunkId: "hunk_B",
      span: doc0.spans[2],
      mode: "replace",
      newText: "第三段：门外暴雪骤降，急促的马蹄声直逼院门。",
    });

    const prop = pm.createProseProposal({
      doc: doc0,
      hunks: [hunkA, hunkB],
      title: "增强风雪氛围",
      macroAlignmentNote: "拉高紧张度以衔接下一章冲突",
      agentId: "writer",
      modelId: "mock-model",
      traceId: "tr_10",
      hardGateReport: runDeterministicHardGate(`${hunkA.newText}\n\n${hunkB.newText}`),
    });

    expect(prop.status).toBe("pending");
    expect(pm.listProposals()).toHaveLength(1);
    expect(pm.getProposal(prop.id)?.id).toBe(prop.id);

    // Selective accept: only hunk_A
    const acceptRes = await pm.acceptProposal(prop.id, ["hunk_A"]);
    expect(acceptRes.proposal.status).toBe("accepted");
    expect(acceptRes.canRevert).toBe(true);
    expect(acceptRes.updatedDoc).not.toBeNull();
    expect(acceptRes.updatedDoc!.spans[0].text).toBe(hunkA.newText);
    // Non-selected spans remain byte-identical!
    expect(acceptRes.updatedDoc!.spans[1].text).toBe(doc0.spans[1].text);
    expect(acceptRes.updatedDoc!.spans[2].text).toBe(doc0.spans[2].text);
    expect(acceptRes.updatedDoc!.frontmatterRaw).toBe(doc0.frontmatterRaw);

    // 1-step revert restores exact original manuscript
    expect(pm.canRevert("ch01")).toBe(true);
    const revertedDoc = await pm.revertLastAccept("ch01", "chapters/ch01.md", 1);
    expect(revertedDoc).not.toBeNull();
    expect(revertedDoc!.rawText).toBe(rawV0);
    expect(storage.manuscripts.get("chapters/ch01.md")).toBe(rawV0);
    expect(pm.getProposal(prop.id)?.status).toBe("reverted");
    expect(pm.canRevert("ch01")).toBe(false);

    // BaselineHash conflict protection: simulate external disk modification before accept
    const prop2 = pm.createProseProposal({
      doc: doc0,
      hunks: [hunkB],
      title: "二次风雪润色",
      agentId: "writer",
      traceId: "tr_11",
      hardGateReport: runDeterministicHardGate(hunkB.newText),
    });

    const externalRaw = rawV0.replace("算盘珠子", "账本页脚");
    storage.manuscripts.set("chapters/ch01.md", externalRaw);
    const writesBefore = storage.writeCount;

    const conflictRes = await pm.acceptProposal(prop2.id);
    expect(conflictRes.proposal.status).toBe("conflicted");
    expect(conflictRes.updatedDoc).toBeNull();
    expect(conflictRes.conflictReason).toContain("Baseline hash mismatch");
    // Disk MUST NOT be overwritten!
    expect(storage.writeCount).toBe(writesBefore);
    expect(storage.manuscripts.get("chapters/ch01.md")).toBe(externalRaw);

    // Outline proposal + rejectProposal
    const outlineProp = pm.createOutlineProposal({
      docId: "ch01",
      baselineHash: doc0.meta.contentHash,
      title: "前置揭露邮差身份的伏笔",
      outlineSuggestion: "在第二章末尾增加邮戳日期异常的细节。",
      agentId: "writer",
      traceId: "tr_12",
    });
    expect(outlineProp.kind).toBe("outline_adjustment");
    expect(outlineProp.status).toBe("pending");
    expect(pm.rejectProposal(outlineProp.id)?.status).toBe("rejected");
  });

  it("triages extracted assertions: emits fact_conflict against canon/override and optimistically accepts others", () => {
    const storage = createMemoryStorage({});
    const pm = new ProposalManager({ storage });

    const existing: BiTemporalAssertion[] = [
      {
        id: "a_canon_1",
        workspaceId: "ws_test",
        subjectIds: ["char_linyuan"],
        predicate: "handedness",
        value: "left",
        tick: 1,
        source: "canon",
        confidence: 1,
        status: "active",
      },
      {
        id: "a_canon_2",
        workspaceId: "ws_test",
        subjectIds: ["char_chenmo"],
        predicate: "alive",
        value: true,
        tick: 1,
        source: "canon",
        confidence: 1,
        status: "active",
      },
      {
        id: "a_override_2",
        workspaceId: "ws_test",
        subjectIds: ["char_chenmo"],
        predicate: "alive",
        value: false,
        tick: 3,
        source: "override",
        confidence: 1,
        status: "active",
      },
      {
        id: "a_extracted_only",
        workspaceId: "ws_test",
        subjectIds: ["char_linyuan"],
        predicate: "coat_color",
        value: "navy",
        tick: 2,
        source: "extracted",
        confidence: 0.8,
        status: "active",
      },
    ];

    const incoming: BiTemporalAssertion[] = [
      // 1. Conflicts with active canon ("left" vs "right") -> conflict proposal
      {
        id: "inc_1",
        workspaceId: "ws_test",
        subjectIds: ["char_linyuan"],
        predicate: "handedness",
        value: "right",
        tick: 4,
        quote: "林渊习惯性地用右手握笔",
        source: "extracted",
        confidence: 0.9,
        status: "active",
      },
      // 2. Conflicts with active override (alive=false vs alive=true) -> conflict proposal
      {
        id: "inc_2",
        workspaceId: "ws_test",
        subjectIds: ["char_chenmo"],
        predicate: "alive",
        value: true,
        tick: 4,
        quote: "陈墨推开酒馆大门走了进来",
        source: "extracted",
        confidence: 0.95,
        status: "active",
      },
      // 3. Agrees with active canon -> accepted optimistically
      {
        id: "inc_3",
        workspaceId: "ws_test",
        subjectIds: ["char_linyuan"],
        predicate: "handedness",
        value: "left",
        tick: 4,
        source: "extracted",
        confidence: 0.95,
        status: "active",
      },
      // 4. New predicate (not in canon/override) -> accepted optimistically
      {
        id: "inc_4",
        workspaceId: "ws_test",
        subjectIds: ["char_linyuan"],
        predicate: "coat_color",
        value: "charcoal",
        tick: 4,
        source: "extracted",
        confidence: 0.85,
        status: "active",
      },
    ];

    const { accepted, conflicts } = pm.triageExtractedAssertions(
      existing,
      incoming,
      "ch04",
      "hash_ch04",
      "checkpoint_linter",
      "tr_20",
    );

    expect(accepted.map((a) => a.id)).toEqual(["inc_3", "inc_4"]);
    expect(conflicts).toHaveLength(2);
    expect(conflicts.every((c) => c.kind === "fact_conflict" && c.status === "pending")).toBe(
      true,
    );
    expect(conflicts[0].conflictDetail?.existingAssertion.id).toBe("a_canon_1");
    expect(conflicts[0].conflictDetail?.incomingAssertion.id).toBe("inc_1");
    expect(conflicts[0].conflictDetail?.incomingAssertion.status).toBe("conflict_pending");

    // Override takes precedence over canon for char_chenmo.alive
    expect(conflicts[1].conflictDetail?.existingAssertion.id).toBe("a_override_2");
    expect(conflicts[1].conflictDetail?.incomingAssertion.id).toBe("inc_2");
  });

  it("exports and hydrates pending proposals, docTargets, and undoStacks across restarts", async () => {
    const rawV0 = [
      "---",
      "title: 持久化测试",
      "---",
      "",
      "第一段：雨滴落在青瓦上。",
      "",
      "第二段：灯芯微微一跳。",
    ].join("\n");

    const storage = createMemoryStorage({ "chapters/ch01.md": rawV0 });
    const pm1 = new ProposalManager({ storage });
    const doc0 = parseDocument("ch01", "chapters/ch01.md", rawV0, 1);

    const hunk = buildSpanPatchHunk({
      hunkId: "hunk_persist",
      span: doc0.spans[0],
      mode: "replace",
      newText: "第一段：细雨敲在湿冷的青瓦上，声音绵密。",
    });
    const prop = pm1.createProseProposal({
      doc: doc0,
      hunks: [hunk],
      title: "跨重启保留提案",
      agentId: "writer",
      traceId: "tr_persist",
      hardGateReport: runDeterministicHardGate(hunk.newText),
    });

    const exportedPending = pm1.exportState();
    expect(exportedPending.proposals).toHaveLength(1);
    expect(exportedPending.docTargets).toHaveLength(1);

    // Hydrate into a fresh ProposalManager simulating process restart
    const pm2 = new ProposalManager({ storage });
    pm2.hydrateState(exportedPending);
    expect(pm2.getProposal(prop.id)?.status).toBe("pending");
    expect(pm2.listRevertableDocIds()).toEqual([]);

    // Accept on pm2, export again, then revert on pm3!
    const accepted = await pm2.acceptProposal(prop.id);
    expect(accepted.proposal.status).toBe("accepted");
    expect(accepted.canRevert).toBe(true);
    expect(pm2.listRevertableDocIds()).toEqual(["ch01"]);

    const pm3 = new ProposalManager({ storage });
    pm3.hydrateState(pm2.exportState());
    expect(pm3.canRevert("ch01")).toBe(true);
    expect(pm3.listRevertableDocIds()).toEqual(["ch01"]);

    const reverted = await pm3.revertLastAccept("ch01", "chapters/ch01.md", 1);
    expect(reverted).not.toBeNull();
    expect(await storage.readManuscript("chapters/ch01.md")).toBe(rawV0);
    expect(pm3.getProposal(prop.id)?.status).toBe("reverted");
    expect(pm3.listRevertableDocIds()).toEqual([]);
  });
});
