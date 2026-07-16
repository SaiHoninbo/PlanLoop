# PLANLOOP_EXTENSION_LOCAL_ONLY_FAST_LANE_CLEAN_WORKTREE_PREPARATION_GATE

## Gate state

```yaml
gate: PLANLOOP_EXTENSION_LOCAL_ONLY_FAST_LANE_CLEAN_WORKTREE_PREPARATION_GATE
mode: GOVERNANCE_DOCUMENT_DEFINITION_ONLY
formal_state: >
  PLANLOOP_EXTENSION_LOCAL_ONLY_FAST_LANE_CLEAN_WORKTREE_PREPARATION_GATE
  _CREATION_ELIGIBLE_EXECUTION_NOT_AUTHORIZED

gate_document_creation:
  scope: THIS_DOCUMENT_ONLY
  target_repository: PlanLoopMCP
  authorized: true

worktree_add_execution:
  authorized: false
branch_creation:
  authorized: false
extension_implementation:
  authorized: false
dependency_mutation:
  authorized: false
runtime_execution:
  authorized: false
PlanLoopMCP_mutation_beyond_this_document:
  authorized: false
```

This document defines the preparation gate for one isolated, detached,
clean implementation worktree for PlanLoopExtension. Creating this document
does not authorize `git worktree add`, branch creation, checkout, dependency
installation, build/test execution, or Extension implementation.

The original dirty worktree is an existing baseline. It must not be cleaned,
reclassified, staged, committed, pushed, rebased, restored, or otherwise
mutated by this gate.

## Scope and non-goals

```yaml
allowed_by_this_gate_definition:
- define exact source-repository identity requirements
- define fresh execution-time binding requirements
- define original dirty worktree preservation checks
- define exact detached-worktree identity and verification
- define checkout side-effect preflight
- define fail-closed success and blocked states

not_authorized:
- git_worktree_add
- git_worktree_remove
- branch_creation
- file_write_in_PlanLoopExtension
- file_write_in_original_dirty_worktree
- stage
- commit
- push
- fetch
- dependency_install_or_update
- package_script_execution
- build_or_test_execution
- runtime_execution
- Codex_invocation
- Local_Adapter_implementation
- Execution_Companion_implementation
- PlanLoopMCP_mutation
- roadmap_or_binding_package_mutation
- public_mcp_contract_change
```

The only implementation lanes that may later receive separate authorization are:

```yaml
candidate_slices:
  context_capture:
    transport: NONE
    localhost_connection: NONE
    execution_trigger: NONE
    raw_content_persistence: NONE
    lifecycle:
    - select
    - preview
    - redact
    - confirm_or_cancel
    - clear

  readonly_fixture_status_evidence_ui:
    data_source: STATIC_FIXTURE_ONLY
    live_status_connection: NONE
    execution_trigger: NONE
    backend_dependency: NONE
```

Neither slice is authorized by this preparation gate.

## Source repository identity

The execution capsule must re-observe and bind all values below immediately
before any worktree mutation. These values are not allowed to be inferred
from an earlier chat message or a stale preflight.

```yaml
source_repository:
  path: /Users/md/Antigravity MD/PlanLoopExtension
  expected_branch: main
  expected_head: 2545bc2f16dd3f55a54f012c0ade1c00632b193e
  expected_origin_main: 2545bc2f16dd3f55a54f012c0ade1c00632b193e
  expected_ahead_behind: 0/0

source_identity_validation:
  branch_exact_match: required
  head_exact_match: required
  local_origin_main_ref_required: true
  origin_main_exact_match: required
  ahead_behind_exact_match: required
  network_fetch: forbidden
  automatic_commit_substitution: forbidden

source_identity_failure:
  result: BLOCKED
  reasons:
  - source_repository_path_missing
  - source_branch_mismatch
  - source_head_drifted
  - origin_main_ref_missing
  - origin_main_drifted
  - local_ahead_behind_not_zero
```

Only locally available refs may be inspected. No fetch, pull, remote
resolution, or network operation is part of this gate.

## Original dirty worktree preservation

The execution capsule must capture the original worktree state before any
worktree mutation. The pre-state must be captured from the exact source path
with the canonical environment below.

```yaml
canonical_git_environment:
  LC_ALL: C
  LANG: C
  GIT_CONFIG_NOSYSTEM: "1"
  GIT_CONFIG_GLOBAL: /dev/null
  GIT_PAGER: cat

original_worktree_pre_state:
  branch: exact
  head: exact
  index_sha256: exact
  staged_diff_sha256: exact
  unstaged_diff_sha256: exact
  status_porcelain_v1_z:
    argv:
    - git
    - status
    - --porcelain=v1
    - -z
    - --untracked-files=all
    sha256: exact
    byte_length: exact
  tracked_dirty_paths:
    count: 9
    ordering: raw_relative_path_bytes_ascending
    ordered_manifest_sha256: exact
  untracked_count: 0
  canonical_pre_state_sha256: exact
```

