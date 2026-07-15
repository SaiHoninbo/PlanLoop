# PLANLOOP_CODEBASE_MEMORY_PROVIDER_OWNED_CANONICAL_REINDEX_EXECUTION_GATE

## Design outcome

```text
result: PASS_PROVIDER_OWNED_CANONICAL_REINDEX_EXECUTION_GATE_DESIGN_LOCKED
formal_state: PROVIDER_OWNED_CANONICAL_REINDEX_EXECUTION_GATE_DESIGN_LOCKED_EXECUTION_NOT_AUTHORIZED
```

This document locks the execution contract for
`PLANLOOP_CODEBASE_MEMORY_PROVIDER_OWNED_CANONICAL_REINDEX_EXECUTION_GATE`.

It does not authorise runtime execution. In particular, it does not authorise
`index_repository`, provider registry mutation, repository artifact mutation,
graph queries, source changes, Git actions, rollback, repair, or cleanup.

## Current state

```yaml
direct_dual_mcp_contract: LOCKED

recovery_gate:
  design_state: LOCKED
  review_execution: COMPLETED
  result: PASS
  selected_route: PROVIDER_OWNED_CANONICAL_REINDEX

existing_artifact_registration:
  status: REJECTED_NOT_SAFE

canonical_reindex:
  gate_design: LOCKED
  execution_authorized: false
  execution_completed: false

provider_metadata_v1:
  status: BLOCKED
```

The existing recovery evidence must not be reclassified as
`PROVIDER_SUPPORTED_EXISTING_ARTIFACT_REGISTRATION`.

## Non-authorization boundary

This design does not authorise:

- `index_repository`;
- provider registry mutation;
- repository artifact overwrite;
- graph query;
- provider metadata discovery;
- PlanLoop source changes;
- Git stage, commit, push, restore, branch, merge, or cleanup;
- provider storage cleanup;
- evidence-root cleanup.

The only allowed change made by this design lane is this documentation file.

## Exact repository binding

Future execution may bind only this repository:

```yaml
repository:
  exact_root: /Users/md/Antigravity MD/PlanLoopMCP
  exact_git_top_level_match: required
  symlink_resolved_root_match: required
  alternate_root: forbidden
  parent_or_child_root_substitution: forbidden
```

Before execution, `git rev-parse --show-toplevel` must exactly match the bound
root above.

The executor must not use a repo slug, basename-only match, relative path,
artifact project name, approximate project selection, or provider fallback in
place of the canonical root.

## Provider identity

Future execution must lock provider identity before mutation:

```yaml
provider_identity:
  executable: /Users/md/.local/bin/codebase-memory-mcp
  executable_realpath: required
  executable_hash: required
  launcher_version: required
  mcp_server_info_version: required
  active_storage_root: /Users/md/.cache/codebase-memory-mcp
  HOME: /Users/md
  XDG_overrides: recorded
```

The known version discrepancy is:

```yaml
launcher_version: 0.8.1
mcp_server_info_version: 0.10.0
```

This discrepancy must be recorded. It must not be treated as proof of a
different binary or failure cause without matching process and binary evidence.

If provider executable identity changes during the execution window, stop with a
precondition failure.

## Precheck evidence

Future execution must record repository precheck evidence:

```yaml
repo_precheck:
  branch: required
  head: required
  git_top_level: required
  status_short: required
  unstaged_diff_names: required
  staged_diff_names: required
  accepted_dirty_baseline_hash: required
```

The existing dirty baseline may be observed and preserved only. It must not be
modified, cleaned, staged, restored, or normalised by this gate.

Future execution must also record provider precheck evidence:

```yaml
provider_precheck:
  initialize: required
  tools_list: required
  index_repository_schema: required
  list_projects_snapshot: required
  exact_planloop_project_present: false_required
  provider_storage_snapshot: required
```

If precheck shows that the exact PlanLoop project is already present, stop with:

```text
BLOCKED_CANONICAL_REINDEX_PRECONDITION_CHANGED
reason: exact_project_already_present
```

Do not overwrite or rebuild an unknown existing provider entry.

## Pre-provider storage snapshot

The pre-execution active provider storage snapshot must include at least:

```yaml
provider_storage_snapshot:
  root: /Users/md/.cache/codebase-memory-mcp
  observed_at: required
  relative_paths: required
  entry_types: required
  sizes: required
  modification_times: required
  hashes_for_regular_files: required
  project_identity_mapping: required
  lock_files: required
  temporary_files: required
```

