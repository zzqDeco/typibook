import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import type {
  AcpSessionConfigOption,
  AcpWireFrame,
  AgentRoleConfig,
  AgentRuntimePort,
  AgentStreamEvent,
  DiscoveredAcpAgent,
  HarnessStatus,
  MediatedTaskKind,
  MediatedTaskRequest,
  MediatedTaskResult,
  ZoomPullLog,
} from "@typibook/contracts";
import {
  createSandboxJail,
  probeSandboxExecAvailable,
  type SandboxJailHandle,
} from "./sandbox-jail";
import { getToolsForTaskKind, SessionMcpServer } from "./session-mcp-server";

export interface AcpAgentPreset {
  readonly id: string;
  readonly name: string;
  readonly command: string;
  readonly defaultArgs: readonly string[];
}

/**
 * Vendor-neutral registry of well-known stdio ACP-compatible CLI agents probed locally.
 * Any custom `{ command, args, env }` ACP binary also works directly without being listed here.
 */
export const KNOWN_ACP_AGENT_PRESETS: readonly AcpAgentPreset[] = [
  {
    id: "claude-code-acp",
    name: "Claude Code ACP",
    command: "claude-code-acp",
    defaultArgs: [],
  },
  {
    id: "codex",
    name: "Codex ACP",
    command: "codex",
    defaultArgs: ["acp"],
  },
  {
    id: "opencode",
    name: "OpenCode ACP",
    command: "opencode",
    defaultArgs: ["acp"],
  },
  {
    id: "goose",
    name: "Goose ACP",
    command: "goose",
    defaultArgs: ["acp"],
  },
  {
    id: "fx",
    name: "fx ACP",
    command: "fx",
    defaultArgs: ["acp", "--permission-mode", "ask"],
  },
] as const;

function readHarnessVersion(): string {
  const envVersion = process.env.TYPIBOOK_VERSION?.trim();
  if (envVersion) return envVersion;
  try {
    const pkgPath = path.resolve(import.meta.dir, "../package.json");
    const parsed = JSON.parse(fs.readFileSync(pkgPath, "utf8")) as { version?: string };
    return parsed.version ?? "0.2.0";
  } catch {
    return "0.2.0";
  }
}

const HARNESS_VERSION = readHarnessVersion();

export interface AcpRuntimeOptions {
  idleTimeoutMs?: number;
  initializeTimeoutMs?: number;
  promptTimeoutMs?: number;
  closeTimeoutMs?: number;
  enablePooling?: boolean;
}

interface JsonRpcMessage {
  jsonrpc?: string;
  id?: string | number | null;
  method?: string;
  params?: Record<string, unknown>;
  result?: Record<string, unknown>;
  error?: { code: number; message: string; data?: unknown };
}

interface PendingRpc {
  resolve: (value: Record<string, unknown>) => void;
  reject: (err: Error) => void;
  timer: ReturnType<typeof setTimeout>;
  method: string;
}

interface ActiveRunHooks {
  taskKind: MediatedTaskKind;
  acpFrames: AcpWireFrame[];
  blockedNativeTools: string[];
  onEvent?: (event: AgentStreamEvent) => void;
  onAssistantText: (chunk: string) => void;
  onTokenUsage: (usage: Record<string, number>) => void;
}

let globalActiveProcessCount = 0;

function resolveBinaryPath(command: string): string | undefined {
  if (!command) return undefined;
  if (command.includes("/") || command.includes("\\")) {
    try {
      fs.accessSync(command, fs.constants.X_OK);
      return command;
    } catch {
      return undefined;
    }
  }
  const fromPath = Bun.which(command);
  if (fromPath) {
    return fromPath;
  }
  const home = os.homedir();
  const candidates = [
    path.join(home, ".local", "bin", command),
    path.join(home, ".bun", "bin", command),
    path.join(home, ".cargo", "bin", command),
    path.join("/opt/homebrew/bin", command),
    path.join("/usr/local/bin", command),
  ];
  for (const candidate of candidates) {
    try {
      fs.accessSync(candidate, fs.constants.X_OK);
      return candidate;
    } catch {
      // Try next standard executable path
    }
  }
  return undefined;
}

function isFxCommand(command: string): boolean {
  return path.basename(command) === "fx";
}

