# Typibook

> A local-first, hexagonally decoupled literary content engine and authoring studio for long-form fiction, short fiction, essays, and private journals.

Typibook separates **plain-text literary assets** from **reconstructible derived state**, enforces **deterministic context compilation and verification** around external AI agents, and decouples the core engine from its visual design system, Web Studio, and native desktop shell.

---

## Architectural Principles

### 1. Pure-Text Source of Truth and Reconstructible Derived Views
Manuscript chapters (`manuscript/*.md`), canonical worldbuilding documents (`canon/**/*.md`), and human decision ledgers (`.typibook/ledger/*.jsonl`) constitute the sole authoritative assets in a workspace and remain natively compatible with Git and external Markdown editors.

All structured projections—including SQLite FTS5 / in-memory BM25 lexical indices (with `asOfTick`-scoped active-alias expansion), bi-temporal entity state folds, macro topography maps, and `.typibook/cache/session-state.json` (retaining pending proposals, undo stacks, rolling chapter digests, and non-rule diagnostics across restarts)—are strictly derived, zero-vector (zero vector database or `EmbeddingProvider` dependencies), and 100% reconstructible without data loss.

### 2. Bi-Temporal Holographic Context Compiler
Long-form literary consistency cannot rely on unconstrained semantic similarity search. Typibook compiles model context through a deterministic, token-budgeted pipeline:

- **Prefix-Cache-Ordered Macro Topography**: Supplies the workspace North Star, chapter tension and narrative-phase telemetry, rolling middle-ground `ChapterDigest` records (resolved under `frontmatter > checkpoint_agent > heuristic` precedence), four-point symbol trajectories, open plot loops, and dormant motif reminders.
- **Bi-Temporal Isolation (`asOfTick`)**: Constrains entity-state folds, alias expansion, and lexical recall strictly to narrative time at or before the active chapter, eliminating future-chapter leakage.
- **Three-Altitude Read Zoom**: Exposes `ViewToken`-bounded on-demand retrieval across `10km` (macro map), `1km` (entity arc and chronology), and `10m` (projected manuscript spans).
- **Privacy Egress Gate**: Performs zero-byte folding on `<!-- private -->` blocks and deterministic bidirectional pseudonymization before any context leaves the local boundary.

### 3. Vendor-Neutral Zero-Trust Mediated ACP Harness
Typibook integrates with external CLI agents over the Agent Client Protocol (JSON-RPC 2.0 over stdio)—including `claude-code-acp`, `codex acp`, `opencode acp`, `goose acp`, `fx acp --permission-mode ask`, or any custom `command + args + env` executable—with heterogeneous per-role configuration (`writer`, `extractor`, `blind_reader`) and dynamic `session/new` `configOptions` discovery.

External agent processes are confined inside an empty operating-system sandbox jail (`sandbox-exec` on macOS) combined with a cross-client ACP `PermissionGuard`. Agents never directly read or mutate workspace files; all context retrieval, proposal submission, and diagnostic reporting pass exclusively through role-scoped HTTP MCP tools mediated by the engine.

### 4. Deterministic Editorial Governance (Propose-Diff-Accept)
AI outputs never silently overwrite manuscript files:

- **Synchronous Pre-Proposal Hard Gates**: Strips reasoning tags (`<think>`), enforces a 12-gram repetition ceiling (`< 0.10`), and guarantees verbatim preservation of human-locked `keepSpans`.
- **Auditable Diff Review**: Presents clause-level inline diffs guarded by `baselineHash` optimistic concurrency locking, selective hunk acceptance, and single-step atomic reversion.
- **Grounded Asynchronous Verification**: Runs deterministic static linters alongside `QuoteVerifier`-enforced LLM diagnostics (requiring verified source spans of at least four normalized characters) and clean-room blind-reader spoiler audits.
- **Bidirectional External-Editor Live Sync**: Monitors filesystem changes (`WorkspaceFileWatcher`), streams updates over SSE (`/events`), and relocates text anchors (`reconcileAnchors`) so authors can co-edit seamlessly in Obsidian, VS Code, or Typora.