The exact observation commands are:

```yaml
original_observation_commands:
  branch:
  - git
  - branch
  - --show-current

  head:
  - git
  - rev-parse
  - HEAD

  index:
  - git
  - ls-files
  - --stage
  - -z

  staged_diff:
  - git
  - diff
  - --cached
  - --no-color
  - --no-ext-diff
  - --no-textconv
  - --no-renames
  - --full-index
  - --binary

  unstaged_diff:
  - git
  - diff
  - --no-color
  - --no-ext-diff
  - --no-textconv
  - --no-renames
  - --full-index
  - --binary

  porcelain_status:
  - git
  - status
  - --porcelain=v1
  - -z
  - --untracked-files=all
```

The tracked dirty manifest is a canonical sorted list of tracked paths reported
by the source worktree diff. Its raw path bytes, count, and SHA-256 must be
bound; file names alone in prose are insufficient.

After worktree preparation, the original source repository must be observed
again:

```yaml
original_worktree_post_state:
  branch_unchanged: true
  head_unchanged: true
  index_unchanged: true
  staged_diff_unchanged: true
  unstaged_diff_unchanged: true
  porcelain_status_unchanged: true
  tracked_dirty_manifest_unchanged: true
  untracked_count_unchanged: true
  new_untracked_paths: 0
  canonical_post_state_sha256: exact
```

Any mismatch blocks closeout. The original dirty files are not an allowed
mutation surface.

## New worktree identity

The exact destination is a required authorization-bound value and is not
selected by the executor.

```yaml
new_worktree:
  exact_path: UNRESOLVED_UNTIL_EXPLICIT_SELECTION
  required_pre_state: ABSENT
  source_commit: 2545bc2f16dd3f55a54f012c0ade1c00632b193e
  checkout_mode: DETACHED
  branch_creation: FORBIDDEN
  path_wildcards: forbidden
  fallback_path_selection: forbidden
  path_must_not_equal_source_repository: true
  path_must_be_bound_before_execution_authorization: true
```

The selected path must be explicitly recorded before execution authorization.
The executor may not choose a temporary path, derive a path from the current
time, or silently substitute another path.

Required preconditions:

```yaml
new_worktree_preflight:
  exact_path_lstat: ABSENT_REQUIRED
  parent_path_lstat: REQUIRED
  path_not_symlink: REQUIRED
  existing_git_worktree_registration: ABSENT_REQUIRED
  existing_worktree_metadata_collision: BLOCK
```

## Canonical worktree evidence

The capability and exact output shape of the NUL-delimited worktree listing
must be checked before execution authorization. Unsupported command forms
block the gate; no human-readable fallback is authoritative.

```yaml
worktree_list:
  argv:
  - git
  - worktree
  - list
  - --porcelain
  - -z
  raw_bytes: required
  pre:
    sha256: exact
    byte_length: exact
  post:
    sha256: exact
    byte_length: exact
  capability_preflight:
    command_supported: required
    git_version: exact
    unsupported_command: BLOCK
  allowed_delta:
    exactly_one_new_worktree: true
    new_path: exact
    head: 2545bc2f16dd3f55a54f012c0ade1c00632b193e
    detached: true
    preexisting_worktrees_unchanged: true
    unrelated_worktree_delta: false
```

The execution capsule must retain the raw pre/post bytes or an independently
verifiable digest record. A human-readable rendering alone does not close the
evidence requirement.

## Checkout side-effect preflight

Worktree creation checks out repository files and may activate Git-managed
behavior. The following must be resolved before execution authorization:

```yaml
checkout_side_effect_preflight:
  post_checkout_hook:
    state: ABSENT_OR_DISABLED
    execution: forbidden
  core_hooks_path:
    exact_value: /dev/null
    binding_required: true
  gitattributes:
    source_hash: exact
    relevant_filter_rules: exact
    external_filter: NONE_OR_EXPLICITLY_BLOCKED
  effective_git_config:
    system_config: disabled
    global_config: /dev/null
    local_config: exact_observed
    smudge_filter: NONE_OR_EXPLICITLY_BLOCKED
    clean_filter: NONE_OR_EXPLICITLY_BLOCKED
    process_filter: NONE_OR_EXPLICITLY_BLOCKED
    fsmonitor_hook: NONE_OR_EXPLICITLY_BLOCKED
  submodule_checkout:
    requested: false
    recursion: forbidden
  dependency_installation: forbidden
  package_scripts: forbidden
  build_commands: forbidden
  test_commands: forbidden
  runtime_commands: forbidden
  network_operations: forbidden
```

