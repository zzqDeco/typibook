#!/usr/bin/env bun
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join, relative } from "node:path";

export const SEMVER_RE = /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/;

export function collectWorkspaceManifestPaths(repoRoot: string): string[] {
  const paths = [join(repoRoot, "package.json")];
  const packagesDir = join(repoRoot, "packages");
  if (existsSync(packagesDir)) {
    for (const entry of readdirSync(packagesDir).sort()) {
      const manifest = join(packagesDir, entry, "package.json");
      if (existsSync(manifest)) {
        paths.push(manifest);
      }
    }
  }
  return paths;
}

export function verifyWorkspaceVersions(repoRoot: string): {
  readonly version: string;
  readonly manifests: readonly string[];
} {
  const manifests = collectWorkspaceManifestPaths(repoRoot);
  const rootPkg = JSON.parse(readFileSync(manifests[0]!, "utf8")) as {
    version?: string;
  };
  const rootVersion = rootPkg.version ?? "";

  if (!SEMVER_RE.test(rootVersion)) {
    throw new Error(
      `Root package.json version '${rootVersion}' must match SemVer MAJOR.MINOR.PATCH.`,
    );
  }

  const mismatches: string[] = [];
  for (const manifestPath of manifests.slice(1)) {
    const pkg = JSON.parse(readFileSync(manifestPath, "utf8")) as {
      name?: string;
      version?: string;
    };
    if (pkg.version !== rootVersion) {
      mismatches.push(
        `${relative(repoRoot, manifestPath)} (${pkg.name ?? "unknown"}): expected ${rootVersion}, got ${pkg.version ?? "<missing>"}`,
      );
    }
  }

  if (mismatches.length > 0) {
    throw new Error(
      `Workspace version mismatch detected:\n  - ${mismatches.join("\n  - ")}`,
    );
  }

  return { version: rootVersion, manifests };
}

if (import.meta.main) {
  const repoRoot = join(import.meta.dir, "..");
  try {
    const { version, manifests } = verifyWorkspaceVersions(repoRoot);
    console.log(
      JSON.stringify({
        ok: true,
        version,
        packagesChecked: manifests.length,
      }),
    );
  } catch (err) {
    console.error(err instanceof Error ? err.message : String(err));
    process.exit(1);
  }
}
