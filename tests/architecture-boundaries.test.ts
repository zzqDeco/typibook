import { describe, expect, test } from "bun:test";
import * as fs from "node:fs";
import * as path from "node:path";

const REPO_ROOT = path.resolve(import.meta.dir, "..");
const PACKAGES_DIR = path.join(REPO_ROOT, "packages");

function collectTsFiles(dir: string): string[] {
  if (!fs.existsSync(dir)) return [];
  const results: string[] = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    if (entry.name === "node_modules" || entry.name === "dist") continue;
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      results.push(...collectTsFiles(full));
    } else if (entry.isFile() && /\.(ts|tsx)$/.test(entry.name)) {
      results.push(full);
    }
  }
  return results;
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
});
