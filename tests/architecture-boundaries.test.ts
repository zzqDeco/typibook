import { describe, expect, test } from "bun:test";
import * as fs from "node:fs";
import * as path from "node:path";

const REPO_ROOT = path.resolve(import.meta.dir, "..");
const PACKAGES_DIR = path.join(REPO_ROOT, "packages");

function collectFiles(dir: string, pattern: RegExp): string[] {
  if (!fs.existsSync(dir)) return [];
  const results: string[] = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    if (entry.name === "node_modules" || entry.name === "dist") continue;
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      results.push(...collectFiles(full, pattern));
    } else if (entry.isFile() && pattern.test(entry.name)) {
      results.push(full);
    }
  }
  return results;
}

function collectTsFiles(dir: string): string[] {
  return collectFiles(dir, /\.(ts|tsx)$/);
}

function normalizeInternalPackage(specifier: string): string | null {
  if (!specifier.startsWith("@typibook/")) return null;
  const parts = specifier.split("/");
  return parts.length >= 2 ? `${parts[0]}/${parts[1]}` : specifier;
}

function stripCommentsPreserveLines(source: string): string {
  const withoutBlocks = source.replace(/\/\*[\s\S]*?\*\//g, (match) =>
    match.replace(/[^\n]/g, " "),
  );
  return withoutBlocks
    .split("\n")
    .map((line) => line.replace(/(^|[^:])\/\/.*$/, "$1"))
    .join("\n");
}

function extractImports(source: string): string[] {
  const imports: string[] = [];
  const regex = /(?:import|export)\s+(?:[\s\S]*?\s+from\s+)?["']([^"']+)["']|import\(\s*["']([^"']+)["']\s*\)/g;
  let match: RegExpExecArray | null;
  while ((match = regex.exec(source)) !== null) {
    const spec = match[1] ?? match[2];
    if (spec) imports.push(spec);
  }
  return imports;
}

function getPackageExternalImports(pkgName: string): Array<{ file: string; specifier: string }> {
  const srcDir = path.join(PACKAGES_DIR, pkgName, "src");
  const files = collectTsFiles(srcDir);
  const out: Array<{ file: string; specifier: string }> = [];
  for (const file of files) {
    const rel = path.relative(REPO_ROOT, file);
    const content = fs.readFileSync(file, "utf8");
    for (const spec of extractImports(content)) {
      if (!spec.startsWith(".") && !spec.startsWith("/")) {
        out.push({ file: rel, specifier: spec });
      }
    }
  }
  return out;
}

