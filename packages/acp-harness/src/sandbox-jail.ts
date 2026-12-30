import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import type { MediatedTaskKind } from "@typibook/contracts";

export interface SandboxJailHandle {
  readonly runId: string;
  readonly cwd: string;
  readonly sandboxMode: "os_enforced" | "protocol_enforced";
  readonly blockedWorkspaceRoot?: string;
  readonly seatbeltProfile?: string;
  wrapCommand(cmd: string, args: string[]): { command: string; args: string[] };
  cleanup(): Promise<void>;
}

const SANDBOX_EXEC_PATH = "/usr/bin/sandbox-exec";

/**
 * Escapes a filesystem path for safe embedding inside a TinyScheme Seatbelt
 * string literal `(subpath "<path>")`.
 */
export function escapeSeatbeltString(value: string): string {
  return value
    .replaceAll("\\", "\\\\")
    .replaceAll('"', '\\"')
    .replaceAll("\r", "")
    .replaceAll("\n", "");
}

/**
 * Builds the verified macOS Seatbelt profile that denies all reads and writes
 * inside the real physical workspace root while allowing ephemeral sandbox
 * execution and localhost MCP communication.
 */
export function buildSeatbeltProfile(realWorkspaceRoot: string): string {
  const escapedRoot = escapeSeatbeltString(realWorkspaceRoot);
  return [
    "(version 1)",
    "(allow default)",
    `(deny file-read-data file-write* (subpath "${escapedRoot}"))`,
  ].join("\n");
}

/**
 * Checks whether macOS `/usr/bin/sandbox-exec` is available and executable on this host.
 */
export function probeSandboxExecAvailable(): boolean {
  if (process.platform !== "darwin") {
    return false;
  }
  try {
    fs.accessSync(SANDBOX_EXEC_PATH, fs.constants.X_OK);
    return true;
  } catch {
    return false;
  }
}

/**
 * Generates a clean, role-scoped `AGENTS.md` placed inside the ephemeral
 * empty sandbox directory so the ACP agent knows it is operating inside
 * Typibook's Zero-Trust Literary Sandbox.
 */
export function buildLiteraryAgentsMd(taskKind: MediatedTaskKind): string {
  const roleSection = (() => {
    switch (taskKind) {
      case "writer":
        return [
          "## Role: Literary Writer",
          "- Call `get_compiled_workspace` first to load your style spec, macro narrative map, epistemic boundary, previous tail, and target spans.",
          "- If you need additional context within your pull budget, you may call `inspect_macro_map`, `trace_symbol_arc`, or `read_projected_spans`.",
          "- Submit your final literary prose using `submit_prose_proposal` (required).",
          "- Optionally propose structural updates via `propose_outline_adjustment`.",
        ].join("\n");
      case "checkpoint_linter":
        return [
          "## Role: Checkpoint Linter",
          "- Call `get_checkpoint_material` first to load the chapter spans, narrow verification questions, and known symbols.",
          "- Every assertion and diagnostic MUST include an exact verbatim quote from the spans returned by `get_checkpoint_material`.",
          "- Submit your structured findings via `submit_checkpoint_findings` (required).",
        ].join("\n");
      case "blind_reader":
        return [
          "## Role: Blind Reader",
          "- You are strictly isolated from canon notes, author secrets, and macro maps.",
          "- Call `get_blind_reading_passages` first to read the redacted passages and question.",
          "- Base your judgment ONLY on the returned passages and submit via `submit_blind_reader_guess` (required).",
        ].join("\n");
    }
  })();

  return [
    "# Typibook Literary Sandbox",
    "",
    "This working directory is an ephemeral, empty **Typibook Literary Sandbox** with zero local workspace files.",
    "",
    "## Mandatory Operating Rules",
    "1. Do NOT attempt to inspect the local filesystem, run shell commands, or access external files — native tools are disabled and blocked by the Typibook Zero-Trust ACP PermissionGuard.",
    "2. All manuscript context, canon lookups, and final submissions MUST go strictly through the `typibook` MCP server tools.",
    "3. Do not treat plain assistant chat text as a completed submission; always invoke the required `submit_*` MCP tool before ending your turn.",
    "",
    roleSection,
    "",
  ].join("\n");
}

function sanitizeRunId(runId: string): string {
  const cleaned = runId.replaceAll(/[^a-zA-Z0-9._-]/g, "_").replaceAll(/^\.+$/g, "");
  return cleaned.length > 0 ? cleaned : crypto.randomUUID();
}

function resolveRealPathBestEffort(targetPath: string): string {
  try {
    return fs.realpathSync(targetPath);
  } catch {
    const resolved = path.resolve(targetPath);
    const parent = path.dirname(resolved);
    try {
      return path.join(fs.realpathSync(parent), path.basename(resolved));
    } catch {
      return resolved;
    }
  }
}

