## Summary

<!-- Explain what changed, why it changed, and any key engineering trade-offs. -->
<!-- If part of a GitButler stack (`but pr new`), mention the base PR/branch order. -->

## Architectural Invariants

- [ ] **Pure-Text Source of Truth**: Manuscripts & canon files remain clean Markdown + YAML; derived indices (SQLite/vector/MacroMap) are 100% rebuildable without losing `.typibook/ledger/` human overrides.
- [ ] **Hexagonal Cloud/Local Decoupling**: `contracts`, `core-text`, `verify-gate`, and `context-compiler` contain zero `node:fs` or `bun:sqlite` imports.
- [ ] **Visual System & Frontend Decoupling**: `design-tokens` has zero external dependencies; `ui-kit` imports only `react`, `lucide-react`, and `design-tokens`; `web-studio` communicates exclusively through `client-sdk`.
- [ ] **Zero-Trust ACP Mediation**: External ACP agents (`fx acp`) never access raw workspace files; all reads/writes pass through role-scoped HTTP MCP tools under OS sandbox + `PermissionGuard`.
- [ ] **Self-Contained Branch CI**: This branch passes `bun run check` independently.

## Verification

- [ ] `bun run check:versions`
- [ ] `bun run check`
- [ ] `bun run test:live` (local macOS `fx acp` + `sandbox-exec` verification when touching ACP/engine)
