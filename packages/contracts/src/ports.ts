import type {
  AcpWireFrame,
  AgentRoleConfig,
  BiTemporalAssertion,
  BlindReaderGuess,
  ChapterDigest,
  CompiledWorkspace,
  ContextTraceSnapshot,
  DecisionRecord,
  Diagnostic,
  FoldedSymbolState,
  MacroMap,
  ParsedDocument,
  Proposal,
  PseudonymEntry,
  SearchHit,
  Span,
  SymbolNode,
  TemporalContradiction,
  WorkspaceConfig,
  ZoomPullLog,
} from "./schemas";

/**
 * Abstract storage port enabling local filesystem folders, desktop IPC,
 * or multi-tenant cloud DB/S3 backends without changing core engine logic.
 */
export interface WorkspaceStoragePort {
  readonly workspaceId: string;
  readonly storageKind: "local_fs" | "memory";
  /** Optional physical root path when backed by local POSIX filesystem (used solely for OS sandbox deny rules). */
  readonly physicalRootPath?: string;

  readConfig(): Promise<WorkspaceConfig>;
  writeConfig(config: WorkspaceConfig): Promise<void>;

  listManuscriptFiles(): Promise<string[]>;
  readManuscript(relativePath: string): Promise<string | null>;
  writeManuscript(relativePath: string, content: string): Promise<void>;

  listCanonFiles(): Promise<string[]>;
  readCanonFile(relativePath: string): Promise<string | null>;
  writeCanonFile(relativePath: string, content: string): Promise<void>;
  deleteCanonFile?(relativePath: string): Promise<void>;

  readAssertionsLedger(): Promise<BiTemporalAssertion[]>;
  appendAssertionsLedger(items: BiTemporalAssertion[]): Promise<void>;

  readDecisionsLedger(): Promise<DecisionRecord[]>;
  appendDecisionLedger(item: DecisionRecord): Promise<void>;

  readVaultEntries(): Promise<PseudonymEntry[]>;
  writeVaultEntries(entries: PseudonymEntry[]): Promise<void>;
}

export interface DerivedIndexPort {
  upsertDocument(doc: ParsedDocument): Promise<void>;
  deleteDocument(docId: string): Promise<void>;
  getDocument(docId: string): Promise<ParsedDocument | null>;
  listDocuments(): Promise<ParsedDocument[]>;

  upsertChapterDigest(digest: ChapterDigest): Promise<void>;
  getChapterDigest(docId: string): Promise<ChapterDigest | null>;
  listChapterDigests(maxTick?: number): Promise<ChapterDigest[]>;

  upsertSymbol(symbol: SymbolNode): Promise<void>;
  listSymbols(): Promise<SymbolNode[]>;
  getSymbol(symbolId: string): Promise<SymbolNode | null>;

  upsertAssertions(assertions: BiTemporalAssertion[]): Promise<void>;
  listAssertions(filter?: {
    maxTick?: number;
    subjectId?: string;
    source?: "canon" | "extracted" | "override";
    status?: "active" | "conflict_pending" | "retracted";
  }): Promise<BiTemporalAssertion[]>;

  foldSymbolStateAsOf(symbolId: string, asOfTick: number): Promise<FoldedSymbolState | null>;
  foldAllStatesAsOf(asOfTick: number): Promise<FoldedSymbolState[]>;

  searchAsOf(
    query: string,
    options: { maxTick: number; limit?: number; docId?: string },
  ): Promise<SearchHit[]>;

  detectTemporalContradictions(maxTick?: number): Promise<TemporalContradiction[]>;
  computeMacroMap(asOfTick: number, northStar: string): Promise<MacroMap>;

  clearAll(): Promise<void>;
  close(): Promise<void>;
}

export interface PseudonymVaultPort {
  listMappings(): Promise<PseudonymEntry[]>;
  upsertMapping(entry: PseudonymEntry): Promise<void>;
  removeMapping(realName: string): Promise<void>;
  maskText(text: string): Promise<{ masked: string; appliedCount: number }>;
  unmaskText(text: string): Promise<string>;
}

export interface TraceStorePort {
  saveTrace(trace: ContextTraceSnapshot): Promise<void>;
  listTraces(workspaceId: string): Promise<ContextTraceSnapshot[]>;
  getTrace(traceId: string): Promise<ContextTraceSnapshot | null>;
}

export interface PersistedProposalTarget {
  proposalId: string;
  path: string;
  tick: number;
}

export interface PersistedUndoEntry {
  docId: string;
  previousRawText: string;
  proposalId: string;
}

export interface WorkspaceStateSnapshot {
  version: 1;
  workspaceId: string;
  updatedAt: string;
  proposals: Proposal[];
  docTargets: PersistedProposalTarget[];
  undoStacks: PersistedUndoEntry[];
  nonRuleDiagnostics: Diagnostic[];
  chapterDigests: ChapterDigest[];
  extractedAssertions: BiTemporalAssertion[];
}

