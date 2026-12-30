import type {
  BiTemporalAssertion,
  BlindReaderGuess,
  CompiledWorkspace,
  ContextTraceSnapshot,
  DecisionRecord,
  Diagnostic,
  DocumentMeta,
  FoldedSymbolState,
  GenreId,
  GenrePackManifest,
  HarnessStatus,
  MacroMap,
  ParsedDocument,
  PrivacyPolicy,
  Proposal,
  PseudonymEntry,
  TransparencyMode,
  WorkspaceConfig,
  WorkspaceSummary,
} from "./schemas";

export interface UpdateWorkspaceSettingsRequest {
  genre?: GenreId;
  privacy?: PrivacyPolicy;
  transparencyMode?: TransparencyMode;
  model?: string;
  effort?: string;
  useMockRuntime?: boolean;
}

export interface CreateDocumentRequest {
  title: string;
  initialBody?: string;
  pov?: string;
  timeExpr?: string;
  privacy?: PrivacyPolicy;
}

export interface SaveDocumentRequest {
  rawText: string;
}

export interface ToggleSpanMetaRequest {
  spanId: string;
  lockedByHuman?: boolean;
  addKeepSpan?: string;
  removeKeepSpan?: string;
}

export interface RunWriterTaskRequest {
  docId: string;
  instruction: string;
  targetSpanId?: string;
  mode: "replace" | "insert_after";
  model?: string;
  effort?: string;
  runtimeOverride?: "fx" | "mock";
}

export interface RunABCompareRequest {
  docId: string;
  instruction: string;
  targetSpanId?: string;
  mode: "replace" | "insert_after";
  variantA: { label: string; model?: string; effort?: string; runtime?: "fx" | "mock" };
  variantB: { label: string; model?: string; effort?: string; runtime?: "fx" | "mock" };
}

export interface ABCompareResponse {
  compiledBrief: CompiledWorkspace;
  proposalA: Proposal | null;
  proposalB: Proposal | null;
  traceIdA: string;
  traceIdB: string;
}

export interface RunCheckpointRequest {
  docId: string;
  runtimeOverride?: "fx" | "mock";
  model?: string;
}

export interface RunCheckpointResponse {
  acceptedFacts: BiTemporalAssertion[];
  conflictProposals: Proposal[];
  diagnostics: Diagnostic[];
  discardedHallucinations: number;
  traceId: string;
}

export interface RunBlindReaderRequest {
  docId: string;
  secretId?: string;
  question?: string;
  runtimeOverride?: "fx" | "mock";
  model?: string;
}

export interface RunBlindReaderResponse {
  guess: BlindReaderGuess;
  diagnostic?: Diagnostic;
  traceId: string;
}

export interface AcceptProposalRequest {
  selectedHunkIds?: string[];
}

export interface AcceptProposalResponse {
  proposal: Proposal;
  document: ParsedDocument | null;
  canRevert: boolean;
}

export interface ResolveConflictRequest {
  resolution: "accept_override" | "reject_incoming";
  rationale?: string;
}

export interface IgnoreDiagnosticRequest {
  rationale: string;
}

export interface WorkspaceDetailResponse {
  summary: WorkspaceSummary;
  config: WorkspaceConfig;
  genrePack: GenrePackManifest;
  documents: DocumentMeta[];
}

export interface AsOfSnapshotResponse {
  asOfTick: number;
  macroMap: MacroMap;
  states: FoldedSymbolState[];
  assertions: BiTemporalAssertion[];
}

export interface LedgerOverviewResponse {
  assertions: BiTemporalAssertion[];
  decisions: DecisionRecord[];
  conflicts: Proposal[];
  vault: PseudonymEntry[];
}

export interface VaultPreviewResponse {
  original: string;
  masked: string;
  unmasked: string;
  appliedCount: number;
}

export interface EngineHealthResponse {
  ok: boolean;
  version: string;
  harness: HarnessStatus;
}
