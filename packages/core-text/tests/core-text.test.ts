import { describe, expect, it } from "bun:test";
import {
  applyReverseSpanPatches,
  buildSpanPatchHunk,
  computeClauseDiff,
  computeContentHash,
  computeRep12Ratio,
  computeSimHash,
  countLiteraryWords,
  detectPeriodicLoop,
  normalizeText,
  parseDocument,
  parseFrontmatter,
  reconcileAnchors,
  runDeterministicHardGate,
  serializeDocument,
  simHashSimilarity,
  splitClauses,
  stripThinkTags,
  updateDocumentFrontmatter,
  verifyKeepSpans,
} from "../src/index";

describe("frontmatter", () => {
  it("parses and roundtrips YAML frontmatter including custom extra fields", () => {
    const raw = [
      "---",
      "title: 雨夜来客",
      "pov: 我",
      "time_expr: 1998年秋夜",
      "privacy: pseudonymize",
      "phase: accumulate",
      "tension: 0.65",
      "summary: 林渊在阁楼收到旧信。",
      "locked_spans:",
      "  - ch01:p0",
      "keep_spans:",
      "  - 铜钥匙",
      "tags:",
      "  - 悬疑",
      "  - 开篇",
      "custom_scene_code: S-01",
      "---",
      "",
      "窗外下着细雨，铜钥匙躺在旧信封旁。",
      "",
      "楼下传来三声缓慢的敲门声。",
    ].join("\n");

    const parsed = parseFrontmatter(raw);
    expect(parsed.frontmatter.title).toBe("雨夜来客");
    expect(parsed.frontmatter.pov).toBe("我");
    expect(parsed.frontmatter.privacy).toBe("pseudonymize");
    expect(parsed.frontmatter.phase).toBe("accumulate");
    expect(parsed.frontmatter.tension).toBe(0.65);
    expect(parsed.frontmatter.locked_spans).toEqual(["ch01:p0"]);
    expect(parsed.frontmatter.keep_spans).toEqual(["铜钥匙"]);
    expect(parsed.frontmatter.tags).toEqual(["悬疑", "开篇"]);
    expect(parsed.frontmatter.extra).toEqual({ custom_scene_code: "S-01" });

    // Exact offset invariant
    expect(parsed.frontmatterRaw + parsed.bodyText).toBe(raw);
    expect(raw.slice(parsed.bodyOffset)).toBe(parsed.bodyText);

    // Roundtrip serialization
    const serialized = serializeDocument(parsed.frontmatter, parsed.bodyText);
    const reparsed = parseFrontmatter(serialized);
    expect(reparsed.frontmatter).toEqual(parsed.frontmatter);
    expect(reparsed.bodyText).toBe(parsed.bodyText);
  });

  it("handles documents without frontmatter and updates frontmatter cleanly", () => {
    const raw = "没有前置元数据的正文第一段。\n\n正文第二段。";
    const parsed = parseFrontmatter(raw);
    expect(parsed.frontmatter).toEqual({});
    expect(parsed.frontmatterRaw).toBe("");
    expect(parsed.bodyOffset).toBe(0);
    expect(parsed.bodyText).toBe(raw);

    const updated = updateDocumentFrontmatter(raw, {
      title: "补加标题",
      phase: "advance",
      keep_spans: ["正文第一段"],
    });
    const after = parseFrontmatter(updated);
    expect(after.frontmatter.title).toBe("补加标题");
    expect(after.frontmatter.phase).toBe("advance");
    expect(after.frontmatter.keep_spans).toEqual(["正文第一段"]);
    expect(after.bodyText).toBe(raw);

    // Clearing a field via undefined
    const cleared = updateDocumentFrontmatter(updated, { phase: undefined });
    expect(parseFrontmatter(cleared).frontmatter.phase).toBeUndefined();
    expect(parseFrontmatter(cleared).frontmatter.title).toBe("补加标题");
  });
});