### 5. Hexagonal Backend and Three-Layer Visual Decoupling
Core domain packages are platform-agnostic and contain zero filesystem, subprocess, or SQLite imports. The visual stack separates design tokens, engine-agnostic UI primitives, transport SDK, and application state into independent packages. Ten automated static-analysis gates in `tests/architecture-boundaries.test.ts` continuously enforce package DAG acyclicity, strict dependency parity, zero hardcoded hex literals in UI/Web layers, zero vector-embedder coupling, and zero vendor-specific model lock-in.

---

## Repository Topology

| Package / App | Layer | Responsibility & Dependency Boundary |
| :--- | :--- | :--- |
| `@typibook/contracts` | Domain Contracts | Shared data models, API schemas, and protocol types; zero runtime I/O dependencies. |
| `@typibook/core-text` | Isomorphic Core | Markdown/frontmatter parsing, span addressing, clause diffing, anchor reconciliation, and privacy folding. |
| `@typibook/verify-gate` | Isomorphic Core | Synchronous hard gates, static linters, `QuoteVerifier`, decision ledger, and `ProposalManager`. |
| `@typibook/context-compiler` | Isomorphic Core | Deterministic macro topography, rolling digests, holographic zoom projection, and token budgeting. |
| `@typibook/core-index` | Storage Adapter | Bi-temporal state folding, active-alias BM25/FTS5 lexical indexing (`bun:sqlite` isolated to `sqlite-index.ts`). |
| `@typibook/acp-harness` | Agent Mediation | Vendor-neutral stdio ACP client, empty sandbox jail, `PermissionGuard`, and role-scoped HTTP MCP server. |
| `@typibook/engine` | Runtime & Transport | `TypibookEngine` orchestrator, filesystem watcher, REST/SSE HTTP server (`TypibookHttpServer`), and CLI. |
| `@typibook/design-tokens` | Visual Foundation | Semantic CSS custom properties and three editorial paper themes (Warm Xuan, Parchment Study, Obsidian Night); zero runtime dependencies. |
| `@typibook/ui-kit` | UI Primitives | Engine-agnostic React components; imports exclusively `react`, `lucide-react`, and `@typibook/design-tokens`. |
| `@typibook/client-sdk` | Transport SDK | Framework-free REST + SSE client; imports exclusively `@typibook/contracts`. |
| `@typibook/web-studio` | Web Application | Three-column writing studio (directory, manuscript editor, AI assistant) and pure-text `canon/` editor; communicates strictly through `@typibook/client-sdk`. |
| `apps/desktop` | Native Desktop Host | Tauri v2 shell (`typibook-desktop`) embedding a standalone compiled `typibook-engine` sidecar with Bearer-authenticated loopback IPC and native OS file dialogs. |

---

## Workspace On-Disk Specification

Each Typibook workspace is a self-contained plain-text directory:

```text
my-work/
├── typibook.json               # Workspace metadata, genre preset, and agent role configuration
├── canon/
│   ├── north-star.md           # Thematic compass, premise, and structural intent
│   ├── style.md                # Voice constraints, stylistic rules, and prohibited clichés
│   └── entities/               # Character, location, artifact, and motif cards (*.md)
├── manuscript/
│   ├── 001-opening.md          # Chapters with YAML frontmatter (tick, POV, time expression, summary)
│   └── 002-turning-point.md
└── .typibook/
    ├── ledger/                 # Authoritative Git-tracked JSONL ledgers (overrides, ignored diagnostics)
    └── cache/                  # Disposable, 100% rebuildable SQLite FTS5 index & session-state.json
```

---

## Getting Started and Deployment Modes

### Prerequisites
- **Bun** `>= 1.2` (runtime, test runner, bundler, and standalone sidecar compiler).
- **Rust toolchain** (`cargo` / `rustc`, optional): required only when building the native Tauri v2 desktop application from source.

### Local Web Studio and HTTP Engine Server

