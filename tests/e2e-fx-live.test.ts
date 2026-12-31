import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { createTypibookClient, type TypibookClient } from "../packages/client-sdk/src/index";
import {
  detectAcpHarnessStatus,
  verifySandboxBlocksPath,
} from "../packages/acp-harness/src/index";
import { TypibookEngine, TypibookHttpServer } from "../packages/engine/src/index";

const REPO_ROOT = path.resolve(import.meta.dir, "..");
const LIVE_ACP_MODEL = process.env.TYPIBOOK_ACP_MODEL || undefined;
const LIVE_ACP_PROVIDER = process.env.TYPIBOOK_ACP_PROVIDER || undefined;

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

describe("Live ACP end-to-end verification (OS sandbox + HTTP MCP + Proposal + Privacy + Blind Reader)", () => {
  let tmpRoot: string;
  let novelDir: string;
  let diaryDir: string;
  let engine: TypibookEngine;
  let server: TypibookHttpServer;
  let client: TypibookClient;

  beforeAll(async () => {
    tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), "typibook-acp-live-"));
    novelDir = path.join(tmpRoot, "jiangnan-rain-novel");
    diaryDir = path.join(tmpRoot, "winter-notes-collection");
    copyDirSync(path.join(REPO_ROOT, "examples", "jiangnan-rain-novel"), novelDir);
    copyDirSync(path.join(REPO_ROOT, "examples", "winter-notes-collection"), diaryDir);

    engine = new TypibookEngine({ defaultRuntime: "acp" });
    await engine.openLocalWorkspace(novelDir, { useMockRuntime: false });
    await engine.openLocalWorkspace(diaryDir, { useMockRuntime: false });

    server = new TypibookHttpServer({ engine, port: 0 });
    const started = server.start();
    client = createTypibookClient({ baseUrl: started.url });
  });

  afterAll(async () => {
    server.stop();
    await engine.dispose();
    fs.rmSync(tmpRoot, { recursive: true, force: true });
  });

  test("1. verifies ACP CLI availability and macOS sandbox-exec blocks direct workspace reads", async () => {
    const status = await detectAcpHarnessStatus();
    expect(status.acpAvailable).toBe(true);
    expect(status.sandboxExecAvailable).toBe(true);

    const targetFile = path.join(novelDir, "manuscript", "003-暗潮微澜.md");
    const blocked = await verifySandboxBlocksPath(targetFile, novelDir);
    expect(blocked).toBe(true);
  });

  test(
    "2. live ACP writer uses Typibook HTTP MCP, produces verified Proposal without touching disk until accept, and reverts cleanly",
    async () => {
      const ch3Path = path.join(novelDir, "manuscript", "003-暗潮微澜.md");
      const originalDiskContent = fs.readFileSync(ch3Path, "utf8");

      const eventTypes: string[] = [];
      const streamRes = await client.streamWriterTask(
        "jiangnan-rain-novel",
        {
          docId: "003-暗潮微澜",
          instruction:
            "请先调用 get_compiled_workspace 读取上下文，再简短续写一段约80字的克制收尾（让沈阙看着伞骨上的枯叶不动声色回应灰衣客，严禁直呼萧承昭或太子），最后务必调用 submit_prose_proposal 提交提案。",
          mode: "insert_after",
          ...(LIVE_ACP_PROVIDER ? { provider: LIVE_ACP_PROVIDER } : {}),
          ...(LIVE_ACP_MODEL ? { model: LIVE_ACP_MODEL } : {}),
          effort: "low",
          runtimeOverride: "acp",
        },
        (ev) => eventTypes.push(ev.type),
      );

      expect(eventTypes).toContain("done");
      expect(streamRes.traceId).toBeTruthy();

      const proseProposal = streamRes.proposals.find((p) => p.kind === "prose_patch");
      expect(proseProposal).toBeDefined();
      expect(proseProposal!.status).toBe("pending");
      expect(proseProposal!.hardGateReport.passed).toBe(true);
      expect(proseProposal!.hunks.length).toBeGreaterThan(0);

      // Disk file MUST remain 100% untouched prior to human accept!
      expect(fs.readFileSync(ch3Path, "utf8")).toBe(originalDiskContent);

      // Accept -> atomic write
      const acceptRes = await client.acceptProposal("jiangnan-rain-novel", proseProposal!.id);
      expect(acceptRes.proposal.status).toBe("accepted");
      expect(acceptRes.canRevert).toBe(true);
      const updatedDiskContent = fs.readFileSync(ch3Path, "utf8");
      expect(updatedDiskContent).not.toBe(originalDiskContent);
      expect(updatedDiskContent).toContain(proseProposal!.hunks[0].newText.slice(0, 12));

      // Revert -> exact byte-for-byte restoration
      await client.revertDocument("jiangnan-rain-novel", "003-暗潮微澜");
      expect(fs.readFileSync(ch3Path, "utf8")).toBe(originalDiskContent);

      // Trace persisted on disk with OS sandbox enforcement & ACP wire frames
      const traceFile = path.join(
        novelDir,
        ".typibook",
        "cache",
        "traces",
        `${streamRes.traceId}.json`,
      );
      expect(fs.existsSync(traceFile)).toBe(true);
      const trace = await client.getTrace("jiangnan-rain-novel", streamRes.traceId!);
      expect(trace.sandboxMode).toBe("os_enforced");
      expect(trace.acpFrames.length).toBeGreaterThan(0);
    },
    120_000,
  );

  test(
    "3. live ACP on winter-notes diary guarantees 0 real-name / private-block leakage outbound and restores real names inbound",
    async () => {
      const streamRes = await client.streamWriterTask("winter-notes-collection", {
        docId: "002-2026-12-18-冬夜长谈",
        instruction:
          "请调用 get_compiled_workspace 后，用温和随笔语气续写两句话提到林先生与北城园区的冬夜归途，然后调用 submit_prose_proposal 提交。",
        mode: "insert_after",
        ...(LIVE_ACP_PROVIDER ? { provider: LIVE_ACP_PROVIDER } : {}),
        ...(LIVE_ACP_MODEL ? { model: LIVE_ACP_MODEL } : {}),
        effort: "low",
        runtimeOverride: "acp",
      });

      expect(streamRes.traceId).toBeTruthy();
      const trace = await client.getTrace("winter-notes-collection", streamRes.traceId!);
      const compiledSerialized = JSON.stringify(trace.compiledBrief);

      // ZERO real names or private diary content in outbound compiled payload!
      expect(compiledSerialized).not.toContain("周明远");
      expect(compiledSerialized).not.toContain("星河科技园");
      expect(compiledSerialized).not.toContain("体检报告");
      expect(compiledSerialized).toContain("林先生");

      const proseProposal = streamRes.proposals.find((p) => p.kind === "prose_patch");
      expect(proseProposal).toBeDefined();
      // If fx wrote the pseudonym "林先生" or "北城园区", verify inbound unmask restored real names!
      const proposedText = proseProposal!.hunks[0]?.newText ?? "";
      expect(proposedText).not.toContain("林先生");
      expect(proposedText).not.toContain("北城园区");
    },
    120_000,
  );

  test(
    "4. live ACP checkpoint linter & clean-room blind reader complete via scoped MCP with QuoteVerifier enforcement",
    async () => {
      const chk = await client.runCheckpoint("jiangnan-rain-novel", {
        docId: "003-暗潮微澜",
        ...(LIVE_ACP_PROVIDER ? { provider: LIVE_ACP_PROVIDER } : {}),
        ...(LIVE_ACP_MODEL ? { model: LIVE_ACP_MODEL } : {}),
        runtimeOverride: "acp",
      });
      expect(chk.traceId).toBeTruthy();
      expect(chk.diagnostics.every((d) => d.quoteVerified)).toBe(true);

      const blind = await client.runBlindReader("jiangnan-rain-novel", {
        docId: "003-暗潮微澜",
        ...(LIVE_ACP_PROVIDER ? { provider: LIVE_ACP_PROVIDER } : {}),
        ...(LIVE_ACP_MODEL ? { model: LIVE_ACP_MODEL } : {}),
        runtimeOverride: "acp",
      });
      expect(blind.traceId).toBeTruthy();
      expect(["certain", "strong", "slight", "no_idea"]).toContain(blind.guess.certainty);

      const blindTrace = await client.getTrace("jiangnan-rain-novel", blind.traceId);
      const blindSerialized = JSON.stringify(blindTrace.compiledBrief);
      // Clean-room blind reader MUST NEVER receive canon secret truths!
      expect(blindSerialized).not.toContain("萧承昭");
      expect(blindSerialized).not.toContain("废太子");
    },
    120_000,
  );
});
