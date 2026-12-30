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
  CompiledWorkspace,
  ContextTraceSnapshot,
  CreateDocumentRequest,
  DerivedIndexPort,
  Diagnostic,
  HarnessStatus,
  IgnoreDiagnosticRequest,
  LedgerOverviewResponse,
  MediatedToolHandlers,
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
  SaveDocumentRequest,
  ToggleSpanMetaRequest,
  TraceStorePort,
  UpdateWorkspaceSettingsRequest,
  VaultPreviewResponse,
  ViewToken,
  WorkspaceConfig,
  WorkspaceDetailResponse,
  WorkspaceStoragePort,
  WorkspaceSummary,
} from "@typibook/contracts";
import {
  buildSpanPatchHunk,
  computeContentHash,
  parseDocument,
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
} from "@typibook/core-index";
import {
  compileWorkspaceContext,
  InMemoryPseudonymVault,
  ZoomProjector,
} from "@typibook/context-compiler";
import {
  AcpRuntimeAdapter,
  createFxRoleConfig,
  detectFxHarnessStatus,
  MockAgentRuntimeAdapter,
} from "@typibook/acp-harness";
import { getGenrePack } from "./genre-packs";
import {
  extractNorthStarText,
  parseCanonEntitiesFromFiles,
  parseStyleSpecMarkdown,
} from "./canon-parser";
import { LocalFileTraceStore, LocalFsStorageAdapter } from "./storage-fs";
import { InMemoryTraceStore } from "./storage-memory";

interface WorkspaceSlot {
  storage: WorkspaceStoragePort;
  index: DerivedIndexPort;
  traceStore: TraceStorePort;
  proposals: ProposalManager;
  vault: InMemoryPseudonymVault;
  diagnosticsByDoc: Map<string, Diagnostic[]>;
  useMockRuntime: boolean;
}

export interface TypibookEngineOptions {
  acpRuntime?: AgentRuntimePort;
  mockRuntime?: AgentRuntimePort;
  defaultRuntime?: "fx" | "mock";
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
  private readonly defaultRuntime: "fx" | "mock";

  constructor(options: TypibookEngineOptions = {}) {
    this.acpRuntime = options.acpRuntime ?? new AcpRuntimeAdapter();
    this.mockRuntime = options.mockRuntime ?? new MockAgentRuntimeAdapter();
    this.defaultRuntime = options.defaultRuntime ?? "fx";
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
    override?: "fx" | "mock",
  ): AgentRuntimePort {
    const target = override ?? (slot.useMockRuntime ? "mock" : this.defaultRuntime);
    return target === "mock" ? this.mockRuntime : this.acpRuntime;
  }

  async registerWorkspace(params: {
    storage: WorkspaceStoragePort;
    index?: DerivedIndexPort;
    traceStore?: TraceStorePort;
    useMockRuntime?: boolean;
  }): Promise<WorkspaceDetailResponse> {
    const { storage } = params;
    const index =
      params.index ?? new InMemoryIndexAdapter({ workspaceId: storage.workspaceId });
    const traceStore = params.traceStore ?? new InMemoryTraceStore();
    const vault = await InMemoryPseudonymVault.fromStorage(storage);
    const proposals = new ProposalManager({ storage });

    const slot: WorkspaceSlot = {
      storage,
      index,
      traceStore,
      proposals,
      vault,
      diagnosticsByDoc: new Map(),
      useMockRuntime: params.useMockRuntime ?? this.defaultRuntime === "mock",
    };

    this.workspaces.set(storage.workspaceId, slot);
    await this.rebuildWorkspaceIndex(storage.workspaceId);
    return this.getWorkspaceDetail(storage.workspaceId);
  }

  async openLocalWorkspace(
    rootDir: string,
    options?: { workspaceId?: string; useMockRuntime?: boolean },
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
    return this.registerWorkspace({
      storage: effectiveStorage,
      index,
      traceStore,
      useMockRuntime: options?.useMockRuntime,
    });
  }

