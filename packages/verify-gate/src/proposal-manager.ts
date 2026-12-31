import type {
  BiTemporalAssertion,
  HardGateReport,
  ParsedDocument,
  PersistedProposalTarget,
  PersistedUndoEntry,
  Proposal,
  Span,
  SpanPatchHunk,
  WorkspaceStoragePort,
} from "@typibook/contracts";
import {
  applyReverseSpanPatches,
  computeContentHash,
  parseDocument,
} from "@typibook/core-text";

let proposalCounter = 0;

function nextProposalId(): string {
  proposalCounter += 1;
  const rand = Math.floor(Math.random() * 0xffffffff)
    .toString(16)
    .padStart(8, "0");
  return `prop_${Date.now().toString(36)}_${proposalCounter.toString(36)}_${rand}`;
}

function canonicalStringify(value: unknown): string {
  if (typeof value === "string") {
    return JSON.stringify(value.trim());
  }
  if (value === null || typeof value !== "object") {
    return JSON.stringify(value);
  }
  if (Array.isArray(value)) {
    return `[${value.map((item) => canonicalStringify(item)).join(",")}]`;
  }
  const obj = value as Record<string, unknown>;
  const keys = Object.keys(obj).sort();
  return `{${keys
    .map((k) => `${JSON.stringify(k)}:${canonicalStringify(obj[k])}`)
    .join(",")}}`;
}

function assertionValuesEqual(a: unknown, b: unknown): boolean {
  if (a === b) return true;
  if (typeof a === "string" && typeof b === "string") {
    return a.trim() === b.trim();
  }
  return canonicalStringify(a) === canonicalStringify(b);
}

function makePassingHardGateReport(cleanedText: string): HardGateReport {
  return {
    passed: true,
    thinkLeak: false,
    truncated: false,
    rep12Ratio: 0,
    periodicLoop: false,
    keepSpansPassed: true,
    missingKeepSpans: [],
    cleanedText,
    reasons: [],
  };
}

interface UndoEntry {
  docId: string;
  previousRawText: string;
  proposalId: string;
}

interface ProposalDocTarget {
  path: string;
  tick: number;
}

export interface CreateProseProposalParams {
  doc: ParsedDocument;
  hunks: SpanPatchHunk[];
  title: string;
  macroAlignmentNote?: string;
  agentId: string;
  modelId?: string;
  traceId: string;
  hardGateReport: HardGateReport;
}

export interface CreateOutlineProposalParams {
  docId: string;
  baselineHash?: string;
  title: string;
  outlineSuggestion: string;
  macroAlignmentNote?: string;
  agentId: string;
  modelId?: string;
  traceId: string;
  hardGateReport?: HardGateReport;
}

export interface AcceptProposalResult {
  proposal: Proposal;
  updatedDoc: ParsedDocument | null;
  conflictReason?: string;
  canRevert: boolean;
}

export class ProposalManager {
  private readonly storage: WorkspaceStoragePort;
  private readonly proposals = new Map<string, Proposal>();
  private readonly docTargets = new Map<string, ProposalDocTarget>();
  private readonly undoStacks = new Map<string, UndoEntry[]>();

  constructor(deps: { storage: WorkspaceStoragePort }) {
    this.storage = deps.storage;
  }

