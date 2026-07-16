# PLANLOOP_LOCAL_CODEX_MCP_SERVER_BINDING_PACKAGE_COMMIT_RETAIN_WRITER_IMPLEMENTATION_GATE

## Gate state

```yaml
gate: PLANLOOP_LOCAL_CODEX_MCP_SERVER_BINDING_PACKAGE_COMMIT_RETAIN_WRITER_IMPLEMENTATION_GATE
mode: COMMIT_RETAIN_WRITER_IMPLEMENTATION_CAPSULE_DEFINITION
formal_state: COMMIT_RETAIN_WRITER_IMPLEMENTATION_CAPSULE_DEFINED_NOT_AUTHORIZED
execution_authorized: false
binding_package_rebuild_retry_authorized: false
binding_package_modified_in_this_gate: false
phase_1_execution_authorized: false
codex_or_mcp_invocation_authorized: false
b1_rerun_authorized: false
git_stage_commit_push: false
```

This document defines a future disposable implementation capsule. It is not
the execution authorization envelope and does not authorize helper
materialization, compilation, fixture creation, package mutation, runtime
execution, or Git actions.

## Live input preimage bound during definition

The binding package and relocked contract documents are read-only inputs to
this definition step. Their values must be revalidated immediately before any
future execution authorization is issued.

```yaml
binding_package:
  path: docs/superpowers/specs/2026-07-12-local-codex-mcp-server-disposable-allowed-project-root-layout-authorization-binding-package.md
  existence: EXISTING_UNTRACKED_REGULAR_FILE
  byte_length: 17013
  sha256: dbae71647335c663dd58796e397acfb17f794747fae733692ed01324617ed3c8
  mutation_in_this_gate: forbidden

relocked_documents:
  execution_gate:
    path: docs/superpowers/specs/2026-07-11-local-codex-mcp-server-disposable-allowed-project-root-layout-execution-gate.md
    byte_length: 12991
    sha256: 213bd7fd1993aadd2d58f29cfb27ccbb3a51242034d839cbc9c57dc3628b3c79
  permission_review:
    path: docs/superpowers/specs/2026-07-11-local-codex-mcp-server-custom-permission-profile-binding-proof-gate-design-review.md
    byte_length: 11670
    sha256: 5d46cb437add72de9037a612da6b670ec615ad6bcbb43664e1ae861b047cc9d6
  network_session_review:
    path: docs/superpowers/specs/2026-07-11-local-codex-mcp-server-agent-network-and-session-state-boundary-relock-review.md
    byte_length: 10966
    sha256: 12eccdd170d11d26ec272c0a56ed861cc9ace9950eef32953276f742e7416b6b

permission_profile_config_closure:
  authority_kind: CODEX_HOME_CONFIG_TOML
  selected_CODEX_HOME: /Users/md/.planloop-b1-codex-test-2
  config_path: /Users/md/.planloop-b1-codex-test-2/config.toml
  config_byte_length: 674
  config_sha256: 4c3e84e33bdac4d5ba58ac13b5ee5ec0eb54a475ed62ca1f5116a01802fbcebb
  selector_key: default_permissions
  selector_value: planloop_probe
  section_identity: permissions.planloop_probe
  explicit_cli_selector: ["-P", "planloop_probe"]
  materialized_profile_file_required: false
  independent_profile_path: NOT_APPLICABLE

auth_integrity:
  path: /Users/md/.planloop-b1-codex-test-2/auth.json
  byte_length: 4510
  sha256: 818c4dbb654039f41eb1f6be4bd0df2018a3bd51ba0b01b5a4b381883063f247
  raw_contents_persisted: false
```

## Two-step capsule lifecycle

### Step 1: gate definition only

This step creates this single untracked specification and directly validates
its exact bytes:

```yaml
definition_step:
  allowed_file:
    - docs/superpowers/specs/2026-07-12-local-codex-mcp-server-binding-package-commit-retain-writer-implementation-gate.md
  direct_byte_validation:
    valid_utf8: required
    carriage_return_bytes: forbidden
    final_newline: exactly_one
    trailing_whitespace: forbidden
    markdown_fences_balanced: required
    capsule_byte_length: exact_after_creation
    capsule_sha256: exact_after_creation
  forbidden:
    - helper_source_materialization
    - compilation
    - fixture_creation
    - binding_package_mutation
    - execution_capsule_mutation
    - config_or_auth_mutation
    - phase_1_execution
    - codex_or_mcp_invocation
    - b1_rerun
    - git_stage
    - git_commit
    - git_push
```

The final capsule bytes and digest do not exist until this definition has
been created and validated:

```yaml
execution_capsule:
  final_bytes: NOT_CREATED
  final_byte_length: NOT_BOUND
  final_sha256: NOT_BOUND
  execution_authorization: NOT_ISSUED
```

### Step 2: separate execution authorization

Only a separate authorization envelope may authorize implementation
execution. It must bind the final capsule before any source, binary, or
fixture mutation occurs:

```yaml
execution_authorization_required:
  - exact_capsule_path
  - exact_capsule_byte_length
  - exact_capsule_sha256
  - capsule_embedded_source_bytes
  - embedded_source_sha256
  - compiler_realpath_and_sha256
  - SDK_path_version_and_header_closure
  - target_architecture
  - exact_build_argv
  - exact_build_environment
  - binary_realpath_byte_length_and_sha256
  - fresh_disposable_implementation_root
  - fresh_disposable_fixture_roots
  - exact_evidence_paths
  - stop_conditions
```

No execution authorization may be inferred from this document's existence or
from a hash written after execution has started.

## New implementation binding

The commit/retain writer must be a new implementation. The existing
fixture-only swap/rollback helper and its source or binary hashes are not
valid commit-writer bindings.

```yaml
implementation_binding:
  source_authority: CAPSULE_EMBEDDED_EXACT_SOURCE_BYTES
  source_encoding: OPAQUE_EXACT_BYTES
  source_normalization: forbidden
  source_sha256: NEW_EXACT_VALUE_AFTER_CAPSULE_FINALIZATION

  toolchain:
    compiler_realpath: exact
    compiler_sha256: exact
    compiler_version: exact
    SDK_path: exact
    SDK_version: exact
    SDK_header_closure: exact
    architecture: exact
    build_environment: exact
    build_argv: exact

  binary:
    realpath: exact
    byte_length: exact
    sha256: NEW_EXACT_VALUE_AFTER_BUILD

  old_fixture_binary_reuse: forbidden
  changed_binary_with_old_hash: forbidden
  downloaded_dependency: forbidden
```

The writer may materialize only inside the authorized disposable
implementation root. It may not write the repository, the binding package,
the selected `CODEX_HOME`, or any existing evidence root.

## Exact commit/retain writer contract

The writer accepts only bound descriptors and bound file descriptors. Caller
supplied arbitrary paths, arbitrary documents, shell commands, and generic
rename fallbacks are forbidden.

```yaml
operation: PACKAGE_COMMIT_RETAIN
inputs:
  parent_directory_fd: exact_bound_fd
  target_name: exact_bound_name
  displaced_name: exact_bound_name
  verified_candidate_identity: exact
  bound_preimage_identity: exact
  verified_candidate_byte_length: exact
  verified_candidate_sha256: exact
  bound_preimage_byte_length: exact
  bound_preimage_sha256: exact

path_policy:
  nofollow: required
  unlink_operation: unlinkat_against_bound_parent_fd
  AT_REMOVEDIR: forbidden
  arbitrary_caller_path: forbidden
  generic_rename: forbidden
  shell_mv: forbidden
```

Identity is phase-specific. After the candidate swap and POST validation:

```yaml
post_swap_identity:
  target_device: exact_verified_candidate_device
  target_inode: exact_verified_candidate_inode
  displaced_device: exact_bound_preimage_device
  displaced_inode: exact_bound_preimage_inode
```

The original target preimage inode must not be confused with the post-swap
candidate target inode.

## Commit/retain state machine

### Pre-commit phase

Before the irreversible operation, the writer must verify:

```yaml
pre_commit:
  - POST_validation_PASS
  - target_regular_non_symlink
  - displaced_regular_non_symlink
  - target_equals_verified_candidate_bytes_and_sha256
  - target_metadata_matches_candidate_policy
  - displaced_equals_bound_preimage_bytes_and_sha256
  - displaced_metadata_matches_bound_preimage
  - post_swap_identity_exact
  - parent_directory_fd_exact
  - target_file_fsync_PASS
  - no_clobber_revalidation_PASS
  - temporary_paths_exact
  - ownership_held_through_commit_and_durability_checks
```

Any pre-commit failure must perform exact atomic rollback. If rollback cannot
be proven:

```yaml
result: BLOCKED_FAIL_CLOSED
fixture_state: PREIMAGE_RESTORED_OR_ROLLBACK_UNPROVEN
binding_package_rebuild_retry_authorized: false
```

### Irreversible commit point

There is exactly one irreversible commit point:

```yaml
commit_point:
  operation: unlinkat(bound_parent_directory_fd, bound_displaced_name, 0)
  AT_REMOVEDIR: forbidden
  semantics: IRREVERSIBLE_AFTER_SUCCESS
```

The operation may remove only the verified bound displaced preimage temp.

### Post-commit durability phase

After successful unlink, rollback is no longer claimed to be available. The
writer must retain ownership and verify:

```yaml
post_commit_durability:
  - parent_directory_fsync_PASS
  - target_byte_length_equals_verified_candidate
  - target_sha256_equals_verified_candidate
  - target_metadata_equals_candidate_policy
  - displaced_path_absent
  - all_temporary_paths_absent
```

If any post-commit check fails:

```yaml
result: BLOCKED_FAIL_CLOSED
reason: commit_retain_final_state_or_durability_unproven
exact_atomic_rollback: false
binding_package_rebuild_retry_authorized: false
PASS_claim: forbidden
manual_fixture_recovery_or_cleanup_required: true
```

No second recovery preimage may be added by this gate.

## Disposable proof matrix

Fresh fixtures must independently prove:

```yaml
proofs:
  success:
    - candidate_retained_as_target
    - displaced_preimage_unlinked
    - parent_directory_fsync
    - final_target_hash_and_length
    - final_target_metadata
    - temporary_paths_absent

  pre_commit_failures:
    - target_drift_after_POST
    - displaced_preimage_drift
    - target_symlink_or_path_identity_replacement
    - displaced_symlink_or_path_identity_replacement
    - no_clobber_revalidation_failure
    - target_file_fsync_failure
    - exact_atomic_rollback

  commit_point_failures:
    - unlink_failure_before_successful_removal
    - rollback_failure_external_BLOCKED_FAIL_CLOSED

  post_commit_failures:
    - parent_directory_fsync_failure
    - final_target_hash_failure
    - final_target_metadata_failure
    - displaced_absence_failure
    - temporary_absence_failure
    - no_rollback_claim_after_commit_point
```

Static source review must prove that the writer contains no generic rename,
shell fallback, arbitrary path handling, production repository path, package
path, config/auth path, Phase 1 path, or Codex/MCP invocation.

All fixture failures must leave the real binding package unmodified.

## Acceptance and transition

### PASS

```yaml
result: PASS_BINDING_PACKAGE_COMMIT_RETAIN_CAPABILITY_PROVEN
binding_package_commit_writer: PROVEN
binding_package_rebuild_retry_authorized: true
binding_package_modified_in_this_gate: false
phase_1_execution_authorized: false
b1_rerun_authorized: false
git_stage_commit_push: false
```

### BLOCKED

```yaml
result: BLOCKED_FAIL_CLOSED
binding_package_commit_writer: UNRESOLVED
package_update_completed: false
binding_package_preimage_unchanged: true
binding_package_rebuild_retry_authorized: false
phase_1_execution_authorized: false
b1_rerun_authorized: false
```

PASS authorizes only a later, separately executed binding-package
config-closure rebuild retry. This gate never updates the binding package and
never authorizes Phase 1, B1, Codex/MCP, or Git actions.
