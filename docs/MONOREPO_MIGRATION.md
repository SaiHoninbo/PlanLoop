# Monorepo Migration

## Current phase

```yaml
phase: PARTIAL_COMPONENT_IMPORT
source_imported: true
imported_components:
  - BROWSER_EXTENSION
  - PLANLOOP_MCP
source_repositories_modified: false
shared_contracts_extracted: false
pixiu_imported: false
```

The new root is a controlled migration surface. Repositories for components
not yet imported remain the source of truth until each import is separately
reviewed and authorized.

## Import rules

- Do not copy or move dirty working trees into the monorepo.
- Do not import generated outputs, local runtime state, tunnel tokens,
  credentials, logs, or dependency directories.
- Preserve source Git history for each approved import.
- PlanLoopMCP's first whole-history import is complete; post-import internal
  boundary classification remains a separate review.
- Do not split or refactor PlanLoopMCP during its first history-preserving
  import.
- Do not create shared contracts before duplicate-contract ownership is agreed.
- Pixiu is inventory-only for this migration and is not a source import.

## PlanLoopMCP boundary and first-import policy

```yaml
current_shape: MIXED_RUNTIME_ORCHESTRATOR_EVIDENCE_DOCS
destination: components/planloop-mcp
destination_state: IMPORTED_COMMITTED_SNAPSHOT
source_head: 6f2607eb49b20234d531186d804a99f1806d05bd
source_tree: 5c9bcdf008cc51b02cb71d3859329183bf30fb9f
history_preserved: true
history_count: 82
working_tree_included: false
local_import: CLOSED
remote_binding: VERIFIED
target_remote: https://github.com/SaiHoninbo/PlanLoop.git
# 歷史 checkpoint：當時 local 與 remote 的 main 已確認一致。
remote_alignment_checkpoint:
  local_head: e44e468141a6372aa501d5cf88ad3ff92ffdc79a
  remote_head: e44e468141a6372aa501d5cf88ad3ff92ffdc79a
  result: MATCH
# 目前是否對齊，必須以即時 Git evidence 判定。
current_remote_alignment:
  authority: LIVE_GIT_EVIDENCE
  static_document_binding: NOT_APPLICABLE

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
| PlanLoopMCP | `components/planloop-mcp` | `IMPORTED_COMMITTED_SNAPSHOT`; post-import boundary classification pending |
| PlanLoopExtension | `apps/browser-extension` | `IMPORTED_COMMITTED_SNAPSHOT` |
| Codex Companion | `runtimes/codex-companion` | `DEFER_SOURCE_REPOSITORY_NOT_CONFIRMED` |
| macOS Desktop | `apps/desktop-macos` | `DEFER_SOURCE_REPOSITORY_NOT_CONFIRMED` |
| PlanLoop Cloud | `apps/cloud` | `DEFER_SOURCE_REPOSITORY_NOT_CONFIRMED` |
| Pixiu | none | `DO_NOT_IMPORT_FULL_REPOSITORY` |

```yaml
browser_extension_import:
  source_head: 5411b85f7f63dad4f4e39a3e0c0fe548f81cff8b
  source_tree_sha: b40d0254cb6ba8dfc026ac2feb3c14f0da4a676d
  history_preserved: true
  working_tree_included: false
```

```yaml
planloop_mcp_import:
  state: IMPORTED_COMMITTED_SNAPSHOT
  destination: components/planloop-mcp
  source_head: 6f2607eb49b20234d531186d804a99f1806d05bd
  source_tree: 5c9bcdf008cc51b02cb71d3859329183bf30fb9f
  history_preserved: true
  history_count: 82
  working_tree_included: false
  local_import: CLOSED
  remote_binding: VERIFIED
  target_remote: https://github.com/SaiHoninbo/PlanLoop.git
  # 歷史 checkpoint：當時 local 與 remote 的 main 已確認一致。
  remote_alignment_checkpoint:
    local_head: e44e468141a6372aa501d5cf88ad3ff92ffdc79a
    remote_head: e44e468141a6372aa501d5cf88ad3ff92ffdc79a
    result: MATCH
  # 目前是否對齊，必須以即時 Git evidence 判定。
  current_remote_alignment:
    authority: LIVE_GIT_EVIDENCE
    static_document_binding: NOT_APPLICABLE
```

## Required import gate evidence

Each future import must record the exact source path, remote, branch, full
source HEAD, local `origin/main` tracking HEAD, ahead/behind state, canonical
status hash and counts, exact dirty and untracked paths, active worktrees and
their status hashes, local-only exclusions, history strategy, regression
commands, rollback, and stop conditions.