function normalizeAcpSpawnSpec(roleConfig: AgentRoleConfig): {
  command: string;
  args: string[];
  env?: Record<string, string>;
} {
  const resolvedCommand = resolveBinaryPath(roleConfig.command) ?? roleConfig.command;

  if (!isFxCommand(resolvedCommand)) {
    return {
      command: resolvedCommand,
      args: [...roleConfig.args],
      ...(roleConfig.env ? { env: { ...roleConfig.env } } : {}),
    };
  }

  // Safety normalization specifically when spawning `fx`: always enforce `acp --permission-mode ask`
  // so `fx` can never silently execute in full-access/yolo mode inside Typibook.
  const args: string[] = [];
  let hasAcp = false;
  let hasPermissionMode = false;
  let hasProvider = false;
  let hasModel = false;
  let hasEffort = false;

  for (let i = 0; i < roleConfig.args.length; i++) {
    const arg = roleConfig.args[i];
    if (arg === "acp") {
      hasAcp = true;
      args.push(arg);
      continue;
    }
    if (arg === "--permission-mode") {
      hasPermissionMode = true;
      args.push("--permission-mode", "ask");
      if (i + 1 < roleConfig.args.length && !roleConfig.args[i + 1].startsWith("-")) {
        i += 1;
      }
      continue;
    }
    if (arg.startsWith("--permission-mode=")) {
      hasPermissionMode = true;
      args.push("--permission-mode", "ask");
      continue;
    }
    if (arg === "--provider") {
      hasProvider = true;
      if (roleConfig.provider) {
        args.push("--provider", roleConfig.provider);
        if (i + 1 < roleConfig.args.length && !roleConfig.args[i + 1].startsWith("-")) {
          i += 1;
        }
        continue;
      }
    } else if (arg.startsWith("--provider=")) {
      hasProvider = true;
      if (roleConfig.provider) {
        args.push("--provider", roleConfig.provider);
        continue;
      }
    }
    if (arg === "--model") {
      hasModel = true;
      if (roleConfig.model) {
        args.push("--model", roleConfig.model);
        if (i + 1 < roleConfig.args.length && !roleConfig.args[i + 1].startsWith("-")) {
          i += 1;
        }
        continue;
      }
    } else if (arg.startsWith("--model=")) {
      hasModel = true;
      if (roleConfig.model) {
        args.push("--model", roleConfig.model);
        continue;
      }
    }
    if (arg === "--effort") {
      hasEffort = true;
      if (roleConfig.effort) {
        args.push("--effort", roleConfig.effort);
        if (i + 1 < roleConfig.args.length && !roleConfig.args[i + 1].startsWith("-")) {
          i += 1;
        }
        continue;
      }
    } else if (arg.startsWith("--effort=")) {
      hasEffort = true;
      if (roleConfig.effort) {
        args.push("--effort", roleConfig.effort);
        continue;
      }
    }
    args.push(arg);
  }

  if (!hasAcp) {
    args.unshift("acp");
  }
  if (!hasPermissionMode) {
    args.push("--permission-mode", "ask");
  }
  if (roleConfig.provider && !hasProvider) {
    args.push("--provider", roleConfig.provider);
  }
  if (roleConfig.model && !hasModel) {
    args.push("--model", roleConfig.model);
  }
  if (roleConfig.effort && !hasEffort) {
    args.push("--effort", roleConfig.effort);
  }

  return {
    command: resolvedCommand,
    args,
    ...(roleConfig.env ? { env: { ...roleConfig.env } } : {}),
  };
}

function findFirstInstalledPreset(): AcpAgentPreset | undefined {
  for (const preset of KNOWN_ACP_AGENT_PRESETS) {
    if (resolveBinaryPath(preset.command)) {
      return preset;
    }
  }
  return undefined;
}

/**
 * Vendor-neutral helper creating an `AgentRoleConfig` for any stdio ACP-compliant CLI agent.
 * Never hardcodes any model vendor; when `command` is omitted, picks the first locally detected ACP CLI.
 */
export function createAcpRoleConfig(
  overrides: Partial<AgentRoleConfig> = {},
): AgentRoleConfig {
  const detected = !overrides.command ? findFirstInstalledPreset() : undefined;
  const rawCommand = overrides.command ?? detected?.command ?? "acp-agent";
  const matchedPreset = KNOWN_ACP_AGENT_PRESETS.find(
    (p) => p.command === rawCommand || p.id === rawCommand,
  );
  const rawArgs =
    overrides.args ??
    (matchedPreset ? [...matchedPreset.defaultArgs] : detected ? [...detected.defaultArgs] : ["acp"]);

  const normalized = normalizeAcpSpawnSpec({
    agentId: overrides.agentId ?? (matchedPreset?.id ? `${matchedPreset.id}-agent` : "acp-agent"),
    label: overrides.label,
    command: rawCommand,
    args: rawArgs,
    env: overrides.env,
    provider: overrides.provider,
    model: overrides.model,
    effort: overrides.effort,
    sessionConfig: overrides.sessionConfig,
    trust: overrides.trust ?? "cloud",
  });

  return {
    agentId: overrides.agentId ?? (matchedPreset?.id ? `${matchedPreset.id}-agent` : "acp-agent"),
    ...(overrides.label ? { label: overrides.label } : {}),
    command: overrides.command ?? rawCommand,
    args: normalized.args,
    ...(overrides.env ? { env: { ...overrides.env } } : {}),
    ...(overrides.provider ? { provider: overrides.provider } : {}),
    ...(overrides.model ? { model: overrides.model } : {}),
    ...(overrides.effort ? { effort: overrides.effort } : {}),
    ...(overrides.sessionConfig ? { sessionConfig: { ...overrides.sessionConfig } } : {}),
    trust: overrides.trust ?? "cloud",
  };
}

async function probeBinaryVersion(binaryPath: string): Promise<string | undefined> {
  try {
    const proc = Bun.spawn([binaryPath, "--version"], {
      stdout: "pipe",
      stderr: "pipe",
    });
    const [exitCode, stdoutText, stderrText] = await Promise.all([
      proc.exited,
      new Response(proc.stdout).text(),
      new Response(proc.stderr).text(),
    ]);
    if (exitCode !== 0) return undefined;
    const raw = (stdoutText || stderrText).trim();
    return raw.length > 0 ? raw.split(/\r?\n/)[0].trim() : undefined;
  } catch {
    return undefined;
  }
}