export interface WorkspaceStateCachePort {
  loadState(): Promise<WorkspaceStateSnapshot | null>;
  saveState(snapshot: WorkspaceStateSnapshot): Promise<void>;
  clearState(): Promise<void>;
}

export type MediatedTaskKind = "writer" | "checkpoint_linter" | "blind_reader";

export interface ProseSubmissionInput {
  targetSpanId: string;
  mode: "replace" | "insert_after";
  proseText: string;
  macroAlignmentNote?: string;
}

export interface OutlineAdjustmentInput {
  title: string;
  rationale: string;
  suggestedChange: string;
}

export interface CheckpointFindingsInput {
  assertions: Array<{
    subjectIds: string[];
    predicate: string;
    value: unknown;
    timeExpr?: string;
    quote: string;
    confidence?: number;
  }>;
  diagnostics: Array<{
    spanId: string;
    severity: "error" | "warning" | "hint";
    rubric: string;
    quote: string;
    message: string;
    suggestion?: string;
  }>;
  digest?: {
    summary: string;
    keyBeats?: string[];
  };
}

export interface MediatedToolHandlers {
  getCompiledWorkspace?: () => Promise<CompiledWorkspace>;
  inspectMacroMap?: (scope?: string) => Promise<MacroMap>;
  traceSymbolArc?: (symbolIdOrName: string) => Promise<{
    symbol: SymbolNode | null;
    folded: FoldedSymbolState | null;
    mentions: SearchHit[];
  }>;
  readProjectedSpans?: (
    docId: string,
    startIndex: number,
    endIndex: number,
  ) => Promise<{ docId: string; spans: Array<{ spanId: string; index: number; text: string }> }>;
  submitProseProposal?: (
    input: ProseSubmissionInput,
  ) => Promise<{ accepted: boolean; error?: string; proposalId?: string }>;
  proposeOutlineAdjustment?: (
    input: OutlineAdjustmentInput,
  ) => Promise<{ accepted: boolean; proposalId?: string }>;

  getCheckpointMaterial?: () => Promise<{
    docId: string;
    tick: number;
    spans: Array<{ spanId: string; index: number; text: string }>;
    narrowQuestions: Array<{ id: string; question: string; relatedSymbolIds: string[] }>;
    knownSymbols: Array<{ id: string; name: string; kind: string }>;
  }>;
  submitCheckpointFindings?: (
    input: CheckpointFindingsInput,
  ) => Promise<{ accepted: boolean; error?: string; verifiedDiagnostics: number; acceptedFacts: number }>;

  getBlindReadingPassages?: () => Promise<{
    question: string;
    passages: Array<{ docTitle: string; spanId: string; text: string }>;
  }>;
  submitBlindReaderGuess?: (
    input: Omit<BlindReaderGuess, "secretId" | "question" | "leakedEarly">,
  ) => Promise<{ accepted: boolean; guess: BlindReaderGuess }>;
}

export type AgentStreamEvent =
  | { type: "status"; message: string; timestamp: number }
  | { type: "thought"; text: string; timestamp: number }
  | { type: "message_chunk"; text: string; timestamp: number }
  | { type: "mcp_call"; tool: string; status: "started" | "completed" | "failed"; preview?: string; timestamp: number }
  | { type: "security_block"; tool: string; reason: string; timestamp: number }
  | { type: "proposal_ready"; proposal: Proposal; timestamp: number }
  | { type: "diagnostics_ready"; diagnostics: Diagnostic[]; timestamp: number }
  | { type: "blind_guess_ready"; guess: BlindReaderGuess; timestamp: number }
  | { type: "done"; traceId: string; timestamp: number }
  | { type: "error"; message: string; timestamp: number };

export interface MediatedTaskRequest {
  runId: string;
  workspaceId: string;
  taskKind: MediatedTaskKind;
  physicalWorkspaceRoot?: string;
  roleConfig: AgentRoleConfig;
  systemPrompt: string;
  userPrompt: string;
  maxPulls: number;
  compiledBriefSnapshot: unknown;
  handlers: MediatedToolHandlers;
  onEvent?: (event: AgentStreamEvent) => void;
}

export interface MediatedTaskResult {
  runId: string;
  completed: boolean;
  submittedViaMcp: boolean;
  finalAssistantText: string;
  sandboxMode: "os_enforced" | "protocol_enforced" | "mock";
  zoomPullLogs: ZoomPullLog[];
  acpFrames: AcpWireFrame[];
  blockedNativeTools: string[];
  tokenUsage?: Record<string, number>;
}

export interface AgentRuntimePort {
  readonly runtimeId: string;
  executeMediatedTask(request: MediatedTaskRequest): Promise<MediatedTaskResult>;
  dispose(): Promise<void>;
}

export interface SpanUpdateInput {
  docId: string;
  rawText?: string;
  spans?: Span[];
}