describe("span-anchor & parseDocument", () => {
  it("normalizes punctuation/whitespace, hashes deterministically, and counts literary words", () => {
    expect(normalizeText("  “你好，世界！” —— Hello, World... ")).toBe(
      "你好世界helloworld",
    );

    const h1 = computeContentHash("雨夜里的旧怀表");
    const h2 = computeContentHash("雨夜里的旧怀表");
    const h3 = computeContentHash("雨夜里的新怀表");
    expect(h1).toHaveLength(16);
    expect(h1).toMatch(/^[0-9a-f]{16}$/);
    expect(h1).toBe(h2);
    expect(h1).not.toBe(h3);

    expect(countLiteraryWords("窗外下着细雨。")).toBe(6);
    expect(countLiteraryWords("Hello, world! It's 2026.")).toBe(4);
    expect(countLiteraryWords("林渊打开了 TypeScript 编辑器，写了 100 行。")).toBe(13);
  });

  it("computes CJK bigram + Latin word SimHash with high similarity for minor edits", () => {
    const a =
      "林渊推开阁楼沉重的木门，雨丝顺着斑驳的窗棂飘进来，打湿了桌角那封泛黄的旧信。";
    const b =
      "林渊推开阁楼沉重的木门，细雨顺着斑驳的窗棂飘进来，打湿了桌角那封发黄的旧信。";
    const unrelated =
      "海港午后的汽笛声划破蓝天，几名水手正合力将沉重的铁锚缓缓吊上甲板。";

    const simA = computeSimHash(a);
    const simB = computeSimHash(b);
    const simC = computeSimHash(unrelated);

    expect(simA).toMatch(/^[0-9a-f]{16}$/);
    expect(simHashSimilarity(simA, simA)).toBe(1);
    expect(simHashSimilarity(simA, simB)).toBeGreaterThanOrEqual(0.75);
    expect(simHashSimilarity(simA, simC)).toBeLessThan(0.7);
  });

  it("parses spans with exact offsets, private blocks, locked_spans, and keep_spans", () => {
    const raw = [
      "---",
      "title: 密室手记",
      "locked_spans:",
      "  - ch01:p0",
      "keep_spans:",
      "  - 银色怀表",
      "  - 阁楼暗门",
      "---",
      "",
      "第一段提到了银色怀表与阁楼暗门。",
      "",
      "<!-- private:start -->",
      "作者私密构思：凶手其实是当年的邮差。",
      "<!-- private:end -->",
      "",
      ":::private",
      "另一段以指令块标记的私密备忘。",
      ":::",
      "",
      "结尾段只剩下银色怀表的滴答声。",
    ].join("\n");

    const doc = parseDocument("ch01", "chapters/ch01.md", raw, 1, "2026-01-01T00:00:00Z");
    expect(doc.spans).toHaveLength(4);

    // Every span offset slices back to exact span text
    for (const span of doc.spans) {
      expect(raw.slice(span.startOffset, span.endOffset)).toBe(span.text);
    }

    expect(doc.spans[0].spanId).toBe("ch01:p0");
    expect(doc.spans[0].isPrivate).toBe(false);
    expect(doc.spans[0].lockedByHuman).toBe(true);
    expect(doc.spans[0].keepSpans).toEqual(["银色怀表", "阁楼暗门"]);
    expect(doc.spans[0].anchor.prevHash).toBe("");
    expect(doc.spans[0].anchor.nextHash).toBe(doc.spans[1].anchor.normHash);

    expect(doc.spans[1].isPrivate).toBe(true);
    expect(doc.spans[1].lockedByHuman).toBe(false);

    expect(doc.spans[2].isPrivate).toBe(true);

    expect(doc.spans[3].isPrivate).toBe(false);
    expect(doc.spans[3].keepSpans).toEqual(["银色怀表"]);
    expect(doc.spans[3].anchor.nextHash).toBe("");
    expect(doc.spans[3].anchor.prevHash).toBe(doc.spans[2].anchor.normHash);

    // Multi-paragraph private block marks every enclosed paragraph as private
    const multiPrivRaw = [
      "公开开场段。",
      "",
      "<!-- private:start -->",
      "",
      "私密第一段。",
      "",
      "私密第二段。",
      "",
      "<!-- private:end -->",
      "",
      "公开结尾段。",
    ].join("\n");
    const multiPrivDoc = parseDocument("ch01b", "ch01b.md", multiPrivRaw, 1);
    expect(multiPrivDoc.spans[0].isPrivate).toBe(false);
    expect(multiPrivDoc.spans[multiPrivDoc.spans.length - 1].isPrivate).toBe(false);
    const innerSpans = multiPrivDoc.spans.slice(1, -1);
    expect(innerSpans.length).toBeGreaterThanOrEqual(2);
    expect(innerSpans.every((s) => s.isPrivate)).toBe(true);
  });

  it("reconciles anchors for exact, moved, edited (SimHash), neighbor-relocated, and deleted spans", () => {
    const oldRaw = [
      "清晨的雾气笼罩着青石巷，早点铺已经升起白烟。",
      "林渊沿着潮湿的台阶走到码头，手里紧攥着一枚锈迹斑斑的铜钥匙，准备登上早班渡轮。",
      "这段将被完全删除：无关紧要的过场寒暄与天气预报。",
      "午后的阳光斜射进图书馆二楼，尘埃在光柱里缓慢浮沉。",
      "傍晚钟声敲响时，老邮差合上了最后一册寄件登记簿。",
    ].join("\n\n");

    const newRaw = [
      "新插入的开场白：故事开始于一场迟来的秋雨。",
      "清晨的雾气笼罩着青石巷，早点铺已经升起白烟。",
      "林渊沿着湿滑的台阶走到码头，手里紧攥着那枚锈迹斑斑的铜钥匙，准备登上早班渡轮。",
      "傍晚钟声敲响时，老邮差合上了最后一册寄件登记簿。",
      "午后的阳光斜射进图书馆二楼，尘埃在光柱里缓慢浮沉。",
    ].join("\n\n");

    const oldDoc = parseDocument("ch01", "ch01.md", oldRaw, 1);
    const newDoc = parseDocument("ch01", "ch01.md", newRaw, 2);

    const entries = reconcileAnchors(oldDoc.spans, newDoc.spans);
    expect(entries).toHaveLength(oldDoc.spans.length);

    // p0 shifted down to p1 -> exact via LCS
    expect(entries[0]).toEqual({
      oldSpanId: "ch01:p0",
      newSpanId: "ch01:p1",
      status: "exact",
      similarity: 1,
    });

    // p1 edited slightly -> relocated via SimHash >= 0.72
    expect(entries[1].oldSpanId).toBe("ch01:p1");
    expect(entries[1].newSpanId).toBe("ch01:p2");
    expect(entries[1].status).toBe("relocated");
    expect(entries[1].similarity).toBeGreaterThanOrEqual(0.72);

    // p2 deleted -> disconnected
    expect(entries[2]).toEqual({
      oldSpanId: "ch01:p2",
      newSpanId: null,
      status: "disconnected",
      similarity: 0,
    });

    // p3 and p4 swapped: one stays exact in LCS, the moved one is relocated with similarity 1
    const p3 = entries[3];
    const p4 = entries[4];
    expect(p3.newSpanId).toBe("ch01:p4");
    expect(p4.newSpanId).toBe("ch01:p3");
    const swapStatuses = [p3.status, p4.status].sort();
    expect(swapStatuses).toEqual(["exact", "relocated"]);
  });

  it("relocates a completely rewritten middle paragraph via neighbor hashes", () => {
    const oldDoc = parseDocument(
      "ch02",
      "ch02.md",
      "锚点前段：车站挂钟停在十一点半。\n\n原中段内容完全不同，提及旧书摊与煤油灯。\n\n锚点后段：列车缓缓驶入站台。",
      1,
    );
    const newDoc = parseDocument(
      "ch02",
      "ch02.md",
      "锚点前段：车站挂钟停在十一点半。\n\n全新改写的中段：海风卷着咸味扑向防波堤。\n\n锚点后段：列车缓缓驶入站台。",
      2,
    );

    const entries = reconcileAnchors(oldDoc.spans, newDoc.spans);
    expect(entries[0].status).toBe("exact");
    expect(entries[1].status).toBe("relocated");
    expect(entries[1].newSpanId).toBe("ch02:p1");
    expect(entries[2].status).toBe("exact");
  });
});