  createProseProposal(params: CreateProseProposalParams): Proposal {
    const {
      doc,
      hunks,
      title,
      macroAlignmentNote,
      agentId,
      modelId,
      traceId,
      hardGateReport,
    } = params;

    const spanById = new Map<string, Span>();
    for (let i = 0; i < doc.spans.length; i++) {
      spanById.set(doc.spans[i].spanId, doc.spans[i]);
    }

    const reasons = [...hardGateReport.reasons];
    const missingKeepSet = new Set<string>(hardGateReport.missingKeepSpans);
    let keepSpansPassed = hardGateReport.keepSpansPassed;
    let passed = hardGateReport.passed;

    if (hunks.length === 0) {
      passed = false;
      reasons.push("Proposal contains no patch hunks");
    }

    for (let i = 0; i < hunks.length; i++) {
      const hunk = hunks[i];
      const targetSpan = spanById.get(hunk.spanId);
      if (!targetSpan) {
        passed = false;
        reasons.push(`Target span not found: ${hunk.spanId}`);
        continue;
      }

      if (targetSpan.lockedByHuman) {
        passed = false;
        reasons.push(`Target span ${hunk.spanId} is locked by human`);
      }

      if (!hunk.keepSpansVerified) {
        passed = false;
        keepSpansPassed = false;
        for (let m = 0; m < hunk.missingKeepSpans.length; m++) {
          missingKeepSet.add(hunk.missingKeepSpans[m]);
        }
        reasons.push(
          `Hunk ${hunk.hunkId} violates keep_spans: ${hunk.missingKeepSpans.join(", ")}`,
        );
      }
    }

    const effectiveReport: HardGateReport = {
      ...hardGateReport,
      passed,
      keepSpansPassed,
      missingKeepSpans: Array.from(missingKeepSet),
      reasons,
    };

    const proposal: Proposal = {
      id: nextProposalId(),
      workspaceId: this.storage.workspaceId,
      kind: "prose_patch",
      docId: doc.meta.docId,
      baselineHash: doc.meta.contentHash,
      status: effectiveReport.passed ? "pending" : "rejected",
      title,
      macroAlignmentNote,
      hunks,
      hardGateReport: effectiveReport,
      agentId,
      modelId,
      traceId,
      createdAt: new Date().toISOString(),
    };

    this.proposals.set(proposal.id, proposal);
    this.docTargets.set(proposal.id, {
      path: doc.meta.path,
      tick: doc.meta.tick,
    });

    return proposal;
  }

  createOutlineProposal(params: CreateOutlineProposalParams): Proposal {
    const proposal: Proposal = {
      id: nextProposalId(),
      workspaceId: this.storage.workspaceId,
      kind: "outline_adjustment",
      docId: params.docId,
      baselineHash: params.baselineHash ?? "",
      status: "pending",
      title: params.title,
      macroAlignmentNote: params.macroAlignmentNote,
      outlineSuggestion: params.outlineSuggestion,
      hunks: [],
      hardGateReport:
        params.hardGateReport ?? makePassingHardGateReport(params.outlineSuggestion),
      agentId: params.agentId,
      modelId: params.modelId,
      traceId: params.traceId,
      createdAt: new Date().toISOString(),
    };

    this.proposals.set(proposal.id, proposal);
    return proposal;
  }

  /**
   * Triages extracted assertions against existing active canon/override assertions.
   * - Conflicts on `(subjectIds[0], predicate)` with a different value emit a
   *   `kind: "fact_conflict"` Proposal instead of silently overwriting canon.
   * - Non-conflicting assertions are returned in `accepted` (optimistic commit).
   */
  triageExtractedAssertions(
    existing: BiTemporalAssertion[],
    incoming: BiTemporalAssertion[],
    docId: string,
    baselineHash: string,
    agentId: string,
    traceId: string,
  ): { accepted: BiTemporalAssertion[]; conflicts: Proposal[] } {
    // Index active authoritative assertions by (subjectIds[0], predicate)
    // Precedence: override > canon, then higher tick
    const authorityByKey = new Map<string, BiTemporalAssertion>();

    for (let i = 0; i < existing.length; i++) {
      const item = existing[i];
      if (
        item.status !== "active" ||
        (item.source !== "canon" && item.source !== "override") ||
        item.subjectIds.length === 0
      ) {
        continue;
      }

      const key = `${item.subjectIds[0]}\0${item.predicate}`;
      const prev = authorityByKey.get(key);
      if (!prev) {
        authorityByKey.set(key, item);
        continue;
      }

      const prevRank = prev.source === "override" ? 2 : 1;
      const itemRank = item.source === "override" ? 2 : 1;
      if (itemRank > prevRank || (itemRank === prevRank && item.tick >= prev.tick)) {
        authorityByKey.set(key, item);
      }
    }

    const accepted: BiTemporalAssertion[] = [];
    const conflicts: Proposal[] = [];

    for (let i = 0; i < incoming.length; i++) {
      const inc = incoming[i];
      const primarySubject = inc.subjectIds[0];

      if (!primarySubject) {
        accepted.push(inc);
        continue;
      }

      const key = `${primarySubject}\0${inc.predicate}`;
      const authority = authorityByKey.get(key);

      if (authority && !assertionValuesEqual(authority.value, inc.value)) {
        const conflictReason = `Incoming assertion (${JSON.stringify(inc.value)}) conflicts with active ${authority.source} value (${JSON.stringify(authority.value)}) for ${primarySubject}.${inc.predicate}`;

        const proposal: Proposal = {
          id: nextProposalId(),
          workspaceId: this.storage.workspaceId,
          kind: "fact_conflict",
          docId,
          baselineHash,
          status: "pending",
          title: `事实冲突：${primarySubject} · ${inc.predicate}`,
          conflictDetail: {
            existingAssertion: authority,
            incomingAssertion: {
              ...inc,
              status: "conflict_pending",
            },
            reason: conflictReason,
          },
          hunks: [],
          hardGateReport: makePassingHardGateReport(inc.quote ?? ""),
          agentId,
          traceId,
          createdAt: new Date().toISOString(),
        };

        this.proposals.set(proposal.id, proposal);
        conflicts.push(proposal);
      } else {
        accepted.push(inc);
      }
    }

    return { accepted, conflicts };
  }

