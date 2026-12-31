import type {
  AgentRoleConfig,
  BiTemporalAssertion,
  BlindReaderGuess,
  ChapterDigest,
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
  SecretTier,
  StyleSpec,
  SymbolKind,
  TransparencyMode,
  WorkspaceConfig,
  WorkspaceSummary,
} from "./schemas";

export type RuntimeMode = "acp" | "mock";

export interface UpdateWorkspaceSettingsRequest {
  genre?: GenreId;
  privacy?: PrivacyPolicy;
  transparencyMode?: TransparencyMode;
  provider?: string;
  model?: string;
  effort?: string;
  useMockRuntime?: boolean;
  agents?: Partial<Record<"writer" | "extractor" | "blind_reader", Partial<AgentRoleConfig>>>;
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
  provider?: string;
  model?: string;
  effort?: string;
  command?: string;
  args?: string[];
  runtimeOverride?: RuntimeMode;
}

export interface RunABCompareRequest {
  docId: string;
  instruction: string;
  targetSpanId?: string;
  mode: "replace" | "insert_after";
  variantA: {
    label: string;
    command?: string;
    args?: string[];
    provider?: string;
    model?: string;
    effort?: string;
    runtime?: RuntimeMode;
  };
  variantB: {
    label: string;
    command?: string;
    args?: string[];
    provider?: string;
    model?: string;
    effort?: string;
    runtime?: RuntimeMode;
  };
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
  runtimeOverride?: RuntimeMode;
  provider?: string;
  model?: string;
}

export interface RunCheckpointResponse {
  acceptedFacts: BiTemporalAssertion[];
  conflictProposals: Proposal[];
  diagnostics: Diagnostic[];
  discardedHallucinations: number;
  chapterDigest?: ChapterDigest;
  traceId: string;
}

export interface RunBlindReaderRequest {
  docId: string;
  secretId?: string;
  question?: string;
  runtimeOverride?: RuntimeMode;
  provider?: string;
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
  canRevertDocIds?: string[];
}

export interface CreateWorkspaceRequest {
  rootPath: string;
  id?: string;
  name: string;
  genre: GenreId;
  privacy?: PrivacyPolicy;
  transparencyMode?: TransparencyMode;
  northStar?: string;
  initialChapterTitle?: string;
}

export interface MountWorkspaceRequest {
  rootPath: string;
  workspaceId?: string;
  useMockRuntime?: boolean;
}

export interface ExportWorkspaceResponse {
  workspaceId: string;
  name: string;
  filename: string;
  format: "markdown_bundle";
  markdown: string;
  documentCount: number;
  totalWords: number;
  exportedAt: string;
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

export interface CanonEntityDoc {
  id: string;
  relativePath: string;
  name: string;
  kind: SymbolKind;
  secretTier: SecretTier;
  aliases: Array<{ alias: string; fromTick: number }>;
  description: string;
  maskPresentation?: string;
  truth?: string;
  readerQuestion?: string;
  secretKeywords?: string[];
  originState?: string;
  horizonTrend?: string;
  attributes?: Record<string, unknown>;
  knowing?: Record<string, string>;
  bodyNotes: string;
  rawMarkdown: string;
}

export interface CanonOverviewResponse {
  northStarMarkdown: string;
  styleMarkdown: string;
  parsedStyle: StyleSpec;
  entities: CanonEntityDoc[];
}

export interface SaveCanonDocRequest {
  northStarMarkdown?: string;
  styleMarkdown?: string;
}

export interface UpsertCanonEntityRequest {
  id: string;
  name: string;
  kind: SymbolKind;
  secretTier: SecretTier;
  aliases?: Array<{ alias: string; fromTick: number }>;
  description?: string;
  maskPresentation?: string;
  truth?: string;
  readerQuestion?: string;
  secretKeywords?: string[];
  originState?: string;
  horizonTrend?: string;
  attributes?: Record<string, unknown>;
  knowing?: Record<string, string>;
  bodyNotes?: string;
}

export interface ExampleWorkspaceHint {
  id: string;
  name: string;
  genre: GenreId;
  rootPath: string;
}

export interface EngineHealthResponse {
  ok: boolean;
  version: string;
  harness: HarnessStatus;
  examples?: ExampleWorkspaceHint[];
}
