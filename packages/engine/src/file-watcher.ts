import * as fs from "node:fs";
import * as path from "node:path";

export interface WorkspaceFileWatcherOptions {
  rootDir: string;
  debounceMs?: number;
  onTrigger: () => void | Promise<void>;
}

function isRelevantFilename(filename: string | null | undefined): boolean {
  if (!filename) return true;
  const normalized = filename.replace(/\\/g, "/");
  const segments = normalized.split("/");
  for (const seg of segments) {
    if (!seg) continue;
    if (seg === ".typibook" || seg.startsWith(".")) return false;
    if (seg.includes(".typibook.tmp.") || seg.endsWith(".tmp") || seg.endsWith("~")) {
      return false;
    }
  }
  const base = segments[segments.length - 1] ?? normalized;
  return base === "typibook.yaml" || base.endsWith(".md");
}

function unrefHandle(handle: unknown): void {
  if (handle && typeof handle === "object" && "unref" in handle) {
    const fn = (handle as { unref?: () => void }).unref;
    if (typeof fn === "function") {
      try {
        fn.call(handle);
      } catch {
        // Ignore platform runtimes without unref
      }
    }
  }
}

/**
 * Debounced cross-platform watcher for local Typibook workspaces.
 * Watches `typibook.yaml`, `manuscript/**\/*.md`, and `canon/**\/*.md`,
 * strictly ignoring `.typibook/`, hidden dotfiles, and atomic temp files.
 */
export class WorkspaceFileWatcher {
  private readonly rootDir: string;
  private readonly debounceMs: number;
  private readonly onTrigger: () => void | Promise<void>;
  private readonly watchers: fs.FSWatcher[] = [];
  private debounceTimer: ReturnType<typeof setTimeout> | null = null;
  private closed = false;

  constructor(options: WorkspaceFileWatcherOptions) {
    this.rootDir = path.resolve(options.rootDir);
    this.debounceMs = Math.max(15, options.debounceMs ?? 120);
    this.onTrigger = options.onTrigger;
    this.attachAll();
  }

  private scheduleTrigger(): void {
    if (this.closed) return;
    if (this.debounceTimer) {
      clearTimeout(this.debounceTimer);
    }
    this.debounceTimer = setTimeout(() => {
      this.debounceTimer = null;
      if (this.closed) return;
      void Promise.resolve(this.onTrigger()).catch(() => {
        // Swallow async watcher callback errors so daemon remains resilient
      });
    }, this.debounceMs);
    unrefHandle(this.debounceTimer);
  }

  private watchDirectory(dir: string, recursive: boolean, filterRootOnly = false): void {
    if (!fs.existsSync(dir)) return;
    const listener = (_eventType: string, filename: string | Buffer | null) => {
      if (this.closed) return;
      const name = filename ? String(filename) : null;
      if (filterRootOnly) {
        if (name && name !== "typibook.yaml" && name !== "manuscript" && name !== "canon") {
          return;
        }
      } else if (!isRelevantFilename(name)) {
        return;
      }
      this.scheduleTrigger();
    };

    try {
      const watcher = fs.watch(dir, { recursive }, listener);
      watcher.on("error", () => {
        // Ignore transient OS watch errors (e.g., folder rename)
      });
      unrefHandle(watcher);
      this.watchers.push(watcher);
    } catch {
      if (recursive) {
        // Fallback for Linux kernels/environments without recursive fs.watch
        this.watchDirectoryNonRecursiveTree(dir, listener);
      }
    }
  }

  private watchDirectoryNonRecursiveTree(
    dir: string,
    listener: (eventType: string, filename: string | Buffer | null) => void,
  ): void {
    if (!fs.existsSync(dir)) return;
    try {
      const watcher = fs.watch(dir, { recursive: false }, listener);
      watcher.on("error", () => {
        // Ignore transient OS watch errors
      });
      unrefHandle(watcher);
      this.watchers.push(watcher);
    } catch {
      return;
    }

    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      if (entry.isDirectory() && !entry.name.startsWith(".")) {
        this.watchDirectoryNonRecursiveTree(path.join(dir, entry.name), listener);
      }
    }
  }

  private attachAll(): void {
    this.watchDirectory(this.rootDir, false, true);
    this.watchDirectory(path.join(this.rootDir, "manuscript"), true, false);
    this.watchDirectory(path.join(this.rootDir, "canon"), true, false);
  }

  close(): void {
    if (this.closed) return;
    this.closed = true;
    if (this.debounceTimer) {
      clearTimeout(this.debounceTimer);
      this.debounceTimer = null;
    }
    for (const w of this.watchers) {
      try {
        w.close();
      } catch {
        // Ignore close errors
      }
    }
    this.watchers.length = 0;
  }
}
