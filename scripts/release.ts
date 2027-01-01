#!/usr/bin/env bun
import { execFileSync } from "node:child_process";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join, relative } from "node:path";
import {
  collectWorkspaceManifestPaths,
  SEMVER_RE,
  verifyWorkspaceVersions,
} from "./check-versions.ts";

const REPO_ROOT = join(import.meta.dir, "..");
const REQUIRED_CI_CHECK = "Verify Workspace & E2E";

function runGh(args: readonly string[]): string {
  return execFileSync("gh", args, {
    cwd: REPO_ROOT,
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"],
  }).trim();
}

function ghRefExists(repo: string, refPath: string): boolean {
  try {
    runGh(["api", `repos/${repo}/git/ref/${refPath}`]);
    return true;
  } catch {
    return false;
  }
}

function bumpVersions(rawVersion: string): void {
  const clean = rawVersion.replace(/^v/, "").trim();
  if (!SEMVER_RE.test(clean)) {
    throw new Error(
      `Invalid version '${rawVersion}'. Expected SemVer MAJOR.MINOR.PATCH (e.g. 0.2.0).`,
    );
  }

  const manifests = collectWorkspaceManifestPaths(REPO_ROOT);
  const updatedFiles: string[] = [];
  for (const manifestPath of manifests) {
    const content = readFileSync(manifestPath, "utf8");
    const pkg = JSON.parse(content) as Record<string, unknown>;
    pkg["version"] = clean;
    writeFileSync(manifestPath, `${JSON.stringify(pkg, null, 2)}\n`, "utf8");
    updatedFiles.push(manifestPath);
  }

  const tauriConfPath = join(
    REPO_ROOT,
    "apps",
    "desktop",
    "src-tauri",
    "tauri.conf.json",
  );
  if (existsSync(tauriConfPath)) {
    const conf = JSON.parse(readFileSync(tauriConfPath, "utf8")) as Record<
      string,
      unknown
    >;
    conf["version"] = clean;
    writeFileSync(tauriConfPath, `${JSON.stringify(conf, null, 2)}\n`, "utf8");
    updatedFiles.push(tauriConfPath);
  }

  const cargoTomlPath = join(
    REPO_ROOT,
    "apps",
    "desktop",
    "src-tauri",
    "Cargo.toml",
  );
  if (existsSync(cargoTomlPath)) {
    const cargo = readFileSync(cargoTomlPath, "utf8");
    const nextCargo = cargo.replace(
      /^version\s*=\s*"[^"]*"/m,
      `version = "${clean}"`,
    );
    writeFileSync(cargoTomlPath, nextCargo, "utf8");
    updatedFiles.push(cargoTomlPath);
  }

  console.log(
    `Updated ${updatedFiles.length} manifests to v${clean}:\n` +
      updatedFiles.map((p) => `  - ${relative(REPO_ROOT, p)}`).join("\n") +
      `\n\nNext steps (GitButler PR workflow):\n` +
      `  1. bun run check\n` +
      `  2. but commit -b chore/release-v${clean} -m "chore(release): bump version to v${clean}" ${updatedFiles.map((p) => relative(REPO_ROOT, p)).join(" ")}\n` +
      `  3. but pr new chore/release-v${clean} -m "chore(release): bump version to v${clean}"\n` +
      `  4. Squash-merge PR once '${REQUIRED_CI_CHECK}' passes, run 'but pull', wait for main CI, then run 'bun run release:cut'.`,
  );
}

function cutImmutableRelease(explicitRepo?: string): void {
  const { version } = verifyWorkspaceVersions(REPO_ROOT);
  const tag = `v${version}`;
  const releaseBranch = `release/${tag}`;

  const repo =
    explicitRepo ??
    runGh(["repo", "view", "--json", "nameWithOwner", "--jq", ".nameWithOwner"]);

  const mainSha = runGh([
    "api",
    `repos/${repo}/git/ref/heads/main`,
    "--jq",
    ".object.sha",
  ]);

  const remotePkgB64 = runGh([
    "api",
    `repos/${repo}/contents/package.json?ref=${mainSha}`,
    "--jq",
    ".content",
  ]);
  const remotePkg = JSON.parse(
    Buffer.from(remotePkgB64.replace(/\s+/g, ""), "base64").toString("utf8"),
  ) as { version?: string };

  if (remotePkg.version !== version) {
    throw new Error(
      `Remote main (${mainSha.slice(0, 7)}) package.json version is '${remotePkg.version ?? "<missing>"}', expected '${version}'. Merge a version-bump PR to main first.`,
    );
  }

  const checkRunsJson = runGh([
    "api",
    `repos/${repo}/commits/${mainSha}/check-runs`,
  ]);
  const checkRunsPayload = JSON.parse(checkRunsJson) as {
    check_runs?: Array<{
      name?: string;
      status?: string;
      conclusion?: string | null;
    }>;
  };
  const passedCi = (checkRunsPayload.check_runs ?? []).some(
    (run) =>
      run.name === REQUIRED_CI_CHECK &&
      run.status === "completed" &&
      run.conclusion === "success",
  );
  if (!passedCi) {
    throw new Error(
      `Required CI check '${REQUIRED_CI_CHECK}' has not completed with 'success' on main (${mainSha.slice(0, 7)}). Wait for main CI to turn green before cutting ${releaseBranch}.`,
    );
  }

  if (ghRefExists(repo, `heads/${releaseBranch}`)) {
    throw new Error(
      `Immutable release branch '${releaseBranch}' already exists on ${repo}. Bump to a new version instead.`,
    );
  }
  if (ghRefExists(repo, `tags/${tag}`)) {
    throw new Error(
      `Immutable release tag '${tag}' already exists on ${repo}. Bump to a new version instead.`,
    );
  }

  runGh([
    "api",
    "-X",
    "POST",
    `repos/${repo}/git/refs`,
    "-f",
    `ref=refs/heads/${releaseBranch}`,
    "-f",
    `sha=${mainSha}`,
  ]);

  console.log(
    JSON.stringify({
      ok: true,
      repo,
      version: tag,
      releaseBranch,
      sha: mainSha,
      actionsUrl: `https://github.com/${repo}/actions/workflows/release.yml`,
    }),
  );
}

function main(): void {
  const [subcmd, arg1, arg2] = process.argv.slice(2);
  if (subcmd === "bump" && arg1) {
    bumpVersions(arg1);
    return;
  }
  if (subcmd === "cut") {
    const repoArg = arg1 === "--repo" && arg2 ? arg2 : undefined;
    cutImmutableRelease(repoArg);
    return;
  }
  console.log(
    "Usage:\n" +
      "  bun run release:bump <MAJOR.MINOR.PATCH>   Bump version across all workspace manifests\n" +
      "  bun run release:cut [--repo owner/name]    Cut immutable release/vX.Y.Z from verified main",
  );
  process.exit(subcmd === "--help" || subcmd === "-h" ? 0 : 1);
}

main();
