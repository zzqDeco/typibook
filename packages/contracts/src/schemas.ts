import { Type, type Static } from "@sinclair/typebox";

export const GenreIdSchema = Type.Union([
  Type.Literal("long-fiction"),
  Type.Literal("short-fiction"),
  Type.Literal("essay"),
  Type.Literal("diary"),
]);
export type GenreId = Static<typeof GenreIdSchema>;

export const PrivacyPolicySchema = Type.Union([
  Type.Literal("public"),
  Type.Literal("pseudonymize"),
  Type.Literal("local_only"),
  Type.Literal("private_none"),
]);
export type PrivacyPolicy = Static<typeof PrivacyPolicySchema>;

export const TransparencyModeSchema = Type.Union([
  Type.Literal("strict_masking"),
  Type.Literal("authorial_irony"),
]);
export type TransparencyMode = Static<typeof TransparencyModeSchema>;

export const NarrativePhaseSchema = Type.Union([
  Type.Literal("accumulate"),
  Type.Literal("advance"),
  Type.Literal("climax"),
  Type.Literal("release"),
]);
export type NarrativePhase = Static<typeof NarrativePhaseSchema>;

export const SecretTierSchema = Type.Union([
  Type.Literal("open"),
  Type.Literal("confidential"),
  Type.Literal("top_secret"),
]);
export type SecretTier = Static<typeof SecretTierSchema>;

export const KnowingLevelSchema = Type.Union([
  Type.Literal("knows"),
  Type.Literal("suspects"),
  Type.Literal("unaware"),
  Type.Literal("misbelieves"),
]);
export type KnowingLevel = Static<typeof KnowingLevelSchema>;

export const SymbolKindSchema = Type.Union([
  Type.Literal("character"),
  Type.Literal("location"),
  Type.Literal("item"),
  Type.Literal("secret"),
  Type.Literal("motif"),
  Type.Literal("person"),
  Type.Literal("mood"),
  Type.Literal("concept"),
]);
export type SymbolKind = Static<typeof SymbolKindSchema>;

export const DocumentFrontmatterSchema = Type.Object({
  title: Type.Optional(Type.String()),
  pov: Type.Optional(Type.String()),
  time_expr: Type.Optional(Type.String()),
  privacy: Type.Optional(PrivacyPolicySchema),
  phase: Type.Optional(NarrativePhaseSchema),
  tension: Type.Optional(Type.Number()),
  summary: Type.Optional(Type.String()),
  locked_spans: Type.Optional(Type.Array(Type.String())),
  keep_spans: Type.Optional(Type.Array(Type.String())),
  tags: Type.Optional(Type.Array(Type.String())),
  extra: Type.Optional(Type.Record(Type.String(), Type.Unknown())),
});
export type DocumentFrontmatter = Static<typeof DocumentFrontmatterSchema>;

export const SpanAnchorSchema = Type.Object({
  docId: Type.String(),
  ordinalHint: Type.Number(),
  normHash: Type.String(),
  simHash: Type.String(),
  prevHash: Type.String(),
  nextHash: Type.String(),
});
export type SpanAnchor = Static<typeof SpanAnchorSchema>;

export const SpanSchema = Type.Object({
  spanId: Type.String(),
  docId: Type.String(),
  index: Type.Number(),
  text: Type.String(),
  startOffset: Type.Number(),
  endOffset: Type.Number(),
  isPrivate: Type.Boolean(),
  lockedByHuman: Type.Boolean(),
  keepSpans: Type.Array(Type.String()),
  anchor: SpanAnchorSchema,
});
export type Span = Static<typeof SpanSchema>;

export const SpanReconcileStatusSchema = Type.Union([
  Type.Literal("exact"),
  Type.Literal("relocated"),
  Type.Literal("disconnected"),
]);
export type SpanReconcileStatus = Static<typeof SpanReconcileStatusSchema>;

export interface SpanReconcileEntry {
  oldSpanId: string;
  newSpanId: string | null;
  status: SpanReconcileStatus;
  similarity: number;
}

