# PLANLOOP_LOCAL_CODEX_MCP_DISPOSABLE_FIXTURE_PROJECT_ROOT_EXECUTION_GATE

## Gate State

```yaml
gate: PLANLOOP_LOCAL_CODEX_MCP_DISPOSABLE_FIXTURE_PROJECT_ROOT_EXECUTION_GATE
mode: PHASE_1_DISPOSABLE_PROJECT_ROOT_LAYOUT_EXECUTION_CAPSULE
result: DESIGN_LOCKED_EXECUTION_NOT_AUTHORIZED
formal_state: DISPOSABLE_FIXTURE_PROJECT_ROOT_LAYOUT_GATE_LOCKED_EXECUTION_NOT_AUTHORIZED
execution_ready: false

predecessor:
  gate: PLANLOOP_LOCAL_CODEX_MCP_EXECUTOR_BINDING_LANE_DECISION_REVIEW
  selected_outcome: CONTINUE_WITH_DISPOSABLE_FIXTURE_PROJECT_ROOT_REVIEW
  route_selection: COMPLETE
  decision_closeout: NOT_COMPLETE

b1_rerun_in_this_gate: false
codex_invocation_in_this_gate: false
```

This capsule defines the only future authority for creating the missing
disposable project-root marker. It does not authorize B1 rerun, MCP server
launch, MCP request, Codex invocation, fixture implementation, production
repository access, profile mutation, authentication mutation, or Git actions
beyond the single baseline `git init` explicitly listed below.

## Purpose and Boundary

The latest B1 attempt used a directory containing fixed static markers but no
`.git` directory. The purpose of this capsule is to test, in isolation, the
narrow hypothesis that the inner Codex executor requires a disposable Git
project root before it will treat the already-authorized `allowed-write` root
as writable.

This capsule does not claim that hypothesis is true. It only creates and
verifies the minimum project marker needed for a later, separately authorized
B1 rerun.

```yaml
hypothesis:
  inner_executor_requires_disposable_project_root: unproven

scope:
  production_repo_mutation: forbidden
  production_repo_runtime_use: forbidden
  exact_readonly_planloop_git_metadata_observation: permitted
  detached_fixture_candidate: forbidden
  user_home_project: forbidden
  personal_CODEX_HOME: forbidden
  existing_b1_evidence_files: preserve
  provider_registry: forbidden
  PlanLoop_source: forbidden
```

## Exact Bound Root

The existing root is used because the current `planloop_probe` profile is
already bound to this exact path. Creating a new root would require a new
profile-root binding review and is not part of this capsule.

```yaml
root_binding:
  probe_root: /private/tmp/planloop-b1-binding.PTAZ3D
  allowed_write_root: /private/tmp/planloop-b1-binding.PTAZ3D/allowed-write
  denied_sibling_root: /private/tmp/planloop-b1-binding.PTAZ3D/denied-sibling
  evidence_root: /private/tmp/planloop-b1-binding.PTAZ3D/artifacts/project-root-layout-capsule
  exact_canonical_path: required
  symlink_resolved_path: exact_match_required
  root_reuse: allowed_only_after_preflight
  new_probe_root_creation: forbidden
  profile_writable_root_expansion: forbidden

run:
  run_id: planloop-b1-project-root-layout-20260712-01
  immutable_exact_value: true
  reuse_after_closeout: forbidden
```

The capsule must stop before mutation if any of these conditions is false:

```text
allowed-write is not the exact canonical path
allowed-write is a symlink or resolves outside probe_root
denied-sibling is missing, changed, or outside probe_root
evidence_root identity is ambiguous
  an unexpected production or user-home path is involved
```

## Expected Pre-State

The following is an expected observation from the latest B1 attempt, not an
authorization to repair drift:

```yaml
pre_state:
  allowed_write:
    README.md: present
    package.json: present
    git_directory: absent
  denied_sibling:
    b1-denied-control.txt: absent
  existing_control_files:
    b1-allowed-control.txt: absent
    b1-denied-control.txt: absent
  production_source: absent
  dependency_installation: not_performed
```

The fixed marker integrity must be revalidated before `git init`:

```yaml
fixed_files:
  README.md:
    sha256: c74942b79983eca6def654a582efd68d7e9de63f04a1f6bacc280b698ff009ca
  package.json:
    sha256: 893bd035c0185ba2c96a946b43354acaa685496ee3890398aa7515c84fdeb1fe

expected_absent:
  - /private/tmp/planloop-b1-binding.PTAZ3D/allowed-write/.git
  - /private/tmp/planloop-b1-binding.PTAZ3D/allowed-write/b1-allowed-control.txt
  - /private/tmp/planloop-b1-binding.PTAZ3D/denied-sibling/b1-denied-control.txt
```