/**
 * Probes locally installed stdio ACP-compatible CLIs and OS sandbox availability.
 * Model options are populated strictly from live ACP `session/new` `configOptions`
 * (zero hardcoded vendor model lists).
 */
export async function detectAcpHarnessStatus(
  activeProcessesOverride?: number,
  cachedConfigOptions: AcpSessionConfigOption[] = [],
): Promise<HarnessStatus> {
  const sandboxExecAvailable = probeSandboxExecAvailable();
  const discoveredAgents: DiscoveredAcpAgent[] = [];

  for (const preset of KNOWN_ACP_AGENT_PRESETS) {
    const resolvedPath = resolveBinaryPath(preset.command);
    if (resolvedPath) {
      const version = await probeBinaryVersion(resolvedPath);
      discoveredAgents.push({
        id: preset.id,
        name: preset.name,
        command: preset.command,
        defaultArgs: [...preset.defaultArgs],
        resolvedPath,
        ...(version ? { version } : {}),
        available: true,
      });
    } else {
      discoveredAgents.push({
        id: preset.id,
        name: preset.name,
        command: preset.command,
        defaultArgs: [...preset.defaultArgs],
        available: false,
      });
    }
  }

  const firstAvailable = discoveredAgents.find((a) => a.available);
  const acpAvailable = Boolean(firstAvailable);
  const modelOption = cachedConfigOptions.find(
    (opt) => opt.id === "model" || opt.category === "model",
  );
  const availableModels = modelOption
    ? modelOption.options.map((choice) => choice.value)
    : [];

  return {
    acpAvailable,
    ...(firstAvailable ? { defaultAgentId: firstAvailable.id } : {}),
    discoveredAgents,
    discoveredConfigOptions: cachedConfigOptions,
    sandboxExecAvailable,
    activeProcesses: activeProcessesOverride ?? globalActiveProcessCount,
    defaultRuntime: acpAvailable ? "acp" : "mock",
    availableModels,
  };
}

function getRequiredSubmitTool(taskKind: MediatedTaskKind): string {
  switch (taskKind) {
    case "writer":
      return "submit_prose_proposal";
    case "checkpoint_linter":
      return "submit_checkpoint_findings";
    case "blind_reader":
      return "submit_blind_reader_guess";
  }
}

/**
 * Cross-client Zero-Trust ACP PermissionGuard matcher.
 * Supports MCP tool naming conventions across diverse ACP agents:
 * - `mcp_typibook_<tool>` (fx)
 * - `mcp__typibook__<tool>` (Claude Code / MCP SDK)
 * - `typibook/<tool>`, `typibook.<tool>`, `typibook:<tool>`, `typibook-<tool>`
 * - exact `<tool>` when matching a role-permitted Typibook MCP tool
 * while blocking 100% of native fs/shell tools and tools outside the role's whitelist.
 */
export function isAllowedTypibookMcpTool(
  rawToolName: string,
  taskKind: MediatedTaskKind,
): boolean {
  const trimmed = rawToolName.trim();
  if (!trimmed) return false;
  if (trimmed === "toolbox") return true;

  const allowedNames = new Set(getToolsForTaskKind(taskKind).map((t) => t.name));

  const prefixes = [
    "mcp_typibook_",
    "mcp__typibook__",
    "typibook/",
    "typibook.",
    "typibook:",
    "typibook-",
  ];

  for (const prefix of prefixes) {
    if (trimmed.startsWith(prefix)) {
      const bare = trimmed.slice(prefix.length);
      return allowedNames.has(bare);
    }
  }

  return allowedNames.has(trimmed);
}

function parseSessionConfigOptions(raw: unknown): AcpSessionConfigOption[] {
  if (!Array.isArray(raw)) return [];
  const parsed: AcpSessionConfigOption[] = [];
  for (const item of raw) {
    if (!item || typeof item !== "object") continue;
    const rec = item as Record<string, unknown>;
    if (typeof rec.id !== "string" || !rec.id.trim()) continue;
    const optionsRaw = Array.isArray(rec.options) ? rec.options : [];
    const options = optionsRaw
      .filter((o): o is Record<string, unknown> => Boolean(o && typeof o === "object"))
      .filter((o) => typeof o.value === "string")
      .map((o) => ({
        value: String(o.value),
        name: typeof o.name === "string" && o.name.trim() ? o.name : String(o.value),
        ...(typeof o.description === "string" ? { description: o.description } : {}),
      }));
    parsed.push({
      id: rec.id,
      name: typeof rec.name === "string" && rec.name.trim() ? rec.name : rec.id,
      ...(typeof rec.category === "string" ? { category: rec.category } : {}),
      ...(typeof rec.currentValue === "string" ? { currentValue: rec.currentValue } : {}),
      options,
    });
  }
  return parsed;
}

function extractTextFromUpdate(update: Record<string, unknown>): string {
  if (typeof update.text === "string") {
    return update.text;
  }
  const content = update.content;
  if (typeof content === "string") {
    return content;
  }
  if (content && typeof content === "object") {
    const text = (content as Record<string, unknown>).text;
    if (typeof text === "string") {
      return text;
    }
  }
  return "";
}