describe("clause-diff & reverse span patching", () => {
  it("splits clauses accurately while preserving full text byte-for-byte", () => {
    const sample =
      "他说：「今晚别出门。」随后关紧百叶窗，转身吹灭了油灯！Hello, world. Next sentence?";
    const clauses = splitClauses(sample);
    expect(clauses.join("")).toBe(sample);
    expect(clauses.length).toBeGreaterThanOrEqual(5);
    expect(clauses[1]).toBe("「今晚别出门。」");
  });

  it("highlights ONLY the 2 changed words in a 200-char Chinese paragraph", () => {
    const prefix =
      "深秋的夜风沿着老城区的青砖巷道一路向北吹去，路灯在积水里投下细碎摇晃的昏黄倒影，远处高架桥上偶尔驶过一辆亮着尾灯的货运卡车。";
    const oldClause = "林渊伸手推开阁楼那扇沉重的木门，";
    const newClause = "林渊伸手推开阁楼那扇斑驳的木门，";
    const suffix =
      "一股混杂着旧纸张与松节油的气味立刻扑面而来，墙角那只生锈的铁皮饼干盒依然原封不动地压在书堆最底层，仿佛十年前的那个雨夜从未真正离开过这座老房子。";

    const oldPara = `${prefix}${oldClause}${suffix}`;
    const newPara = `${prefix}${newClause}${suffix}`;
    expect(oldPara.length).toBeGreaterThan(140);

    const segments = computeClauseDiff(oldPara, newPara);

    // Exact reconstruction invariants
    const reconstructedOld = segments
      .filter((s) => s.op !== "insert")
      .map((s) => s.text)
      .join("");
    const reconstructedNew = segments
      .filter((s) => s.op !== "delete")
      .map((s) => s.text)
      .join("");
    expect(reconstructedOld).toBe(oldPara);
    expect(reconstructedNew).toBe(newPara);

    // Only the two changed characters ("沉重" -> "斑驳") should be marked delete/insert
    const deleted = segments.filter((s) => s.op === "delete");
    const inserted = segments.filter((s) => s.op === "insert");
    expect(deleted).toEqual([{ op: "delete", text: "沉重" }]);
    expect(inserted).toEqual([{ op: "insert", text: "斑驳" }]);

    // Single clause without punctuation also refines cleanly
    const singleSegs = computeClauseDiff("林渊推开沉重的木门", "林渊推开斑驳的木门");
    expect(singleSegs).toEqual([
      { op: "equal", text: "林渊推开" },
      { op: "delete", text: "沉重" },
      { op: "insert", text: "斑驳" },
      { op: "equal", text: "的木门" },
    ]);
  });

  it("applies reverse span patches preserving YAML frontmatter and untouched spans byte-for-byte", () => {
    const raw = [
      "---",
      "# author comment must survive byte-for-byte",
      "title:   保真测试  ",
      "keep_spans:",
      "  - 铜钥匙",
      "---",
      "",
      "第一段：保留原始缩进与标点——完全不动。",
      "",
      "第二段：桌上摆着铜钥匙与旧信封。",
      "",
      "第三段：窗外停着一辆黑色轿车。",
      "",
    ].join("\n");

    const doc = parseDocument("ch03", "ch03.md", raw, 1);
    const hunkReplace = buildSpanPatchHunk({
      hunkId: "h_replace_p1",
      span: doc.spans[1],
      mode: "replace",
      newText: "第二段：桌上只剩铜钥匙与半截蜡烛。",
    });
    const hunkInsert = buildSpanPatchHunk({
      hunkId: "h_insert_after_p0",
      span: doc.spans[0],
      mode: "insert_after",
      newText: "插入段：楼道里的声控灯忽然熄灭了。",
    });

    expect(hunkReplace.keepSpansVerified).toBe(true);
    expect(hunkReplace.missingKeepSpans).toEqual([]);

    // Deliberately pass hunks in ascending order to verify reverse sorting works
    const patched = applyReverseSpanPatches(doc, [hunkInsert, hunkReplace]);

    // Frontmatter preserved byte-for-byte (including comment and spacing!)
    expect(patched.startsWith(doc.frontmatterRaw)).toBe(true);
    // Untouched p0 and p2 preserved byte-for-byte, trailing EOF newline preserved
    expect(patched).toContain("第一段：保留原始缩进与标点——完全不动。\n\n插入段：楼道里的声控灯忽然熄灭了。");
    expect(patched).toContain("第二段：桌上只剩铜钥匙与半截蜡烛。\n\n第三段：窗外停着一辆黑色轿车。\n");
  });
});