export const DocumentMetaSchema = Type.Object({
  docId: Type.String(),
  path: Type.String(),
  title: Type.String(),
  tick: Type.Number(),
  wordCount: Type.Number(),
  contentHash: Type.String(),
  frontmatter: DocumentFrontmatterSchema,
  updatedAt: Type.String(),
});
export type DocumentMeta = Static<typeof DocumentMetaSchema>;

export interface ParsedDocument {
  meta: DocumentMeta;
  rawText: string;
  frontmatterRaw: string;
  bodyText: string;
  spans: Span[];
}

export const ClauseDiffSegmentSchema = Type.Object({
  op: Type.Union([
    Type.Literal("equal"),
    Type.Literal("insert"),
    Type.Literal("delete"),
  ]),
  text: Type.String(),
});
export type ClauseDiffSegment = Static<typeof ClauseDiffSegmentSchema>;

export const SpanPatchHunkSchema = Type.Object({
  hunkId: Type.String(),
  spanId: Type.String(),
  mode: Type.Union([Type.Literal("replace"), Type.Literal("insert_after")]),
  oldText: Type.String(),
  newText: Type.String(),
  clauses: Type.Array(ClauseDiffSegmentSchema),
  keepSpansVerified: Type.Boolean(),
  missingKeepSpans: Type.Array(Type.String()),
});
export type SpanPatchHunk = Static<typeof SpanPatchHunkSchema>;

export const HardGateReportSchema = Type.Object({
  passed: Type.Boolean(),
  thinkLeak: Type.Boolean(),
  truncated: Type.Boolean(),
  rep12Ratio: Type.Number(),
  periodicLoop: Type.Boolean(),
  keepSpansPassed: Type.Boolean(),
  missingKeepSpans: Type.Array(Type.String()),
  cleanedText: Type.String(),
  reasons: Type.Array(Type.String()),
});
export type HardGateReport = Static<typeof HardGateReportSchema>;

export const SymbolAliasSchema = Type.Object({
  alias: Type.String(),
  fromTick: Type.Number(),
});
export type SymbolAlias = Static<typeof SymbolAliasSchema>;

export const SymbolNodeSchema = Type.Object({
  id: Type.String(),
  workspaceId: Type.String(),
  kind: SymbolKindSchema,
  canonicalName: Type.String(),
  aliases: Type.Array(SymbolAliasSchema),
  secretTier: SecretTierSchema,
  maskPresentation: Type.Optional(Type.String()),
  description: Type.String(),
  attributes: Type.Record(Type.String(), Type.Unknown()),
});
export type SymbolNode = Static<typeof SymbolNodeSchema>;

export const BiTemporalAssertionSchema = Type.Object({
  id: Type.String(),
  workspaceId: Type.String(),
  subjectIds: Type.Array(Type.String()),
  predicate: Type.String(),
  value: Type.Unknown(),
  tick: Type.Number(),
  timeExpr: Type.Optional(Type.String()),
  resolvedInstantRange: Type.Optional(Type.Tuple([Type.Number(), Type.Number()])),
  provenanceSpan: Type.Optional(SpanAnchorSchema),
  quote: Type.Optional(Type.String()),
  source: Type.Union([
    Type.Literal("canon"),
    Type.Literal("extracted"),
    Type.Literal("override"),
  ]),
  confidence: Type.Number(),
  status: Type.Union([
    Type.Literal("active"),
    Type.Literal("conflict_pending"),
    Type.Literal("retracted"),
  ]),
  chapterDocId: Type.Optional(Type.String()),
  createdAt: Type.Optional(Type.String()),
});
export type BiTemporalAssertion = Static<typeof BiTemporalAssertionSchema>;

export const FoldedSymbolStateSchema = Type.Object({
  symbol: SymbolNodeSchema,
  asOfTick: Type.Number(),
  effectiveName: Type.String(),
  attributes: Type.Record(Type.String(), Type.Unknown()),
  knowing: Type.Record(Type.String(), KnowingLevelSchema),
  recentEvents: Type.Array(
    Type.Object({
      assertionId: Type.String(),
      tick: Type.Number(),
      predicate: Type.String(),
      value: Type.Unknown(),
      source: Type.String(),
      quote: Type.Optional(Type.String()),
    }),
  ),
  trajectory: Type.Object({
    originState: Type.String(),
    turningPoint: Type.String(),
    currentState: Type.String(),
    horizonTrend: Type.String(),
  }),
});
export type FoldedSymbolState = Static<typeof FoldedSymbolStateSchema>;

