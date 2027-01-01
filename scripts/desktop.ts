#!/usr/bin/env bun
import { execFileSync, spawnSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";

const REPO_ROOT = join(import.meta.dir, "..");
const TAURI_DIR = join(REPO_ROOT, "apps", "desktop", "src-tauri");

function runBunScript(script: string): void {
  execFileSync(process.execPath, ["run", script], {
    cwd: REPO_ROOT,
    stdio: "inherit",
  });
}

function readRootVersion(): string {
  const pkg = JSON.parse(
    readFileSync(join(REPO_ROOT, "package.json"), "utf8"),
  ) as { version?: string };
  return pkg.version ?? "0.2.0";
}

function resolveTauriCli(): { cmd: string; prefixArgs: string[] } {
  const tauriJs = join(REPO_ROOT, "node_modules", "@tauri-apps", "cli", "tauri.js");
  if (existsSync(tauriJs)) {
    return { cmd: process.execPath, prefixArgs: [tauriJs] };
  }
  return { cmd: process.execPath, prefixArgs: ["x", "tauri"] };
}

function runTauri(args: string[]): number {
  const { cmd, prefixArgs } = resolveTauriCli();
  const res = spawnSync(cmd, [...prefixArgs, ...args], {
    cwd: TAURI_DIR,
    stdio: "inherit",
  });
  return res.status ?? 1;
}

function ensureIcons(): void {
  const requiredIcon =
    process.platform === "darwin"
      ? join(TAURI_DIR, "icons", "icon.icns")
      : join(TAURI_DIR, "icons", "icon.png");
  if (!existsSync(requiredIcon)) {
    runBunScript("desktop:icons");
  }
}

function main(): void {
  const [mode, ...extraArgs] = process.argv.slice(2);
  if (mode !== "dev" && mode !== "build" && mode !== "release") {
    console.error(
      "Usage: bun run scripts/desktop.ts <dev|build|release> [tauri args...]",
    );
    process.exit(1);
  }

  ensureIcons();
  runBunScript("build");
  runBunScript("desktop:sidecar");

  if (mode === "dev") {
    const code = runTauri(["dev", ...extraArgs]);
    process.exit(code);
  }

  if (mode === "release") {
    if (process.platform !== "darwin") {
      const code = runTauri(["build", ...extraArgs]);
      process.exit(code);
    }
    const appCode = runTauri(["build", "--bundles", "app", ...extraArgs]);
    if (appCode !== 0) {
      process.exit(appCode);
    }
    const version = readRootVersion();
    const appBundlePath = join(
      TAURI_DIR,
      "target",
      "release",
      "bundle",
      "macos",
      "Typibook.app",
    );
    const outDir = join(REPO_ROOT, "dist-release");
    const pkgRes = spawnSync(
      "bash",
      [join(REPO_ROOT, "scripts", "package-macos.sh"), `v${version}`, appBundlePath, outDir],
      {
        cwd: REPO_ROOT,
        stdio: "inherit",
        env: {
          ...process.env,
          TYPIBOOK_AUTO_SIGN: process.env.TYPIBOOK_AUTO_SIGN ?? "1",
        },
      },
    );
    process.exit(pkgRes.status ?? 1);
  }

  if (extraArgs.length > 0 || process.platform !== "darwin") {
    const code = runTauri(["build", ...extraArgs]);
    process.exit(code);
  }

  // On macOS, try app + dmg first; if headless Finder DMG creation fails, fall back cleanly to .app bundle.
  const fullCode = runTauri(["build", "--bundles", "app,dmg"]);
  if (fullCode === 0) {
    process.exit(0);
  }
  console.warn(
    "\n[typibook-desktop] DMG packaging returned non-zero (often caused by headless macOS Finder automation). Retrying with --bundles app...\n",
  );
  const appOnlyCode = runTauri(["build", "--bundles", "app"]);
  process.exit(appOnlyCode);
}

main();
