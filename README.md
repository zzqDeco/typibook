# Typibook

**Local-first, hexagonal literary content engine** covering long-form novels, short fiction, essays, and private diaries — powered by bi-temporal zero-vector lexical indexing, a holographic zoomable Context Compiler, a vendor-neutral Zero-Trust ACP harness, external-editor live sync, and a completely decoupled visual design system & Web Studio.

## Architecture Highlights (v0.2.0)

1. **Pure-Text Source of Truth vs. Zero-Vector Derived Views**: Pure Markdown + YAML Frontmatter (`manuscript/*.md`, `canon/**/*.md`) plus Git-tracked human overrides (`.typibook/ledger/*.jsonl`) remain the sole source of truth. Derived SQLite FTS5 / InMemory BM25 lexical indices (with `asOfTick`-scoped active-alias expansion and zero `EmbeddingProvider` / vector DB dependencies) and `.typibook/cache/session-state.json` (preserving pending proposals, undo stacks, rolling chapter digests, and non-rule diagnostics across restarts) are 100% disposable and rebuildable.
2. **Holographic Zoomable Context Compiler**: Pushes prefix-cache-ordered macro topography (North Star, chapter tension/phase radar, rolling middle-ground `ChapterDigest` with `frontmatter > checkpoint_agent > heuristic` precedence, 4-point symbol trajectories, open loops & dormant motifs) and exposes 3-altitude `ViewToken`-clamped read zoom (`10km` macro map, `1km` symbol arc, `10m` projected spans) through a Privacy Egress Gate (0-byte private block folding + deterministic bidirectional pseudonymization).
3. **Vendor-Neutral Zero-Trust Mediated ACP Harness**: Connects to **any** stdio ACP-compatible CLI agent (`claude-code-acp`, `codex acp`, `opencode acp`, `goose acp`, `fx acp --permission-mode ask`, or custom `command + args + env`) over JSON-RPC 2.0 inside an OS-sandboxed empty jail (`sandbox-exec` on macOS) + cross-client role-scoped ACP `PermissionGuard`, with dynamic `session/new` `configOptions` discovery and per-role heterogeneous agent configuration (`writer`, `extractor`, `blind_reader`). External agents never touch raw workspace files.
4. **Propose-Diff-Accept, Live External Sync & Visual Canon Editor**:
   - Zero-model deterministic hard gates (`<think>` strip, `12-gram` repetition check, `keepSpans` verbatim protection), Chinese clause-level inline diffs with `baselineHash` optimistic locking and 1-step atomic revert, plus `QuoteVerifier`-enforced async linters and clean-room blind reader spoiler checks.
   - Bidirectional external-editor live sync (`WorkspaceFileWatcher` + SSE `/events` + `reconcileAnchors` span relocation) so you can co-edit manuscripts in Obsidian, VS Code, or Typora alongside Web Studio.
   - Pure-text `canon/` visual editor for `canon/north-star.md`, `canon/style.md`, and `canon/entities/*.md` CRUD, plus workspace `init`, `mount`, and privacy-safe Markdown export.
5. **Strict Hexagonal & Frontend Visual Decoupling**:
   - Backend core (`@typibook/contracts`, `core-text`, `verify-gate`, `context-compiler`, `core-index`, `acp-harness`, `engine`) supports local POSIX filesystems, desktop IPC, and multi-tenant cloud deployments.
   - Frontend visual stack is split into 3 independent packages: `@typibook/design-tokens` (3 editorial paper themes: 宣纸暖白 / 缃黄书房 / 玄墨夜读), `@typibook/ui-kit` (engine-agnostic React components), `@typibook/client-sdk` (UI-free REST + SSE SDK), and `@typibook/web-studio`.
   - Enforced continuously by 10 automated gates in `tests/architecture-boundaries.test.ts` (including 1-to-1 manifest DAG verification, zero `#hex` colors in UI/Web, zero vector embedder coupling, and zero vendor/Gemini model lock-in).

## Quick Start

```bash
bun install
bun run build
bun run dev:server
# Open http://127.0.0.1:4320
```

### Native Desktop Client (Tauri v2 + Compiled Bun Sidecar)

Requires a Rust toolchain (`cargo` / `rustc`) in addition to Bun. Bundles `@typibook/web-studio` and a standalone `typibook-engine` binary into a native `Typibook.app` / `.dmg` with native folder picking, Save-As Markdown export, authenticated loopback sidecar lifecycle, and optional remote server switching.

```bash
# Launch the native desktop client in development mode
bun run desktop:dev

# Compile the standalone engine sidecar and bundle Typibook.app (+ .dmg on macOS)
bun run desktop:build

# Build, Developer-ID sign (Hardened Runtime), Apple-notarize & staple macOS DMG/App locally
APPLE_NOTARY_PROFILE=typibook-notary bun run desktop:release

# Check or sync Apple signing & notarization secrets for automated GitHub Releases
./scripts/setup-apple-signing.sh --check
```

### CLI Workflows

```bash
# Initialize a brand-new pure-text literary workspace
bun run typibook init /path/to/my-book --name "江南夜雨录" --genre long-fiction

# Export a privacy-safe Markdown bundle (strips <!-- private --> blocks by default)
bun run typibook export --workspace /path/to/my-book --out ./my-book.md
```

## Verification & Governance

```bash
# Full workspace CI gate (versions, 11 package typechecks, 10 architecture gates, unit/integration tests, Web build, CLI smoke)
bun run check

# Live local ACP + macOS sandbox-exec end-to-end verification (optional TYPIBOOK_ACP_PROVIDER / TYPIBOOK_ACP_MODEL)
bun run test:live
```

## License

[Apache-2.0](LICENSE)