export const TemporalContradictionSchema = Type.Object({
  id: Type.String(),
  docId: Type.String(),
  tick: Type.Number(),
  timeExpr: Type.String(),
  message: Type.String(),
  conflictingTick: Type.Number(),
  conflictingTimeExpr: Type.String(),
});
export type TemporalContradiction = Static<typeof TemporalContradictionSchema>;

export const SearchHitSchema = Type.Object({
  docId: Type.String(),
  spanId: Type.String(),
  tick: Type.Number(),
  text: Type.String(),
  score: Type.Number(),
  bm25Rank: Type.Optional(Type.Number()),
});
export type SearchHit = Static<typeof SearchHitSchema>;

export const ChapterDigestSchema = Type.Object({
  docId: Type.String(),
  workspaceId: Type.String(),
  tick: Type.Number(),
  contentHash: Type.String(),
  digest: Type.String(),
  keyBeats: Type.Array(Type.String()),
  source: Type.Union([
    Type.Literal("checkpoint_agent"),
    Type.Literal("heuristic"),
  ]),
  updatedAt: Type.String(),
});
export type ChapterDigest = Static<typeof ChapterDigestSchema>;

export const MacroChapterNodeSchema = Type.Object({
  docId: Type.String(),
  title: Type.String(),
  tick: Type.Number(),
  summary: Type.String(),
  digestSource: Type.Optional(
    Type.Union([
      Type.Literal("frontmatter"),
      Type.Literal("checkpoint_agent"),
      Type.Literal("heuristic"),
    ]),
  ),
  keyBeats: Type.Optional(Type.Array(Type.String())),
  wordCount: Type.Number(),
  tensionScore: Type.Number(),
  phase: NarrativePhaseSchema,
  timeExpr: Type.Optional(Type.String()),
});
export type MacroChapterNode = Static<typeof MacroChapterNodeSchema>;

export const ArcTrajectorySchema = Type.Object({
  symbolId: Type.String(),
  name: Type.String(),
  kind: SymbolKindSchema,
  originState: Type.String(),
  turningPoint: Type.String(),
  currentState: Type.String(),
  horizonTrend: Type.String(),
});
export type ArcTrajectory = Static<typeof ArcTrajectorySchema>;

export const OpenLoopSchema = Type.Object({
  id: Type.String(),
  title: Type.String(),
  plantedAtTick: Type.Number(),
  lastMentionedTick: Type.Number(),
  status: Type.Union([
    Type.Literal("open"),
    Type.Literal("echoed"),
    Type.Literal("resolved"),
  ]),
  description: Type.String(),
  relatedSymbolIds: Type.Array(Type.String()),
});
export type OpenLoop = Static<typeof OpenLoopSchema>;

export const DormantMotifSchema = Type.Object({
  symbolId: Type.String(),
  name: Type.String(),
  lastSeenTick: Type.Number(),
  sampleQuote: Type.String(),
});
export type DormantMotif = Static<typeof DormantMotifSchema>;

export const MacroMapSchema = Type.Object({
  workspaceId: Type.String(),
  asOfTick: Type.Number(),
  northStar: Type.String(),
  chapters: Type.Array(MacroChapterNodeSchema),
  currentPhaseAdvice: Type.String(),
  trajectories: Type.Array(ArcTrajectorySchema),
  openLoops: Type.Array(OpenLoopSchema),
  dormantMotifs: Type.Array(DormantMotifSchema),
  temporalContradictions: Type.Array(TemporalContradictionSchema),
});
export type MacroMap = Static<typeof MacroMapSchema>;

export const StyleSpecSchema = Type.Object({
  stance: Type.String(),
  tabooPhrases: Type.Array(Type.String()),
  voiceAnchors: Type.Array(Type.String()),
  rhythmGuidance: Type.String(),
});
export type StyleSpec = Static<typeof StyleSpecSchema>;