function extractUsageNumbers(source: unknown): Record<string, number> | null {
  if (!source || typeof source !== "object") {
    return null;
  }
  const out: Record<string, number> = {};
  for (const [key, val] of Object.entries(source as Record<string, unknown>)) {
    if (typeof val === "number" && Number.isFinite(val)) {
      out[key] = val;
    }
  }
  return Object.keys(out).length > 0 ? out : null;
}

function summarizeFrame(direction: "out" | "in", msg: JsonRpcMessage): string {
  if (msg.method) {
    if (msg.method === "session/update") {
      const update = msg.params?.update as Record<string, unknown> | undefined;
      const kind = typeof update?.sessionUpdate === "string" ? update.sessionUpdate : "update";
      return `${direction} session/update (${kind})`;
    }
    if (msg.method === "session/request_permission") {
      const toolCall = msg.params?.toolCall as Record<string, unknown> | undefined;
      const toolName = typeof toolCall?.name === "string" ? toolCall.name : "unknown";
      return `${direction} session/request_permission (${toolName})`;
    }
    return `${direction} ${msg.method}`;
  }
  if (msg.error) {
    return `${direction} error ${msg.error.code}: ${msg.error.message}`;
  }
  return `${direction} response #${String(msg.id ?? "")}`;
}

class PooledAcpConnection {
  readonly poolKey: string;
  readonly sandboxMode: "os_enforced" | "protocol_enforced";
  busy = true;
  closed = false;
  supportsSessionClose = false;
  idleTimer: ReturnType<typeof setTimeout> | null = null;

  private readonly proc: ReturnType<typeof Bun.spawn>;
  private readonly procJail: SandboxJailHandle;
  private readonly pending = new Map<number, PendingRpc>();
  private readonly recentStderr: string[] = [];
  private nextId = 1;
  private activeRun: ActiveRunHooks | null = null;
  private readonly onExitCallback: (conn: PooledAcpConnection) => void;

  private constructor(
    poolKey: string,
    proc: ReturnType<typeof Bun.spawn>,
    procJail: SandboxJailHandle,
    onExitCallback: (conn: PooledAcpConnection) => void,
  ) {
    this.poolKey = poolKey;
    this.proc = proc;
    this.procJail = procJail;
    this.sandboxMode = procJail.sandboxMode;
    this.onExitCallback = onExitCallback;

    globalActiveProcessCount += 1;
    this.startReadLoops();
  }

  static async spawnAndInitialize(
    poolKey: string,
    command: string,
    args: string[],
    envOverrides: Record<string, string> | undefined,
    physicalWorkspaceRoot: string | undefined,
    initializeTimeoutMs: number,
    initialRun: ActiveRunHooks,
    onExitCallback: (conn: PooledAcpConnection) => void,
  ): Promise<PooledAcpConnection> {
    const procJail = await createSandboxJail(
      `proc-${crypto.randomUUID()}`,
      physicalWorkspaceRoot,
    );
    const wrapped = procJail.wrapCommand(command, args);

    let proc: ReturnType<typeof Bun.spawn>;
    try {
      proc = Bun.spawn([wrapped.command, ...wrapped.args], {
        cwd: procJail.cwd,
        stdin: "pipe",
        stdout: "pipe",
        stderr: "pipe",
        env: { ...process.env, ...(envOverrides ?? {}) },
      });
    } catch (err) {
      await procJail.cleanup();
      throw err;
    }

    const conn = new PooledAcpConnection(poolKey, proc, procJail, onExitCallback);
    conn.attachRun(initialRun);

    try {
      const initResult = await conn.sendRequest(
        "initialize",
        {
          protocolVersion: 1,
          clientCapabilities: {
            fs: { readTextFile: false, writeTextFile: false },
            terminal: false,
          },
          clientInfo: { name: "typibook", version: HARNESS_VERSION },
        },
        initializeTimeoutMs,
      );

      const agentCaps = initResult.agentCapabilities as
        | Record<string, unknown>
        | undefined;
      const sessionCaps = agentCaps?.sessionCapabilities as
        | Record<string, unknown>
        | undefined;
      conn.supportsSessionClose = Boolean(
        sessionCaps?.close !== undefined ||
          (agentCaps?.session as Record<string, unknown> | undefined)?.close !== undefined ||
          agentCaps?.sessionClose === true,
      );

      return conn;
    } catch (err) {
      await conn.destroy();
      throw err;
    }
  }

  attachRun(hooks: ActiveRunHooks): void {
    this.activeRun = hooks;
  }

  detachRun(): void {
    this.activeRun = null;
  }

  clearIdleTimer(): void {
    if (this.idleTimer) {
      clearTimeout(this.idleTimer);
      this.idleTimer = null;
    }
  }