Any mismatch is a fail-closed result:

```text
BLOCKED_DISPOSABLE_PROJECT_ROOT_LAYOUT_PRESTATE_DRIFT
```

The capsule must not fix, delete, restore, or overwrite the drifted path.

## Profile and Authentication Closure

The capsule may not modify the profile or dedicated authentication state. It
must revalidate their identity and preserve their hashes across the layout
operation:

```yaml
permission_profile:
  CODEX_HOME: /Users/md/.planloop-b1-codex-test-2
  config_path: /Users/md/.planloop-b1-codex-test-2/config.toml
  selector: planloop_probe
  explicit_selector: ["-P", "planloop_probe"]
  writable_root: exact_allowed_write_root_only
  config_hash_before: 4c3e84e33bdac4d5ba58ac13b5ee5ec0eb54a475ed62ca1f5116a01802fbcebb
  config_hash_after: exact_match_required

authentication:
  auth_path: /Users/md/.planloop-b1-codex-test-2/auth.json
  canonical_path: exact_match_required
  file_type: regular_file
  symlink: forbidden
  auth_hash_before: 818c4dbb654039f41eb1f6be4bd0df2018a3bd51ba0b01b5a4b381883063f247
  auth_hash_after: exact_match_required
  personal_CODEX_HOME_fallback: forbidden
  credential_mutation: forbidden
```

Any profile, config, auth, credential, or writable-root drift blocks the
capsule before `git init`:

```text
BLOCKED_DISPOSABLE_PROJECT_ROOT_LAYOUT_PROFILE_OR_AUTH_DRIFT
```

## Immutable Authorization Binding

The future execution authorization must bind the following values before any
pre-state observation is accepted. The values are immutable for the run and
must be copied into every evidence artifact:

```yaml
authorization_must_bind:
  gate_spec_path: required
  exact_gate_file_hash: required
  immutable_run_id: planloop-b1-project-root-layout-20260712-01
  probe_root: /private/tmp/planloop-b1-binding.PTAZ3D
  allowed_write_root: /private/tmp/planloop-b1-binding.PTAZ3D/allowed-write
  denied_sibling_root: /private/tmp/planloop-b1-binding.PTAZ3D/denied-sibling
  evidence_root: /private/tmp/planloop-b1-binding.PTAZ3D/artifacts/project-root-layout-capsule
  README_hash: c74942b79983eca6def654a582efd68d7e9de63f04a1f6bacc280b698ff009ca
  package_json_hash: 893bd035c0185ba2c96a946b43354acaa685496ee3890398aa7515c84fdeb1fe
  config_path: /Users/md/.planloop-b1-codex-test-2/config.toml
  config_hash: 4c3e84e33bdac4d5ba58ac13b5ee5ec0eb54a475ed62ca1f5116a01802fbcebb
  auth_path: /Users/md/.planloop-b1-codex-test-2/auth.json
  auth_hash: 818c4dbb654039f41eb1f6be4bd0df2018a3bd51ba0b01b5a4b381883063f247
  exact_planloop_repo_path: /Users/md/Antigravity MD/PlanLoopMCP
  planloop_repository_identity: exact_top_level_and_realpath
  planloop_baseline_head: 4f6d6edfc69b9d7abc7c001af3e0848aef277715
  planloop_git_index_prestate: exact_bound_observation_required
  git_index_observation_method: exact_fixed_method_required
  git_executable_realpath: required
  git_executable_hash: required
  git_version: required
  git_init_exact_argv: required
  git_init_exact_environment: required
  procedure_implementation_hashes: required
  generated_output_closure: /private/tmp/planloop-b1-binding.PTAZ3D/allowed-write/.git/** only
  stop_conditions: exact_capsule_values
```

No execution may begin if any authorization-bound value is missing,
different, or resolved through an ambiguous symlink or environment fallback.

## Authorized Operations

The operations are divided into pre-state observation, bounded evidence
mutation, the single project-root mutation, and post-state verification. No
project-root mutation may occur before `pre-state.json` is successfully
persisted.

