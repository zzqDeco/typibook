import * as fs from "node:fs";
import * as path from "node:path";
import { parse as parseYaml, stringify as stringifyYaml } from "yaml";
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
import { createAcpRoleConfig } from "@typibook/acp-harness";

function assertSafeRelativePath(rootDir: string, relativePath: string): string {
  const normalized = path.normalize(relativePath).replace(/^[/\\]+/, "");
  const full = path.resolve(rootDir, normalized);
  const resolvedRoot = path.resolve(rootDir);
  if (full !== resolvedRoot && !full.startsWith(resolvedRoot + path.sep)) {
    throw new Error(`Path traversal rejected: ${relativePath}`);
  }
  return full;
}

function listFilesRecursive(baseDir: string, relPrefix = ""): string[] {
  if (!fs.existsSync(baseDir)) return [];
  const entries = fs.readdirSync(baseDir, { withFileTypes: true });
  const results: string[] = [];
  for (const entry of entries) {
    if (entry.name.startsWith(".")) continue;
    const rel = relPrefix ? `${relPrefix}/${entry.name}` : entry.name;
    const full = path.join(baseDir, entry.name);
    if (entry.isDirectory()) {
      results.push(...listFilesRecursive(full, rel));
    } else if (entry.isFile() && entry.name.endsWith(".md")) {
      results.push(rel);
    }
  }
  return results.sort();
}

function readJsonl<T>(filePath: string): T[] {
  if (!fs.existsSync(filePath)) return [];
  const raw = fs.readFileSync(filePath, "utf8");
  const out: T[] = [];
  for (const line of raw.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed) continue;
    try {
      out.push(JSON.parse(trimmed) as T);
    } catch {
      // Skip torn/corrupt tail line gracefully
    }
  }
  return out;
}

function appendJsonl(filePath: string, items: unknown[]): void {
  if (items.length === 0) return;
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  const lines = items.map((item) => JSON.stringify(item)).join("\n") + "\n";
  fs.appendFileSync(filePath, lines, "utf8");
}

/**
 * Local POSIX filesystem storage adapter preserving 100% pure Markdown + YAML source of truth:
 * - `typibook.yaml`
 * - `manuscript/*.md`
 * - `canon/**\/*.md`
 * - `.typibook/ledger/assertions.jsonl` & `decisions.jsonl` (Git-tracked overrides)
 * - `.typibook/local/vault.json` (gitignored local privacy pseudonym vault)
 */
export class LocalFsStorageAdapter implements WorkspaceStoragePort {
  readonly workspaceId: string;
  readonly storageKind = "local_fs" as const;
  readonly physicalRootPath: string;

  constructor(rootDir: string, explicitId?: string) {
    this.physicalRootPath = path.resolve(rootDir);
    this.workspaceId = explicitId ?? path.basename(this.physicalRootPath);
  }

  private get configPath(): string {
    return path.join(this.physicalRootPath, "typibook.yaml");
  }

  private get manuscriptDir(): string {
    return path.join(this.physicalRootPath, "manuscript");
  }

  private get canonDir(): string {
    return path.join(this.physicalRootPath, "canon");
  }

  private get assertionsLedgerPath(): string {
    return path.join(this.physicalRootPath, ".typibook", "ledger", "assertions.jsonl");
  }

  private get decisionsLedgerPath(): string {
    return path.join(this.physicalRootPath, ".typibook", "ledger", "decisions.jsonl");
  }

  private get vaultPath(): string {
    return path.join(this.physicalRootPath, ".typibook", "local", "vault.json");
  }

  get cacheDir(): string {
    return path.join(this.physicalRootPath, ".typibook", "cache");
  }

  get sqliteDbPath(): string {
    fs.mkdirSync(this.cacheDir, { recursive: true });
    return path.join(this.cacheDir, "index.sqlite");
  }