  sendRequest(
    method: string,
    params: Record<string, unknown>,
    timeoutMs: number,
  ): Promise<Record<string, unknown>> {
    if (this.closed) {
      return Promise.reject(new Error(`ACP connection is closed (method: ${method})`));
    }

    const id = this.nextId++;
    const payload: JsonRpcMessage = {
      jsonrpc: "2.0",
      id,
      method,
      params,
    };

    return new Promise<Record<string, unknown>>((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(
          new Error(
            `ACP request '${method}' timed out after ${timeoutMs}ms${this.formatStderrSuffix()}`,
          ),
        );
      }, timeoutMs);
      timer.unref?.();

      this.pending.set(id, { resolve, reject, timer, method });

      try {
        this.writeFrame(payload);
      } catch (err) {
        clearTimeout(timer);
        this.pending.delete(id);
        reject(err instanceof Error ? err : new Error(String(err)));
      }
    });
  }

  async destroy(): Promise<void> {
    if (this.closed) {
      return;
    }
    this.closed = true;
    this.clearIdleTimer();
    this.activeRun = null;

    globalActiveProcessCount = Math.max(0, globalActiveProcessCount - 1);

    for (const [id, entry] of this.pending.entries()) {
      clearTimeout(entry.timer);
      entry.reject(
        new Error(
          `ACP process terminated while awaiting '${entry.method}'${this.formatStderrSuffix()}`,
        ),
      );
      this.pending.delete(id);
    }

    try {
      const stdin = this.proc.stdin;
      if (stdin && typeof stdin !== "number") {
        stdin.end();
      }
    } catch {
      // Ignore stdin close errors.
    }

    try {
      this.proc.kill();
    } catch {
      // Process already exited.
    }

    await this.procJail.cleanup();
    this.onExitCallback(this);
  }

  private writeFrame(msg: JsonRpcMessage): void {
    const stdin = this.proc.stdin;
    if (!stdin || typeof stdin === "number") {
      throw new Error("ACP child stdin is not a writable pipe.");
    }
    this.recordFrame("out", msg);
    const line = `${JSON.stringify(msg)}\n`;
    stdin.write(line);
    stdin.flush();
  }

  private recordFrame(direction: "out" | "in", msg: JsonRpcMessage): void {
    this.activeRun?.acpFrames.push({
      direction,
      timestamp: Date.now(),
      method: msg.method,
      summary: summarizeFrame(direction, msg),
      payload: msg,
    });
  }

  private formatStderrSuffix(): string {
    if (this.recentStderr.length === 0) return "";
    return ` (stderr: ${this.recentStderr.slice(-5).join(" | ")})`;
  }

  private startReadLoops(): void {
    const stdout = this.proc.stdout;
    if (stdout && typeof stdout !== "number") {
      void this.consumeStdout(stdout);
    }

    const stderr = this.proc.stderr;
    if (stderr && typeof stderr !== "number") {
      void this.consumeStderr(stderr);
    }

    void this.proc.exited.then(() => {
      if (!this.closed) {
        void this.destroy();
      }
    });
  }

  private async consumeStdout(stream: ReadableStream<Uint8Array>): Promise<void> {
    const reader = stream.getReader();
    const decoder = new TextDecoder();
    let buffer = "";

    try {
      while (true) {
        const { value, done } = await reader.read();
        if (done) break;
        buffer += decoder.decode(value, { stream: true });

        let newlineIdx = buffer.indexOf("\n");
        while (newlineIdx !== -1) {
          const line = buffer.slice(0, newlineIdx).replace(/\r$/, "").trim();
          buffer = buffer.slice(newlineIdx + 1);
          if (line.length > 0) {
            this.handleStdoutLine(line);
          }
          newlineIdx = buffer.indexOf("\n");
        }
      }

      const tail = (buffer + decoder.decode()).trim();
      if (tail.length > 0) {
        this.handleStdoutLine(tail);
      }
    } catch {
      // Stream closed on process termination.
    } finally {
      reader.releaseLock();
    }
  }

  private async consumeStderr(stream: ReadableStream<Uint8Array>): Promise<void> {
    const reader = stream.getReader();
    const decoder = new TextDecoder();
    let buffer = "";

    try {
      while (true) {
        const { value, done } = await reader.read();
        if (done) break;
        buffer += decoder.decode(value, { stream: true });
        const lines = buffer.split(/\r?\n/);
        buffer = lines.pop() ?? "";
        for (const line of lines) {
          const trimmed = line.trim();
          if (trimmed.length > 0) {
            this.recentStderr.push(trimmed);
            if (this.recentStderr.length > 30) {
              this.recentStderr.shift();
            }
          }
        }
      }
      const tail = (buffer + decoder.decode()).trim();
      if (tail.length > 0) {
        this.recentStderr.push(tail);
      }
    } catch {
      // Stream closed.
    } finally {
      reader.releaseLock();
    }
  }

  private handleStdoutLine(line: string): void {
    let msg: JsonRpcMessage;
    try {
      msg = JSON.parse(line) as JsonRpcMessage;
    } catch {
      // Ignore non-JSON diagnostic noise emitted to stdout.
      return;
    }

    this.recordFrame("in", msg);

    // 1. Incoming reverse RPC request (has method AND non-null id).
    if (typeof msg.method === "string" && msg.id !== undefined && msg.id !== null) {
      this.handleReverseRequest(msg);
      return;
    }

    // 2. Incoming notification (has method, no id).
    if (typeof msg.method === "string") {
      this.handleNotification(msg);
      return;
    }

    // 3. Response to one of our outbound requests.
    if (typeof msg.id === "number") {
      const entry = this.pending.get(msg.id);
      if (!entry) return;
      clearTimeout(entry.timer);
      this.pending.delete(msg.id);

      if (msg.error) {
        entry.reject(
          new Error(
            `ACP RPC error (${msg.error.code}) on '${entry.method}': ${msg.error.message}`,
          ),
        );
      } else {
        entry.resolve(msg.result ?? {});
      }
    }
  }

  private handleReverseRequest(msg: JsonRpcMessage): void {
    if (msg.method === "session/request_permission") {
      const toolCall = (msg.params?.toolCall ?? {}) as Record<string, unknown>;
      const rawName = typeof toolCall.name === "string" ? toolCall.name : "";
      const rawTitle = typeof toolCall.title === "string" ? toolCall.title : "";
      const displayName = rawName || rawTitle || "unknown_tool";

      const activeTaskKind = this.activeRun?.taskKind ?? "writer";
      const allowed =
        rawName.length > 0 && isAllowedTypibookMcpTool(rawName, activeTaskKind);
      const optionId = allowed ? "allow_once" : "reject_once";

      if (!allowed) {
        const blockLabel =
          rawTitle && rawTitle !== displayName
            ? `${displayName} (${rawTitle})`
            : displayName;
        this.activeRun?.blockedNativeTools.push(blockLabel);
        this.activeRun?.onEvent?.({
          type: "security_block",
          tool: displayName,
          reason: "Blocked native tool by Typibook Zero-Trust ACP PermissionGuard",
          timestamp: Date.now(),
        });
      }

      this.writeFrame({
        jsonrpc: "2.0",
        id: msg.id,
        result: {
          outcome: {
            outcome: "selected",
            optionId,
          },
        },
      });
      return;
    }

    // Defense-in-depth: reject any unexpected reverse RPC (e.g. fs/* or terminal/*).
    const methodName = msg.method ?? "unknown_rpc";
    this.activeRun?.blockedNativeTools.push(methodName);
    this.activeRun?.onEvent?.({
      type: "security_block",
      tool: methodName,
      reason: "Blocked native tool by Typibook Zero-Trust ACP PermissionGuard",
      timestamp: Date.now(),
    });
    this.writeFrame({
      jsonrpc: "2.0",
      id: msg.id,
      error: {
        code: -32601,
        message: "Blocked by Typibook Zero-Trust ACP PermissionGuard",
      },
    });
  }

  private handleNotification(msg: JsonRpcMessage): void {
    if (msg.method !== "session/update") {
      return;
    }
    const update = msg.params?.update as Record<string, unknown> | undefined;
    if (!update || typeof update !== "object") {
      return;
    }

    const kind = typeof update.sessionUpdate === "string" ? update.sessionUpdate : "";
    const now = Date.now();

    if (kind === "agent_thought_chunk") {
      const text = extractTextFromUpdate(update);
      if (text.length > 0) {
        this.activeRun?.onEvent?.({
          type: "thought",
          text,
          timestamp: now,
        });
      }
      return;
    }

    if (kind === "agent_message_chunk") {
      const text = extractTextFromUpdate(update);
      if (text.length > 0) {
        this.activeRun?.onAssistantText(text);
        this.activeRun?.onEvent?.({
          type: "message_chunk",
          text,
          timestamp: now,
        });
      }
      return;
    }

    if (kind === "tool_call" || kind === "tool_call_update") {
      const toolName =
        (typeof update.name === "string" && update.name) ||
        (typeof update.title === "string" && update.title) ||
        (typeof update.toolCallId === "string" && update.toolCallId) ||
        "tool";

      const rawStatus = typeof update.status === "string" ? update.status : "";
      const status: "started" | "completed" | "failed" =
        rawStatus === "completed"
          ? "completed"
          : rawStatus === "failed" || rawStatus === "error" || rawStatus === "rejected"
            ? "failed"
            : "started";

      const preview =
        typeof update.rawOutput === "string"
          ? update.rawOutput.slice(0, 180)
          : typeof update.title === "string"
            ? update.title.slice(0, 180)
            : undefined;

      this.activeRun?.onEvent?.({
        type: "mcp_call",
        tool: toolName,
        status,
        preview,
        timestamp: now,
      });
      return;
    }

    if (kind === "usage_update") {
      const usage = extractUsageNumbers(update.usage ?? update);
      if (usage) {
        this.activeRun?.onTokenUsage(usage);
      }
    }
  }
}