If any checkout hook, filter, submodule, or external process behavior cannot be
resolved to an exact allowed state, the gate blocks before `git worktree add`.

## Execution authorization boundary

Only after all pre-state and path values are bound and separately authorized
may the executor issue the following single mutation shape:

```text
git -c core.hooksPath=/dev/null worktree add --detach <EXACT_NEW_WORKTREE_PATH> 2545bc2f16dd3f55a54f012c0ade1c00632b193e
```

This command shape is a contract, not current authorization. The actual
execution capsule must bind:

```yaml
execution_binding:
  gate_document_sha256: exact
  source_repository_path: exact
  source_branch: exact
  source_head: exact
  source_origin_main: exact
  original_worktree_pre_state_sha256: exact
  original_status_porcelain_sha256: exact
  original_index_sha256: exact
  original_staged_diff_sha256: exact
  original_unstaged_diff_sha256: exact
  tracked_dirty_manifest_sha256: exact
  selected_new_worktree_path: exact
  worktree_list_pre_sha256: exact
  git_executable_realpath: exact
  git_executable_sha256: exact
  git_version: exact
  exact_argv: exact
  exact_environment: exact
  checkout_side_effect_preflight_hash: exact
```

No adaptive command, shell expansion, pipe, redirection, substitution,
fallback checkout, branch creation, or second worktree is permitted.

## Required post-creation verification

Post-creation verification is read-only and must cover both repositories.

```yaml
new_worktree_verification:
  path_exists: true
  git_worktree_registered: true
  head: 2545bc2f16dd3f55a54f012c0ade1c00632b193e
  detached_head: true
  branch: NONE
  staged_files: 0
  tracked_dirty_files: 0
  untracked_files: 0
  clean: true
  dependency_commands_run: false
  runtime_commands_run: false
  unrelated_processes_observed: false
  post_status_sha256: exact
  post_worktree_list_sha256: exact
```

The new worktree must not contain generated dependency state or untracked
runtime output. Verification must not run package scripts.

```yaml
original_worktree_verification:
  pre_state_reloaded: true
  post_state_matches_pre_state: true
  new_untracked_paths: 0
  source_head_unchanged: true
  source_origin_main_unchanged: true
```

## Closeout

Successful preparation is the only successful state:

```yaml
formal_state: >
  PLANLOOP_EXTENSION_LOCAL_ONLY_FAST_LANE_CLEAN_WORKTREE
  _PREPARED_DETACHED_CLEAN_IMPLEMENTATION_NOT_AUTHORIZED

new_worktree:
  state: PREPARED_DETACHED_CLEAN
  branch: NONE
  implementation_authorized: false

follow_up_authorization:
- separate branch_creation_authorization_if_needed
- separate context_capture_bounded_implementation_gate
- separate readonly_fixture_status_evidence_ui_bounded_implementation_gate
```

Fail closed on any unresolved or changed value:

```yaml
blocked_state:
  formal_state: BLOCKED_EXTENSION_CLEAN_WORKTREE_PREPARATION_BASELINE_UNRESOLVED
  reasons:
  - source_head_drifted
  - origin_main_drifted_or_missing
  - original_worktree_pre_state_changed
  - original_worktree_post_state_mismatch
  - original_dirty_manifest_changed
  - exact_new_worktree_path_unresolved
  - target_worktree_path_exists
  - target_worktree_registration_collision
  - worktree_list_command_unsupported
  - worktree_list_pre_hash_unresolved
  - checkout_hook_unresolved
  - smudge_or_process_filter_unresolved
  - submodule_checkout_requested
  - git_executable_binding_unresolved
  - unexpected_worktree_delta
  - new_worktree_not_clean
  - dependency_or_package_command_run
  - runtime_or_network_activity_detected
  - unrelated_file_or_worktree_delta_detected
```

A blocked result must not retry with a different path, commit, branch, command
shape, or configuration. It requires a new binding and a new explicit
execution authorization.

## Ownership and repository boundaries

```yaml
PlanLoopMCP:
  may_own:
  - this_governance_gate_document
  - future_gate_evidence_contracts
  does_not_authorize:
  - PlanLoopExtension_file_write
  - Extension_runtime
  - Local_Adapter_transport
  - Codex_execution
  - Execution_Companion_lifecycle
  - public_mcp_contract_change

PlanLoopExtension:
  current_scope:
  - existing_Gate_2_safe_collapse
  future_slices:
  - local_only_context_capture
  - fixture_based_readonly_status_evidence_ui
  inherited_authority: NONE
```

This document intentionally leaves the exact worktree path unresolved and does
not authorize worktree metadata mutation. The next legal action is a separate,
explicit execution authorization whose scope is limited to one exact detached
worktree at one exact path.