describe("Architecture decoupling boundaries", () => {
  test("@typibook/design-tokens has ZERO external runtime or framework imports", () => {
    const imports = getPackageExternalImports("design-tokens");
    expect(imports).toEqual([]);
  });

  test("@typibook/ui-kit ONLY imports react, lucide-react, and @typibook/design-tokens (zero engine/sdk/contracts coupling)", () => {
    const allowed = new Set(["react", "react/jsx-runtime", "lucide-react", "@typibook/design-tokens"]);
    const imports = getPackageExternalImports("ui-kit");
    const violations = imports.filter(
      (imp) => !allowed.has(imp.specifier) && !imp.specifier.startsWith("@typibook/design-tokens/"),
    );
    expect(violations).toEqual([]);
  });

  test("@typibook/client-sdk ONLY imports @typibook/contracts (zero React, UI, or backend coupling)", () => {
    const imports = getPackageExternalImports("client-sdk");
    const violations = imports.filter((imp) => imp.specifier !== "@typibook/contracts");
    expect(violations).toEqual([]);
  });

  test("@typibook/web-studio NEVER imports any backend engine packages, node:fs, or bun:sqlite", () => {
    const forbiddenPrefixes = [
      "@typibook/engine",
      "@typibook/core-text",
      "@typibook/verify-gate",
      "@typibook/core-index",
      "@typibook/context-compiler",
      "@typibook/acp-harness",
      "node:",
      "bun:",
    ];
    const imports = getPackageExternalImports("web-studio");
    const violations = imports.filter((imp) =>
      forbiddenPrefixes.some((p) => imp.specifier === p || imp.specifier.startsWith(p)),
    );
    expect(violations).toEqual([]);
  });

  test("Isomorphic hexagonal core packages (contracts, core-text, verify-gate, context-compiler) have ZERO node:fs / bun:sqlite / child_process imports", () => {
    const cloudCorePkgs = ["contracts", "core-text", "verify-gate", "context-compiler"];
    const violations: Array<{ pkg: string; file: string; specifier: string }> = [];

    for (const pkg of cloudCorePkgs) {
      for (const imp of getPackageExternalImports(pkg)) {
        if (
          imp.specifier.startsWith("node:") ||
          imp.specifier.startsWith("bun:") ||
          imp.specifier === "fs" ||
          imp.specifier === "child_process"
        ) {
          violations.push({ pkg, ...imp });
        }
      }
    }
    expect(violations).toEqual([]);
  });

  test("@typibook/core-index isolates bun:sqlite strictly inside sqlite-index.ts with zero node:fs coupling", () => {
    const imports = getPackageExternalImports("core-index");
    const fsViolations = imports.filter(
      (imp) => imp.specifier.startsWith("node:fs") || imp.specifier === "fs",
    );
    expect(fsViolations).toEqual([]);

    const sqliteOutsideAdapter = imports.filter(
      (imp) =>
        imp.specifier === "bun:sqlite" && !imp.file.endsWith("packages/core-index/src/sqlite-index.ts"),
    );
    expect(sqliteOutsideAdapter).toEqual([]);
  });

  test("Workspace runtime @typibook/* dependencies form a strict acyclic DAG matching src/ imports 1-to-1", () => {
    const pkgDirs = fs
      .readdirSync(PACKAGES_DIR, { withFileTypes: true })
      .filter((entry) => entry.isDirectory())
      .map((entry) => entry.name)
      .sort();

    const depsGraph = new Map<string, string[]>();
    const mismatches: Array<{ pkg: string; declared: string[]; actual: string[] }> = [];

    for (const dirName of pkgDirs) {
      const manifestPath = path.join(PACKAGES_DIR, dirName, "package.json");
      const srcDir = path.join(PACKAGES_DIR, dirName, "src");
      if (!fs.existsSync(manifestPath) || !fs.existsSync(srcDir)) continue;

      const manifest = JSON.parse(fs.readFileSync(manifestPath, "utf8")) as {
        name: string;
        dependencies?: Record<string, string>;
      };

      const declared = Object.keys(manifest.dependencies ?? {})
        .filter((dep) => dep.startsWith("@typibook/"))
        .sort();
      depsGraph.set(manifest.name, declared);

      const actualSet = new Set<string>();
      for (const imp of getPackageExternalImports(dirName)) {
        const internal = normalizeInternalPackage(imp.specifier);
        if (internal) actualSet.add(internal);
      }
      const actual = [...actualSet].sort();

      if (JSON.stringify(actual) !== JSON.stringify(declared)) {
        mismatches.push({ pkg: manifest.name, declared, actual });
      }
    }

    expect(mismatches).toEqual([]);
    expect(depsGraph.size).toBeGreaterThanOrEqual(11);

    // 3-color DFS cycle detection across all runtime @typibook/* dependencies
    const state = new Map<string, "visiting" | "visited">();
    const cycles: string[] = [];

    function visit(node: string, stack: string[]): void {
      const status = state.get(node);
      if (status === "visited") return;
      if (status === "visiting") {
        cycles.push([...stack, node].join(" -> "));
        return;
      }
      state.set(node, "visiting");
      for (const dep of depsGraph.get(node) ?? []) {
        expect(depsGraph.has(dep)).toBe(true);
        visit(dep, [...stack, node]);
      }
      state.set(node, "visited");
    }

    for (const pkgName of depsGraph.keys()) {
      visit(pkgName, []);
    }
    expect(cycles).toEqual([]);
  });

  test("@typibook/ui-kit and @typibook/web-studio contain ZERO hardcoded hex color literals (must use design tokens)", () => {
    const violations: string[] = [];
    for (const pkg of ["ui-kit", "web-studio"]) {
      const files = collectFiles(path.join(PACKAGES_DIR, pkg, "src"), /\.(ts|tsx|css)$/);
      for (const file of files) {
        const rel = path.relative(REPO_ROOT, file);
        const cleaned = stripCommentsPreserveLines(fs.readFileSync(file, "utf8"));
        const lines = cleaned.split("\n");
        lines.forEach((line, idx) => {
          if (/#[0-9a-fA-F]{3,8}\b/.test(line)) {
            violations.push(`${rel}:${idx + 1}: ${line.trim()}`);
          }
        });
      }
    }
    expect(violations).toEqual([]);
  });

  test("Workspace source packages contain ZERO vector embedding or EmbeddingProvider dependencies", () => {
    const forbidden = /\b(EmbeddingProvider|LocalHashEmbeddingProvider|computeLocalEmbedding|span_vectors|vectorRank)\b/;
    const pkgDirs = fs
      .readdirSync(PACKAGES_DIR, { withFileTypes: true })
      .filter((entry) => entry.isDirectory())
      .map((entry) => entry.name);

    const violations: string[] = [];
    for (const dirName of pkgDirs) {
      const files = collectTsFiles(path.join(PACKAGES_DIR, dirName, "src"));
      for (const file of files) {
        const rel = path.relative(REPO_ROOT, file);
        const lines = fs.readFileSync(file, "utf8").split("\n");
        lines.forEach((line, idx) => {
          if (forbidden.test(line)) {
            violations.push(`${rel}:${idx + 1}: ${line.trim()}`);
          }
        });
      }
    }
    expect(violations).toEqual([]);
  });

  test("Workspace source packages contain ZERO hardcoded Gemini model or vendor-only ACP lock-in", () => {
    const forbidden = /\b(gemini-\d[\w.-]*|AVAILABLE_FX_MODELS|createFxRoleConfig|detectFxHarnessStatus|fxAvailable)\b/i;
    const pkgDirs = fs
      .readdirSync(PACKAGES_DIR, { withFileTypes: true })
      .filter((entry) => entry.isDirectory())
      .map((entry) => entry.name);

    const violations: string[] = [];
    for (const dirName of pkgDirs) {
      const files = collectTsFiles(path.join(PACKAGES_DIR, dirName, "src"));
      for (const file of files) {
        const rel = path.relative(REPO_ROOT, file);
        const lines = fs.readFileSync(file, "utf8").split("\n");
        lines.forEach((line, idx) => {
          if (forbidden.test(line)) {
            violations.push(`${rel}:${idx + 1}: ${line.trim()}`);
          }
        });
      }
    }
    expect(violations).toEqual([]);
  });
});