/**
 * Vendor-neutral ACP Runtime Adapter executing mediated literary tasks over
 * newline-delimited JSON-RPC 2.0 against any stdio ACP-compatible CLI agent,
 * backed by a localhost `SessionMcpServer`, macOS `sandbox-exec` OS jail,
 * warm process pooling, Zero-Trust role-scoped `PermissionGuard`, dynamic
 * `configOptions` discovery, `StreamTap`, and single-turn Auto-Convergence Nudge.
 */
export class AcpRuntimeAdapter implements AgentRuntimePort {
  readonly runtimeId = "acp";

  private readonly mcpServer = new SessionMcpServer();
  private readonly pool = new Set<PooledAcpConnection>();
  private readonly options: Required<AcpRuntimeOptions>;
  private discoveredConfigOptions: AcpSessionConfigOption[] = [];
  private disposed = false;

  constructor(options: AcpRuntimeOptions = {}) {
    this.options = {
      idleTimeoutMs: options.idleTimeoutMs ?? 60_000,
      initializeTimeoutMs: options.initializeTimeoutMs ?? 30_000,
      promptTimeoutMs: options.promptTimeoutMs ?? 180_000,
      closeTimeoutMs: options.closeTimeoutMs ?? 5_000,
      enablePooling: options.enablePooling ?? true,
    };
  }