export const EpistemicBoundarySchema = Type.Object({
  mode: TransparencyModeSchema,
  povSymbolId: Type.Optional(Type.String()),
  povName: Type.Optional(Type.String()),
  authorSecrets: Type.Array(
    Type.Object({
      symbolId: Type.String(),
      label: Type.String(),
      truthOrMask: Type.String(),
      povKnows: KnowingLevelSchema,
    }),
  ),
  appellationTable: Type.Array(
    Type.Object({
      referredAs: Type.String(),
      targetLabel: Type.String(),
      note: Type.String(),
    }),
  ),
  hardProhibitions: Type.Array(Type.String()),
});
export type EpistemicBoundary = Static<typeof EpistemicBoundarySchema>;

export const ViewTokenSchema = Type.Object({
  tokenId: Type.String(),
  workspaceId: Type.String(),
  maxTick: Type.Number(),
  povSymbolId: Type.Optional(Type.String()),
  transparencyMode: TransparencyModeSchema,
  privacyPolicy: PrivacyPolicySchema,
  allowZoomPulls: Type.Boolean(),
  maxPulls: Type.Number(),
});
export type ViewToken = Static<typeof ViewTokenSchema>;

export const ProjectedSpanViewSchema = Type.Object({
  spanId: Type.String(),
  index: Type.Number(),
  text: Type.String(),
  isPrivateFolded: Type.Boolean(),
  lockedByHuman: Type.Boolean(),
  keepSpans: Type.Array(Type.String()),
});
export type ProjectedSpanView = Static<typeof ProjectedSpanViewSchema>;

export const CompiledWorkspaceSchema = Type.Object({
  taskId: Type.String(),
  workspaceId: Type.String(),
  genre: GenreIdSchema,
  targetDocId: Type.String(),
  targetTick: Type.Number(),
  prefixCacheOrder: Type.Array(Type.String()),
  styleSpec: StyleSpecSchema,
  macroMap: MacroMapSchema,
  epistemicBoundary: EpistemicBoundarySchema,
  previousTailText: Type.String(),
  targetSpans: Type.Array(ProjectedSpanViewSchema),
  omittedSections: Type.Array(Type.String()),
  estimatedTokens: Type.Number(),
  privacyRedactionsCount: Type.Number(),
  pseudonymReplacementsCount: Type.Number(),
});
export type CompiledWorkspace = Static<typeof CompiledWorkspaceSchema>;

export const ProposalKindSchema = Type.Union([
  Type.Literal("prose_patch"),
  Type.Literal("outline_adjustment"),
  Type.Literal("fact_conflict"),
]);
export type ProposalKind = Static<typeof ProposalKindSchema>;

export const ProposalSchema = Type.Object({
  id: Type.String(),
  workspaceId: Type.String(),
  kind: ProposalKindSchema,
  docId: Type.String(),
  baselineHash: Type.String(),
  status: Type.Union([
    Type.Literal("pending"),
    Type.Literal("accepted"),
    Type.Literal("rejected"),
    Type.Literal("conflicted"),
    Type.Literal("reverted"),
  ]),
  title: Type.String(),
  macroAlignmentNote: Type.Optional(Type.String()),
  outlineSuggestion: Type.Optional(Type.String()),
  conflictDetail: Type.Optional(
    Type.Object({
      existingAssertion: BiTemporalAssertionSchema,
      incomingAssertion: BiTemporalAssertionSchema,
      reason: Type.String(),
    }),
  ),
  hunks: Type.Array(SpanPatchHunkSchema),
  hardGateReport: HardGateReportSchema,
  agentId: Type.String(),
  modelId: Type.Optional(Type.String()),
  traceId: Type.String(),
  createdAt: Type.String(),
});
export type Proposal = Static<typeof ProposalSchema>;

