import * as fs from "node:fs";
import * as path from "node:path";
import type {
  ABCompareResponse,
  AcceptProposalRequest,
  AcceptProposalResponse,
  AgentRoleConfig,
  AgentRuntimePort,
  AgentStreamEvent,
  AsOfSnapshotResponse,
  BiTemporalAssertion,
  BlindReaderGuess,
  CanonOverviewResponse,
  ChapterDigest,
  CompiledWorkspace,
  ContextTraceSnapshot,
  CreateDocumentRequest,
  CreateWorkspaceRequest,
  DerivedIndexPort,
  Diagnostic,
  ExampleWorkspaceHint,
  ExportWorkspaceResponse,
  HarnessStatus,
  IgnoreDiagnosticRequest,
  LedgerOverviewResponse,
  MediatedToolHandlers,
  MountWorkspaceRequest,
  ParsedDocument,
  Proposal,
  PseudonymEntry,
  ResolveConflictRequest,
  RunABCompareRequest,
  RunBlindReaderRequest,
  RunBlindReaderResponse,
  RunCheckpointRequest,
  RunCheckpointResponse,
  RunWriterTaskRequest,
  RuntimeMode,
  SaveCanonDocRequest,
  SaveDocumentRequest,
  ToggleSpanMetaRequest,
  TraceStorePort,
  UpdateWorkspaceSettingsRequest,
  UpsertCanonEntityRequest,
  VaultPreviewResponse,
  ViewToken,
  WorkspaceConfig,
  WorkspaceDetailResponse,
  WorkspaceStateCachePort,
  WorkspaceStateSnapshot,
  WorkspaceStoragePort,
  WorkspaceSummary,
  WorkspaceWatchEvent,
} from "@typibook/contracts";
import {
  buildSpanPatchHunk,
  computeContentHash,
  parseDocument,
  reconcileAnchors,
  runDeterministicHardGate,
  serializeDocument,
  updateDocumentFrontmatter,
} from "@typibook/core-text";
import {
  applyDecisionsAndStaleness,
  createIntentionalIgnoreDecision,
  ProposalManager,
  runStaticProseLinter,
  verifyAndFilterDiagnostics,
  type RawDiagnosticInput,
} from "@typibook/verify-gate";
import {
  InMemoryIndexAdapter,
  rebuildIndexFromStorage,
  SqliteIndexAdapter,
  synthesizeHeuristicChapterDigest,
} from "@typibook/core-index";
import {
  compileWorkspaceContext,
  InMemoryPseudonymVault,
  ZoomProjector,
} from "@typibook/context-compiler";
import {
  AcpRuntimeAdapter,
  createAcpRoleConfig,
  detectAcpHarnessStatus,
  MockAgentRuntimeAdapter,
} from "@typibook/acp-harness";
import { getGenrePack } from "./genre-packs";
import {
  extractNorthStarText,
  parseCanonEntitiesFromFiles,
  parseCanonEntityDetails,
  parseStyleSpecMarkdown,
  serializeCanonEntityMarkdown,
} from "./canon-parser";
import { LocalFileStateCache, LocalFileTraceStore, LocalFsStorageAdapter } from "./storage-fs";
import { InMemoryStateCache, InMemoryTraceStore } from "./storage-memory";
import { WorkspaceFileWatcher } from "./file-watcher";

interface WorkspaceSlot {
  storage: WorkspaceStoragePort;
  index: DerivedIndexPort;
  traceStore: TraceStorePort;
  stateCache: WorkspaceStateCachePort;
  proposals: ProposalManager;
  vault: InMemoryPseudonymVault;
  diagnosticsByDoc: Map<string, Diagnostic[]>;
  knownDocHashByPath: Map<string, string>;
  canonFingerprint: string;
  configFingerprint: string;
  listeners: Set<(event: WorkspaceWatchEvent) => void>;
  watcher?: WorkspaceFileWatcher;
  syncChain: Promise<void>;
  disposed: boolean;
  useMockRuntime: boolean;
}

export interface TypibookEngineOptions {
  acpRuntime?: AgentRuntimePort;
  mockRuntime?: AgentRuntimePort;
  defaultRuntime?: RuntimeMode;
}

function nextId(prefix: string): string {
  const rand = Math.floor(Math.random() * 0xffffffff)
    .toString(16)
    .padStart(8, "0");
  return `${prefix}_${Date.now().toString(36)}_${rand}`;
}

function slugifyFileName(title: string, tick: number): string {
  const padded = String(tick).padStart(3, "0");
  const clean = title
    .trim()
    .replace(/[/\\:*?"<>|]/g, "-")
    .replace(/\s+/g, "-")
    .slice(0, 48);
  return `${padded}-${clean || "untitled"}.md`;
}

function deriveDocIdFromPath(relativePath: string): string {
  const base = relativePath.split("/").pop() ?? relativePath;
  const withoutExt = base.replace(/\.[^.]+$/, "");
  return withoutExt || base;
}

function deriveTickFromPath(relativePath: string, fallbackTick: number): number {
  const base = relativePath.split("/").pop() ?? relativePath;
  const match = base.match(/^(\d+)(?:[-_.\s]|$)/);
  if (match) {
    return Number.parseInt(match[1], 10);
  }
  return fallbackTick;
}

function slugifyWorkspaceId(raw: string): string {
  const base = raw
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9\u4e00-\u9fff_-]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 48);
  return base || `workspace-${Date.now().toString(36)}`;
}

async function computeCanonFingerprint(storage: WorkspaceStoragePort): Promise<string> {
  const files = (await storage.listCanonFiles()).slice().sort();
  const chunks: string[] = [];
  for (const rel of files) {
    const content = await storage.readCanonFile(rel);
    if (content !== null) {
      chunks.push(`${rel}\0${content}`);
    }
  }
  return computeContentHash(chunks.join("\n---\n"));
}

async function computeConfigFingerprint(storage: WorkspaceStoragePort): Promise<string> {
  const cfg = await storage.readConfig();
  return computeContentHash(JSON.stringify(cfg));
}

/**
 * Hexagonal literary engine orchestrating pure-text source of truth,
 * bi-temporal derived indexing, holographic zoomable context compilation,
 * zero-trust ACP agent mediation (`fx acp`), and Propose-Diff-Accept verification.
 *
 * Completely decoupled from HTTP/Web/Desktop UI so it can run embedded in a desktop app,
 * locally via CLI daemon, or as a multi-tenant cloud API service.
 */
export class TypibookEngine {
  private readonly workspaces = new Map<string, WorkspaceSlot>();
  private readonly acpRuntime: AgentRuntimePort;
  private readonly mockRuntime: AgentRuntimePort;
  private readonly defaultRuntime: RuntimeMode;

  constructor(options: TypibookEngineOptions = {}) {
    this.acpRuntime = options.acpRuntime ?? new AcpRuntimeAdapter();
    this.mockRuntime = options.mockRuntime ?? new MockAgentRuntimeAdapter();
    this.defaultRuntime = options.defaultRuntime ?? "acp";
  }

  private getSlot(workspaceId: string): WorkspaceSlot {
    const slot = this.workspaces.get(workspaceId);
    if (!slot) {
      throw new Error(`Workspace not found: ${workspaceId}`);
    }
    return slot;
  }

  private pickRuntime(
    slot: WorkspaceSlot,
    override?: RuntimeMode,
  ): AgentRuntimePort {
    const target = override ?? (slot.useMockRuntime ? "mock" : this.defaultRuntime);
    return target === "mock" ? this.mockRuntime : this.acpRuntime;
  }

  private emitWatchEvent(slot: WorkspaceSlot, event: WorkspaceWatchEvent): void {
    for (const listener of slot.listeners) {
      try {
        listener(event);
      } catch {
        // Isolate subscriber errors
      }
    }
  }

  subscribeWorkspaceEvents(
    workspaceId: string,
    listener: (event: WorkspaceWatchEvent) => void,
  ): () => void {
    const slot = this.getSlot(workspaceId);
    slot.listeners.add(listener);
    return () => {
      slot.listeners.delete(listener);
    };
  }

  private async persistSlotState(slot: WorkspaceSlot): Promise<void> {
    const exported = slot.proposals.exportState();
    const nonRuleDiagnostics: Diagnostic[] = [];
    for (const list of slot.diagnosticsByDoc.values()) {
      for (const diag of list) {
        if (diag.layer !== "rule") {
          nonRuleDiagnostics.push(diag);
        }
      }
    }

    const [chapterDigests, allExtracted, ledgerAssertions] = await Promise.all([
      slot.index.listChapterDigests(),
      slot.index.listAssertions({ source: "extracted" }),
      slot.storage.readAssertionsLedger(),
    ]);
    const ledgerIds = new Set(ledgerAssertions.map((a) => a.id));
    const transientExtracted = allExtracted.filter((a) => !ledgerIds.has(a.id));

    const snapshot: WorkspaceStateSnapshot = {
      version: 1,
      workspaceId: slot.storage.workspaceId,
      updatedAt: new Date().toISOString(),
      proposals: exported.proposals,
      docTargets: exported.docTargets,
      undoStacks: exported.undoStacks,
      nonRuleDiagnostics,
      chapterDigests,
      extractedAssertions: transientExtracted,
    };

    await slot.stateCache.saveState(snapshot);
  }