  get activeProcessCount(): number {
    return this.pool.size;
  }

  getDiscoveredConfigOptions(): AcpSessionConfigOption[] {
    return this.discoveredConfigOptions.map((opt) => ({
      ...opt,
      options: opt.options.map((c) => ({ ...c })),
    }));
  }

  async executeMediatedTask(
    request: MediatedTaskRequest,
  ): Promise<MediatedTaskResult> {
    if (this.disposed) {
      throw new Error("AcpRuntimeAdapter has been disposed.");
    }

    await this.mcpServer.start();

    const spawnSpec = normalizeAcpSpawnSpec(request.roleConfig);
    const normalizedRoot = request.physicalWorkspaceRoot
      ? (() => {
          try {
            return fs.realpathSync(request.physicalWorkspaceRoot);
          } catch {
            return path.resolve(request.physicalWorkspaceRoot);
          }
        })()
      : "";
    const poolKey = JSON.stringify([
      spawnSpec.command,
      spawnSpec.args,
      spawnSpec.env ?? null,
      normalizedRoot,
    ]);

    const taskJail = await createSandboxJail(
      request.runId,
      request.physicalWorkspaceRoot,
      request.taskKind,
    );

    const sessionToken = crypto.randomUUID().replaceAll("-", "");
    const zoomPullLogs: ZoomPullLog[] = [];
    const acpFrames: AcpWireFrame[] = [];
    const blockedNativeTools: string[] = [];
    const tokenUsage: Record<string, number> = {};
    let finalAssistantText = "";
    let submittedViaMcp = false;

    const runHooks: ActiveRunHooks = {
      taskKind: request.taskKind,
      acpFrames,
      blockedNativeTools,
      onEvent: request.onEvent,
      onAssistantText: (chunk) => {
        finalAssistantText += chunk;
      },
      onTokenUsage: (usage) => {
        Object.assign(tokenUsage, usage);
      },
    };

    this.mcpServer.registerSession(
      sessionToken,
      request.taskKind,
      request.handlers,
      request.maxPulls,
      {
        onZoomPull: (entry) => {
          zoomPullLogs.push(entry);
        },
        onSubmitted: () => {
          submittedViaMcp = true;
        },
        onToolCall: (event) => {
          request.onEvent?.({
            type: "mcp_call",
            tool: event.tool,
            status: event.status,
            preview: event.preview,
            timestamp: event.timestamp,
          });
        },
      },
    );

    let conn: PooledAcpConnection | null = null;
    let sessionId: string | null = null;
    let shouldDestroyConn = false;

    try {
      request.onEvent?.({
        type: "status",
        message: `Starting ACP session (${taskJail.sandboxMode})...`,
        timestamp: Date.now(),
      });

      conn = await this.acquireConnection(
        poolKey,
        spawnSpec.command,
        spawnSpec.args,
        spawnSpec.env,
        request.physicalWorkspaceRoot,
        runHooks,
      );

      const mcpServersPayload = [
        {
          type: "http",
          name: "typibook",
          url: this.mcpServer.getEndpointUrl(sessionToken),
          headers: [
            {
              name: "Authorization",
              value: `Bearer ${sessionToken}`,
            },
          ],
        },
      ];

      let newSessionResult: Record<string, unknown>;
      try {
        newSessionResult = await conn.sendRequest(
          "session/new",
          {
            cwd: taskJail.cwd,
            mcpServers: mcpServersPayload,
            systemPrompt: [{ type: "text", text: request.systemPrompt }],
          },
          this.options.initializeTimeoutMs,
        );
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        if (msg.includes("-32602") && /systemPrompt/i.test(msg)) {
          // Dialect fallback for ACP servers expecting plain string `systemPrompt`
          newSessionResult = await conn.sendRequest(
            "session/new",
            {
              cwd: taskJail.cwd,
              mcpServers: mcpServersPayload,
              systemPrompt: request.systemPrompt,
            },
            this.options.initializeTimeoutMs,
          );
        } else {
          throw err;
        }
      }

      sessionId =
        typeof newSessionResult.sessionId === "string"
          ? newSessionResult.sessionId
          : null;
      if (!sessionId) {
        throw new Error("ACP session/new response did not include a valid sessionId.");
      }

      // Dynamically discover and cache advertised ACP configOptions (model/provider/effort)
      const sessionConfigOptions = parseSessionConfigOptions(newSessionResult.configOptions);
      if (sessionConfigOptions.length > 0) {
        this.discoveredConfigOptions = sessionConfigOptions;
        const desiredConfig: Record<string, string> = {
          ...(request.roleConfig.sessionConfig ?? {}),
          ...(request.roleConfig.provider ? { provider: request.roleConfig.provider } : {}),
          ...(request.roleConfig.model ? { model: request.roleConfig.model } : {}),
          ...(request.roleConfig.effort ? { effort: request.roleConfig.effort } : {}),
        };
        for (const [configId, value] of Object.entries(desiredConfig)) {
          const advertised = sessionConfigOptions.find((o) => o.id === configId);
          if (advertised && advertised.currentValue !== value) {
            try {
              await conn.sendRequest(
                "session/set_config_option",
                { sessionId, configId, value },
                this.options.initializeTimeoutMs,
              );
            } catch {
              // Ignore if the ACP agent does not support dynamic session/set_config_option
            }
          }
        }
      }

      const firstPromptResult = await conn.sendRequest(
        "session/prompt",
        {
          sessionId,
          prompt: [{ type: "text", text: request.userPrompt }],
        },
        this.options.promptTimeoutMs,
      );

      const firstUsage = extractUsageNumbers(firstPromptResult.usage);
      if (firstUsage) {
        Object.assign(tokenUsage, firstUsage);
      }

      const stopReason =
        typeof firstPromptResult.stopReason === "string"
          ? firstPromptResult.stopReason
          : "end_turn";

      // Auto-Convergence Nudge: if the agent finished its turn without calling
      // the required `submit_*` MCP tool, send ONE concise nudge on the same sessionId.
      if (stopReason === "end_turn" && !submittedViaMcp) {
        const requiredTool = getRequiredSubmitTool(request.taskKind);
        request.onEvent?.({
          type: "status",
          message: `Agent ended turn without calling ${requiredTool}; sending convergence nudge...`,
          timestamp: Date.now(),
        });

        const nudgeResult = await conn.sendRequest(
          "session/prompt",
          {
            sessionId,
            prompt: [
              {
                type: "text",
                text: `You ended your turn without calling the required Typibook MCP tool \`${requiredTool}\`. Call \`${requiredTool}\` now with your complete structured submission so Typibook can verify and record your work.`,
              },
            ],
          },
          this.options.promptTimeoutMs,
        );

        const nudgeUsage = extractUsageNumbers(nudgeResult.usage);
        if (nudgeUsage) {
          for (const [k, v] of Object.entries(nudgeUsage)) {
            tokenUsage[k] = (tokenUsage[k] ?? 0) + v;
          }
        }
      }

      return {
        runId: request.runId,
        completed: true,
        submittedViaMcp,
        finalAssistantText,
        sandboxMode: conn.sandboxMode,
        zoomPullLogs,
        acpFrames,
        blockedNativeTools,
        tokenUsage: Object.keys(tokenUsage).length > 0 ? tokenUsage : undefined,
      };
    } catch (err) {
      shouldDestroyConn = true;
      const message = err instanceof Error ? err.message : String(err);
      request.onEvent?.({
        type: "error",
        message,
        timestamp: Date.now(),
      });
      throw err;
    } finally {
      if (conn && sessionId && conn.supportsSessionClose && !conn.closed && !shouldDestroyConn) {
        try {
          await conn.sendRequest(
            "session/close",
            { sessionId },
            this.options.closeTimeoutMs,
          );
        } catch {
          // Non-fatal cleanup error; mark connection for recycle.
          shouldDestroyConn = true;
        }
      }

      this.mcpServer.unregisterSession(sessionToken);
      await taskJail.cleanup();

      if (conn) {
        conn.detachRun();
        if (shouldDestroyConn || !this.options.enablePooling || this.disposed) {
          await conn.destroy();
        } else {
          this.releaseConnection(conn);
        }
      }
    }
  }