export const DiagnosticSchema = Type.Object({
  id: Type.String(),
  stableKey: Type.String(),
  workspaceId: Type.String(),
  docId: Type.String(),
  spanId: Type.String(),
  layer: Type.Union([
    Type.Literal("rule"),
    Type.Literal("fact_narrow"),
    Type.Literal("blind_reader"),
    Type.Literal("soft_critic"),
  ]),
  severity: Type.Union([
    Type.Literal("error"),
    Type.Literal("warning"),
    Type.Literal("hint"),
  ]),
  rubric: Type.String(),
  quote: Type.String(),
  quoteVerified: Type.Boolean(),
  message: Type.String(),
  suggestion: Type.Optional(Type.String()),
  status: Type.Union([
    Type.Literal("active"),
    Type.Literal("intentional_ignored"),
    Type.Literal("stale"),
  ]),
  createdAt: Type.String(),
});
export type Diagnostic = Static<typeof DiagnosticSchema>;

export const DecisionRecordSchema = Type.Object({
  id: Type.String(),
  workspaceId: Type.String(),
  kind: Type.Union([
    Type.Literal("intentional_ignore"),
    Type.Literal("outline_accepted"),
    Type.Literal("conflict_resolved"),
  ]),
  targetKey: Type.String(),
  ruleVersion: Type.String(),
  rationale: Type.String(),
  createdAt: Type.String(),
});
export type DecisionRecord = Static<typeof DecisionRecordSchema>;

export const BlindReaderGuessSchema = Type.Object({
  secretId: Type.String(),
  question: Type.String(),
  guess: Type.String(),
  certainty: Type.Union([
    Type.Literal("certain"),
    Type.Literal("strong"),
    Type.Literal("slight"),
    Type.Literal("no_idea"),
  ]),
  evidenceQuotes: Type.Array(Type.String()),
  leakedEarly: Type.Boolean(),
});
export type BlindReaderGuess = Static<typeof BlindReaderGuessSchema>;

export const ZoomPullLogSchema = Type.Object({
  tool: Type.String(),
  args: Type.Unknown(),
  resultPreview: Type.String(),
  timestamp: Type.Number(),
});
export type ZoomPullLog = Static<typeof ZoomPullLogSchema>;

export const AcpWireFrameSchema = Type.Object({
  direction: Type.Union([Type.Literal("out"), Type.Literal("in")]),
  timestamp: Type.Number(),
  method: Type.Optional(Type.String()),
  summary: Type.String(),
  payload: Type.Unknown(),
});
export type AcpWireFrame = Static<typeof AcpWireFrameSchema>;

export const ContextTraceSnapshotSchema = Type.Object({
  traceId: Type.String(),
  workspaceId: Type.String(),
  taskKind: Type.Union([
    Type.Literal("writer"),
    Type.Literal("checkpoint_linter"),
    Type.Literal("blind_reader"),
  ]),
  agentId: Type.String(),
  modelId: Type.Optional(Type.String()),
  sandboxMode: Type.Union([
    Type.Literal("os_enforced"),
    Type.Literal("protocol_enforced"),
    Type.Literal("mock"),
  ]),
  compiledAt: Type.String(),
  compiledBrief: Type.Unknown(),
  zoomPullLogs: Type.Array(ZoomPullLogSchema),
  acpFrames: Type.Array(AcpWireFrameSchema),
  blockedNativeTools: Type.Array(Type.String()),
  tokenUsage: Type.Optional(Type.Record(Type.String(), Type.Number())),
});
export type ContextTraceSnapshot = Static<typeof ContextTraceSnapshotSchema>;

export const AgentRoleConfigSchema = Type.Object({
  agentId: Type.String(),
  label: Type.Optional(Type.String()),
  command: Type.String(),
  args: Type.Array(Type.String()),
  env: Type.Optional(Type.Record(Type.String(), Type.String())),
  provider: Type.Optional(Type.String()),
  model: Type.Optional(Type.String()),
  effort: Type.Optional(Type.String()),
  sessionConfig: Type.Optional(Type.Record(Type.String(), Type.String())),
  trust: Type.Union([Type.Literal("local"), Type.Literal("cloud")]),
});
export type AgentRoleConfig = Static<typeof AgentRoleConfigSchema>;

