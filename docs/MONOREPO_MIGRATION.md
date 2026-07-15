# Monorepo Migration

## Current phase

```yaml
phase: SKELETON_ONLY
source_imported: false
source_repositories_modified: false
shared_contracts_extracted: false
pixiu_imported: false
```

The new root is a neutral control surface. Existing repositories remain the
source of truth until each import is separately reviewed and authorized.

## Import rules

- Do not copy or move dirty working trees into the monorepo.
- Do not import generated outputs, local runtime state, tunnel tokens,
  credentials, logs, or dependency directories.
- Preserve source Git history for each approved import.
- Do not create a PlanLoopMCP destination before internal boundary
  classification is complete.
- Do not split or refactor PlanLoopMCP during its first history-preserving
  import.
- Do not create shared contracts before duplicate-contract ownership is agreed.
- Pixiu is inventory-only for this migration and is not a source import.

## PlanLoopMCP boundary and first-import policy

```yaml
current_shape: MIXED_RUNTIME_ORCHESTRATOR_EVIDENCE_DOCS
destination_candidate: components/planloop-mcp
destination_state: PENDING_INTERNAL_BOUNDARY_CLASSIFICATION

current_source_boundary:
  preserved_as_history: true
  canonical_for_new_planloop_platform: false

first_import_policy:
  preserve_whole_history: true
  split_during_import: false
  refactor_during_import: false

classification_buckets:
  - RETAIN_RUNTIME
  - RETAIN_EVIDENCE
  - MIGRATE_TO_CLOUD_LATER
  - REWRITE
  - ARCHIVE_HISTORY
  - RETIRE
```

The classification buckets are a future review framework only. No individual
PlanLoopMCP source file is classified or disposed of by this document.

## Planned destinations

| Source | Destination candidate | Current state |
| --- | --- | --- |
| PlanLoopMCP | `components/planloop-mcp` | `PENDING_INTERNAL_BOUNDARY_CLASSIFICATION`; import blocked by dirty baseline |
| PlanLoopExtension | `apps/browser-extension` | `BLOCKED_DIRTY_BASELINE` |
| Codex Companion | `runtimes/codex-companion` | `DEFER_SOURCE_REPOSITORY_NOT_CONFIRMED` |
| macOS Desktop | `apps/desktop-macos` | `DEFER_SOURCE_REPOSITORY_NOT_CONFIRMED` |
| PlanLoop Cloud | `apps/cloud` | `DEFER_SOURCE_REPOSITORY_NOT_CONFIRMED` |
| Pixiu | none | `DO_NOT_IMPORT_FULL_REPOSITORY` |

## Required import gate evidence

Each future import must record the exact source path, remote, branch, full
source HEAD, local `origin/main` tracking HEAD, ahead/behind state, canonical
status hash and counts, exact dirty and untracked paths, active worktrees and
their status hashes, local-only exclusions, history strategy, regression
commands, rollback, and stop conditions.