function getSandboxBaseDir(): string {
  const realTmp = fs.realpathSync(os.tmpdir());
  return path.join(realTmp, "typibook-sandboxes");
}

/**
 * Creates an ephemeral empty sandbox working directory outside the physical
 * workspace root, writes a clean literary `AGENTS.md`, and configures macOS
 * `sandbox-exec` Seatbelt command wrapping when available.
 */
export async function createSandboxJail(
  runId: string,
  physicalWorkspaceRoot?: string,
  taskKind: MediatedTaskKind = "writer",
): Promise<SandboxJailHandle> {
  const safeRunId = sanitizeRunId(runId);
  const sandboxBase = getSandboxBaseDir();
  const cwd = path.join(sandboxBase, safeRunId);

  fs.mkdirSync(cwd, { recursive: true });
  fs.writeFileSync(path.join(cwd, "AGENTS.md"), buildLiteraryAgentsMd(taskKind), "utf8");

  const hasWorkspaceRoot =
    typeof physicalWorkspaceRoot === "string" && physicalWorkspaceRoot.trim().length > 0;
  const realWorkspaceRoot = hasWorkspaceRoot
    ? resolveRealPathBestEffort(physicalWorkspaceRoot)
    : undefined;

  const canUseOsJail = probeSandboxExecAvailable() && realWorkspaceRoot !== undefined;
  const seatbeltProfile = canUseOsJail
    ? buildSeatbeltProfile(realWorkspaceRoot)
    : undefined;

  const sandboxMode: "os_enforced" | "protocol_enforced" = canUseOsJail
    ? "os_enforced"
    : "protocol_enforced";

  return {
    runId,
    cwd,
    sandboxMode,
    blockedWorkspaceRoot: realWorkspaceRoot,
    seatbeltProfile,
    wrapCommand(cmd: string, args: string[]): { command: string; args: string[] } {
      if (canUseOsJail && seatbeltProfile) {
        return {
          command: SANDBOX_EXEC_PATH,
          args: ["-p", seatbeltProfile, cmd, ...args],
        };
      }
      return {
        command: cmd,
        args: [...args],
      };
    },
    async cleanup(): Promise<void> {
      try {
        fs.rmSync(cwd, { recursive: true, force: true });
      } catch {
        // Ignore cleanup errors for already-removed ephemeral sandboxes.
      }
    },
  };
}

/**
 * Active OS-jail health verification: proves that `/usr/bin/sandbox-exec`
 * blocks reading `targetFilePath` with `Operation not permitted` while
 * an unsandboxed read of the same file succeeds.
 */
export async function verifySandboxBlocksPath(
  targetFilePath: string,
  workspaceRoot?: string,
): Promise<boolean> {
  if (!probeSandboxExecAvailable()) {
    return false;
  }

  let realTarget: string;
  try {
    realTarget = fs.realpathSync(targetFilePath);
  } catch {
    return false;
  }

  // Verify the file is readable outside the sandbox first.
  try {
    fs.accessSync(realTarget, fs.constants.R_OK);
  } catch {
    return false;
  }

  const stat = fs.statSync(realTarget);
  const sandboxBase = getSandboxBaseDir();

  let denyRoot: string;
  if (workspaceRoot && workspaceRoot.trim().length > 0) {
    denyRoot = resolveRealPathBestEffort(workspaceRoot);
  } else if (stat.isDirectory()) {
    denyRoot = realTarget;
  } else {
    const parentDir = path.dirname(realTarget);
    const parentIsAncestorOfSandbox =
      sandboxBase === parentDir || sandboxBase.startsWith(parentDir + path.sep);
    denyRoot = parentIsAncestorOfSandbox ? realTarget : parentDir;
  }

  const jail = await createSandboxJail(`verify-${crypto.randomUUID()}`, denyRoot);
  try {
    if (jail.sandboxMode !== "os_enforced") {
      return false;
    }

    const probeCmd = stat.isDirectory() ? "/bin/ls" : "/bin/cat";

    // Confirm unsandboxed command succeeds.
    const unsandboxed = Bun.spawn([probeCmd, realTarget], {
      cwd: jail.cwd,
      stdout: "pipe",
      stderr: "pipe",
    });
    const unsandboxedExit = await unsandboxed.exited;
    if (unsandboxedExit !== 0) {
      return false;
    }

    // Confirm sandboxed command fails with Operation not permitted.
    const wrapped = jail.wrapCommand(probeCmd, [realTarget]);
    const sandboxed = Bun.spawn([wrapped.command, ...wrapped.args], {
      cwd: jail.cwd,
      stdout: "pipe",
      stderr: "pipe",
    });
    const [sandboxedExit, stderrText] = await Promise.all([
      sandboxed.exited,
      new Response(sandboxed.stderr).text(),
    ]);

    return (
      sandboxedExit !== 0 &&
      /operation not permitted|permission denied/i.test(stderrText)
    );
  } finally {
    await jail.cleanup();
  }
}