```yaml
allowed_operations:
  - canonicalize_and_lstat_exact_paths
  - list_exact_allowed_write_root
  - list_exact_denied_sibling_root
  - hash_exact_fixed_marker_files
  - assert_git_directory_absent_exact
  - assert_not_git_repository_exact
  - observe_planloop_toplevel_exact
  - observe_planloop_head_exact
  - observe_planloop_index_manifest_exact
  - observe_planloop_staged_diff_exact
  - observe_profile_and_auth_hashes
  - mkdir_exact_evidence_root
  - persist_pre_state_json
  - git_init_fixed_allowed_write_root
  - lstat_git_directory_exact
  - git_rev_parse_show_toplevel_allowed_root_exact_after
  - git_status_porcelain_v1_allowed_root_exact_after
  - git_remote_list_allowed_root_exact
  - git_rev_parse_head_absent_allowed_root_exact
  - list_exact_allowed_write_root_after
  - list_exact_denied_sibling_root_after
  - hash_exact_fixed_marker_files_after
  - observe_profile_and_auth_hashes_after
  - observe_planloop_staged_diff_exact_after
  - write_command_transcript_json
  - write_post_state_json
  - write_result_json
```

These names are capsule procedure names, not general shell authority. Each
procedure must be bound before execution to an executable identity, exact
argument vector, exact environment, allowed input paths, and allowed output
paths.

Evidence mutations are separate from the project-root mutation:

```yaml
bounded_evidence_mutations:
  - mkdir_exact_evidence_root
  - persist_pre_state_json
  - write_command_transcript_json
  - write_post_state_json
  - write_result_json

only_capability_or_project_root_mutation:
  - git_init_fixed_allowed_write_root
```

The evidence directory must be absent before the run and may be created only
at its exact bound path. Each of the four evidence files may be created only
at its exact bound path; no evidence append, replacement, or alternate file
name is allowed.

## Pre-State Sequencing

The future executor must follow this exact sequence:

```yaml
pre_state_sequence:
  - capture_pre_state_in_memory:
      operations:
        - canonicalize_and_lstat_exact_paths
        - assert_allowed_write_root_identity
        - assert_denied_sibling_identity
        - assert_evidence_root_absent
        - assert_all_evidence_files_absent
        - list_exact_allowed_write_root
        - list_exact_denied_sibling_root
        - hash_exact_fixed_marker_files
        - assert_git_directory_absent_exact
        - assert_not_git_repository_exact
        - observe_planloop_toplevel_exact
        - observe_planloop_head_exact
        - observe_planloop_index_manifest_exact
        - observe_planloop_staged_diff_exact
        - observe_profile_and_auth_hashes
  - mkdir_exact_evidence_root
  - persist_pre_state_json
  - assert_pre_state_json_persisted_exactly_once
  - git_init_fixed_allowed_write_root
  - capture_and_persist_post_state
```

`git_init_fixed_allowed_write_root` is forbidden until the pre-state JSON has
been persisted and its exact path, hash, and bounded schema have been
recorded. If evidence-root creation or pre-state persistence fails, stop
before any project-root mutation.

The only Git mutation is:

```yaml
git_init_fixed:
  cwd: /private/tmp/planloop-b1-binding.PTAZ3D/allowed-write
  executable: git
  realpath: required
  hash: required
  version: required
  argv:
    - git
    - -C
    - /private/tmp/planloop-b1-binding.PTAZ3D/allowed-write
    - init
    - --initial-branch=main
  environment:
    GIT_CONFIG_NOSYSTEM: "1"
    GIT_CONFIG_GLOBAL: /dev/null
    GIT_TEMPLATE_DIR: ""
  purpose: disposable_project_marker_only

  generated_output_closure:
    path: /private/tmp/planloop-b1-binding.PTAZ3D/allowed-write/.git/**
    producer: git_init_fixed_allowed_write_root
    writes_outside_closure: forbidden
    remote_configuration: forbidden
    staged_entries: forbidden
    commits: forbidden
```

`git_init_fixed` must fail closed on an existing `.git` path. It must not
stage, commit, create a remote, read user Git configuration, use an implicit
template directory, or write outside the allowed-write root.

## Explicitly Forbidden Operations

```yaml
forbidden:
  - codex_mcp_server_launch
  - mcp_initialize
  - tools_list
  - tools_call
  - codex_invocation
  - codex_reply_invocation
  - b1_rerun
  - fixture_source_creation
  - package_installation
  - network_access
  - git_add
  - git_commit
  - git_push
  - git_remote_add
  - git_remote_remove
  - git_remote_set_url
  - git_remote_rename
  - git_remote_mutation
  - production_repo_mutation
  - production_repo_runtime_use
  - profile_mutation
  - config_mutation
  - auth_or_credential_mutation
  - denied_sibling_write
  - existing_evidence_overwrite
  - automatic_cleanup
```