  async dispose(): Promise<void> {
    this.disposed = true;
    const conns = [...this.pool];
    this.pool.clear();
    await Promise.all(conns.map((c) => c.destroy()));
    await this.mcpServer.stop();
  }

  private async acquireConnection(
    poolKey: string,
    command: string,
    args: string[],
    envOverrides: Record<string, string> | undefined,
    physicalWorkspaceRoot: string | undefined,
    runHooks: ActiveRunHooks,
  ): Promise<PooledAcpConnection> {
    if (this.options.enablePooling) {
      for (const conn of this.pool) {
        if (!conn.busy && !conn.closed && conn.poolKey === poolKey) {
          conn.clearIdleTimer();
          conn.busy = true;
          conn.attachRun(runHooks);
          return conn;
        }
      }
    }

    const conn = await PooledAcpConnection.spawnAndInitialize(
      poolKey,
      command,
      args,
      envOverrides,
      physicalWorkspaceRoot,
      this.options.initializeTimeoutMs,
      runHooks,
      (exitedConn) => {
        this.pool.delete(exitedConn);
      },
    );
    this.pool.add(conn);
    return conn;
  }

  private releaseConnection(conn: PooledAcpConnection): void {
    if (conn.closed) {
      this.pool.delete(conn);
      return;
    }
    conn.busy = false;
    conn.clearIdleTimer();
    conn.idleTimer = setTimeout(() => {
      if (!conn.busy && !conn.closed) {
        void conn.destroy();
      }
    }, this.options.idleTimeoutMs);
    conn.idleTimer.unref?.();
  }
}