Unrelated projects are protected:

```yaml
unrelated_projects:
  identities: required
  pre_hashes: required
  mutation_allowed: false
```

Entry count alone is insufficient. The evidence must be able to prove that
unrelated projects were not modified by the reindex.

## Repository artifact policy

The repository-local Codebase Memory artifact is preserved:

```yaml
repo_artifact_policy:
  policy: PRESERVE_EXISTING_REPO_LOCAL_ARTIFACT
  paths:
    - .codebase-memory/artifact.json
    - .codebase-memory/graph.db.zst
    - .codebase-memory/.gitattributes
  writes_allowed: false
  pre_hashes: required
  post_hashes: exact_match_required
```

Before running `index_repository`, the executor must prove from provider schema,
documentation, or a trusted runtime contract that the selected request writes
only to active provider storage, not to repository-local `.codebase-memory/**`.

If repository artifact write semantics cannot be proven before execution, stop
with:

```text
BLOCKED_CANONICAL_REINDEX_PRECONDITION_UNPROVEN
reason: repo_artifact_write_semantics_unresolved
```

If repository artifact mutation still occurs during execution, stop with:

```text
BLOCKED_UNAUTHORIZED_REPO_ARTIFACT_MUTATION
```

Do not auto-restore or clean the mutated artifact. A bounded repair
authorisation is required.

## Source stability window

Canonical reindex must run against a stable repository observation window:

```yaml
source_stability:
  head_before: required
  head_after: required
  status_hash_before: required
  status_hash_after: required
  tracked_file_set_hash_before: required
  tracked_file_set_hash_after: required
  accepted_dirty_baseline_unchanged: required
```

The gate does not require a clean worktree. It requires the accepted pre/post
source observation to match exactly.

If HEAD, tracked file set, or accepted dirty baseline changes during indexing,
stop with:

```text
BLOCKED_CANONICAL_REINDEX_SOURCE_DRIFT
```

The resulting provider generation must not be treated as canonical success.

## Exact execution request

The only future provider mutation is:

```text
index_repository
```

The request must be built from the live `tools/list` schema observed immediately
before execution and must be recorded as a canonical payload:

```yaml
execution_request:
  tool: index_repository
  repo_path: /Users/md/Antigravity MD/PlanLoopMCP
  mode: explicitly_selected_from_live_schema
  persistence: ACTIVE_PROVIDER_STORAGE_ONLY
  exact_request_payload_hash: required
  implicit_defaults: forbidden_unless_recorded
  graph_query: forbidden
```

The executor must not assume the mode parameter name or allowed values.

If the live provider schema has no mode field, record:

```yaml
mode:
  value: PROVIDER_SCHEMA_HAS_NO_EXPLICIT_MODE
  provider_default_semantics: documented_and_recorded
```

If provider default semantics cannot be resolved, do not execute.

## Mutation boundary

```yaml
mutation_boundary:
  active_provider_registry:
    allowed: true
    scope: exact_planloop_project_only

  exact_planloop_provider_files:
    allowed: true
    provider_attribution_required: true

  unrelated_provider_projects:
    allowed: false

  provider_global_config:
    allowed: false

  repo_source:
    allowed: false

  repo_artifact:
    allowed: false

  git_index_or_history:
    allowed: false

  user_home_outside_provider_storage:
    allowed: false
```

Every new or modified provider file must be attributable to the exact PlanLoop
project. If PlanLoop mutation cannot be distinguished from global provider
mutation, stop with:

```text
BLOCKED_CANONICAL_REINDEX_MUTATION_SCOPE_UNPROVEN
```

## Timeout and lifecycle

```yaml
lifecycle:
  execution_timeout: bounded_and_recorded
  mcp_request_id: required
  start_time: required
  completion_time: required
  provider_process_identity: required
  timeout_response_capture: required
  late_response_window: fixed
  duplicate_retry: forbidden
```

On timeout, do not immediately resend `index_repository`. Enter partial-state
inspection first.

## Partial-index detection

After success, failure, or timeout, only confirmed non-mutating observations are
allowed:

```text
list_projects
project status metadata
provider storage filesystem observation
```

Graph queries remain forbidden.

The closeout must determine:

```yaml
partial_index_detection:
  exact_project_entry_created: required
  status: ready | indexing | failed | absent | unknown
  project_root_binding: required
  provider_files_complete: required
  temporary_or_lock_files_remaining: required
  generation_record_present: required
  request_completion_correlated: required
```

