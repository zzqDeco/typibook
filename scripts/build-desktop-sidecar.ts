#!/usr/bin/env bun
import { execFileSync } from "node:child_process";
import { mkdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";

const REPO_ROOT = join(import.meta.dir, "..");
const BINARIES_DIR = join(
  REPO_ROOT,
  "apps",
  "desktop",
  "src-tauri",
  "binaries",
);

function detectTargetTriple(): string {
  const targetIdx = process.argv.indexOf("--target");
  if (targetIdx !== -1 && process.argv[targetIdx + 1]) {
    return process.argv[targetIdx + 1]!;
  }
  const output = execFileSync("rustc", ["-vV"], {
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"],
  });
  const match = output.match(/^host:\s*(\S+)/m);
  if (!match?.[1]) {
    throw new Error("Could not determine Rust host target triple via `rustc -vV`.");
  }
  return match[1];
}

function readRootVersion(): string {
  const pkg = JSON.parse(
    readFileSync(join(REPO_ROOT, "package.json"), "utf8"),
  ) as { version?: string };
  return pkg.version ?? "0.2.0";
}

function main(): void {
  const triple = detectTargetTriple();
  const version = readRootVersion();
  const ext = triple.includes("windows") ? ".exe" : "";
  mkdirSync(BINARIES_DIR, { recursive: true });

  const outfile = join(BINARIES_DIR, `typibook-engine-${triple}${ext}`);
  const entrypoint = join(REPO_ROOT, "packages", "engine", "src", "cli.ts");

  execFileSync(
    process.execPath,
    [
      "build",
      "--compile",
      entrypoint,
      "--define",
      `process.env.TYPIBOOK_VERSION=${JSON.stringify(version)}`,
      "--outfile",
      outfile,
    ],
    {
      cwd: REPO_ROOT,
      stdio: "inherit",
    },
  );

  const stats = statSync(outfile);
  console.log(
    JSON.stringify({
      ok: true,
      triple,
      version,
      outfile,
      sizeBytes: stats.size,
    }),
  );
}

main();
