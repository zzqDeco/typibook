import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { createTypibookClient, type TypibookClient } from "@typibook/client-sdk";
import {
  GENRE_PACKS,
  InMemoryStorageAdapter,
  TypibookEngine,
  TypibookHttpServer,
} from "../src/index";
import { createFxRoleConfig } from "@typibook/acp-harness";

const REPO_ROOT = path.resolve(import.meta.dir, "../../..");

function copyDirSync(src: string, dest: string): void {
  fs.mkdirSync(dest, { recursive: true });
  for (const entry of fs.readdirSync(src, { withFileTypes: true })) {
    if (entry.name === "cache" || entry.name === "local") continue;
    const s = path.join(src, entry.name);
    const d = path.join(dest, entry.name);
    if (entry.isDirectory()) copyDirSync(s, d);
    else fs.copyFileSync(s, d);
  }
}

describe("TypibookEngine + TypibookHttpServer + ClientSDK integration", () => {
  let tmpRoot: string;
  let novelDir: string;
  let diaryDir: string;
  let engine: TypibookEngine;
  let server: TypibookHttpServer;
  let client: TypibookClient;

  beforeAll(async () => {
    tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), "typibook-engine-test-"));
    novelDir = path.join(tmpRoot, "jiangnan-rain-novel");
    diaryDir = path.join(tmpRoot, "winter-notes-collection");
    copyDirSync(path.join(REPO_ROOT, "examples", "jiangnan-rain-novel"), novelDir);
    copyDirSync(path.join(REPO_ROOT, "examples", "winter-notes-collection"), diaryDir);

    engine = new TypibookEngine({ defaultRuntime: "mock" });
    await engine.openLocalWorkspace(novelDir, { useMockRuntime: true });
    await engine.openLocalWorkspace(diaryDir, { useMockRuntime: true });

    // Also register a zero-disk cloud multi-tenant memory workspace in the exact same engine!
    const cloudStorage = new InMemoryStorageAdapter({
      config: {
        id: "cloud-essay-tenant",
        name: "云端随笔测试租户",
        genre: "essay",
        privacy: "public",
        transparencyMode: "authorial_irony",
        agents: { writer: createFxRoleConfig({ model: "gemini-3.5-flash-lite" }) },
      },
      manuscripts: {
        "001-论慢写作.md": "---\ntitle: 论慢写作\ntime_expr: 2026-12-20\n---\n\n慢下来的时候，文字才会显出自己的纹路。\n",
      },
    });
    await engine.registerWorkspace({ storage: cloudStorage, useMockRuntime: true });

    server = new TypibookHttpServer({ engine, port: 0 });
    const started = server.start();
    client = createTypibookClient({ baseUrl: started.url });
  });

  afterAll(async () => {
    server.stop();
    await engine.dispose();
    fs.rmSync(tmpRoot, { recursive: true, force: true });
  });

  test("exposes all 4 genre packs with genre-appropriate linting & privacy defaults", () => {
    expect(GENRE_PACKS["long-fiction"].enableBlindReader).toBe(true);
    expect(GENRE_PACKS["long-fiction"].enableFactContradictionLint).toBe(true);
    expect(GENRE_PACKS.essay.enableFactContradictionLint).toBe(false);
    expect(GENRE_PACKS.diary.defaultPrivacy).toBe("pseudonymize");
    expect(GENRE_PACKS.diary.enableQualityScoreCritic).toBe(false);
  });

  test("serves local FS and cloud memory workspaces side-by-side over decoupled HTTP SDK", async () => {
    const health = await client.getHealth();
    expect(health.ok).toBe(true);

    const workspaces = await client.listWorkspaces();
    expect(workspaces.length).toBe(3);
    expect(workspaces.find((w) => w.id === "jiangnan-rain-novel")?.storageKind).toBe("local_fs");
    expect(workspaces.find((w) => w.id === "cloud-essay-tenant")?.storageKind).toBe("memory");
  });

  test("supports As-Of chapter slider showing state evolution from tick 1 to tick 3", async () => {
    const snap1 = await client.getAsOfSnapshot("jiangnan-rain-novel", 1);
    const snap3 = await client.getAsOfSnapshot("jiangnan-rain-novel", 3);

    expect(snap1.macroMap.chapters.length).toBe(1);
    expect(snap3.macroMap.chapters.length).toBe(3);

    const shenAt1 = snap1.states.find((s) => s.symbol.id === "shen-que");
    const shenAt3 = snap3.states.find((s) => s.symbol.id === "shen-que");
    expect(shenAt1?.attributes.silver).toBe("10两");
    expect(shenAt1?.attributes.location).toBe("青石渡口");
    expect(shenAt3?.attributes.location).toBe("巷尾旧书铺");
  });

  test("streams writer task via SSE, creates Proposal without touching disk, accepts and reverts cleanly", async () => {
    const ch3Path = path.join(novelDir, "manuscript", "003-暗潮微澜.md");
    const originalBytes = fs.readFileSync(ch3Path, "utf8");

    const seenEvents: string[] = [];
    const streamRes = await client.streamWriterTask(
      "jiangnan-rain-novel",
      {
        docId: "003-暗潮微澜",
        instruction: "延续廊下对峙的克制氛围，让沈阙借伞面枯叶不动声色转移话题",
        mode: "insert_after",
        runtimeOverride: "mock",
      },
      (ev) => seenEvents.push(ev.type),
    );

    expect(seenEvents).toContain("proposal_ready");
    expect(seenEvents).toContain("done");
    expect(streamRes.proposals.length).toBeGreaterThanOrEqual(1);
    const proseProposal = streamRes.proposals.find((p) => p.kind === "prose_patch")!;
    expect(proseProposal.status).toBe("pending");
    expect(proseProposal.hardGateReport.passed).toBe(true);

    // BEFORE accept: disk manuscript MUST be 100% untouched!
    expect(fs.readFileSync(ch3Path, "utf8")).toBe(originalBytes);

    // Accept proposal -> atomic write
    const accepted = await client.acceptProposal("jiangnan-rain-novel", proseProposal.id);
    expect(accepted.proposal.status).toBe("accepted");
    expect(accepted.canRevert).toBe(true);
    expect(fs.readFileSync(ch3Path, "utf8")).not.toBe(originalBytes);

    // Revert -> byte-identical restoration!
    const reverted = await client.revertDocument("jiangnan-rain-novel", "003-暗潮微澜");
    expect(reverted).toBeTruthy();
    expect(fs.readFileSync(ch3Path, "utf8")).toBe(originalBytes);
  });

  test("runs checkpoint extraction, QuoteVerifier, intentional ignore, blind reader, A/B compare, and cache rebuild", async () => {
    // Checkpoint + QuoteVerifier
    const chk = await client.runCheckpoint("jiangnan-rain-novel", {
      docId: "003-暗潮微澜",
      runtimeOverride: "mock",
    });
    expect(chk.traceId).toBeTruthy();
    expect(chk.diagnostics.every((d) => d.quoteVerified)).toBe(true);

    // Save a cliché phrase -> static linter detects -> ignore persists to decisions.jsonl
    const doc3 = await client.getDocument("jiangnan-rain-novel", "003-暗潮微澜");
    await client.saveDocument("jiangnan-rain-novel", "003-暗潮微澜", {
      rawText: `${doc3.rawText}\n\n空气仿佛静止，沈阙站在雨檐下没有作声。\n`,
    });
    const diags = await client.listDiagnostics("jiangnan-rain-novel", "003-暗潮微澜");
    const clicheDiag = diags.find((d) => d.rubric === "ai_cliche" && d.status === "active");
    expect(clicheDiag).toBeDefined();

    const ignored = await client.ignoreDiagnostic("jiangnan-rain-novel", clicheDiag!.id, {
      rationale: "刻意保留该停顿修辞",
    });
    expect(ignored.status).toBe("intentional_ignored");

    // Clean-Room Blind Reader
    const blind = await client.runBlindReader("jiangnan-rain-novel", {
      docId: "003-暗潮微澜",
      runtimeOverride: "mock",
    });
    expect(blind.guess.secretId).toBe("gray-traveler");
    expect(blind.traceId).toBeTruthy();

    // A/B Compare against identical compiled snapshot
    const ab = await client.runABCompare("jiangnan-rain-novel", {
      docId: "003-暗潮微澜",
      instruction: "写一句试探回应",
      mode: "insert_after",
      variantA: { label: "方案A", runtime: "mock", model: "gemini-3.5-flash-lite" },
      variantB: { label: "方案B", runtime: "mock", model: "gemini-4-carbon" },
    });
    expect(ab.proposalA?.kind).toBe("prose_patch");
    expect(ab.proposalB?.kind).toBe("prose_patch");
    expect(ab.traceIdA).not.toBe(ab.traceIdB);

    // Principle 1: rebuild preserves human overrides & ignore decisions!
    const rebuildRes = await client.rebuildIndex("jiangnan-rain-novel");
    expect(rebuildRes.ok).toBe(true);
    const afterSnap = await client.getAsOfSnapshot("jiangnan-rain-novel", 1);
    expect(afterSnap.states.find((s) => s.symbol.id === "shen-que")?.attributes.silver).toBe("10两");
    const afterDiags = await client.listDiagnostics("jiangnan-rain-novel", "003-暗潮微澜");
    expect(afterDiags.find((d) => d.stableKey === clicheDiag!.stableKey)?.status).toBe(
      "intentional_ignored",
    );
  });

  test("enforces 0-leakage privacy pseudonymization & private folding on winter-notes diary", async () => {
    const preview = await client.previewVaultMask(
      "winter-notes-collection",
      "在星河科技园遇见周明远，聊起旧书。",
    );
    expect(preview.masked).toBe("在北城园区遇见林先生，聊起旧书。");
    expect(preview.unmasked).toBe("在星河科技园遇见周明远，聊起旧书。");

    const streamRes = await client.streamWriterTask("winter-notes-collection", {
      docId: "002-2026-12-18-冬夜长谈",
      instruction: "补充一段关于周明远和星河科技园的冬夜收尾",
      mode: "insert_after",
      runtimeOverride: "mock",
    });
    expect(streamRes.traceId).toBeTruthy();

    const trace = await client.getTrace("winter-notes-collection", streamRes.traceId!);
    const briefJson = JSON.stringify(trace.compiledBrief);
    expect(briefJson).not.toContain("周明远");
    expect(briefJson).not.toContain("星河科技园");
    expect(briefJson).not.toContain("体检报告");
    expect(briefJson).toContain("林先生");
    expect(briefJson).toContain("北城园区");
  });
});