  async readConfig(): Promise<WorkspaceConfig> {
    if (!fs.existsSync(this.configPath)) {
      return {
        id: this.workspaceId,
        name: this.workspaceId,
        genre: "long-fiction",
        privacy: "public",
        transparencyMode: "authorial_irony",
        agents: {
          writer: createAcpRoleConfig({ agentId: "acp-writer" }),
          extractor: createAcpRoleConfig({ agentId: "acp-extractor" }),
          blind_reader: createAcpRoleConfig({ agentId: "acp-blind-reader" }),
        },
      };
    }

    const raw = fs.readFileSync(this.configPath, "utf8");
    const parsed = (parseYaml(raw) ?? {}) as Partial<WorkspaceConfig>;
    return {
      id: parsed.id ?? this.workspaceId,
      name: parsed.name ?? this.workspaceId,
      genre: parsed.genre ?? "long-fiction",
      privacy: parsed.privacy ?? "public",
      transparencyMode: parsed.transparencyMode ?? "authorial_irony",
      agents: parsed.agents ?? {
        writer: createAcpRoleConfig({ agentId: "acp-writer" }),
        extractor: createAcpRoleConfig({ agentId: "acp-extractor" }),
        blind_reader: createAcpRoleConfig({ agentId: "acp-blind-reader" }),
      },
    };
  }

  async writeConfig(config: WorkspaceConfig): Promise<void> {
    fs.mkdirSync(this.physicalRootPath, { recursive: true });
    fs.writeFileSync(this.configPath, stringifyYaml(config), "utf8");
  }

  async listManuscriptFiles(): Promise<string[]> {
    return listFilesRecursive(this.manuscriptDir);
  }

  async readManuscript(relativePath: string): Promise<string | null> {
    const full = assertSafeRelativePath(this.manuscriptDir, relativePath);
    if (!fs.existsSync(full)) return null;
    return fs.readFileSync(full, "utf8");
  }

  async writeManuscript(relativePath: string, content: string): Promise<void> {
    const full = assertSafeRelativePath(this.manuscriptDir, relativePath);
    fs.mkdirSync(path.dirname(full), { recursive: true });
    // Atomic write via temp + rename so concurrent readers never see half-written files
    const tmpPath = `${full}.typibook.tmp.${process.pid}.${Date.now()}`;
    fs.writeFileSync(tmpPath, content, "utf8");
    fs.renameSync(tmpPath, full);
  }

  async listCanonFiles(): Promise<string[]> {
    return listFilesRecursive(this.canonDir);
  }

  async readCanonFile(relativePath: string): Promise<string | null> {
    const full = assertSafeRelativePath(this.canonDir, relativePath);
    if (!fs.existsSync(full)) return null;
    return fs.readFileSync(full, "utf8");
  }

  async writeCanonFile(relativePath: string, content: string): Promise<void> {
    const full = assertSafeRelativePath(this.canonDir, relativePath);
    fs.mkdirSync(path.dirname(full), { recursive: true });
    fs.writeFileSync(full, content, "utf8");
  }

  async deleteCanonFile(relativePath: string): Promise<void> {
    const full = assertSafeRelativePath(this.canonDir, relativePath);
    if (fs.existsSync(full)) {
      fs.rmSync(full, { force: true });
    }
  }

  async readAssertionsLedger(): Promise<BiTemporalAssertion[]> {
    return readJsonl<BiTemporalAssertion>(this.assertionsLedgerPath);
  }

  async appendAssertionsLedger(items: BiTemporalAssertion[]): Promise<void> {
    appendJsonl(this.assertionsLedgerPath, items);
  }

  async readDecisionsLedger(): Promise<DecisionRecord[]> {
    return readJsonl<DecisionRecord>(this.decisionsLedgerPath);
  }

  async appendDecisionLedger(item: DecisionRecord): Promise<void> {
    appendJsonl(this.decisionsLedgerPath, [item]);
  }

  async readVaultEntries(): Promise<PseudonymEntry[]> {
    const target = fs.existsSync(this.vaultPath)
      ? this.vaultPath
      : path.join(this.canonDir, "demo-vault.seed.json");
    if (!fs.existsSync(target)) return [];
    try {
      const parsed = JSON.parse(fs.readFileSync(target, "utf8"));
      return Array.isArray(parsed) ? (parsed as PseudonymEntry[]) : [];
    } catch {
      return [];
    }
  }

  async writeVaultEntries(entries: PseudonymEntry[]): Promise<void> {
    fs.mkdirSync(path.dirname(this.vaultPath), { recursive: true });
    fs.writeFileSync(this.vaultPath, JSON.stringify(entries, null, 2), "utf8");
  }
}