  private async hydrateSlotStateFromCache(slot: WorkspaceSlot): Promise<void> {
    const snapshot = await slot.stateCache.loadState();
    if (!snapshot) return;

    const docs = await slot.index.listDocuments();
    const docById = new Map(docs.map((d) => [d.meta.docId, d]));

    // Restore derived extracted assertions for still-existing chapters
    const validExtracted = snapshot.extractedAssertions.filter(
      (a) => !a.chapterDocId || docById.has(a.chapterDocId),
    );
    if (validExtracted.length > 0) {
      await slot.index.upsertAssertions(validExtracted);
    }

    // Restore rolling chapter digests for still-existing chapters
    for (const digest of snapshot.chapterDigests) {
      if (docById.has(digest.docId)) {
        await slot.index.upsertChapterDigest(digest);
      }
    }

    // Restore pending/historical proposals & undo stacks
    slot.proposals.hydrateState({
      proposals: snapshot.proposals,
      docTargets: snapshot.docTargets,
      undoStacks: snapshot.undoStacks,
    });

    // Merge non-rule diagnostics & evaluate staleness against current manuscripts
    const decisions = await slot.storage.readDecisionsLedger();
    const nonRuleByDoc = new Map<string, Diagnostic[]>();
    for (const diag of snapshot.nonRuleDiagnostics) {
      if (!docById.has(diag.docId)) continue;
      const list = nonRuleByDoc.get(diag.docId) ?? [];
      list.push(diag);
      nonRuleByDoc.set(diag.docId, list);
    }

    for (const [docId, nonRuleList] of nonRuleByDoc.entries()) {
      const doc = docById.get(docId)!;
      const existingStatic = (slot.diagnosticsByDoc.get(docId) ?? []).filter(
        (d) => d.layer === "rule",
      );
      const projected = applyDecisionsAndStaleness(
        [...existingStatic, ...nonRuleList],
        decisions,
        doc,
      );
      slot.diagnosticsByDoc.set(docId, projected);
    }
  }

  private async refreshSlotFingerprints(slot: WorkspaceSlot): Promise<void> {
    const docs = await slot.index.listDocuments();
    slot.knownDocHashByPath.clear();
    for (const doc of docs) {
      slot.knownDocHashByPath.set(doc.meta.path, doc.meta.contentHash);
    }
    slot.canonFingerprint = await computeCanonFingerprint(slot.storage);
    slot.configFingerprint = await computeConfigFingerprint(slot.storage);
  }

  async registerWorkspace(params: {
    storage: WorkspaceStoragePort;
    index?: DerivedIndexPort;
    traceStore?: TraceStorePort;
    stateCache?: WorkspaceStateCachePort;
    useMockRuntime?: boolean;
    watchFiles?: boolean;
    watchDebounceMs?: number;
  }): Promise<WorkspaceDetailResponse> {
    const { storage } = params;
    const index =
      params.index ?? new InMemoryIndexAdapter({ workspaceId: storage.workspaceId });
    const traceStore = params.traceStore ?? new InMemoryTraceStore();
    const stateCache = params.stateCache ?? new InMemoryStateCache();
    const vault = await InMemoryPseudonymVault.fromStorage(storage);
    const proposals = new ProposalManager({ storage });

    const existingSlot = this.workspaces.get(storage.workspaceId);
    if (existingSlot) {
      existingSlot.watcher?.close();
      await existingSlot.index.close();
    }

    const slot: WorkspaceSlot = {
      storage,
      index,
      traceStore,
      stateCache,
      proposals,
      vault,
      diagnosticsByDoc: new Map(),
      knownDocHashByPath: new Map(),
      canonFingerprint: "",
      configFingerprint: "",
      listeners: new Set(),
      syncChain: Promise.resolve(),
      disposed: false,
      useMockRuntime: params.useMockRuntime ?? this.defaultRuntime === "mock",
    };

    this.workspaces.set(storage.workspaceId, slot);
    await this.rebuildWorkspaceIndex(storage.workspaceId, { hydrateFromCache: true });

    if (params.watchFiles && storage.physicalRootPath) {
      slot.watcher = new WorkspaceFileWatcher({
        rootDir: storage.physicalRootPath,
        debounceMs: params.watchDebounceMs,
        onTrigger: () => {
          if (slot.disposed) return;
          void this.syncExternalChanges(storage.workspaceId).catch(() => {
            // Ignore shutdown races
          });
        },
      });
    }

    return this.getWorkspaceDetail(storage.workspaceId);
  }

  async openLocalWorkspace(
    rootDir: string,
    options?: {
      workspaceId?: string;
      useMockRuntime?: boolean;
      watchFiles?: boolean;
      watchDebounceMs?: number;
    },
  ): Promise<WorkspaceDetailResponse> {
    const storage = new LocalFsStorageAdapter(rootDir, options?.workspaceId);
    const config = await storage.readConfig();
    const effectiveStorage =
      config.id && config.id !== storage.workspaceId
        ? new LocalFsStorageAdapter(rootDir, config.id)
        : storage;
    const index = new SqliteIndexAdapter(effectiveStorage.sqliteDbPath, {
      workspaceId: effectiveStorage.workspaceId,
    });
    const traceStore = new LocalFileTraceStore(effectiveStorage.physicalRootPath);
    const stateCache = new LocalFileStateCache(effectiveStorage.physicalRootPath);
    return this.registerWorkspace({
      storage: effectiveStorage,
      index,
      traceStore,
      stateCache,
      useMockRuntime: options?.useMockRuntime,
      watchFiles: options?.watchFiles,
      watchDebounceMs: options?.watchDebounceMs,
    });
  }

  async initLocalWorkspace(req: CreateWorkspaceRequest): Promise<WorkspaceDetailResponse> {
    const rawRoot = req.rootPath?.trim();
    if (!rawRoot) {
      throw new Error("rootPath is required to initialize a local workspace.");
    }
    const rootDir = path.resolve(rawRoot);
    const configPath = path.join(rootDir, "typibook.yaml");
    if (fs.existsSync(configPath)) {
      throw new Error(`Workspace already initialized at ${rootDir} (typibook.yaml exists).`);
    }

    const pack = getGenrePack(req.genre);
    const wsId = slugifyWorkspaceId(req.id?.trim() || path.basename(rootDir) || req.name);
    const name = req.name.trim() || wsId;

    fs.mkdirSync(path.join(rootDir, "manuscript"), { recursive: true });
    fs.mkdirSync(path.join(rootDir, "canon", "entities"), { recursive: true });
    fs.mkdirSync(path.join(rootDir, ".typibook", "ledger"), { recursive: true });

    const gitignorePath = path.join(rootDir, ".gitignore");
    if (!fs.existsSync(gitignorePath)) {
      fs.writeFileSync(
        gitignorePath,
        [".typibook/cache/", ".typibook/local/", "*.sqlite", "*.sqlite-wal", "*.sqlite-shm", ""].join(
          "\n",
        ),
        "utf8",
      );
    }

    const storage = new LocalFsStorageAdapter(rootDir, wsId);
    const config: WorkspaceConfig = {
      id: wsId,
      name,
      genre: req.genre,
      privacy: req.privacy ?? pack.defaultPrivacy,
      transparencyMode: req.transparencyMode ?? pack.defaultTransparency,
      agents: {
        writer: createAcpRoleConfig({ agentId: "acp-writer" }),
        extractor: createAcpRoleConfig({ agentId: "acp-extractor" }),
        blind_reader: createAcpRoleConfig({ agentId: "acp-blind-reader" }),
      },
    };
    await storage.writeConfig(config);

    const northStarBody =
      req.northStar?.trim() ||
      (req.genre === "diary"
        ? "忠实记录日常切片与内心诚实感受，不刻意拔高或煽情。"
        : req.genre === "essay"
          ? "从具体切口展开思考，保留真实洞察与克制余韵。"
          : "在克制而具体的叙事推进中，围绕核心意象与人物抉择展开全篇。");
    await storage.writeCanonFile("north-star.md", `# ${name} · 北极星主旨\n\n${northStarBody}\n`);

    await storage.writeCanonFile(
      "style.md",
      [
        "---",
        "stance: 克制、准确、以动作与细节替代直白解释。",
        "rhythm: 长短句交替，以动作与感官细节承载情绪，不代替读者总结意义。",
        "taboo_phrases:",
        "  - 空气仿佛静止",
        "  - 一股暖流涌上心头",
        "  - 不禁陷入了沉思",
        "---",
        "",
        `# ${name} · 作者原声微锚句`,
        "",
      ].join("\n"),
    );

    const chapterTitle =
      req.initialChapterTitle?.trim() ||
      (req.genre === "diary" ? "第一则随记" : req.genre === "essay" ? "开篇札记" : "第一章 起笔");
    const firstFile = slugifyFileName(chapterTitle, 1);
    const starterBody =
      req.genre === "diary"
        ? "今天起在这里记录真实的片段；如需隐藏某段私密想法，可用 <!-- private --> 标记。\n"
        : "（在此落下第一段正文，或直接用右侧与底部「按大局续写」起稿。）\n";
    const initialRaw = serializeDocument(
      {
        title: chapterTitle,
        privacy: config.privacy,
        phase: "accumulate",
        tension: 40,
      },
      starterBody,
    );
    await storage.writeManuscript(firstFile, initialRaw);

    return this.openLocalWorkspace(rootDir, {
      workspaceId: wsId,
      watchFiles: true,
    });
  }

  async mountLocalWorkspace(req: MountWorkspaceRequest): Promise<WorkspaceDetailResponse> {
    const rawRoot = req.rootPath?.trim();
    if (!rawRoot) {
      throw new Error("rootPath is required to mount a local workspace.");
    }
    const rootDir = path.resolve(rawRoot);
    if (!fs.existsSync(rootDir) || !fs.statSync(rootDir).isDirectory()) {
      throw new Error(`Directory not found: ${rootDir}`);
    }

    // Idempotent mount if this physical root is already open
    for (const [existingId, slot] of this.workspaces.entries()) {
      if (slot.storage.physicalRootPath === rootDir) {
        await this.syncExternalChanges(existingId);
        return this.getWorkspaceDetail(existingId);
      }
    }

    const hasConfig = fs.existsSync(path.join(rootDir, "typibook.yaml"));
    const hasManuscript = fs.existsSync(path.join(rootDir, "manuscript"));
    if (!hasConfig && !hasManuscript) {
      throw new Error(
        `未在 ${rootDir} 检测到 typibook.yaml 或 manuscript/ 目录；请先使用新建向导初始化。`,
      );
    }

    return this.openLocalWorkspace(rootDir, {
      workspaceId: req.workspaceId,
      useMockRuntime: req.useMockRuntime,
      watchFiles: true,
    });
  }