Any of these is a partial or ambiguous state:

- project entry exists but status is not ready;
- provider response timed out but files appeared;
- temporary or lock files remain;
- exact root binding is missing;
- multiple PlanLoop identities appear;
- generation identity is absent;
- provider response and storage state disagree.

Formal result:

```text
BLOCKED_PARTIAL_REINDEX_STATE
```

## Rollback and cleanup policy

```yaml
rollback_policy:
  automatic_mutating_rollback: forbidden
  automatic_project_delete: forbidden
  automatic_registry_repair: forbidden
  automatic_second_reindex: forbidden

cleanup_policy:
  provider_partial_files_cleanup: not_authorized
  provider_lock_cleanup: not_authorized
  repo_artifact_cleanup: forbidden
  unrelated_project_cleanup: forbidden
```

If a partial state remains:

1. Preserve complete pre/post evidence.
2. Stop all provider mutation.
3. Do not retry.
4. Do not delete provider entries.
5. Open an exact-project partial-state recovery gate.

Deleting the project and retrying is not an implicit rollback for this gate.

## No graph query before ready

Graph query is forbidden for the whole gate:

```yaml
graph_query:
  before_ready: forbidden
  after_ready_within_this_gate: forbidden
```

Even if provider status is `ready`, this gate may only close out canonical
reindex. Graph response and generation binding belong to:

```text
PLANLOOP_CODEBASE_MEMORY_PROVIDER_READONLY_CAPABILITY_DISCOVERY
```

## Success criteria

Canonical reindex may pass only when all conditions hold:

```yaml
success:
  index_repository_completed: true
  exact_project_binding: true
  exact_repo_root_match: true
  provider_status_ready: true
  provider_generation_record_present: true
  indexed_commit_recorded: true

  source_stability_window_passed: true
  repo_source_unchanged: true
  repo_artifact_hashes_unchanged: true
  unrelated_provider_projects_unchanged: true
  no_partial_or_lock_state: true

  graph_query_performed: false
  provider_metadata_v1: NOT_YET_VERIFIED
```

`indexed_commit_recorded` only means the provider supplied that field. It does
not prove V1 fingerprint freshness or graph response generation binding.

## Future runtime outcomes

### Successful canonical reindex

```text
result: PASS
formal_state: PASS_PROVIDER_OWNED_CANONICAL_REINDEX_COMPLETED_METADATA_DISCOVERY_REQUIRED
```

The only state update is:

```yaml
canonical_reindex: COMPLETED
provider_metadata_v1: NOT_YET_VERIFIED
```

### Precondition failure

```text
result: BLOCKED
formal_state: BLOCKED_CANONICAL_REINDEX_PRECONDITION_UNPROVEN
```

### Source drift

```text
result: BLOCKED
formal_state: BLOCKED_CANONICAL_REINDEX_SOURCE_DRIFT
```

### Mutation boundary violation

```text
result: BLOCKED
formal_state: BLOCKED_CANONICAL_REINDEX_MUTATION_SCOPE_UNPROVEN
```

### Partial or ambiguous provider state

```text
result: BLOCKED
formal_state: BLOCKED_PARTIAL_REINDEX_STATE
```

### Provider execution failure without mutation

```text
result: FAIL
formal_state: FAILED_PROVIDER_OWNED_CANONICAL_REINDEX_NO_PROVIDER_STATE_CREATED
```

Every non-PASS result must include a specific reason and pre/post provider
evidence.

## Post-reindex handoff

Runtime PASS does not imply:

```text
PASS_PROVIDER_METADATA_SUFFICIENT_FOR_V1_CLIENT_FRESHNESS
```

The only legal handoff is:

```text
PLANLOOP_CODEBASE_MEMORY_PROVIDER_READONLY_CAPABILITY_DISCOVERY
```

That later gate must verify:

```yaml
provider_metadata_v1:
  exact_project_binding: required
  provider_status_ready: required
  indexed_commit_matches_live_head: required
  indexed_source_fingerprint: required
  live_source_fingerprint: required
  fingerprint_scope_exact_match: required
  fingerprint_algorithm_exact_match: required
  stable_generation_identity: required
  graph_response_generation_binding: required
  no_implicit_reindex: required
```

## Closeout for this design lane

This document locks the design only:

```yaml
canonical_reindex_gate:
  design: LOCKED
  execution_authorized: false
  execution_completed: false

provider_metadata_v1:
  status: BLOCKED
```

No runtime provider operation has been authorised by this file.