  listProposals(): Proposal[] {
    return Array.from(this.proposals.values());
  }

  getProposal(id: string): Proposal | null {
    return this.proposals.get(id) ?? null;
  }

  rejectProposal(id: string): Proposal | null {
    const proposal = this.proposals.get(id);
    if (!proposal) return null;
    proposal.status = "rejected";
    return proposal;
  }

  async acceptProposal(
    proposalId: string,
    selectedHunkIds?: string[],
  ): Promise<AcceptProposalResult> {
    const proposal = this.proposals.get(proposalId);
    if (!proposal) {
      throw new Error(`Proposal not found: ${proposalId}`);
    }

    if (proposal.status !== "pending") {
      return {
        proposal,
        updatedDoc: null,
        conflictReason: `Proposal cannot be accepted because status is "${proposal.status}"`,
        canRevert: this.canRevert(proposal.docId),
      };
    }

    if (proposal.kind !== "prose_patch") {
      proposal.status = "accepted";
      return {
        proposal,
        updatedDoc: null,
        canRevert: this.canRevert(proposal.docId),
      };
    }

    if (!proposal.hardGateReport.passed) {
      proposal.status = "rejected";
      return {
        proposal,
        updatedDoc: null,
        conflictReason: `Hard gate failed: ${proposal.hardGateReport.reasons.join("; ")}`,
        canRevert: this.canRevert(proposal.docId),
      };
    }

    const target = this.docTargets.get(proposal.id);
    if (!target) {
      proposal.status = "conflicted";
      return {
        proposal,
        updatedDoc: null,
        conflictReason: `Missing target document metadata for proposal ${proposal.id}`,
        canRevert: this.canRevert(proposal.docId),
      };
    }

    const currentRaw = await this.storage.readManuscript(target.path);
    if (currentRaw === null) {
      proposal.status = "conflicted";
      return {
        proposal,
        updatedDoc: null,
        conflictReason: `Manuscript file not found at ${target.path}`,
        canRevert: this.canRevert(proposal.docId),
      };
    }

    const currentHash = computeContentHash(currentRaw);
    if (currentHash !== proposal.baselineHash) {
      proposal.status = "conflicted";
      return {
        proposal,
        updatedDoc: null,
        conflictReason: `Baseline hash mismatch: expected ${proposal.baselineHash}, found ${currentHash}`,
        canRevert: this.canRevert(proposal.docId),
      };
    }

    let hunksToApply = proposal.hunks;
    if (selectedHunkIds !== undefined) {
      const selectedSet = new Set(selectedHunkIds);
      hunksToApply = proposal.hunks.filter((h) => selectedSet.has(h.hunkId));
      if (hunksToApply.length === 0) {
        return {
          proposal,
          updatedDoc: null,
          conflictReason: "No matching hunks selected for acceptance",
          canRevert: this.canRevert(proposal.docId),
        };
      }
    }

    const currentDoc = parseDocument(
      proposal.docId,
      target.path,
      currentRaw,
      target.tick,
    );

    // Defense-in-depth check against locked spans before writing
    const currentSpanMap = new Map(currentDoc.spans.map((s) => [s.spanId, s]));
    for (let i = 0; i < hunksToApply.length; i++) {
      const span = currentSpanMap.get(hunksToApply[i].spanId);
      if (!span) {
        proposal.status = "conflicted";
        return {
          proposal,
          updatedDoc: null,
          conflictReason: `Span ${hunksToApply[i].spanId} no longer exists in document`,
          canRevert: this.canRevert(proposal.docId),
        };
      }
      if (span.lockedByHuman) {
        proposal.status = "rejected";
        return {
          proposal,
          updatedDoc: null,
          conflictReason: `Span ${span.spanId} is locked by human`,
          canRevert: this.canRevert(proposal.docId),
        };
      }
    }

    const patchedRaw = applyReverseSpanPatches(currentDoc, hunksToApply);

    const stack = this.undoStacks.get(proposal.docId) ?? [];
    stack.push({
      docId: proposal.docId,
      previousRawText: currentRaw,
      proposalId: proposal.id,
    });
    this.undoStacks.set(proposal.docId, stack);

    await this.storage.writeManuscript(target.path, patchedRaw);
    proposal.status = "accepted";

    const updatedDoc = parseDocument(
      proposal.docId,
      target.path,
      patchedRaw,
      target.tick,
    );

    return {
      proposal,
      updatedDoc,
      canRevert: this.canRevert(proposal.docId),
    };
  }