  async exportWorkspaceMarkdown(
    workspaceId: string,
    options?: { includePrivate?: boolean },
  ): Promise<ExportWorkspaceResponse> {
    const slot = this.getSlot(workspaceId);
    const config = await slot.storage.readConfig();
    const docs = (await slot.index.listDocuments()).sort(
      (a, b) => a.meta.tick - b.meta.tick || a.meta.docId.localeCompare(b.meta.docId),
    );
    const includePrivate = options?.includePrivate === true;

    const sections: string[] = [`# ${config.name}`];
    let totalWords = 0;

    for (const doc of docs) {
      const visibleSpans = doc.spans.filter((s) => includePrivate || !s.isPrivate);
      const body = visibleSpans.map((s) => s.text.trim()).filter(Boolean).join("\n\n");
      totalWords += visibleSpans.reduce((sum, s) => sum + s.text.replace(/\s+/g, "").length, 0);
      sections.push(`## ${doc.meta.title}\n\n${body}`);
    }

    const safeName = config.name.replace(/[/\\:*?"<>|]/g, "-").trim() || config.id;
    return {
      workspaceId: config.id,
      name: config.name,
      filename: `${safeName}.md`,
      format: "markdown_bundle",
      markdown: `${sections.join("\n\n---\n\n")}\n`,
      documentCount: docs.length,
      totalWords,
      exportedAt: new Date().toISOString(),
    };
  }

  async syncExternalChanges(workspaceId: string): Promise<WorkspaceWatchEvent[]> {
    const slot = this.getSlot(workspaceId);
    if (slot.disposed) return [];
    let emitted: WorkspaceWatchEvent[] = [];

    const task = async () => {
      if (slot.disposed) return;
      const events: WorkspaceWatchEvent[] = [];
      const now = Date.now();
      let mutated = false;

      const [diskPaths, indexedDocs] = await Promise.all([
        slot.storage.listManuscriptFiles(),
        slot.index.listDocuments(),
      ]);
      const diskPathSet = new Set(diskPaths);
      const indexedByPath = new Map(indexedDocs.map((d) => [d.meta.path, d]));
      let maxTick = indexedDocs.reduce((m, d) => Math.max(m, d.meta.tick), 0);

      // 1. Deleted manuscripts
      for (const oldDoc of indexedDocs) {
        if (!diskPathSet.has(oldDoc.meta.path)) {
          await slot.index.deleteDocument(oldDoc.meta.docId);
          slot.diagnosticsByDoc.delete(oldDoc.meta.docId);
          slot.knownDocHashByPath.delete(oldDoc.meta.path);
          mutated = true;
          events.push({
            type: "document_deleted",
            workspaceId,
            docId: oldDoc.meta.docId,
            relativePath: oldDoc.meta.path,
            timestamp: now,
          });
        }
      }

      // 2. Added or externally modified manuscripts
      for (const relPath of diskPaths) {
        const raw = await slot.storage.readManuscript(relPath);
        if (raw === null) continue;
        const diskHash = computeContentHash(raw);
        const existing = indexedByPath.get(relPath);

        if (!existing) {
          maxTick += 1;
          const docId = deriveDocIdFromPath(relPath);
          const tick = deriveTickFromPath(relPath, maxTick);
          maxTick = Math.max(maxTick, tick);
          const parsed = parseDocument(docId, relPath, raw, tick);
          await slot.index.upsertDocument(parsed);
          slot.knownDocHashByPath.set(relPath, parsed.meta.contentHash);
          await this.refreshStaticDiagnostics(slot, parsed);
          mutated = true;
          events.push({
            type: "document_created",
            workspaceId,
            docId: parsed.meta.docId,
            relativePath: relPath,
            timestamp: now,
          });
          continue;
        }

        const knownHash = slot.knownDocHashByPath.get(relPath);
        if (diskHash === knownHash || diskHash === existing.meta.contentHash) {
          continue;
        }

        const updated = parseDocument(existing.meta.docId, relPath, raw, existing.meta.tick);
        const reconcileEntries = reconcileAnchors(existing.spans, updated.spans);
        let exact = 0;
        let relocated = 0;
        let disconnected = 0;
        const spanIdRemap = new Map<string, string>();

        for (const entry of reconcileEntries) {
          if (entry.status === "exact") {
            exact += 1;
            if (entry.newSpanId) spanIdRemap.set(entry.oldSpanId, entry.newSpanId);
          } else if (entry.status === "relocated") {
            relocated += 1;
            if (entry.newSpanId) spanIdRemap.set(entry.oldSpanId, entry.newSpanId);
          } else {
            disconnected += 1;
          }
        }

        // Relocate existing non-rule diagnostics to updated spanIds before staleness evaluation
        const priorDiags = slot.diagnosticsByDoc.get(existing.meta.docId);
        if (priorDiags && priorDiags.length > 0) {
          slot.diagnosticsByDoc.set(
            existing.meta.docId,
            priorDiags.map((d) => {
              const mapped = spanIdRemap.get(d.spanId);
              return mapped && mapped !== d.spanId ? { ...d, spanId: mapped } : d;
            }),
          );
        }

        await slot.index.upsertDocument(updated);
        slot.knownDocHashByPath.set(relPath, updated.meta.contentHash);
        await this.refreshStaticDiagnostics(slot, updated);
        mutated = true;
        events.push({
          type: "document_updated",
          workspaceId,
          docId: updated.meta.docId,
          relativePath: relPath,
          reconcileSummary: { exact, relocated, disconnected },
          timestamp: now,
        });
      }

      // 3. Canon changes (entities / north-star / style.md)
      const nextCanonFp = await computeCanonFingerprint(slot.storage);
      if (nextCanonFp !== slot.canonFingerprint) {
        slot.canonFingerprint = nextCanonFp;
        const canonPaths = (await slot.storage.listCanonFiles()).slice().sort();
        const canonFiles: Array<{ path: string; content: string }> = [];
        for (const cp of canonPaths) {
          const content = await slot.storage.readCanonFile(cp);
          if (content !== null) canonFiles.push({ path: cp, content });
        }
        const { symbols, assertions: canonAssertions } = parseCanonEntitiesFromFiles(
          workspaceId,
          canonFiles,
        );
        for (const sym of symbols) {
          await slot.index.upsertSymbol(sym);
        }
        if (canonAssertions.length > 0) {
          await slot.index.upsertAssertions(canonAssertions);
        }
        const currentDocs = await slot.index.listDocuments();
        for (const doc of currentDocs) {
          await this.refreshStaticDiagnostics(slot, doc);
        }
        mutated = true;
        events.push({
          type: "canon_updated",
          workspaceId,
          timestamp: now,
        });
      }

      // 4. Config changes (typibook.yaml)
      const nextConfigFp = await computeConfigFingerprint(slot.storage);
      if (nextConfigFp !== slot.configFingerprint) {
        slot.configFingerprint = nextConfigFp;
        events.push({
          type: "config_updated",
          workspaceId,
          timestamp: now,
        });
      }

      if (mutated) {
        await this.persistSlotState(slot);
      }
      for (const ev of events) {
        this.emitWatchEvent(slot, ev);
      }
      emitted = events;
    };

    slot.syncChain = slot.syncChain.then(task, task);
    await slot.syncChain;
    return emitted;
  }

  async getHarnessStatus(): Promise<HarnessStatus> {
    const cachedOptions =
      this.acpRuntime instanceof AcpRuntimeAdapter
        ? this.acpRuntime.getDiscoveredConfigOptions()
        : [];
    const status = await detectAcpHarnessStatus(undefined, cachedOptions);
    return {
      ...status,
      defaultRuntime: this.defaultRuntime,
    };
  }

  async listWorkspaces(): Promise<WorkspaceSummary[]> {
    const out: WorkspaceSummary[] = [];
    for (const slot of this.workspaces.values()) {
      const config = await slot.storage.readConfig();
      const docs = await slot.index.listDocuments();
      const totalWords = docs.reduce((sum, d) => sum + d.meta.wordCount, 0);
      const pendingProposals = slot.proposals
        .listProposals()
        .filter((p) => p.status === "pending").length;
      let activeDiagnostics = 0;
      for (const diags of slot.diagnosticsByDoc.values()) {
        activeDiagnostics += diags.filter((d) => d.status === "active").length;
      }

      out.push({
        id: config.id,
        name: config.name,
        genre: config.genre,
        privacy: config.privacy,
        transparencyMode: config.transparencyMode,
        documentCount: docs.length,
        totalWords,
        pendingProposals,
        activeDiagnostics,
        storageKind: slot.storage.storageKind,
        ...(slot.storage.physicalRootPath
          ? { physicalRootPath: slot.storage.physicalRootPath }
          : {}),
      });
    }
    return out;
  }

  async getWorkspaceDetail(workspaceId: string): Promise<WorkspaceDetailResponse> {
    const slot = this.getSlot(workspaceId);
    const config = await slot.storage.readConfig();
    const genrePack = getGenrePack(config.genre);
    const docs = await slot.index.listDocuments();
    const totalWords = docs.reduce((sum, d) => sum + d.meta.wordCount, 0);
    const pendingProposals = slot.proposals
      .listProposals()
      .filter((p) => p.status === "pending").length;
    let activeDiagnostics = 0;
    for (const diags of slot.diagnosticsByDoc.values()) {
      activeDiagnostics += diags.filter((d) => d.status === "active").length;
    }

    return {
      summary: {
        id: config.id,
        name: config.name,
        genre: config.genre,
        privacy: config.privacy,
        transparencyMode: config.transparencyMode,
        documentCount: docs.length,
        totalWords,
        pendingProposals,
        activeDiagnostics,
        storageKind: slot.storage.storageKind,
        ...(slot.storage.physicalRootPath
          ? { physicalRootPath: slot.storage.physicalRootPath }
          : {}),
      },
      config,
      genrePack,
      documents: docs.map((d) => d.meta),
      canRevertDocIds: slot.proposals.listRevertableDocIds(),
    };
  }

  async updateSettings(
    workspaceId: string,
    req: UpdateWorkspaceSettingsRequest,
  ): Promise<WorkspaceDetailResponse> {
    const slot = this.getSlot(workspaceId);
    const config = await slot.storage.readConfig();

    if (req.genre) {
      config.genre = req.genre;
      const pack = getGenrePack(req.genre);
      if (!req.privacy) config.privacy = pack.defaultPrivacy;
      if (!req.transparencyMode) config.transparencyMode = pack.defaultTransparency;
    }
    if (req.privacy) config.privacy = req.privacy;
    if (req.transparencyMode) config.transparencyMode = req.transparencyMode;
    if (req.provider !== undefined || req.model !== undefined || req.effort !== undefined) {
      const currentWriter =
        config.agents.writer ?? createAcpRoleConfig({ agentId: "acp-writer" });
      config.agents.writer = createAcpRoleConfig({
        ...currentWriter,
        ...(req.provider !== undefined
          ? { provider: req.provider.trim() || undefined }
          : {}),
        ...(req.model !== undefined ? { model: req.model.trim() || undefined } : {}),
        ...(req.effort !== undefined ? { effort: req.effort.trim() || undefined } : {}),
      });
    }
    if (req.agents) {
      for (const roleKey of ["writer", "extractor", "blind_reader"] as const) {
        const patch = req.agents[roleKey];
        if (!patch) continue;
        const existingRole =
          config.agents[roleKey] ?? createAcpRoleConfig({ agentId: `acp-${roleKey}` });
        config.agents[roleKey] = createAcpRoleConfig({
          ...existingRole,
          ...patch,
          agentId: patch.agentId?.trim() || existingRole.agentId,
          command: patch.command?.trim() || existingRole.command,
          args: patch.args ?? existingRole.args,
          provider:
            patch.provider !== undefined
              ? patch.provider.trim() || undefined
              : existingRole.provider,
          model:
            patch.model !== undefined ? patch.model.trim() || undefined : existingRole.model,
          effort:
            patch.effort !== undefined ? patch.effort.trim() || undefined : existingRole.effort,
        });
      }
    }
    if (req.useMockRuntime !== undefined) {
      slot.useMockRuntime = req.useMockRuntime;
    }

    await slot.storage.writeConfig(config);
    slot.configFingerprint = await computeConfigFingerprint(slot.storage);
    return this.getWorkspaceDetail(workspaceId);
  }

  async rebuildWorkspaceIndex(
    workspaceId: string,
    options?: { hydrateFromCache?: boolean },
  ): Promise<{ ok: boolean; documentCount: number; symbolCount: number; assertionCount: number }> {
    const slot = this.getSlot(workspaceId);
    const cachePresent = (await slot.stateCache.loadState()) !== null;

    // Preserve active in-memory transient state if cache still exists on disk and this isn't startup hydration
    const preservedDigests =
      !options?.hydrateFromCache && cachePresent ? await slot.index.listChapterDigests() : [];
    const preservedNonRuleByDoc = new Map<string, Diagnostic[]>();
    if (!options?.hydrateFromCache && cachePresent) {
      for (const [dId, list] of slot.diagnosticsByDoc.entries()) {
        const nonRule = list.filter((d) => d.layer !== "rule");
        if (nonRule.length > 0) preservedNonRuleByDoc.set(dId, nonRule);
      }
    }

    // Rebuild authoritative derived index from pure text + canon + human ledger
    const stats = await rebuildIndexFromStorage(
      slot.index,
      slot.storage,
      (docId, relPath, raw, tick) => parseDocument(docId, relPath, raw, tick),
      (files) => parseCanonEntitiesFromFiles(workspaceId, files),
    );

    await slot.vault.hydrateFromStorage(slot.storage);

    // Refresh Tier 0 static diagnostics on all indexed docs
    const docs = await slot.index.listDocuments();
    const docIdSet = new Set(docs.map((d) => d.meta.docId));
    const styleRaw = await slot.storage.readCanonFile("style.md");
    const styleSpec = parseStyleSpecMarkdown(styleRaw);
    const decisions = await slot.storage.readDecisionsLedger();
    const config = await slot.storage.readConfig();
    const pack = getGenrePack(config.genre);

    slot.diagnosticsByDoc.clear();
    for (const doc of docs) {
      const staticRes = runStaticProseLinter(doc, {
        workspaceId,
        extraTabooPhrases: styleSpec.tabooPhrases,
        disablePovCheck: !pack.enableFactContradictionLint,
      });
      const nonRule = preservedNonRuleByDoc.get(doc.meta.docId) ?? [];
      const projected = applyDecisionsAndStaleness(
        [...staticRes.diagnostics, ...nonRule],
        decisions,
        doc,
      );
      slot.diagnosticsByDoc.set(doc.meta.docId, projected);
    }

    if (options?.hydrateFromCache) {
      await this.hydrateSlotStateFromCache(slot);
    } else if (!cachePresent) {
      // Cache was wiped on disk -> clean reset of transient in-memory proposals
      slot.proposals.hydrateState({});
    } else {
      for (const digest of preservedDigests) {
        if (docIdSet.has(digest.docId)) {
          await slot.index.upsertChapterDigest(digest);
        }
      }
      await this.persistSlotState(slot);
    }

    await this.refreshSlotFingerprints(slot);

    return { ok: true, ...stats };
  }

  async getDocument(workspaceId: string, docId: string): Promise<ParsedDocument> {
    const slot = this.getSlot(workspaceId);
    const doc = await slot.index.getDocument(docId);
    if (!doc) {
      throw new Error(`Document not found: ${docId}`);
    }
    return doc;
  }

  async createDocument(
    workspaceId: string,
    req: CreateDocumentRequest,
  ): Promise<ParsedDocument> {
    const slot = this.getSlot(workspaceId);
    const docs = await slot.index.listDocuments();
    const nextTick =
      docs.length > 0 ? Math.max(...docs.map((d) => d.meta.tick)) + 1 : 1;
    const relPath = slugifyFileName(req.title, nextTick);
    const docId = relPath.replace(/\.md$/, "");

    const rawText = serializeDocument(
      {
        title: req.title.trim(),
        ...(req.pov ? { pov: req.pov } : {}),
        ...(req.timeExpr ? { time_expr: req.timeExpr } : {}),
        ...(req.privacy ? { privacy: req.privacy } : {}),
        phase: "accumulate",
        tension: 45,
      },
      req.initialBody?.trim() || "（新篇章起笔处……）",
    );

    const parsed = parseDocument(docId, relPath, rawText, nextTick);
    slot.knownDocHashByPath.set(relPath, parsed.meta.contentHash);
    await slot.storage.writeManuscript(relPath, rawText);
    await slot.index.upsertDocument(parsed);
    await this.refreshStaticDiagnostics(slot, parsed);
    await this.persistSlotState(slot);
    return parsed;
  }

  private async refreshStaticDiagnostics(
    slot: WorkspaceSlot,
    doc: ParsedDocument,
  ): Promise<Diagnostic[]> {
    const config = await slot.storage.readConfig();
    const pack = getGenrePack(config.genre);
    const styleSpec = parseStyleSpecMarkdown(await slot.storage.readCanonFile("style.md"));
    const decisions = await slot.storage.readDecisionsLedger();

    const staticRes = runStaticProseLinter(doc, {
      workspaceId: slot.storage.workspaceId,
      extraTabooPhrases: styleSpec.tabooPhrases,
      disablePovCheck: !pack.enableFactContradictionLint,
    });

    // Preserve prior non-rule diagnostics (fact_narrow, blind_reader, soft_critic) and update their staleness!
    const existing = slot.diagnosticsByDoc.get(doc.meta.docId) ?? [];
    const nonRule = existing.filter((d) => d.layer !== "rule");
    const combined = [...staticRes.diagnostics, ...nonRule];
    const projected = applyDecisionsAndStaleness(combined, decisions, doc);
    slot.diagnosticsByDoc.set(doc.meta.docId, projected);
    return projected;
  }

  async saveDocument(
    workspaceId: string,
    docId: string,
    req: SaveDocumentRequest,
  ): Promise<{ document: ParsedDocument; staticDiagnostics: Diagnostic[] }> {
    const slot = this.getSlot(workspaceId);
    const existing = await slot.index.getDocument(docId);
    if (!existing) {
      throw new Error(`Document not found: ${docId}`);
    }

    const updated = parseDocument(
      existing.meta.docId,
      existing.meta.path,
      req.rawText,
      existing.meta.tick,
    );
    slot.knownDocHashByPath.set(existing.meta.path, updated.meta.contentHash);
    await slot.storage.writeManuscript(existing.meta.path, req.rawText);
    await slot.index.upsertDocument(updated);
    const staticDiagnostics = await this.refreshStaticDiagnostics(slot, updated);
    await this.persistSlotState(slot);
    return { document: updated, staticDiagnostics };
  }

  async toggleSpanMeta(
    workspaceId: string,
    docId: string,
    req: ToggleSpanMetaRequest,
  ): Promise<ParsedDocument> {
    const slot = this.getSlot(workspaceId);
    const doc = await this.getDocument(workspaceId, docId);
    const fm = { ...doc.meta.frontmatter };
    const lockedSet = new Set(fm.locked_spans ?? []);
    const keepSet = new Set(fm.keep_spans ?? []);

    if (req.lockedByHuman !== undefined) {
      if (req.lockedByHuman) lockedSet.add(req.spanId);
      else lockedSet.delete(req.spanId);
    }
    if (req.addKeepSpan && req.addKeepSpan.trim()) {
      keepSet.add(req.addKeepSpan.trim());
    }
    if (req.removeKeepSpan && req.removeKeepSpan.trim()) {
      keepSet.delete(req.removeKeepSpan.trim());
    }

    const updatedRaw = updateDocumentFrontmatter(doc.rawText, {
      locked_spans: Array.from(lockedSet),
      keep_spans: Array.from(keepSet),
    });

    const { document } = await this.saveDocument(workspaceId, docId, {
      rawText: updatedRaw,
    });
    return document;
  }

  async getAsOfSnapshot(workspaceId: string, tick?: number): Promise<AsOfSnapshotResponse> {
    const slot = this.getSlot(workspaceId);
    const docs = await slot.index.listDocuments();
    const maxDocTick = docs.length > 0 ? Math.max(...docs.map((d) => d.meta.tick)) : 1;
    const effectiveTick = tick !== undefined ? Math.max(0, tick) : maxDocTick;
    const northStar = extractNorthStarText(
      await slot.storage.readCanonFile("north-star.md"),
    );

    const [macroMap, states, assertions] = await Promise.all([
      slot.index.computeMacroMap(effectiveTick, northStar),
      slot.index.foldAllStatesAsOf(effectiveTick),
      slot.index.listAssertions({ maxTick: effectiveTick }),
    ]);

    return {
      asOfTick: effectiveTick,
      macroMap,
      states,
      assertions,
    };
  }

  async listProposals(workspaceId: string): Promise<Proposal[]> {
    const slot = this.getSlot(workspaceId);
    return slot.proposals.listProposals().sort((a, b) => b.createdAt.localeCompare(a.createdAt));
  }

  async acceptProposal(
    workspaceId: string,
    proposalId: string,
    req: AcceptProposalRequest = {},
  ): Promise<AcceptProposalResponse> {
    const slot = this.getSlot(workspaceId);
    const result = await slot.proposals.acceptProposal(proposalId, req.selectedHunkIds);

    if (result.updatedDoc) {
      slot.knownDocHashByPath.set(
        result.updatedDoc.meta.path,
        result.updatedDoc.meta.contentHash,
      );
      await slot.index.upsertDocument(result.updatedDoc);
      await this.refreshStaticDiagnostics(slot, result.updatedDoc);
    }

    if (result.proposal.kind === "outline_adjustment" && result.proposal.status === "accepted") {
      await slot.storage.appendDecisionLedger({
        id: nextId("dec"),
        workspaceId,
        kind: "outline_accepted",
        targetKey: result.proposal.id,
        ruleVersion: "outline:v1",
        rationale: result.proposal.outlineSuggestion ?? result.proposal.title,
        createdAt: new Date().toISOString(),
      });
    }

    await this.persistSlotState(slot);

    return {
      proposal: result.proposal,
      document: result.updatedDoc,
      canRevert: result.canRevert,
    };
  }

  async rejectProposal(workspaceId: string, proposalId: string): Promise<Proposal> {
    const slot = this.getSlot(workspaceId);
    const rejected = slot.proposals.rejectProposal(proposalId);
    if (!rejected) {
      throw new Error(`Proposal not found: ${proposalId}`);
    }
    await this.persistSlotState(slot);
    return rejected;
  }

  async revertDocument(
    workspaceId: string,
    docId: string,
  ): Promise<{ reverted: boolean; document: ParsedDocument | null }> {
    const slot = this.getSlot(workspaceId);
    const existing = await this.getDocument(workspaceId, docId);
    const restored = await slot.proposals.revertLastAccept(
      docId,
      existing.meta.path,
      existing.meta.tick,
    );
    if (!restored) {
      return { reverted: false, document: null };
    }
    slot.knownDocHashByPath.set(restored.meta.path, restored.meta.contentHash);
    await slot.index.upsertDocument(restored);
    await this.refreshStaticDiagnostics(slot, restored);
    await this.persistSlotState(slot);
    return { reverted: true, document: restored };
  }

  async listDiagnostics(workspaceId: string, docId?: string): Promise<Diagnostic[]> {
    const slot = this.getSlot(workspaceId);
    if (docId) {
      return slot.diagnosticsByDoc.get(docId) ?? [];
    }
    const all: Diagnostic[] = [];
    for (const items of slot.diagnosticsByDoc.values()) {
      all.push(...items);
    }
    return all;
  }

  async ignoreDiagnostic(
    workspaceId: string,
    diagId: string,
    req: IgnoreDiagnosticRequest,
  ): Promise<Diagnostic> {
    const slot = this.getSlot(workspaceId);
    let found: Diagnostic | null = null;
    let ownerDocId: string | null = null;

    for (const [docId, list] of slot.diagnosticsByDoc.entries()) {
      const hit = list.find((d) => d.id === diagId);
      if (hit) {
        found = hit;
        ownerDocId = docId;
        break;
      }
    }

    if (!found || !ownerDocId) {
      throw new Error(`Diagnostic not found: ${diagId}`);
    }

    const decision = createIntentionalIgnoreDecision(
      workspaceId,
      found,
      req.rationale || "作者标记为有意为之",
    );
    await slot.storage.appendDecisionLedger(decision);

    const doc = await this.getDocument(workspaceId, ownerDocId);
    const decisions = await slot.storage.readDecisionsLedger();
    const updatedList = applyDecisionsAndStaleness(
      slot.diagnosticsByDoc.get(ownerDocId) ?? [],
      decisions,
      doc,
    );
    slot.diagnosticsByDoc.set(ownerDocId, updatedList);
    await this.persistSlotState(slot);
    return updatedList.find((d) => d.id === diagId) ?? { ...found, status: "intentional_ignored" };
  }

  async getCanonOverview(workspaceId: string): Promise<CanonOverviewResponse> {
    const slot = this.getSlot(workspaceId);
    const [northStar, style, canonPaths] = await Promise.all([
      slot.storage.readCanonFile("north-star.md"),
      slot.storage.readCanonFile("style.md"),
      slot.storage.listCanonFiles(),
    ]);

    const entityFiles: Array<{ path: string; content: string }> = [];
    for (const relPath of canonPaths) {
      if (!relPath.startsWith("entities/") || !relPath.endsWith(".md")) continue;
      const content = await slot.storage.readCanonFile(relPath);
      if (content !== null) {
        entityFiles.push({ path: relPath, content });
      }
    }

    return {
      northStarMarkdown: northStar ?? "",
      styleMarkdown: style ?? "",
      parsedStyle: parseStyleSpecMarkdown(style),
      entities: parseCanonEntityDetails(workspaceId, entityFiles),
    };
  }

  async saveCanonDocs(
    workspaceId: string,
    req: SaveCanonDocRequest,
  ): Promise<CanonOverviewResponse> {
    const slot = this.getSlot(workspaceId);
    if (req.northStarMarkdown !== undefined) {
      await slot.storage.writeCanonFile("north-star.md", req.northStarMarkdown);
    }
    if (req.styleMarkdown !== undefined) {
      await slot.storage.writeCanonFile("style.md", req.styleMarkdown);
    }
    await this.persistSlotState(slot);
    await this.rebuildWorkspaceIndex(workspaceId);
    return this.getCanonOverview(workspaceId);
  }

  async upsertCanonEntity(
    workspaceId: string,
    req: UpsertCanonEntityRequest,
  ): Promise<CanonOverviewResponse> {
    const slot = this.getSlot(workspaceId);
    const serialized = serializeCanonEntityMarkdown(req);
    await slot.storage.writeCanonFile(serialized.relativePath, serialized.content);
    await this.persistSlotState(slot);
    await this.rebuildWorkspaceIndex(workspaceId);
    return this.getCanonOverview(workspaceId);
  }

  async deleteCanonEntity(
    workspaceId: string,
    entityId: string,
  ): Promise<CanonOverviewResponse> {
    const slot = this.getSlot(workspaceId);
    if (!slot.storage.deleteCanonFile) {
      throw new Error("Current storage backend does not support deleting canon files.");
    }
    const overview = await this.getCanonOverview(workspaceId);
    const matched = overview.entities.find(
      (e) => e.id === entityId || e.relativePath === `entities/${entityId}.md`,
    );
    if (!matched) {
      throw new Error(`Canon entity not found: ${entityId}`);
    }
    await slot.storage.deleteCanonFile(matched.relativePath);
    await this.persistSlotState(slot);
    await this.rebuildWorkspaceIndex(workspaceId);
    return this.getCanonOverview(workspaceId);
  }

  async getLedgerOverview(workspaceId: string): Promise<LedgerOverviewResponse> {
    const slot = this.getSlot(workspaceId);
    const [assertions, decisions, vault] = await Promise.all([
      slot.index.listAssertions(),
      slot.storage.readDecisionsLedger(),
      slot.vault.listMappings(),
    ]);
    const conflicts = slot.proposals
      .listProposals()
      .filter((p) => p.kind === "fact_conflict");

    return { assertions, decisions, conflicts, vault };
  }

  async resolveConflict(
    workspaceId: string,
    proposalId: string,
    req: ResolveConflictRequest,
  ): Promise<{ proposal: Proposal; resolved: boolean }> {
    const slot = this.getSlot(workspaceId);
    const proposal = slot.proposals.getProposal(proposalId);
    if (!proposal || proposal.kind !== "fact_conflict" || !proposal.conflictDetail) {
      throw new Error(`Fact conflict proposal not found: ${proposalId}`);
    }

    if (req.resolution === "accept_override") {
      const overrideAssertion: BiTemporalAssertion = {
        ...proposal.conflictDetail.incomingAssertion,
        id: nextId("ovr"),
        source: "override",
        status: "active",
        confidence: 1,
        createdAt: new Date().toISOString(),
      };
      await slot.storage.appendAssertionsLedger([overrideAssertion]);
      await slot.index.upsertAssertions([overrideAssertion]);
      await slot.proposals.acceptProposal(proposalId);
    } else {
      slot.proposals.rejectProposal(proposalId);
    }

    await slot.storage.appendDecisionLedger({
      id: nextId("dec"),
      workspaceId,
      kind: "conflict_resolved",
      targetKey: proposalId,
      ruleVersion: "conflict:v1",
      rationale: req.rationale ?? req.resolution,
      createdAt: new Date().toISOString(),
    });

    await this.persistSlotState(slot);

    return { proposal: slot.proposals.getProposal(proposalId)!, resolved: true };
  }

  async saveVault(
    workspaceId: string,
    entries: PseudonymEntry[],
  ): Promise<{ entries: PseudonymEntry[] }> {
    const slot = this.getSlot(workspaceId);
    await slot.storage.writeVaultEntries(entries);
    await slot.vault.hydrateFromStorage(slot.storage);
    return { entries: await slot.vault.listMappings() };
  }

  async previewVaultMask(
    workspaceId: string,
    text: string,
  ): Promise<VaultPreviewResponse> {
    const slot = this.getSlot(workspaceId);
    const { masked, appliedCount } = await slot.vault.maskText(text);
    const unmasked = await slot.vault.unmaskText(masked);
    return { original: text, masked, unmasked, appliedCount };
  }

  async listTraces(workspaceId: string): Promise<ContextTraceSnapshot[]> {
    const slot = this.getSlot(workspaceId);
    return slot.traceStore.listTraces(workspaceId);
  }

  async getTrace(workspaceId: string, traceId: string): Promise<ContextTraceSnapshot | null> {
    const slot = this.getSlot(workspaceId);
    return slot.traceStore.getTrace(traceId);
  }

  private async compileForDocument(
    slot: WorkspaceSlot,
    doc: ParsedDocument,
    taskId: string,
  ): Promise<{
    config: WorkspaceConfig;
    compiled: CompiledWorkspace;
    viewToken: ViewToken;
    northStar: string;
  }> {
    const config = await slot.storage.readConfig();
    const genrePack = getGenrePack(config.genre);
    const northStar = extractNorthStarText(
      await slot.storage.readCanonFile("north-star.md"),
    );
    const styleSpec = parseStyleSpecMarkdown(
      await slot.storage.readCanonFile("style.md"),
    );

    const effectivePrivacy = doc.meta.frontmatter.privacy ?? config.privacy;
    const viewToken: ViewToken = {
      tokenId: nextId("vt"),
      workspaceId: config.id,
      maxTick: doc.meta.tick,
      povSymbolId: doc.meta.frontmatter.pov,
      transparencyMode: config.transparencyMode,
      privacyPolicy: effectivePrivacy,
      allowZoomPulls: true,
      maxPulls: 5,
    };

    const compiled = await compileWorkspaceContext({
      taskId,
      workspaceId: config.id,
      genrePack,
      targetDoc: doc,
      index: slot.index,
      styleSpec,
      northStar,
      viewToken,
      vault: slot.vault,
    });

    return { config, compiled, viewToken, northStar };
  }

  async runWriterTask(
    workspaceId: string,
    req: RunWriterTaskRequest,
    onEvent?: (event: AgentStreamEvent) => void,
    precompiled?: {
      config: WorkspaceConfig;
      compiled: CompiledWorkspace;
      viewToken: ViewToken;
      northStar: string;
    },
  ): Promise<{
    proposal: Proposal | null;
    outlineProposals: Proposal[];
    traceId: string;
    compiledBrief: CompiledWorkspace;
  }> {
    const slot = this.getSlot(workspaceId);
    const doc = await this.getDocument(workspaceId, req.docId);
    const runId = nextId("run");
    const traceId = `trace_${runId}`;

    const emit = (event: AgentStreamEvent): void => {
      onEvent?.(event);
    };

    emit({ type: "status", message: "正在编译全息大局上下文与隐私出站投影…", timestamp: Date.now() });

    const prep = precompiled ?? (await this.compileForDocument(slot, doc, runId));
    const { config, compiled, viewToken, northStar } = prep;
    const genrePack = getGenrePack(config.genre);
    const projector = new ZoomProjector({
      index: slot.index,
      viewToken,
      northStar,
      vault: slot.vault,
    });

    const targetSpan =
      (req.targetSpanId
        ? doc.spans.find((s) => s.spanId === req.targetSpanId)
        : undefined) ?? doc.spans[doc.spans.length - 1];

    if (!targetSpan) {
      throw new Error(`Document ${doc.meta.docId} has no spans to target`);
    }

    let createdProseProposal: Proposal | null = null;
    const outlineProposals: Proposal[] = [];

    const roleConfigBase: AgentRoleConfig =
      config.agents.writer ?? createAcpRoleConfig({ agentId: "acp-writer" });
    const roleConfig: AgentRoleConfig = createAcpRoleConfig({
      ...roleConfigBase,
      ...(req.command ? { command: req.command } : {}),
      ...(req.args ? { args: req.args } : {}),
      ...(req.provider !== undefined
        ? { provider: req.provider.trim() || undefined }
        : {}),
      ...(req.model !== undefined ? { model: req.model.trim() || undefined } : {}),
      ...(req.effort !== undefined ? { effort: req.effort.trim() || undefined } : {}),
    });

    const handlers: MediatedToolHandlers = {
      getCompiledWorkspace: async () => compiled,
      inspectMacroMap: async (scope) => projector.inspectMacroMap(scope),
      traceSymbolArc: async (name) => projector.traceSymbolArc(name),
      readProjectedSpans: async (dId, start, end) => {
        const res = await projector.readProjectedSpans(dId, start, end);
        return {
          docId: res.docId,
          spans: res.spans.map((s) => ({
            spanId: s.spanId,
            index: s.index,
            text: s.text,
          })),
        };
      },
      submitProseProposal: async (input) => {
        const resolvedSpan =
          doc.spans.find((s) => s.spanId === input.targetSpanId) ?? targetSpan;
        if (resolvedSpan.lockedByHuman && input.mode === "replace") {
          return {
            accepted: false,
            error: `Span ${resolvedSpan.spanId} is locked by human; use mode="insert_after" or choose another span.`,
          };
        }

        // Unmask pseudonyms locally before hard-gate & diff construction!
        const rawCandidate =
          viewToken.privacyPolicy === "pseudonymize"
            ? await slot.vault.unmaskText(input.proseText)
            : input.proseText;

        const requiredKeepSpans =
          input.mode === "replace" ? resolvedSpan.keepSpans : [];
        const hardGateReport = runDeterministicHardGate(rawCandidate, {
          keepSpans: requiredKeepSpans,
          stopReason: "stop",
        });

        if (!hardGateReport.passed) {
          return {
            accepted: false,
            error: `Deterministic Hard Gate rejected draft: ${hardGateReport.reasons.join("; ")}. Please revise and resubmit via submit_prose_proposal.`,
          };
        }

        const hunk = buildSpanPatchHunk({
          span: resolvedSpan,
          mode: input.mode,
          newText: hardGateReport.cleanedText,
        });

        const proposal = slot.proposals.createProseProposal({
          doc,
          hunks: [hunk],
          title:
            input.mode === "replace"
              ? `局部精修 · ${resolvedSpan.spanId}`
              : `大局续写 · ${doc.meta.title}`,
          macroAlignmentNote: input.macroAlignmentNote
            ? viewToken.privacyPolicy === "pseudonymize"
              ? await slot.vault.unmaskText(input.macroAlignmentNote)
              : input.macroAlignmentNote
            : undefined,
          agentId: roleConfig.agentId,
          modelId: roleConfig.model,
          traceId,
          hardGateReport,
        });

        createdProseProposal = proposal;
        emit({ type: "proposal_ready", proposal, timestamp: Date.now() });
        return { accepted: true, proposalId: proposal.id };
      },
      proposeOutlineAdjustment: async (input) => {
        const proposal = slot.proposals.createOutlineProposal({
          docId: doc.meta.docId,
          baselineHash: doc.meta.contentHash,
          title: `大局节奏建议 · ${input.title}`,
          outlineSuggestion: `${input.suggestedChange}\n\n理由：${input.rationale}`,
          macroAlignmentNote: input.rationale,
          agentId: roleConfig.agentId,
          modelId: roleConfig.model,
          traceId,
        });
        outlineProposals.push(proposal);
        emit({ type: "proposal_ready", proposal, timestamp: Date.now() });
        return { accepted: true, proposalId: proposal.id };
      },
    };

    const maskedInstruction =
      viewToken.privacyPolicy === "pseudonymize"
        ? (await slot.vault.maskText(req.instruction)).masked
        : req.instruction;

    const systemPrompt = [
      `你是 Typibook 文学创作引擎调度的高级文学执笔助手（文体包：${genrePack.name}）。`,
      genrePack.writerGuidance,
      "你运行在零文件访问沙箱中，严禁尝试调用任何本地 shell/文件工具。",
      "严格执行以下 3 步闭环：",
      "1. 首先调用 `get_compiled_workspace` 获取全息大局上下文、文风锚点、认知红线与目标段落。",
      "2. 如需呼应前文意象或人物轨迹，可按需调用变焦只读工具 `trace_symbol_arc` / `read_projected_spans`。",
      "3. 写完正文后，必须调用 `submit_prose_proposal` 正式提交提案（附上简短 `macroAlignmentNote` 说明大局定调与节奏相位）；如发现大纲节奏问题，可额外调用 `propose_outline_adjustment`。",
    ].join("\n");

    const userPrompt = [
      `任务模式：${req.mode === "replace" ? "局部精修替换" : "段落之后续写"}`,
      `目标段落 ID：${targetSpan.spanId}`,
      `创作指令：${maskedInstruction}`,
      "请立即调用 typibook MCP 工具读取上下文并提交你的文学提案。",
    ].join("\n");

    const runtime = this.pickRuntime(slot, req.runtimeOverride);
    emit({
      type: "status",
      message: `已连接 ${runtime.runtimeId} 运行时，开启零信任沙箱会话…`,
      timestamp: Date.now(),
    });

    const result = await runtime.executeMediatedTask({
      runId,
      workspaceId,
      taskKind: "writer",
      physicalWorkspaceRoot: slot.storage.physicalRootPath,
      roleConfig,
      systemPrompt,
      userPrompt,
      maxPulls: viewToken.maxPulls,
      compiledBriefSnapshot: compiled,
      handlers,
      onEvent: emit,
    });

    const trace: ContextTraceSnapshot = {
      traceId,
      workspaceId,
      taskKind: "writer",
      agentId: roleConfig.agentId,
      modelId: roleConfig.model,
      sandboxMode: result.sandboxMode,
      compiledAt: new Date().toISOString(),
      compiledBrief: compiled,
      zoomPullLogs: result.zoomPullLogs,
      acpFrames: result.acpFrames,
      blockedNativeTools: result.blockedNativeTools,
      tokenUsage: result.tokenUsage,
    };
    await slot.traceStore.saveTrace(trace);
    await this.persistSlotState(slot);

    const assistantErrText = result.finalAssistantText.trim();
    if (
      !result.submittedViaMcp &&
      !createdProseProposal &&
      outlineProposals.length === 0 &&
      assistantErrText.length > 0 &&
      /^HTTP\s+[45]\d\d\b|allowance used up|quota|rate limit|unauthorized/i.test(
        assistantErrText,
      )
    ) {
      emit({ type: "error", message: assistantErrText, timestamp: Date.now() });
    }

    emit({ type: "done", traceId, timestamp: Date.now() });

    return {
      proposal: createdProseProposal,
      outlineProposals,
      traceId,
      compiledBrief: compiled,
    };
  }

  async runABCompare(
    workspaceId: string,
    req: RunABCompareRequest,
  ): Promise<ABCompareResponse> {
    const slot = this.getSlot(workspaceId);
    const doc = await this.getDocument(workspaceId, req.docId);
    const sharedPrep = await this.compileForDocument(slot, doc, nextId("ab"));

    const [resA, resB] = await Promise.all([
      this.runWriterTask(
        workspaceId,
        {
          docId: req.docId,
          instruction: req.instruction,
          targetSpanId: req.targetSpanId,
          mode: req.mode,
          command: req.variantA.command,
          args: req.variantA.args,
          provider: req.variantA.provider,
          model: req.variantA.model,
          effort: req.variantA.effort,
          runtimeOverride: req.variantA.runtime,
        },
        undefined,
        sharedPrep,
      ),
      this.runWriterTask(
        workspaceId,
        {
          docId: req.docId,
          instruction: req.instruction,
          targetSpanId: req.targetSpanId,
          mode: req.mode,
          command: req.variantB.command,
          args: req.variantB.args,
          provider: req.variantB.provider,
          model: req.variantB.model,
          effort: req.variantB.effort,
          runtimeOverride: req.variantB.runtime,
        },
        undefined,
        sharedPrep,
      ),
    ]);

    return {
      compiledBrief: sharedPrep.compiled,
      proposalA: resA.proposal,
      proposalB: resB.proposal,
      traceIdA: resA.traceId,
      traceIdB: resB.traceId,
    };
  }

  async runCheckpoint(
    workspaceId: string,
    req: RunCheckpointRequest,
  ): Promise<RunCheckpointResponse> {
    const slot = this.getSlot(workspaceId);
    const doc = await this.getDocument(workspaceId, req.docId);
    const config = await slot.storage.readConfig();
    const pack = getGenrePack(config.genre);
    const runId = nextId("chk");
    const traceId = `trace_${runId}`;

    const effectivePrivacy = doc.meta.frontmatter.privacy ?? config.privacy;
    const states = await slot.index.foldAllStatesAsOf(doc.meta.tick);

    // Deterministically build narrow questions (present characters x unaware secrets)
    const narrowQuestions: Array<{
      id: string;
      question: string;
      relatedSymbolIds: string[];
    }> = [];
    const secrets = states.filter(
      (s) => s.symbol.secretTier === "confidential" || s.symbol.secretTier === "top_secret",
    );
    const chars = states.filter((s) => s.symbol.kind === "character");

    for (const ch of chars) {
      for (const sec of secrets) {
        if (ch.symbol.id === sec.symbol.id) continue;
        const level = ch.knowing[sec.symbol.id] ?? "unaware";
        if (level === "unaware" || level === "misbelieves") {
          narrowQuestions.push({
            id: `nq_${ch.symbol.id}_${sec.symbol.id}`,
            question: `核查本章中「${ch.effectiveName}」是否有把「${sec.symbol.canonicalName}」当真的言行或越界心理描写？若有请附原文原句（至少4字）。`,
            relatedSymbolIds: [ch.symbol.id, sec.symbol.id],
          });
        }
      }
    }

    const projectedSpans: Array<{ spanId: string; index: number; text: string }> = [];
    for (const sp of doc.spans) {
      if (sp.isPrivate || effectivePrivacy === "private_none") {
        projectedSpans.push({
          spanId: sp.spanId,
          index: sp.index,
          text: `[Span ${sp.spanId}: 作者私密段已折叠]`,
        });
      } else if (effectivePrivacy === "pseudonymize") {
        const { masked } = await slot.vault.maskText(sp.text);
        projectedSpans.push({ spanId: sp.spanId, index: sp.index, text: masked });
      } else {
        projectedSpans.push({ spanId: sp.spanId, index: sp.index, text: sp.text });
      }
    }

    const material = {
      docId: doc.meta.docId,
      tick: doc.meta.tick,
      spans: projectedSpans,
      narrowQuestions: pack.enableFactContradictionLint ? narrowQuestions.slice(0, 10) : [],
      knownSymbols: states.map((s) => ({
        id: s.symbol.id,
        name: s.effectiveName,
        kind: s.symbol.kind,
      })),
    };

    const roleConfig = createAcpRoleConfig({
      ...(config.agents.extractor ?? {}),
      agentId: config.agents.extractor?.agentId ?? "acp-extractor",
      ...(req.provider !== undefined
        ? { provider: req.provider.trim() || undefined }
        : {}),
      ...(req.model !== undefined ? { model: req.model.trim() || undefined } : {}),
    });

    let acceptedFacts: BiTemporalAssertion[] = [];
    let conflictProposals: Proposal[] = [];
    let verifiedDiagnostics: Diagnostic[] = [];
    let discardedHallucinations = 0;
    let derivedDigest: ChapterDigest | undefined;

    const handlers: MediatedToolHandlers = {
      getCheckpointMaterial: async () => material,
      submitCheckpointFindings: async (input) => {
        const now = new Date().toISOString();
        const existingAssertions = await slot.index.listAssertions();

        const incomingAssertions: BiTemporalAssertion[] = [];
        for (const a of input.assertions) {
          const quoteUnmasked =
            effectivePrivacy === "pseudonymize"
              ? await slot.vault.unmaskText(a.quote)
              : a.quote;
          const valUnmasked =
            typeof a.value === "string" && effectivePrivacy === "pseudonymize"
              ? await slot.vault.unmaskText(a.value)
              : a.value;

          incomingAssertions.push({
            id: nextId("fact"),
            workspaceId,
            subjectIds: a.subjectIds,
            predicate: a.predicate,
            value: valUnmasked,
            tick: doc.meta.tick,
            timeExpr: a.timeExpr,
            quote: quoteUnmasked,
            source: "extracted",
            confidence: a.confidence ?? 0.85,
            status: "active",
            chapterDocId: doc.meta.docId,
            createdAt: now,
          });
        }

        if (pack.enableFactContradictionLint) {
          const triaged = slot.proposals.triageExtractedAssertions(
            existingAssertions,
            incomingAssertions,
            doc.meta.docId,
            doc.meta.contentHash,
            roleConfig.agentId,
            traceId,
          );
          acceptedFacts = triaged.accepted;
          conflictProposals = triaged.conflicts;
        } else {
          // Essays & diaries never flag evolving views as canon conflicts!
          acceptedFacts = incomingAssertions;
          conflictProposals = [];
        }

        if (acceptedFacts.length > 0) {
          await slot.index.upsertAssertions(acceptedFacts);
        }

        // Persist rolling middle-ground chapter digest (unmasked locally; EgressGate masks on future egress)
        if (input.digest?.summary && input.digest.summary.trim().length > 0) {
          const rawSummary = input.digest.summary.trim();
          const summaryUnmasked =
            effectivePrivacy === "pseudonymize"
              ? await slot.vault.unmaskText(rawSummary)
              : rawSummary;
          const beatsUnmasked: string[] = [];
          for (const beat of input.digest.keyBeats ?? []) {
            const cleanBeat = beat.trim();
            if (!cleanBeat) continue;
            beatsUnmasked.push(
              effectivePrivacy === "pseudonymize"
                ? await slot.vault.unmaskText(cleanBeat)
                : cleanBeat,
            );
          }
          derivedDigest = {
            docId: doc.meta.docId,
            workspaceId,
            tick: doc.meta.tick,
            contentHash: doc.meta.contentHash,
            digest: summaryUnmasked,
            keyBeats: beatsUnmasked.slice(0, 6),
            source: "checkpoint_agent",
            updatedAt: now,
          };
          await slot.index.upsertChapterDigest(derivedDigest);
        }

        const rawDiags: RawDiagnosticInput[] = [];
        for (const d of input.diagnostics) {
          if (!pack.enableQualityScoreCritic && d.rubric === "quality_score") {
            continue;
          }
          const quoteUnmasked =
            effectivePrivacy === "pseudonymize"
              ? await slot.vault.unmaskText(d.quote)
              : d.quote;
          rawDiags.push({
            id: nextId("diag"),
            workspaceId,
            docId: doc.meta.docId,
            spanId: d.spanId,
            layer: d.rubric === "pov_slip" || d.rubric === "fact_conflict" ? "fact_narrow" : "soft_critic",
            severity: d.severity,
            rubric: d.rubric,
            quote: quoteUnmasked,
            message: d.message,
            suggestion: d.suggestion,
            status: "active",
            createdAt: now,
          });
        }

        const qv = verifyAndFilterDiagnostics(rawDiags, doc);
        verifiedDiagnostics = qv.verified;
        discardedHallucinations = qv.discardedHallucinations;

        const decisions = await slot.storage.readDecisionsLedger();
        const existingStatic = (slot.diagnosticsByDoc.get(doc.meta.docId) ?? []).filter(
          (d) => d.layer === "rule",
        );
        const merged = applyDecisionsAndStaleness(
          [...existingStatic, ...verifiedDiagnostics],
          decisions,
          doc,
        );
        slot.diagnosticsByDoc.set(doc.meta.docId, merged);

        return {
          accepted: true,
          verifiedDiagnostics: verifiedDiagnostics.length,
          acceptedFacts: acceptedFacts.length,
        };
      },
    };

    const runtime = this.pickRuntime(slot, req.runtimeOverride);
    const result = await runtime.executeMediatedTask({
      runId,
      workspaceId,
      taskKind: "checkpoint_linter",
      physicalWorkspaceRoot: slot.storage.physicalRootPath,
      roleConfig,
      systemPrompt: [
        "你是 Typibook 的章节结算与异步质检器。",
        "1. 调用 `get_checkpoint_material` 读取本章投影段落与窄问题核查单。",
        "2. 仅提取正文中明确出现的新事实，以及确实存在问题的诊断；每条诊断的 `quote` 必须逐字摘自原文且不少于4字，严禁编造引文！",
        "3. 同时可选给出简明的中景滚动章节摘要 `digest: { summary, keyBeats }`（1-3 句摘要 + 2-4 条核心节拍），然后调用 `submit_checkpoint_findings` 一次性合批提交结果。",
      ].join("\n"),
      userPrompt: `请对章节 ${doc.meta.docId}（${doc.meta.title}）执行合批事实提取、窄问题一致性核查与滚动摘要提炼，并通过 submit_checkpoint_findings 提交。`,
      maxPulls: 2,
      compiledBriefSnapshot: material,
      handlers,
    });

    if (!derivedDigest) {
      const heur = synthesizeHeuristicChapterDigest(doc, acceptedFacts);
      derivedDigest = {
        docId: doc.meta.docId,
        workspaceId,
        tick: doc.meta.tick,
        contentHash: doc.meta.contentHash,
        digest: heur.digest,
        keyBeats: heur.keyBeats,
        source: "heuristic",
        updatedAt: new Date().toISOString(),
      };
      await slot.index.upsertChapterDigest(derivedDigest);
    }

    await slot.traceStore.saveTrace({
      traceId,
      workspaceId,
      taskKind: "checkpoint_linter",
      agentId: roleConfig.agentId,
      modelId: roleConfig.model,
      sandboxMode: result.sandboxMode,
      compiledAt: new Date().toISOString(),
      compiledBrief: material,
      zoomPullLogs: result.zoomPullLogs,
      acpFrames: result.acpFrames,
      blockedNativeTools: result.blockedNativeTools,
      tokenUsage: result.tokenUsage,
    });

    await this.persistSlotState(slot);

    return {
      acceptedFacts,
      conflictProposals,
      diagnostics: slot.diagnosticsByDoc.get(doc.meta.docId) ?? [],
      discardedHallucinations,
      chapterDigest: derivedDigest,
      traceId,
    };
  }

  async runBlindReader(
    workspaceId: string,
    req: RunBlindReaderRequest,
  ): Promise<RunBlindReaderResponse> {
    const slot = this.getSlot(workspaceId);
    const doc = await this.getDocument(workspaceId, req.docId);
    const config = await slot.storage.readConfig();
    const runId = nextId("blind");
    const traceId = `trace_${runId}`;

    // Find target secret (only used AFTER blind reader finishes to judge leak — NEVER sent to blind reader!)
    const symbols = await slot.index.listSymbols();
    const secretSymbol =
      (req.secretId ? symbols.find((s) => s.id === req.secretId) : undefined) ??
      symbols.find((s) => s.secretTier === "top_secret" || s.secretTier === "confidential");

    const question =
      req.question ??
      (typeof secretSymbol?.attributes.readerQuestion === "string"
        ? secretSymbol.attributes.readerQuestion
        : "读到这里，你猜测隐藏在暗处的真正身份或真相是什么？有多确定？");

    const secretKeywords: string[] = Array.isArray(secretSymbol?.attributes.secretKeywords)
      ? (secretSymbol!.attributes.secretKeywords as string[])
      : secretSymbol
        ? [secretSymbol.canonicalName]
        : [];

    // Clean-room passages: strictly public text <= doc.meta.tick, ZERO canon, ZERO macro-map!
    const allDocs = (await slot.index.listDocuments())
      .filter((d) => d.meta.tick <= doc.meta.tick)
      .sort((a, b) => a.meta.tick - b.meta.tick);

    const passages: Array<{ docTitle: string; spanId: string; text: string }> = [];
    for (const d of allDocs) {
      for (const sp of d.spans) {
        if (sp.isPrivate) continue;
        passages.push({ docTitle: d.meta.title, spanId: sp.spanId, text: sp.text });
      }
    }

    const blindPayload = { question, passages };
    let recordedGuess: BlindReaderGuess = {
      secretId: secretSymbol?.id ?? "unknown_secret",
      question,
      guess: "暂无明确结论",
      certainty: "no_idea",
      evidenceQuotes: [],
      leakedEarly: false,
    };

    const roleConfig = createAcpRoleConfig({
      ...(config.agents.blind_reader ?? {}),
      agentId: config.agents.blind_reader?.agentId ?? "acp-blind-reader",
      ...(req.provider !== undefined
        ? { provider: req.provider.trim() || undefined }
        : {}),
      ...(req.model !== undefined ? { model: req.model.trim() || undefined } : {}),
    });

    const handlers: MediatedToolHandlers = {
      getBlindReadingPassages: async () => blindPayload,
      submitBlindReaderGuess: async (input) => {
        const lowerGuess = input.guess.toLowerCase();
        const matchesSecret = secretKeywords.some(
          (kw) => kw.length > 0 && lowerGuess.includes(kw.toLowerCase()),
        );
        const highCertainty = input.certainty === "certain" || input.certainty === "strong";
        recordedGuess = {
          secretId: secretSymbol?.id ?? "unknown_secret",
          question,
          guess: input.guess,
          certainty: input.certainty,
          evidenceQuotes: input.evidenceQuotes,
          leakedEarly: matchesSecret && highCertainty,
        };
        return { accepted: true, guess: recordedGuess };
      },
    };

    const runtime = this.pickRuntime(slot, req.runtimeOverride);
    const result = await runtime.executeMediatedTask({
      runId,
      workspaceId,
      taskKind: "blind_reader",
      physicalWorkspaceRoot: slot.storage.physicalRootPath,
      roleConfig,
      systemPrompt: [
        "你是一名完全不知道任何剧透和后台设定的普通试读读者（Clean-Room Blind Reader）。",
        "1. 调用 `get_blind_reading_passages` 仅阅读读者可见的公开正文与读者问题。",
        "2. 仅依据正文线索猜测答案、评估确定度（certain / strong / slight / no_idea），并摘录让你产生该想法的原文原句。",
        "3. 调用 `submit_blind_reader_guess` 提交你的盲读结论。",
      ].join("\n"),
      userPrompt: `请阅读公开正文并回答问题：「${question}」，然后调用 submit_blind_reader_guess 提交结果。`,
      maxPulls: 0,
      compiledBriefSnapshot: blindPayload,
      handlers,
    });

    let leakDiagnostic: Diagnostic | undefined;
    if (recordedGuess.leakedEarly) {
      const candidateQuote =
        recordedGuess.evidenceQuotes[0] ?? doc.spans[doc.spans.length - 1]?.text.slice(0, 24) ?? "";
      const qv = verifyAndFilterDiagnostics(
        [
          {
            id: nextId("blind_diag"),
            workspaceId,
            docId: doc.meta.docId,
            spanId: doc.spans[doc.spans.length - 1]?.spanId ?? `${doc.meta.docId}:p0`,
            layer: "blind_reader",
            severity: "warning",
            rubric: "early_spoiler_leak",
            quote: candidateQuote,
            message: `净室盲读试读者以「${recordedGuess.certainty}」把握提前猜中了未揭晓底牌：「${recordedGuess.guess}」。`,
            suggestion: "建议收敛过分直白的暗示，或增加合理的红鲱鱼误导。",
            status: "active",
            createdAt: new Date().toISOString(),
          },
        ],
        doc,
      );
      if (qv.verified[0]) {
        leakDiagnostic = qv.verified[0];
        const prev = slot.diagnosticsByDoc.get(doc.meta.docId) ?? [];
        slot.diagnosticsByDoc.set(doc.meta.docId, [...prev, leakDiagnostic]);
      }
    }

    await slot.traceStore.saveTrace({
      traceId,
      workspaceId,
      taskKind: "blind_reader",
      agentId: roleConfig.agentId,
      modelId: roleConfig.model,
      sandboxMode: result.sandboxMode,
      compiledAt: new Date().toISOString(),
      compiledBrief: blindPayload,
      zoomPullLogs: result.zoomPullLogs,
      acpFrames: result.acpFrames,
      blockedNativeTools: result.blockedNativeTools,
      tokenUsage: result.tokenUsage,
    });

    if (leakDiagnostic) {
      await this.persistSlotState(slot);
    }

    return {
      guess: recordedGuess,
      ...(leakDiagnostic ? { diagnostic: leakDiagnostic } : {}),
      traceId,
    };
  }

  async closeWorkspace(workspaceId: string): Promise<{ ok: boolean }> {
    const slot = this.getSlot(workspaceId);
    await this.persistSlotState(slot);
    slot.disposed = true;
    slot.watcher?.close();
    slot.listeners.clear();
    await slot.syncChain.catch(() => {
      // Ignore in-flight sync errors while closing
    });
    await slot.index.close();
    this.workspaces.delete(workspaceId);
    return { ok: true };
  }

  async dispose(): Promise<void> {
    for (const slot of this.workspaces.values()) {
      slot.disposed = true;
      slot.watcher?.close();
      slot.listeners.clear();
    }
    for (const slot of this.workspaces.values()) {
      await slot.syncChain.catch(() => {
        // Ignore in-flight sync errors during teardown
      });
    }
    await this.acpRuntime.dispose();
    await this.mockRuntime.dispose();
    for (const slot of this.workspaces.values()) {
      await slot.index.close();
    }
  }
}

export function discoverExampleWorkspaces(repoRoot: string): string[] {
  const examplesDir = path.join(repoRoot, "examples");
  if (!fs.existsSync(examplesDir)) return [];
  return fs
    .readdirSync(examplesDir, { withFileTypes: true })
    .filter((d) => d.isDirectory() && fs.existsSync(path.join(examplesDir, d.name, "typibook.yaml")))
    .map((d) => path.join(examplesDir, d.name))
    .sort();
}

export async function discoverExampleWorkspaceHints(
  repoRoot: string,
): Promise<ExampleWorkspaceHint[]> {
  const dirs = discoverExampleWorkspaces(repoRoot);
  const hints: ExampleWorkspaceHint[] = [];
  for (const dir of dirs) {
    try {
      const storage = new LocalFsStorageAdapter(dir);
      const cfg = await storage.readConfig();
      hints.push({
        id: cfg.id,
        name: cfg.name,
        genre: cfg.genre,
        rootPath: dir,
      });
    } catch {
      // Skip unreadable example folder
    }
  }
  return hints;
}
