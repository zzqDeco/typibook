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
import { createAcpRoleConfig } from "@typibook/acp-harness";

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
        agents: { writer: createAcpRoleConfig({ command: "custom-acp", args: ["acp"], model: "model-alpha" }) },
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
      variantA: { label: "方案A", runtime: "mock", model: "model-alpha" },
      variantB: { label: "方案B", runtime: "mock", model: "model-beta" },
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

  test("persists pending proposals, undo stacks, checkpoint diagnostics, and rolling digests across engine restarts", async () => {
    const restartDir = path.join(tmpRoot, "restart-novel");
    copyDirSync(path.join(REPO_ROOT, "examples", "jiangnan-rain-novel"), restartDir);
    const ch3Path = path.join(restartDir, "manuscript", "003-暗潮微澜.md");
    const originalCh3 = fs.readFileSync(ch3Path, "utf8");

    // Boot Engine 1: create pending proposal + create ch4 (without frontmatter summary) + run checkpoint
    const engine1 = new TypibookEngine({ defaultRuntime: "mock" });
    await engine1.openLocalWorkspace(restartDir, { useMockRuntime: true });

    const draft1 = await engine1.runWriterTask("jiangnan-rain-novel", {
      docId: "003-暗潮微澜",
      instruction: "续写一段雨夜微澜收尾",
      mode: "insert_after",
      runtimeOverride: "mock",
    });
    expect(draft1.proposal?.status).toBe("pending");
    const propId = draft1.proposal!.id;

    const ch4 = await engine1.createDocument("jiangnan-rain-novel", {
      title: "第四章 夜雨未歇",
      pov: "沈阙",
      timeExpr: "次日",
      initialBody:
        "长街尽头的灯笼被雨风吹得摇晃，沈阙攥紧袖中半截旧信纸，在巷口停下脚步。\n\n灰衣客并未现身，只留下一只倒扣在青石台阶上的素瓷杯。",
    });

    const chk1 = await engine1.runCheckpoint("jiangnan-rain-novel", {
      docId: ch4.meta.docId,
      runtimeOverride: "mock",
    });
    expect(chk1.chapterDigest).toBeDefined();
    expect(chk1.chapterDigest?.source).toBe("checkpoint_agent");

    const snap1 = await engine1.getAsOfSnapshot("jiangnan-rain-novel", ch4.meta.tick);
    const ch3Macro1 = snap1.macroMap.chapters.find((c) => c.docId === "003-暗潮微澜");
    const ch4Macro1 = snap1.macroMap.chapters.find((c) => c.docId === ch4.meta.docId);
    expect(ch3Macro1?.digestSource).toBe("frontmatter");
    expect(ch4Macro1?.digestSource).toBe("checkpoint_agent");
    expect(ch4Macro1?.summary).toBe(chk1.chapterDigest?.digest);

    await engine1.dispose();

    // Boot brand-new Engine 2 against the exact same folder
    const engine2 = new TypibookEngine({ defaultRuntime: "mock" });
    try {
      await engine2.openLocalWorkspace(restartDir, { useMockRuntime: true });

      // Pending proposal survived restart and can be accepted!
      const propsAfterRestart = await engine2.listProposals("jiangnan-rain-novel");
      expect(propsAfterRestart.some((p) => p.id === propId && p.status === "pending")).toBe(true);

      // Rolling chapter digest & non-rule checkpoint diagnostics survived restart!
      const snap2 = await engine2.getAsOfSnapshot("jiangnan-rain-novel", ch4.meta.tick);
      const ch4Macro2 = snap2.macroMap.chapters.find((c) => c.docId === ch4.meta.docId);
      expect(ch4Macro2?.digestSource).toBe("checkpoint_agent");
      expect(ch4Macro2?.summary).toBe(chk1.chapterDigest?.digest);

      const diags2 = await engine2.listDiagnostics("jiangnan-rain-novel", ch4.meta.docId);
      expect(diags2.some((d) => d.layer === "soft_critic" && d.status === "active")).toBe(true);

      const accepted = await engine2.acceptProposal("jiangnan-rain-novel", propId);
      expect(accepted.proposal.status).toBe("accepted");
      expect(accepted.canRevert).toBe(true);
      expect(fs.readFileSync(ch3Path, "utf8")).not.toBe(originalCh3);
    } finally {
      await engine2.dispose();
    }

    // Boot Engine 3 and verify undo stack (`canRevertDocIds`) ALSO survived restart!
    const engine3 = new TypibookEngine({ defaultRuntime: "mock" });
    try {
      const detail3 = await engine3.openLocalWorkspace(restartDir, { useMockRuntime: true });
      expect(detail3.canRevertDocIds).toContain("003-暗潮微澜");

      const rev = await engine3.revertDocument("jiangnan-rain-novel", "003-暗潮微澜");
      expect(rev.reverted).toBe(true);
      expect(fs.readFileSync(ch3Path, "utf8")).toBe(originalCh3);
    } finally {
      await engine3.dispose();
    }
  });

  test("live-syncs external editor changes with span anchor relocation over SSE without echoing self-writes", async () => {
    const watchDir = path.join(tmpRoot, "watch-novel");
    copyDirSync(path.join(REPO_ROOT, "examples", "jiangnan-rain-novel"), watchDir);
    const ch3Path = path.join(watchDir, "manuscript", "003-暗潮微澜.md");

    const watchEngine = new TypibookEngine({ defaultRuntime: "mock" });
    await watchEngine.openLocalWorkspace(watchDir, {
      useMockRuntime: true,
      watchFiles: true,
      watchDebounceMs: 25,
    });
    const watchServer = new TypibookHttpServer({ engine: watchEngine, port: 0 });
    const started = watchServer.start();
    const watchClient = createTypibookClient({ baseUrl: started.url });

    const abortController = new AbortController();
    const events: Array<{
      type: string;
      docId?: string;
      reconcileSummary?: { exact: number; relocated: number; disconnected: number };
    }> = [];

    let resolveConnected!: () => void;
    const connectedReady = new Promise<void>((resolve) => {
      resolveConnected = resolve;
    });

    let resolveExternalUpdate!: () => void;
    const externalUpdateReady = new Promise<void>((resolve) => {
      resolveExternalUpdate = resolve;
    });

    const subPromise = watchClient
      .subscribeWorkspaceEvents(
        "jiangnan-rain-novel",
        (ev) => {
          events.push({
            type: ev.type,
            docId: ev.docId,
            reconcileSummary: ev.reconcileSummary,
          });
          if (ev.type === "connected") resolveConnected();
          if (ev.type === "document_updated" && ev.docId === "003-暗潮微澜") {
            resolveExternalUpdate();
          }
        },
        abortController.signal,
      )
      .catch(() => {
        // Expected on abort
      });

    try {
      await connectedReady;

      // 1. Internal save via API must NOT emit a bogus external document_updated event
      const doc3Before = await watchClient.getDocument("jiangnan-rain-novel", "003-暗潮微澜");
      await watchClient.saveDocument("jiangnan-rain-novel", "003-暗潮微澜", {
        rawText: `${doc3Before.rawText}\n\n内部保存段落：雨声在檐角轻响。\n`,
      });
      await watchEngine.syncExternalChanges("jiangnan-rain-novel");
      expect(events.filter((e) => e.type === "document_updated")).toHaveLength(0);

      // 2. External editor (Obsidian / VS Code) prepends a new paragraph directly on disk!
      const currentRaw = fs.readFileSync(ch3Path, "utf8");
      const marker = "\n---\n";
      const fmEnd = currentRaw.indexOf(marker);
      const externalRaw =
        fmEnd !== -1
          ? `${currentRaw.slice(0, fmEnd + marker.length)}\n外部编辑器新增开篇段：雾气自河面悄然漫过长街。\n${currentRaw.slice(fmEnd + marker.length)}`
          : `外部编辑器新增开篇段：雾气自河面悄然漫过长街。\n\n${currentRaw}`;
      fs.writeFileSync(ch3Path, externalRaw, "utf8");

      // Wait for watcher (with deterministic fallback trigger in case CI container delays inotify)
      let fallbackTimer: ReturnType<typeof setTimeout> | null = null;
      try {
        await Promise.race([
          externalUpdateReady,
          new Promise<void>((resolve) => {
            fallbackTimer = setTimeout(() => {
              fallbackTimer = null;
              void watchEngine.syncExternalChanges("jiangnan-rain-novel").then(() => resolve());
            }, 400);
          }),
        ]);
      } finally {
        if (fallbackTimer) {
          clearTimeout(fallbackTimer);
          fallbackTimer = null;
        }
      }

      const updateEv = events.find(
        (e) => e.type === "document_updated" && e.docId === "003-暗潮微澜",
      );
      expect(updateEv).toBeDefined();
      expect((updateEv?.reconcileSummary?.relocated ?? 0) + (updateEv?.reconcileSummary?.exact ?? 0)).toBeGreaterThanOrEqual(3);

      const refreshedDoc = await watchClient.getDocument("jiangnan-rain-novel", "003-暗潮微澜");
      expect(refreshedDoc.spans[0].text).toContain("外部编辑器新增开篇段");
    } finally {
      abortController.abort();
      await subPromise;
      watchServer.stop();
      await watchEngine.dispose();
    }
  });

  test("initializes new local workspace, mounts idempotently, and exports privacy-safe Markdown bundle", async () => {
    const newBookDir = path.join(tmpRoot, "my-autumn-essay");
    const created = await client.initWorkspace({
      rootPath: newBookDir,
      name: "秋窗随笔集",
      genre: "essay",
      northStar: "在日常细微处写下克制的观察。",
      initialChapterTitle: "立秋听风",
    });

    expect(created.summary.name).toBe("秋窗随笔集");
    expect(created.summary.genre).toBe("essay");
    expect(created.summary.physicalRootPath).toBe(path.resolve(newBookDir));
    expect(created.documents).toHaveLength(1);
    expect(fs.existsSync(path.join(newBookDir, "typibook.yaml"))).toBe(true);
    expect(fs.existsSync(path.join(newBookDir, ".gitignore"))).toBe(true);
    expect(fs.existsSync(path.join(newBookDir, "canon", "north-star.md"))).toBe(true);
    expect(fs.existsSync(path.join(newBookDir, "manuscript", "001-立秋听风.md"))).toBe(true);

    // Mounting the same directory is idempotent
    const mountedAgain = await client.mountWorkspace({ rootPath: newBookDir });
    expect(mountedAgain.summary.id).toBe(created.summary.id);

    // Privacy-safe Markdown export strips <!-- private --> spans by default on winter-notes diary
    const cleanExport = await client.exportWorkspace("winter-notes-collection");
    expect(cleanExport.format).toBe("markdown_bundle");
    expect(cleanExport.documentCount).toBe(2);
    expect(cleanExport.markdown).toContain("# 冬日书简");
    expect(cleanExport.markdown).not.toContain("体检报告");

    // Explicit includePrivate: true retains private spans when requested
    const fullExport = await client.exportWorkspace("winter-notes-collection", {
      includePrivate: true,
    });
    expect(fullExport.markdown).toContain("体检报告");
  });

  test("persists heterogeneous per-role vendor-neutral ACP agent configs to typibook.yaml and reloads cleanly", async () => {
    const matrixDir = path.join(tmpRoot, "acp-matrix-book");
    const created = await client.initWorkspace({
      rootPath: matrixDir,
      name: "多代理协作集",
      genre: "long-fiction",
    });

    const updated = await client.updateSettings(created.summary.id, {
      agents: {
        writer: {
          agentId: "claude-writer",
          command: "claude-code-acp",
          args: [],
          provider: "anthropic",
          model: "claude-sonnet",
          trust: "cloud",
        },
        blind_reader: {
          agentId: "codex-blind",
          command: "codex",
          args: ["acp"],
          provider: "openai",
          model: "model-beta",
          trust: "local",
        },
      },
    });

    const updatedConfig = "config" in updated ? updated.config : updated;
    expect(updatedConfig.agents.writer?.command).toBe("claude-code-acp");
    expect(updatedConfig.agents.writer?.args).toEqual([]);
    expect(updatedConfig.agents.writer?.provider).toBe("anthropic");
    expect(updatedConfig.agents.writer?.model).toBe("claude-sonnet");
    expect(updatedConfig.agents.blind_reader?.command).toBe("codex");
    expect(updatedConfig.agents.blind_reader?.args).toEqual(["acp"]);
    expect(updatedConfig.agents.blind_reader?.trust).toBe("local");

    // Reload from disk in a fresh engine instance to verify YAML persistence
    const reloadEngine = new TypibookEngine({ defaultRuntime: "mock" });
    try {
      const reloaded = await reloadEngine.openLocalWorkspace(matrixDir, { useMockRuntime: true });
      expect(reloaded.config.agents.writer?.command).toBe("claude-code-acp");
      expect(reloaded.config.agents.writer?.model).toBe("claude-sonnet");
      expect(reloaded.config.agents.blind_reader?.command).toBe("codex");
      expect(reloaded.config.agents.blind_reader?.provider).toBe("openai");
    } finally {
      await reloadEngine.dispose();
    }
  });

  test("edits pure-text canon/north-star.md, canon/style.md, and canon/entities/*.md while preserving pending proposals", async () => {
    const canonDir = path.join(tmpRoot, "canon-studio-book");
    const created = await client.initWorkspace({
      rootPath: canonDir,
      name: "青灯旧事",
      genre: "long-fiction",
      initialChapterTitle: "第一章 雨巷旧灯",
    });
    const wsId = created.summary.id;
    const firstDocId = created.documents[0].docId;

    // Seed a paragraph containing a custom taboo phrase we will add via saveCanonDocs
    const docBefore = await client.getDocument(wsId, firstDocId);
    await client.saveDocument(wsId, firstDocId, {
      rawText: `${docBefore.rawText}\n\n窗外忽然刮起一阵刺骨寒风，桌上的青灯晃了晃。\n`,
    });

    // Create a pending proposal to verify canon mutations preserve transient session state!
    const draft = await client.streamWriterTask(wsId, {
      docId: firstDocId,
      instruction: "续写一句青灯细节",
      mode: "insert_after",
      runtimeOverride: "mock",
    });
    expect(draft.proposals.length).toBeGreaterThanOrEqual(1);
    const pendingPropId = draft.proposals[0].id;

    // 1. Read canon overview
    const initialCanon = await client.getCanon(wsId);
    expect(initialCanon.northStarMarkdown).toContain("青灯旧事");
    expect(initialCanon.entities).toHaveLength(0);

    // 2. Save north-star.md & style.md with a brand-new taboo phrase -> triggers static linter immediately
    const updatedDocsCanon = await client.saveCanonDocs(wsId, {
      northStarMarkdown: "# 青灯旧事 · 新主旨\n\n雨夜守灯，旧账难清。\n",
      styleMarkdown: [
        "---",
        "stance: 冷峻克制",
        "rhythm: 短句为主",
        "taboo_phrases:",
        "  - 刺骨寒风",
        "---",
        "",
        "> 檐水顺着青瓦滴进石槽。",
        "",
      ].join("\n"),
    });
    expect(updatedDocsCanon.parsedStyle.tabooPhrases).toContain("刺骨寒风");
    expect(fs.readFileSync(path.join(canonDir, "canon", "north-star.md"), "utf8")).toContain(
      "雨夜守灯",
    );

    const diagsAfterStyle = await client.listDiagnostics(wsId, firstDocId);
    expect(
      diagsAfterStyle.some(
        (d) => d.rubric === "ai_cliche" && d.quote.includes("刺骨寒风") && d.status === "active",
      ),
    ).toBe(true);

    // 3. Upsert a new canon entity -> writes canon/entities/lin-yan.md & appears in As-Of snapshot
    const afterUpsert = await client.upsertCanonEntity(wsId, {
      id: "lin-yan",
      name: "林砚",
      kind: "character",
      secretTier: "confidential",
      aliases: [{ alias: "林掌柜", fromTick: 1 }],
      description: "城南旧茶楼掌柜",
      originState: "守着半间漏雨茶楼",
      horizonTrend: "暗中传递盐政密信",
      maskPresentation: "整日拨弄残缺算盘的病弱掌柜",
      truth: "实为旧案唯一幸存证人",
      bodyNotes: "惯用左手提壶。",
    });
    expect(afterUpsert.entities).toHaveLength(1);
    expect(afterUpsert.entities[0].id).toBe("lin-yan");
    expect(afterUpsert.entities[0].aliases).toEqual([{ alias: "林掌柜", fromTick: 1 }]);
    expect(fs.existsSync(path.join(canonDir, "canon", "entities", "lin-yan.md"))).toBe(true);

    const snapWithEntity = await client.getAsOfSnapshot(wsId, 1);
    expect(snapWithEntity.states.some((s) => s.symbol.id === "lin-yan")).toBe(true);

    // 4. Delete canon entity -> removes disk file & cleans derived symbol while keeping pending proposal alive!
    const afterDelete = await client.deleteCanonEntity(wsId, "lin-yan");
    expect(afterDelete.entities).toHaveLength(0);
    expect(fs.existsSync(path.join(canonDir, "canon", "entities", "lin-yan.md"))).toBe(false);

    const snapAfterDelete = await client.getAsOfSnapshot(wsId, 1);
    expect(snapAfterDelete.states.some((s) => s.symbol.id === "lin-yan")).toBe(false);

    const proposalsAfterCanonOps = await client.listProposals(wsId);
    expect(
      proposalsAfterCanonOps.some((p) => p.id === pendingPropId && p.status === "pending"),
    ).toBe(true);

    // 5. Health exposes example hints & closeWorkspace cleanly unmounts a workspace
    const health = await client.getHealth();
    expect(Array.isArray(health.examples)).toBe(true);
    expect((health.examples ?? []).length).toBeGreaterThanOrEqual(2);

    const closed = await client.closeWorkspace(wsId);
    expect(closed.ok).toBe(true);
    const remaining = await client.listWorkspaces();
    expect(remaining.some((w) => w.id === wsId)).toBe(false);
  });

  test("enforces optional Bearer authToken and supports --desktop-sidecar handshake + stdin-EOF clean exit", async () => {
    const token = "sidecar-test-token-xyz";
    const authServer = new TypibookHttpServer({
      engine,
      port: 0,
      authToken: token,
    });
    const started = authServer.start();
    try {
      const unauthRes = await fetch(`${started.url}/api/v1/health`);
      expect(unauthRes.status).toBe(401);

      const wrongRes = await fetch(`${started.url}/api/v1/workspaces`, {
        headers: { Authorization: "Bearer wrong-token" },
      });
      expect(wrongRes.status).toBe(401);

      const authClient = createTypibookClient({
        baseUrl: started.url,
        headers: { Authorization: `Bearer ${token}` },
      });
      const h = await authClient.getHealth();
      expect(h.ok).toBe(true);
    } finally {
      authServer.stop();
    }

    // Spawn CLI in --desktop-sidecar mode with ephemeral port 0 + env token
    const cliPath = path.join(REPO_ROOT, "packages", "engine", "src", "cli.ts");
    const verProc = Bun.spawnSync([process.execPath, "run", cliPath, "--version"], {
      cwd: REPO_ROOT,
      stdout: "pipe",
      stderr: "pipe",
    });
    expect(verProc.exitCode).toBe(0);
    expect(verProc.stdout.toString("utf8").trim()).toMatch(/^typibook-engine \d+\.\d+\.\d+$/);

    const sidecarToken = "desktop-sidecar-secret-123";
    const proc = Bun.spawn(
      [process.execPath, "run", cliPath, "serve", "--host", "127.0.0.1", "--port", "0", "--desktop-sidecar"],
      {
        cwd: REPO_ROOT,
        stdin: "pipe",
        stdout: "pipe",
        stderr: "pipe",
        env: { ...process.env, TYPIBOOK_AUTH_TOKEN: sidecarToken },
      },
    );

    try {
      const reader = proc.stdout.getReader();
      const decoder = new TextDecoder();
      let buf = "";
      let readyPayload: { url: string; port: number } | null = null;
      const deadline = Date.now() + 8_000;

      while (!readyPayload && Date.now() < deadline) {
        const { value, done } = await reader.read();
        if (done) break;
        buf += decoder.decode(value, { stream: true });
        for (const line of buf.split(/\r?\n/)) {
          if (line.startsWith("TYPIBOOK_SIDECAR_READY ")) {
            readyPayload = JSON.parse(line.slice("TYPIBOOK_SIDECAR_READY ".length)) as {
              url: string;
              port: number;
            };
            break;
          }
        }
      }
      reader.releaseLock();

      expect(readyPayload).not.toBeNull();
      expect(readyPayload!.port).toBeGreaterThan(0);

      // Verify Bearer auth enforced on sidecar
      const denied = await fetch(`${readyPayload!.url}/api/v1/workspaces`);
      expect(denied.status).toBe(401);

      const allowed = await fetch(`${readyPayload!.url}/api/v1/workspaces`, {
        headers: { Authorization: `Bearer ${sidecarToken}` },
      });
      expect(allowed.status).toBe(200);
      expect(await allowed.json()).toEqual([]);

      // Closing stdin MUST trigger automatic clean shutdown (0 orphan processes)
      proc.stdin.end();
      const exitCode = await proc.exited;
      expect(exitCode).toBe(0);
    } finally {
      try {
        proc.kill();
      } catch {
        // Already exited cleanly
      }
    }
  });
});
