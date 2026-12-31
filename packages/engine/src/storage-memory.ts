import type {
  BiTemporalAssertion,
  ContextTraceSnapshot,
  DecisionRecord,
  PseudonymEntry,
  TraceStorePort,
  WorkspaceConfig,
  WorkspaceStateCachePort,
  WorkspaceStateSnapshot,
  WorkspaceStoragePort,
} from "@typibook/contracts";

/**
 * Zero-disk in-memory storage adapter for cloud multi-tenant SaaS deployments,
 * serverless workers, or fast isolated tests.
 */
export class InMemoryStorageAdapter implements WorkspaceStoragePort {
  readonly workspaceId: string;
  readonly storageKind = "memory" as const;

  private config: WorkspaceConfig;
  private readonly manuscripts = new Map<string, string>();
  private readonly canonFiles = new Map<string, string>();
  private readonly assertionsLedger: BiTemporalAssertion[] = [];
  private readonly decisionsLedger: DecisionRecord[] = [];
  private vaultEntries: PseudonymEntry[] = [];

  constructor(params: {
    config: WorkspaceConfig;
    manuscripts?: Record<string, string>;
    canonFiles?: Record<string, string>;
    assertionsLedger?: BiTemporalAssertion[];
    decisionsLedger?: DecisionRecord[];
    vaultEntries?: PseudonymEntry[];
  }) {
    this.workspaceId = params.config.id;
    this.config = structuredClone(params.config);
    if (params.manuscripts) {
      for (const [k, v] of Object.entries(params.manuscripts)) {
        this.manuscripts.set(k, v);
      }
    }
    if (params.canonFiles) {
      for (const [k, v] of Object.entries(params.canonFiles)) {
        this.canonFiles.set(k, v);
      }
    }
    if (params.assertionsLedger) {
      this.assertionsLedger.push(...structuredClone(params.assertionsLedger));
    }
    if (params.decisionsLedger) {
      this.decisionsLedger.push(...structuredClone(params.decisionsLedger));
    }
    if (params.vaultEntries) {
      this.vaultEntries = structuredClone(params.vaultEntries);
    }
  }

  async readConfig(): Promise<WorkspaceConfig> {
    return structuredClone(this.config);
  }

  async writeConfig(config: WorkspaceConfig): Promise<void> {
    this.config = structuredClone(config);
  }

  async listManuscriptFiles(): Promise<string[]> {
    return Array.from(this.manuscripts.keys()).sort();
  }

  async readManuscript(relativePath: string): Promise<string | null> {
    return this.manuscripts.get(relativePath) ?? null;
  }

  async writeManuscript(relativePath: string, content: string): Promise<void> {
    this.manuscripts.set(relativePath, content);
  }

  async listCanonFiles(): Promise<string[]> {
    return Array.from(this.canonFiles.keys()).sort();
  }

  async readCanonFile(relativePath: string): Promise<string | null> {
    return this.canonFiles.get(relativePath) ?? null;
  }

  async writeCanonFile(relativePath: string, content: string): Promise<void> {
    this.canonFiles.set(relativePath, content);
  }

  async deleteCanonFile(relativePath: string): Promise<void> {
    this.canonFiles.delete(relativePath);
  }

  async readAssertionsLedger(): Promise<BiTemporalAssertion[]> {
    return structuredClone(this.assertionsLedger);
  }

  async appendAssertionsLedger(items: BiTemporalAssertion[]): Promise<void> {
    this.assertionsLedger.push(...structuredClone(items));
  }

  async readDecisionsLedger(): Promise<DecisionRecord[]> {
    return structuredClone(this.decisionsLedger);
  }

  async appendDecisionLedger(item: DecisionRecord): Promise<void> {
    this.decisionsLedger.push(structuredClone(item));
  }

  async readVaultEntries(): Promise<PseudonymEntry[]> {
    return structuredClone(this.vaultEntries);
  }

  async writeVaultEntries(entries: PseudonymEntry[]): Promise<void> {
    this.vaultEntries = structuredClone(entries);
  }
}

export class InMemoryTraceStore implements TraceStorePort {
  private readonly traces = new Map<string, ContextTraceSnapshot>();

  async saveTrace(trace: ContextTraceSnapshot): Promise<void> {
    this.traces.set(trace.traceId, structuredClone(trace));
  }

  async listTraces(workspaceId: string): Promise<ContextTraceSnapshot[]> {
    return Array.from(this.traces.values())
      .filter((t) => t.workspaceId === workspaceId)
      .sort((a, b) => b.compiledAt.localeCompare(a.compiledAt));
  }

  async getTrace(traceId: string): Promise<ContextTraceSnapshot | null> {
    return this.traces.get(traceId) ?? null;
  }
}

export class InMemoryStateCache implements WorkspaceStateCachePort {
  private snapshot: WorkspaceStateSnapshot | null = null;

  async loadState(): Promise<WorkspaceStateSnapshot | null> {
    return this.snapshot ? structuredClone(this.snapshot) : null;
  }

  async saveState(snapshot: WorkspaceStateSnapshot): Promise<void> {
    this.snapshot = structuredClone(snapshot);
  }

  async clearState(): Promise<void> {
    this.snapshot = null;
  }
}