export class LocalFileTraceStore implements TraceStorePort {
  private readonly tracesDir: string;

  constructor(workspaceRootDir: string) {
    this.tracesDir = path.join(path.resolve(workspaceRootDir), ".typibook", "cache", "traces");
  }

  async saveTrace(trace: ContextTraceSnapshot): Promise<void> {
    fs.mkdirSync(this.tracesDir, { recursive: true });
    const file = path.join(this.tracesDir, `${trace.traceId}.json`);
    fs.writeFileSync(file, JSON.stringify(trace, null, 2), "utf8");
  }

  async listTraces(workspaceId: string): Promise<ContextTraceSnapshot[]> {
    if (!fs.existsSync(this.tracesDir)) return [];
    const files = fs
      .readdirSync(this.tracesDir)
      .filter((f) => f.endsWith(".json"));
    const items: ContextTraceSnapshot[] = [];
    for (const file of files) {
      try {
        const parsed = JSON.parse(
          fs.readFileSync(path.join(this.tracesDir, file), "utf8"),
        ) as ContextTraceSnapshot;
        if (parsed.workspaceId === workspaceId) {
          items.push(parsed);
        }
      } catch {
        // ignore corrupt trace cache
      }
    }
    return items.sort((a, b) => b.compiledAt.localeCompare(a.compiledAt));
  }

  async getTrace(traceId: string): Promise<ContextTraceSnapshot | null> {
    const file = path.join(this.tracesDir, `${traceId}.json`);
    if (!fs.existsSync(file)) return null;
    try {
      return JSON.parse(fs.readFileSync(file, "utf8")) as ContextTraceSnapshot;
    } catch {
      return null;
    }
  }
}

/**
 * Derived session state cache persisted atomically under `.typibook/cache/session-state.json`
 * (gitignored). Preserves pending proposals, undo stacks, non-rule diagnostics, and rolling
 * chapter digests across process restarts while remaining 100% safely deletable.
 */
export class LocalFileStateCache implements WorkspaceStateCachePort {
  private readonly statePath: string;

  constructor(workspaceRootDir: string) {
    this.statePath = path.join(
      path.resolve(workspaceRootDir),
      ".typibook",
      "cache",
      "session-state.json",
    );
  }

  async loadState(): Promise<WorkspaceStateSnapshot | null> {
    if (!fs.existsSync(this.statePath)) return null;
    try {
      const parsed = JSON.parse(
        fs.readFileSync(this.statePath, "utf8"),
      ) as Partial<WorkspaceStateSnapshot>;
      if (!parsed || parsed.version !== 1 || !Array.isArray(parsed.proposals)) {
        return null;
      }
      return {
        version: 1,
        workspaceId: parsed.workspaceId ?? "",
        updatedAt: parsed.updatedAt ?? new Date().toISOString(),
        proposals: parsed.proposals,
        docTargets: Array.isArray(parsed.docTargets) ? parsed.docTargets : [],
        undoStacks: Array.isArray(parsed.undoStacks) ? parsed.undoStacks : [],
        nonRuleDiagnostics: Array.isArray(parsed.nonRuleDiagnostics)
          ? parsed.nonRuleDiagnostics
          : [],
        chapterDigests: Array.isArray(parsed.chapterDigests) ? parsed.chapterDigests : [],
        extractedAssertions: Array.isArray(parsed.extractedAssertions)
          ? parsed.extractedAssertions
          : [],
      };
    } catch {
      return null;
    }
  }

  async saveState(snapshot: WorkspaceStateSnapshot): Promise<void> {
    fs.mkdirSync(path.dirname(this.statePath), { recursive: true });
    const tmpPath = `${this.statePath}.typibook.tmp.${process.pid}.${Date.now()}`;
    fs.writeFileSync(tmpPath, JSON.stringify(snapshot, null, 2), "utf8");
    fs.renameSync(tmpPath, this.statePath);
  }

  async clearState(): Promise<void> {
    if (fs.existsSync(this.statePath)) {
      fs.rmSync(this.statePath, { force: true });
    }
  }
}
