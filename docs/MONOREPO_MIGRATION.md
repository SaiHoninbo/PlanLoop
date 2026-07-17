# Monorepo Migration

## Current phase

```yaml
phase: PARTIAL_COMPONENT_IMPORT
source_imported: true
imported_components:
  - BROWSER_EXTENSION
  - PLANLOOP_MCP
source_repositories_modified: false
shared_contracts_extracted: true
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
- Shared Contracts V1.1 is now canonical at `packages/shared-contracts`; Cloud
  and Desktop consume its provider, device-proof, heartbeat, and golden-vector
  definitions.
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

PlanLoopMCP working-tree document reconciliation is now closed as a
docs-only migration lane. Runtime source remains the imported committed
snapshot; the two canonical documents were updated exactly, while the 36
working-tree documents were preserved under the non-canonical archive boundary
described below. The complete per-file inventory is authoritative in
`migration/SOURCE_IMPORT_REGISTRY.yaml`.

Archive boundary:

- `components/planloop-mcp/docs/superpowers/archive/README.md`
- `components/planloop-mcp/docs/superpowers/archive/review-gates/`
- `components/planloop-mcp/docs/superpowers/archive/execution-handoffs/`
- `components/planloop-mcp/docs/superpowers/archive/historical-artifacts/`

Archive files preserve provenance and handoff traceability only. They are not
runtime inputs, current product specifications, or execution authorization.

## Planned destinations

| Source | Destination candidate | Current state |
| --- | --- | --- |
| PlanLoopMCP | `components/planloop-mcp` | runtime `IMPORTED_COMMITTED_SNAPSHOT`; documents reconciled and committed; archive non-canonical |
| PlanLoopExtension | `apps/browser-extension` | `RECONCILED_AND_COMMITTED` (1.0; temporal sync boundary recorded as unproven) |
| Codex Companion | `runtimes/codex-companion` | `DEFER_SOURCE_REPOSITORY_NOT_CONFIRMED` |
| macOS Desktop | `apps/desktop-macos` | `BASELINE_AND_IDENTITY_CLIENT_IMPLEMENTED_LOCAL_ONLY` |
| PlanLoop Cloud | `apps/cloud` | `FOUNDATION_IMPLEMENTED_LOCAL_ONLY` |
| Shared Contracts | `packages/shared-contracts` | `CONTRACT_V1_1_CANONICAL` |
| Pixiu | none | `DO_NOT_IMPORT_FULL_REPOSITORY` |

```yaml
browser_extension_import:
  source_head: 5411b85f7f63dad4f4e39a3e0c0fe548f81cff8b
  source_tree_sha: b40d0254cb6ba8dfc026ac2feb3c14f0da4a676d
  history_preserved: true
  working_tree_included: false
  followup_working_tree_sync:
    date: 2026-07-16
    source_release: 1.0
    recorded_destination_state: WORKING_TREE_SYNCED_UNCOMMITTED
    normalized_destination_state: WORKING_TREE_SYNC_APPLIED_UNREVIEWED
    generated_outputs_included: false
    destination_local_changes_preserved: true
  post_sync_reconciliation:
    review_date: 2026-07-17
    result: PASS_CURRENT_CONTENT_RECONCILIATION_PROVEN
    temporal_boundary: UNPROVEN_RECORDED_PROVENANCE_LIMITATION
    source_missing_in_destination: 0
    divergent_files_reviewed: 3
    destination_only_items_reviewed: 10
    both_deleted_paths_reviewed: 9
    true_conflicts: 0
    exact_hunk_repair: NOT_REQUIRED
  verification:
    npm_run_check: PASS
    npm_test: PASS (29 files / 128 tests)
    npm_run_build: PASS
    npm_run_test_e2e: PASS (31 passed / 1 skipped)
    git_diff_check: PASS_WITH_SOURCE_PRESERVED_EOF_BLANK_LINE
    git_diff_check_mode: core.whitespace=blank-at-eol,-blank-at-eof
    preserved_source_whitespace_warning:
      count: 1
      source_and_destination_equal: true
  closeout:
    result: RECONCILED_AND_COMMITTED
    push: NOT_PERFORMED
  asset_scope:
    referenced_assets_included: 3
    unreferenced_assets_excluded_and_preserved: 5
    declarations_included: true
```

```yaml
planloop_mcp_import:
  state: DOCUMENTS_RECONCILED_AND_COMMITTED
  runtime_state: IMPORTED_COMMITTED_SNAPSHOT
  runtime_changed: false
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
  document_reconciliation:
    result: DOCUMENTS_RECONCILED_AND_COMMITTED
    source_status_sha256: 9e3c6d1c6df10e0b91c9fa6ca5cc44f51a0f8164a00ceb27139cd27717c4c20d
    source_tracked_modified: 2
    source_untracked_docs: 36
    canonical_documents_updated: 2
    archived_review_gates: 8
    archived_execution_handoffs: 17
    archived_historical_artifacts: 11
    archive_canonical: false
    inventory_authority: migration/SOURCE_IMPORT_REGISTRY.yaml
    npm_run_check: PASS
    npm_test: PASS (228 tests)
    npm_run_build: PASS
    git_diff_check: PASS
    runtime_diff: NONE
    verification_dist:
      before_state: PRESENT_51_FILES
      after_state: PRESENT_51_FILES
      after_manifest_sha256: 97a6ce2d9651c200a709d08a9de3302c5167722cd1477fb912f9bacd144b4912
      cleanup: NOT_PERFORMED
      staged: false
      committed: false
    push: NOT_PERFORMED
```

## Progressive implementation closeout

The following bounded local implementation lanes are closed for this run:

```yaml
shared_contracts:
  destination: packages/shared-contracts
  commit: 612a5e9
  state: CONTRACT_V1_1_IMPLEMENTED_AND_COMMITTED
  current_push_state: PUSHED_TO_ORIGIN_MAIN

desktop_macos:
  destination: apps/desktop-macos
  commits:
    baseline: bf0b0c2
    identity_client: adf78be
    vector_test_fix: d09b186
  state: BASELINE_AND_IDENTITY_CLIENT_IMPLEMENTED
  distribution: NOT_CLOSED
  current_push_state: PUSHED_TO_ORIGIN_MAIN

cloud:
  destination: apps/cloud
  commit: 63f07fe
  state: FOUNDATION_IMPLEMENTED_AND_COMMITTED
  deployment: NOT_PERFORMED
  current_push_state: PUSHED_TO_ORIGIN_MAIN

push: NOT_PERFORMED
current_push_state: PUSHED_TO_ORIGIN_MAIN
master_run_remote_closeout:
  pushed_head: a4d749c
  target: origin/main
  result: PUSHED_AND_REMOTE_ALIGNED
  ahead_after_push: 0
  behind_after_push: 0
  force_push: false
  deployment_performed: false
  current_alignment_authority: LIVE_GIT_EVIDENCE
```

Cloud identity resolution is fail-closed: unverified JWT issuer and audience
claims are candidate lookup hints only, and organization authority is created
only after full token validation and exactly-one provider binding resolution.

## Required import gate evidence

Each future import must record the exact source path, remote, branch, full
source HEAD, local `origin/main` tracking HEAD, ahead/behind state, canonical
status hash and counts, exact dirty and untracked paths, active worktrees and
their status hashes, local-only exclusions, history strategy, regression
commands, rollback, and stop conditions.