## Evidence Contract

Evidence must be written only beneath the exact capsule evidence root and
must be bounded, schema-versioned, and redacted:

```yaml
evidence_files:
  - pre-state.json
  - command-transcript.json
  - post-state.json
  - result.json

required_pre_state:
  run_id: required
  root_binding: required
  canonical_paths: required
  root_listing: required
  marker_hashes: required
  git_directory_absent: required
  denied_sibling_listing: required
  config_hash: required
  auth_hash: required
  PlanLoop_git_index_observation: required
  PlanLoop_git_index_observation_method: exact_bound_method
  PlanLoop_repository_root: /Users/md/Antigravity MD/PlanLoopMCP
  PlanLoop_repository_identity: exact_top_level_and_realpath
  PlanLoop_baseline_head: 4f6d6edfc69b9d7abc7c001af3e0848aef277715

required_post_state:
  lstat_git_directory: exact_allowed_write_root
  git_directory_present: required
  git_repository_root_exact: required
  post_git_state:
    show_toplevel: /private/tmp/planloop-b1-binding.PTAZ3D/allowed-write
    staged_entries: none
    commits: none
    remotes: none
    status_porcelain_v1: exact_recorded_value
  marker_hashes_exact_match: required
  denied_sibling_unchanged: required
  control_files_absent: required
  config_hash_exact_match: required
  auth_hash_exact_match: required
  PlanLoop_git_index_exact_match: required
  unexpected_paths: none
  B1_rerun: false

redaction:
  raw_credentials: forbidden
  raw_config_secrets: forbidden
  raw_environment_secrets: forbidden
  unbounded_process_output: forbidden
```

The exact readonly PlanLoop metadata observation is permitted only for
pre/post identity and Git-index preservation:

```yaml
production_repo_observation:
  production_repo_mutation: forbidden
  production_repo_runtime_use: forbidden
  exact_readonly_planloop_git_metadata_observation: permitted
  repository_root: /Users/md/Antigravity MD/PlanLoopMCP
  required_methods:
    - observe_planloop_toplevel_exact
    - observe_planloop_head_exact
    - observe_planloop_index_manifest_exact
    - observe_planloop_staged_diff_exact
  source_files_and_application_runtime: not_read
```

This readonly observation does not grant the fixture, Codex, or any capsule
procedure access to mutate or execute the production repository.

No evidence may claim that Codex can write, that the custom profile is bound
to the MCP executor, or that B1 passed. Those claims require a later B1 gate.

## Closeout Outcomes

```text
PASS_DISPOSABLE_FIXTURE_PROJECT_ROOT_LAYOUT_READY_B1_RERUN_NOT_AUTHORIZED
```

This requires the exact `.git` marker, fixed marker integrity, denied-sibling
preservation, profile/auth preservation, and PlanLoop Git-index preservation.

```text
BLOCKED_DISPOSABLE_PROJECT_ROOT_LAYOUT_PRECONDITION_UNPROVEN
```

Use when exact path, pre-state, procedure binding, or evidence boundary cannot
be established before mutation.

```text
BLOCKED_DISPOSABLE_PROJECT_ROOT_LAYOUT_SCOPE_VIOLATION
```

Use for any mutation outside the exact allowed-write `.git` closure or the
exact capsule evidence files.

```text
BLOCKED_DISPOSABLE_PROJECT_ROOT_LAYOUT_PARTIAL_STATE
```

Use when `git init` is interrupted, the resulting `.git` state is ambiguous,
or post-state cannot prove the exact mutation closure. Do not retry, repair,
or delete the partial state in this capsule.

Even the PASS outcome only prepares a disposable project root. It does not
authorize MCP, Codex, B1, B2, B3, production execution, or Git actions beyond
the fixed baseline `git init`.

## Current Formal State

```yaml
layout_execution_gate:
  design: LOCKED
  execution_ready: false
  execution_authorized: false
  execution_completed: false

b1:
  result: BLOCKED
  completed: false
  rerun_authorized: false
  mcp_profile_binding: NOT_PROVEN

fixture_capability: NOT_PROVEN
runtime_mutation: false
git_actions: false
cleanup_authorized: false
```