```bash
bun install
bun run build
bun run dev:server
# Studio and API available at http://127.0.0.1:4320
```

### Native Desktop Client (Tauri v2 + Compiled Sidecar)
The desktop client bundles `@typibook/web-studio` together with a standalone compiled `typibook-engine` binary. At launch, the Rust host generates a per-session 256-bit Bearer token, binds the sidecar to an ephemeral loopback port (`TYPIBOOK_SIDECAR_READY`), ties the sidecar lifetime to `stdin` EOF to eliminate orphan processes, and exposes native folder selection, Save-As Markdown export, and optional switching to a remote engine URL.

```bash
# Run the native desktop application in development mode
bun run desktop:dev

# Compile the standalone sidecar and package the native desktop bundle
bun run desktop:build

# Build, sign with Developer ID (Hardened Runtime), notarize via Apple Notary Service, and staple macOS .dmg/.app
APPLE_NOTARY_PROFILE=typibook-notary bun run desktop:release
```

### Self-Hosted Remote Engine
The engine server can be deployed on a remote host with Bearer authentication and accessed from either a web browser or the native desktop client's **Engine Connection** settings:

```bash
bun run typibook serve \
  --host 0.0.0.0 \
  --port 4320 \
  --auth-token "$TYPIBOOK_AUTH_TOKEN" \
  --static-dir ./packages/web-studio/dist
```

---

## Command-Line Interface Reference

```bash
# Initialize a new pure-text literary workspace
bun run typibook init /path/to/my-novel --name "Autumn Chronicles" --genre long-fiction

# Inspect discovered ACP agents and workspace health
bun run typibook status --workspace /path/to/my-novel

# Draft a mediated continuation proposal (use --mock for deterministic offline testing)
bun run typibook draft --workspace /path/to/my-novel --instruction "Continue the dialogue with restrained tension"

# Run checkpoint extraction and asynchronous diagnostic linting
bun run typibook lint --workspace /path/to/my-novel

# Rebuild all disposable lexical and bi-temporal derived indices from plain-text sources
bun run typibook rebuild --workspace /path/to/my-novel

# Export a privacy-safe Markdown manuscript (omits <!-- private --> blocks by default)
bun run typibook export --workspace /path/to/my-novel --out ./autumn-chronicles.md
```

---

## Verification, Code Signing, and Release Governance

### Automated Verification

```bash
# Full workspace verification gate:
# - SemVer alignment across root, workspace packages, Tauri, and Cargo manifests
# - Strict TypeScript typechecking across all 11 workspace packages
# - 10 architecture boundary gates, unit tests, and integration suites
# - Production Web Studio bundle and CLI smoke checks
bun run check

# Rust desktop host formatting and Clippy lint gate (-D warnings)
bun run desktop:check

# Live local ACP + macOS sandbox-exec end-to-end suite (optional TYPIBOOK_ACP_PROVIDER / TYPIBOOK_ACP_MODEL)
bun run test:live
```

### Code Signing and Immutable Releases
Typibook follows trunk-based development on protected `main` with permanent, immutable `release/vX.Y.Z` release branches:

```bash
# Verify or synchronize GitHub Actions Apple Developer ID & App Store Connect secrets
./scripts/setup-apple-signing.sh --check

# 1. Bump version across all workspace, Tauri, and Cargo manifests (submit & merge via PR)
bun run release:bump 0.3.0

# 2. Cut an immutable release/v0.3.0 branch from verified main to trigger .github/workflows/release.yml
bun run release:cut
```

When a `release/vX.Y.Z` branch is created, GitHub Actions validates the branch and workspace gates, builds and packages cross-platform artifacts (Developer-ID signed, Apple-notarized, and stapled macOS `.dmg` and `.tar.gz`, Linux `.deb` and `.tar.gz`, Windows NSIS installer and `.zip`, Web Studio static bundle, Homebrew Cask `typibook.rb`, and unified `SHA256SUMS.txt`), tags `vX.Y.Z`, and publishes the GitHub Release.

---

## License

Licensed under the [Apache License, Version 2.0](LICENSE).
