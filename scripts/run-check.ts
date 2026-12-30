#!/usr/bin/env bun
import { execFileSync } from "node:child_process";
import { existsSync, readdirSync } from "node:fs";
import { join, relative } from "node:path";
import { verifyWorkspaceVersions } from "./check-versions.ts";

const REPO_ROOT = join(import.meta.dir, "..");

function runStep(label: string, cmd: string, args: string[]): void {
  console.log(`\n==> ${label}`);
  execFileSync(cmd, args, {
    cwd: REPO_ROOT,
    stdio: "inherit",
  });
}

function main(): void {
  // 1. SemVer alignment across root + all workspace packages
  const versionInfo = verifyWorkspaceVersions(REPO_ROOT);
  console.log(
    `[check:versions] OK v${versionInfo.version} (${versionInfo.manifests.length} manifests)`,
  );

  // 2. Typecheck all populated workspace packages
  const packagesDir = join(REPO_ROOT, "packages");
  const pkgNames = existsSync(packagesDir) ? readdirSync(packagesDir).sort() : [];
  const populatedPkgs = pkgNames.filter((name) =>
    existsSync(join(packagesDir, name, "src")),
  );

  for (const name of populatedPkgs) {
    const tsconfigPath = join("packages", name, "tsconfig.json");
    if (existsSync(join(REPO_ROOT, tsconfigPath))) {
      runStep(`typecheck @typibook/${name}`, "bunx", ["tsc", "-p", tsconfigPath, "--noEmit"]);
    }
  }

  // 3. Run all present deterministic test suites (excluding local live-fx E2E)
  const testTargets: string[] = [];
  for (const name of populatedPkgs) {
    const testsDir = join(packagesDir, name, "tests");
    if (existsSync(testsDir)) {
      testTargets.push(relative(REPO_ROOT, testsDir));
    }
  }
  const archTest = join(REPO_ROOT, "tests", "architecture-boundaries.test.ts");
  if (existsSync(archTest)) {
    testTargets.push("tests/architecture-boundaries.test.ts");
  }

  if (testTargets.length > 0) {
    runStep(`unit & architecture tests (${testTargets.length} targets)`, "bun", [
      "test",
      ...testTargets,
    ]);
  }

  // 4. Production build of decoupled Web Studio when populated
  if (existsSync(join(packagesDir, "web-studio", "src"))) {
    runStep("build @typibook/web-studio", "bun", ["run", "--cwd", "packages/web-studio", "build"]);
    const builtIndex = join(packagesDir, "web-studio", "dist", "index.html");
    if (!existsSync(builtIndex)) {
      throw new Error(`Expected built artifact at ${builtIndex}`);
    }
  }

  // 5. CLI smoke tests when engine CLI and examples exist
  const cliEntry = join(packagesDir, "engine", "src", "cli.ts");
  const examplesDir = join(REPO_ROOT, "examples");
  if (existsSync(cliEntry) && existsSync(examplesDir)) {
    runStep("smoke:cli status (--mock)", "bun", ["run", "packages/engine/src/cli.ts", "status", "--mock"]);
    runStep("smoke:cli draft (--mock)", "bun", ["run", "packages/engine/src/cli.ts", "draft", "--mock"]);
    runStep("smoke:cli lint (--mock)", "bun", ["run", "packages/engine/src/cli.ts", "lint", "--mock"]);
  }

  console.log("\n[check] All workspace verification gates passed.");
}

main();