describe("hard-gate", () => {
  it("strips well-formed <think> tags and flags unclosed/stray think leaks", () => {
    const cleanPaired = stripThinkTags("<think>先构思一下节奏</think>\n雨声渐小。");
    expect(cleanPaired.cleaned).toBe("雨声渐小。");
    expect(cleanPaired.thinkLeak).toBe(false);

    const unclosed = stripThinkTags("雨声渐小。<think>未闭合的思考内容");
    expect(unclosed.thinkLeak).toBe(true);

    const strayClose = stripThinkTags("意外泄漏的思考</think>雨声渐小。");
    expect(strayClose.thinkLeak).toBe(true);

    const gateLeak = runDeterministicHardGate("正文开头。<think>思考未结束");
    expect(gateLeak.passed).toBe(false);
    expect(gateLeak.thinkLeak).toBe(true);
    expect(gateLeak.reasons.length).toBeGreaterThan(0);
  });

  it("rejects high rep12 (>= 0.10), periodic loops, truncation, and missing keepSpans", () => {
    // 1. Short text rep12 = 0
    expect(computeRep12Ratio("这是一段很短的句子。")).toBe(0);

    // 2. High rep12 repetition
    const block =
      "林渊在漆黑的走廊尽头听见了一阵极其微弱却规律的金属敲击声，似乎来自地下室通风管道深处。";
    const repeatedText = `${block}${block}${block}${block}`;
    expect(computeRep12Ratio(repeatedText)).toBeGreaterThanOrEqual(0.1);

    const repReport = runDeterministicHardGate(repeatedText);
    expect(repReport.passed).toBe(false);
    expect(repReport.rep12Ratio).toBeGreaterThanOrEqual(0.1);

    // 3. Periodic loop (>= 3 consecutive repeats of 12..160 normalized chars)
    const unit = "风吹过空荡荡的旧站台留下回声";
    expect(detectPeriodicLoop(`${unit}${unit}`)).toBe(false);
    expect(detectPeriodicLoop(`开头正常叙述。${unit}${unit}${unit}结尾。`)).toBe(true);

    const loopReport = runDeterministicHardGate(`前面是正常描写。${unit}${unit}${unit}`);
    expect(loopReport.passed).toBe(false);
    expect(loopReport.periodicLoop).toBe(true);

    // 4. Truncation stopReason
    const truncReport = runDeterministicHardGate("窗外雨丝绵绵，灯光柔和。", {
      stopReason: "max_tokens",
    });
    expect(truncReport.passed).toBe(false);
    expect(truncReport.truncated).toBe(true);

    // 5. keepSpans survival vs alteration
    const keepOk = verifyKeepSpans("桌上放着那枚“银色、怀表”和旧地图。", ["银色怀表"]);
    expect(keepOk.passed).toBe(true);

    const keepFail = runDeterministicHardGate("桌上放着一枚金色怀表和旧地图。", {
      keepSpans: ["银色怀表", "旧地图"],
    });
    expect(keepFail.passed).toBe(false);
    expect(keepFail.keepSpansPassed).toBe(false);
    expect(keepFail.missingKeepSpans).toEqual(["银色怀表"]);

    // 6. Clean prose passes all checks
    const cleanProse =
      "深秋的暮色沉沉压在码头上空，林渊拎起帆布包走上木质栈桥。远处的信号灯在薄雾里一明一灭，潮水拍打着石阶，发出低沉而缓慢的回响。他摸了摸口袋里的银色怀表，确认表盖上的刻痕仍在。";
    const okReport = runDeterministicHardGate(cleanProse, {
      keepSpans: ["银色怀表"],
      stopReason: "end_turn",
    });
    expect(okReport.passed).toBe(true);
    expect(okReport.reasons).toEqual([]);
  });
});
