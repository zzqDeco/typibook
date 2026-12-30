# Typibook

**Local-first, hexagonal literary content engine** covering long-form novels, short fiction, essays, and private diaries — powered by bi-temporal derived indexing, a holographic zoomable Context Compiler, a Zero-Trust ACP harness (`fx acp`), and a completely decoupled visual design system & Web Studio.

## Architecture Highlights

1. **Source of Truth vs. Derived Views**: Pure Markdown + YAML Frontmatter (`manuscript/`, `canon/`) plus Git-tracked human overrides (`.typibook/ledger/*.jsonl`) remain the sole source of truth. SQLite FTS5/vector caches are disposable derived projections.
2. **Holographic Zoomable Context Compiler**: Pushes prefix-cache-ordered macro topography (North Star, chapter tension/phase radar, 4-point symbol trajectories, open loops & dormant motifs) and exposes 3-altitude `ViewToken`-clamped read zoom (`10km` macro map, `1km` symbol arc, `10m` projected spans) through a Privacy Egress Gate (0-byte private block folding + deterministic bidirectional pseudonymization).
3. **Zero-Trust Mediated ACP Harness (`fx acp`)**: Connects to external ACP agents (`fx acp --permission-mode ask`) over JSON-RPC 2.0 inside an OS-sandboxed empty jail (`sandbox-exec` on macOS) + ACP `PermissionGuard`, passing role-scoped Streamable HTTP MCP tools (`writer`, `checkpoint_linter`, clean-room `blind_reader`). External agents never touch raw workspace files.
4. **Propose-Diff-Accept & Layered Async Verification**: Zero-model deterministic hard gates (`<think>` strip, `12-gram` repetition check, `keepSpans` verbatim protection), Chinese clause-level inline diffs with `baselineHash` optimistic locking and 1-step atomic revert, plus `QuoteVerifier`-enforced async linters and clean-room blind reader spoiler checks.
5. **Strict Hexagonal & Frontend Visual Decoupling**:
   - Backend core (`@typibook/contracts`, `core-text`, `verify-gate`, `context-compiler`, `core-index`, `acp-harness`, `engine`) supports local POSIX filesystems, desktop IPC, and multi-tenant cloud deployments.
   - Frontend visual stack is split into 3 independent packages: `@typibook/design-tokens` (3 editorial paper themes: 宣纸暖白 / 缃黄书房 / 玄墨夜读), `@typibook/ui-kit` (engine-agnostic React components), `@typibook/client-sdk` (UI-free REST + SSE SDK), and `@typibook/web-studio`.

## Quick Start

```bash
bun install
bun run build
bun run dev:server
# Open http://127.0.0.1:4320
```

## Verification & Governance

```bash
# Full workspace CI gate (versions, typecheck, unit + architecture boundary tests, Web build, CLI smoke)
bun run check

# Live local fx acp + macOS sandbox-exec end-to-end verification
bun run test:live
```

## License

[Apache-2.0](LICENSE)