  async getHarnessStatus(): Promise<HarnessStatus> {
    const status = await detectFxHarnessStatus();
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
      },
      config,
      genrePack,
      documents: docs.map((d) => d.meta),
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
    if (req.model || req.effort) {
      const currentWriter =
        config.agents.writer ?? createFxRoleConfig({ model: "gemini-3.5-flash-lite" });
      config.agents.writer = createFxRoleConfig({
        ...currentWriter,
        ...(req.model ? { model: req.model } : {}),
        ...(req.effort ? { effort: req.effort } : {}),
      });
    }
    if (req.useMockRuntime !== undefined) {
      slot.useMockRuntime = req.useMockRuntime;
    }

    await slot.storage.writeConfig(config);
    return this.getWorkspaceDetail(workspaceId);
  }

  async rebuildWorkspaceIndex(
    workspaceId: string,
  ): Promise<{ ok: boolean; documentCount: number; symbolCount: number; assertionCount: number }> {
    const slot = this.getSlot(workspaceId);

    // If local FS SQLite cache exists, clearing it proves Principle 1 (derived view is 100% rebuildable)
    const stats = await rebuildIndexFromStorage(
      slot.index,
      slot.storage,
      (docId, relPath, raw, tick) => parseDocument(docId, relPath, raw, tick),
      (files) => parseCanonEntitiesFromFiles(workspaceId, files),
    );

    await slot.vault.hydrateFromStorage(slot.storage);

    // Refresh Tier 0 static diagnostics on all indexed docs
    const docs = await slot.index.listDocuments();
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
      const projected = applyDecisionsAndStaleness(staticRes.diagnostics, decisions, doc);
      slot.diagnosticsByDoc.set(doc.meta.docId, projected);
    }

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

    await slot.storage.writeManuscript(relPath, rawText);
    const parsed = parseDocument(docId, relPath, rawText, nextTick);
    await slot.index.upsertDocument(parsed);
    await this.refreshStaticDiagnostics(slot, parsed);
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

    await slot.storage.writeManuscript(existing.meta.path, req.rawText);
    const updated = parseDocument(
      existing.meta.docId,
      existing.meta.path,
      req.rawText,
      existing.meta.tick,
    );
    await slot.index.upsertDocument(updated);
    const staticDiagnostics = await this.refreshStaticDiagnostics(slot, updated);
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
    await slot.index.upsertDocument(restored);
    await this.refreshStaticDiagnostics(slot, restored);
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
    return updatedList.find((d) => d.id === diagId) ?? { ...found, status: "intentional_ignored" };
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
      config.agents.writer ??
      createFxRoleConfig({ model: "gemini-3.5-flash-lite", effort: "low" });
    const roleConfig: AgentRoleConfig = createFxRoleConfig({
      ...roleConfigBase,
      ...(req.model ? { model: req.model } : {}),
      ...(req.effort ? { effort: req.effort } : {}),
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

    const roleConfig = createFxRoleConfig({
      ...(config.agents.extractor ?? {}),
      model: req.model ?? config.agents.extractor?.model ?? "gemini-3.5-flash-lite",
      effort: "low",
    });

    let acceptedFacts: BiTemporalAssertion[] = [];
    let conflictProposals: Proposal[] = [];
    let verifiedDiagnostics: Diagnostic[] = [];
    let discardedHallucinations = 0;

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
        "3. 调用 `submit_checkpoint_findings` 一次性合批提交结果。",
      ].join("\n"),
      userPrompt: `请对章节 ${doc.meta.docId}（${doc.meta.title}）执行合批事实提取与窄问题一致性核查，并通过 submit_checkpoint_findings 提交。`,
      maxPulls: 2,
      compiledBriefSnapshot: material,
      handlers,
    });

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

    return {
      acceptedFacts,
      conflictProposals,
      diagnostics: slot.diagnosticsByDoc.get(doc.meta.docId) ?? [],
      discardedHallucinations,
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

    const roleConfig = createFxRoleConfig({
      ...(config.agents.blind_reader ?? {}),
      model: req.model ?? config.agents.blind_reader?.model ?? "gemini-3.5-flash-lite",
      effort: "low",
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

    return {
      guess: recordedGuess,
      ...(leakDiagnostic ? { diagnostic: leakDiagnostic } : {}),
      traceId,
    };
  }

  async dispose(): Promise<void> {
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
