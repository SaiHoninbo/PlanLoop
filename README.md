# PlanLoop Monorepo

## Products

1. PlanLoop Cloud
2. PlanLoop Desktop

These are the target product boundaries. Cloud and Desktop implementation
repositories remain unconfirmed.

## Deployables

1. Cloud services
2. macOS Desktop DMG
3. Browser Extension

The Browser Extension is an independently released deployable client surface,
not a third commercial product.

## Internal components

- PlanLoopMCP
- Codex Localhost Companion
- Local Reader
- Tunnel Runtime
- Shared Contracts

## Current state

- PlanLoop monorepo initialized on `main`
- Browser Extension imported under `apps/browser-extension`
- Imported from exact committed snapshot
  `5411b85f7f63dad4f4e39a3e0c0fe548f81cff8b`
- Extension source working-tree changes were not imported
- PlanLoopMCP imported under `components/planloop-mcp`
- Imported from exact committed snapshot
  `6f2607eb49b20234d531186d804a99f1806d05bd`
- Imported tree `5c9bcdf008cc51b02cb71d3859329183bf30fb9f`; 82 source commits preserved
- PlanLoopMCP source working-tree changes were not imported
- The target remote binding is verified. Local and remote `main` were confirmed
  aligned at checkpoint `e44e468141a6372aa501d5cf88ad3ff92ffdc79a`.
- Current branch alignment is determined from live Git evidence rather than a
  self-referential commit hash stored in this document.
- Cloud, Desktop, and Codex Companion implementation sources remain unconfirmed
- No shared contract is canonical yet
- Pixiu full-repository import remains forbidden

See [`docs/PRODUCT_BOUNDARY.md`](docs/PRODUCT_BOUNDARY.md),
[`docs/COMPONENT_OWNERSHIP.md`](docs/COMPONENT_OWNERSHIP.md), and
[`docs/MONOREPO_MIGRATION.md`](docs/MONOREPO_MIGRATION.md).