export const GenrePackManifestSchema = Type.Object({
  id: GenreIdSchema,
  name: Type.String(),
  description: Type.String(),
  symbolKinds: Type.Array(SymbolKindSchema),
  defaultTransparency: TransparencyModeSchema,
  defaultPrivacy: PrivacyPolicySchema,
  enableFactContradictionLint: Type.Boolean(),
  enableBlindReader: Type.Boolean(),
  enableQualityScoreCritic: Type.Boolean(),
  enableCrossDocMotifResonance: Type.Boolean(),
  tokenBudget: Type.Object({
    total: Type.Number(),
    styleSpec: Type.Number(),
    macroMap: Type.Number(),
    epistemic: Type.Number(),
    workingWindow: Type.Number(),
  }),
  writerGuidance: Type.String(),
  criticRubrics: Type.Array(Type.String()),
});
export type GenrePackManifest = Static<typeof GenrePackManifestSchema>;

export const WorkspaceConfigSchema = Type.Object({
  id: Type.String(),
  name: Type.String(),
  genre: GenreIdSchema,
  privacy: PrivacyPolicySchema,
  transparencyMode: TransparencyModeSchema,
  agents: Type.Record(Type.String(), AgentRoleConfigSchema),
});
export type WorkspaceConfig = Static<typeof WorkspaceConfigSchema>;

export const WorkspaceSummarySchema = Type.Object({
  id: Type.String(),
  name: Type.String(),
  genre: GenreIdSchema,
  privacy: PrivacyPolicySchema,
  transparencyMode: TransparencyModeSchema,
  documentCount: Type.Number(),
  totalWords: Type.Number(),
  pendingProposals: Type.Number(),
  activeDiagnostics: Type.Number(),
  storageKind: Type.Union([Type.Literal("local_fs"), Type.Literal("memory")]),
  physicalRootPath: Type.Optional(Type.String()),
});
export type WorkspaceSummary = Static<typeof WorkspaceSummarySchema>;

export const PseudonymEntrySchema = Type.Object({
  realName: Type.String(),
  alias: Type.String(),
  category: Type.String(),
});
export type PseudonymEntry = Static<typeof PseudonymEntrySchema>;

export const AcpConfigOptionChoiceSchema = Type.Object({
  value: Type.String(),
  name: Type.String(),
  description: Type.Optional(Type.String()),
});
export type AcpConfigOptionChoice = Static<typeof AcpConfigOptionChoiceSchema>;

export const AcpSessionConfigOptionSchema = Type.Object({
  id: Type.String(),
  name: Type.String(),
  category: Type.Optional(Type.String()),
  currentValue: Type.Optional(Type.String()),
  options: Type.Array(AcpConfigOptionChoiceSchema),
});
export type AcpSessionConfigOption = Static<typeof AcpSessionConfigOptionSchema>;

export const DiscoveredAcpAgentSchema = Type.Object({
  id: Type.String(),
  name: Type.String(),
  command: Type.String(),
  defaultArgs: Type.Array(Type.String()),
  resolvedPath: Type.Optional(Type.String()),
  version: Type.Optional(Type.String()),
  available: Type.Boolean(),
});
export type DiscoveredAcpAgent = Static<typeof DiscoveredAcpAgentSchema>;

export const HarnessStatusSchema = Type.Object({
  acpAvailable: Type.Boolean(),
  defaultAgentId: Type.Optional(Type.String()),
  discoveredAgents: Type.Array(DiscoveredAcpAgentSchema),
  discoveredConfigOptions: Type.Array(AcpSessionConfigOptionSchema),
  sandboxExecAvailable: Type.Boolean(),
  activeProcesses: Type.Number(),
  defaultRuntime: Type.Union([Type.Literal("acp"), Type.Literal("mock")]),
  availableModels: Type.Array(Type.String()),
});
export type HarnessStatus = Static<typeof HarnessStatusSchema>;

export interface WorkspaceWatchEvent {
  type:
    | "connected"
    | "document_updated"
    | "document_created"
    | "document_deleted"
    | "canon_updated"
    | "config_updated";
  workspaceId: string;
  docId?: string;
  relativePath?: string;
  reconcileSummary?: {
    exact: number;
    relocated: number;
    disconnected: number;
  };
  timestamp: number;
}
