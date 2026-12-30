#!/usr/bin/env bun
import { execFileSync } from "node:child_process";
import { join } from "node:path";

const REPO_ROOT = join(import.meta.dir, "..");
const REQUIRED_CI_CHECK = "Verify Workspace & E2E";
const CONVENTIONAL_TITLE_RE =
  /^(feat|fix|perf|refactor|test|docs|chore|ci)(\([a-z0-9,/_-]+\))?!?: .+/;

function runGh(args: readonly string[]): string {
  return execFileSync("gh", args, {
    cwd: REPO_ROOT,
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"],
  }).trim();
}

function sleepSync(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function main(): Promise<void> {
  const args = process.argv.slice(2);
  let prArg: string | undefined;
  let explicitRepo: string | undefined;

  for (let i = 0; i < args.length; i++) {
    const token = args[i]!;
    if (token === "--repo" && args[i + 1]) {
      explicitRepo = args[++i];
    } else if (token === "--help" || token === "-h") {
      console.log(
        "Usage: bun run pr:merge <pr-number> [--repo owner/name]\n\n" +
          "Validates Conventional Commit PR title and green CI, then squash-merges\n" +
          "via GitHub's /merge-async REST API (works for single & GitButler stacked PRs).",
      );
      process.exit(0);
    } else if (!token.startsWith("-") && !prArg) {
      prArg = token.replace(/^#/, "");
    }
  }

  if (!prArg || !/^\d+$/.test(prArg)) {
    console.error("Usage: bun run pr:merge <pr-number> [--repo owner/name]");
    process.exit(1);
  }
  const prNumber = Number.parseInt(prArg, 10);

  const repo =
    explicitRepo ??
    runGh(["repo", "view", "--json", "nameWithOwner", "--jq", ".nameWithOwner"]);

  const prRaw = runGh([
    "pr",
    "view",
    String(prNumber),
    "--repo",
    repo,
    "--json",
    "number,title,state,baseRefName,headRefOid",
  ]);
  const pr = JSON.parse(prRaw) as {
    number: number;
    title: string;
    state: string;
    baseRefName: string;
    headRefOid: string;
  };

  if (pr.state !== "OPEN") {
    throw new Error(`PR #${prNumber} is not OPEN (current state: ${pr.state}).`);
  }
  if (pr.baseRefName !== "main") {
    throw new Error(
      `PR #${prNumber} targets '${pr.baseRefName}' instead of 'main'. Merge downstack PRs first and run 'but pull'.`,
    );
  }
  if (!CONVENTIONAL_TITLE_RE.test(pr.title)) {
    throw new Error(
      `PR #${prNumber} title must follow Conventional Commits (<type>(<scope>): <subject>). Received: '${pr.title}'`,
    );
  }

  const checkRunsRaw = runGh([
    "api",
    `repos/${repo}/commits/${pr.headRefOid}/check-runs`,
  ]);
  const checkRuns = JSON.parse(checkRunsRaw) as {
    check_runs?: Array<{
      name?: string;
      status?: string;
      conclusion?: string | null;
    }>;
  };
  const ciPassed = (checkRuns.check_runs ?? []).some(
    (r) =>
      r.name === REQUIRED_CI_CHECK &&
      r.status === "completed" &&
      r.conclusion === "success",
  );
  if (!ciPassed) {
    throw new Error(
      `Required CI check '${REQUIRED_CI_CHECK}' has not passed on PR #${prNumber} (${pr.headRefOid.slice(0, 7)}).`,
    );
  }

  runGh([
    "api",
    "-X",
    "PUT",
    "-H",
    "Accept: application/vnd.github+json",
    "-H",
    "X-GitHub-Api-Version: 2026-03-10",
    `repos/${repo}/pulls/${prNumber}/merge-async`,
    "-f",
    "merge_method=squash",
    "-f",
    `sha=${pr.headRefOid}`,
    "-f",
    `commit_title=${pr.title} (#${prNumber})`,
  ]);

  let mergedAt: string | null = null;
  for (let attempt = 0; attempt < 30; attempt++) {
    const statusRaw = runGh([
      "pr",
      "view",
      String(prNumber),
      "--repo",
      repo,
      "--json",
      "state,mergedAt",
    ]);
    const status = JSON.parse(statusRaw) as {
      state: string;
      mergedAt: string | null;
    };
    if (status.state === "MERGED") {
      mergedAt = status.mergedAt;
      break;
    }
    await sleepSync(2000);
  }

  if (!mergedAt) {
    throw new Error(
      `Timed out waiting for async squash-merge of PR #${prNumber} to complete.`,
    );
  }

  console.log(
    JSON.stringify({
      ok: true,
      repo,
      pr: prNumber,
      title: pr.title,
      mergedAt,
      nextStep: "but pull",
    }),
  );
}

main().catch((err) => {
  console.error(err instanceof Error ? err.message : String(err));
  process.exit(1);
});