  async revertLastAccept(
    docId: string,
    docPath: string,
    tick: number,
  ): Promise<ParsedDocument | null> {
    const stack = this.undoStacks.get(docId);
    if (!stack || stack.length === 0) {
      return null;
    }

    const entry = stack.pop()!;
    await this.storage.writeManuscript(docPath, entry.previousRawText);

    const proposal = this.proposals.get(entry.proposalId);
    if (proposal) {
      proposal.status = "reverted";
    }

    return parseDocument(docId, docPath, entry.previousRawText, tick);
  }

  canRevert(docId: string): boolean {
    const stack = this.undoStacks.get(docId);
    return stack !== undefined && stack.length > 0;
  }

  listRevertableDocIds(): string[] {
    const out: string[] = [];
    for (const [docId, stack] of this.undoStacks.entries()) {
      if (stack.length > 0) {
        out.push(docId);
      }
    }
    return out.sort();
  }

  exportState(): {
    proposals: Proposal[];
    docTargets: PersistedProposalTarget[];
    undoStacks: PersistedUndoEntry[];
  } {
    const proposals = Array.from(this.proposals.values()).map((p) => structuredClone(p));
    const docTargets: PersistedProposalTarget[] = [];
    for (const [proposalId, target] of this.docTargets.entries()) {
      docTargets.push({ proposalId, path: target.path, tick: target.tick });
    }
    const undoStacks: PersistedUndoEntry[] = [];
    for (const entries of this.undoStacks.values()) {
      for (const entry of entries) {
        undoStacks.push({ ...entry });
      }
    }
    return { proposals, docTargets, undoStacks };
  }

  hydrateState(state: {
    proposals?: Proposal[];
    docTargets?: PersistedProposalTarget[];
    undoStacks?: PersistedUndoEntry[];
  }): void {
    this.proposals.clear();
    this.docTargets.clear();
    this.undoStacks.clear();

    for (const proposal of state.proposals ?? []) {
      this.proposals.set(proposal.id, structuredClone(proposal));
    }
    for (const target of state.docTargets ?? []) {
      this.docTargets.set(target.proposalId, { path: target.path, tick: target.tick });
    }
    for (const entry of state.undoStacks ?? []) {
      const stack = this.undoStacks.get(entry.docId) ?? [];
      stack.push({ ...entry });
      this.undoStacks.set(entry.docId, stack);
    }
  }
}
