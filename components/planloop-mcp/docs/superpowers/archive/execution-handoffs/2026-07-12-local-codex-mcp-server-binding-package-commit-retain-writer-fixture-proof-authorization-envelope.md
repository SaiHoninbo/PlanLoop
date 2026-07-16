# COMMIT_RETAIN_WRITER_FIXTURE_PROOF_AUTHORIZATION_ENVELOPE

## Envelope state

```yaml
artifact: COMMIT_RETAIN_WRITER_FIXTURE_PROOF_AUTHORIZATION_ENVELOPE
formal_state: FIXTURE_PROOF_AUTHORIZATION_ENVELOPE_DEFINED_NOT_AUTHORIZED
execution_authorized: false
fixture_roots_created: false
writer_binary_executed: false
evidence_created: false
binding_package_rebuild_retry_authorized: false
binding_package_mutation: false
phase_1_execution_authorized: false
codex_or_mcp_invocation: false
b1_rerun_authorized: false
git_stage_commit_push: false
```

This is the second-stage envelope for active lane
`2_local_codex_mcp_disposable_capability` in `PlanLoopMCP`. It does not create
fixtures or authorize the writer. It authorizes no binding-package access, no
Phase 1 operation, no Codex/MCP invocation, no B1 rerun, and no Git action.

## Immutable build inputs

```yaml
gate_definition:
  path: docs/superpowers/specs/2026-07-12-local-codex-mcp-server-binding-package-commit-retain-writer-implementation-gate.md
  byte_length: 11224
  sha256: 71aad81fe836fcdb7c3e57fd6fc3ae59f0db51a8e0317d5ffa42cfbb65c1d44c
  mutation_forbidden: true

build_envelope:
  path: docs/superpowers/specs/2026-07-12-local-codex-mcp-server-binding-package-commit-retain-writer-build-authorization-envelope.md
  byte_length: 28463
  sha256: 49ec26402d103f648d1c6a0fe14da0f4b161b15fdca4c5ad45158b8e45b008d7
  build_result: PASS_COMMIT_RETAIN_WRITER_BUILD_COMPLETED
  mutation_forbidden: true

embedded_source:
  authority: build_envelope_embedded_exact_source_bytes
  byte_length: 20479
  sha256: 9398ea767b5c17bcf8df383339e14a759febb8e48922087b35e1c1351308112a
  source_materialization_in_this_lane: forbidden

post_build_attestation:
  path: /private/tmp/planloop-commit-retain-writer-build.20260712/evidence/commit-retain-writer-build-attestation.json
  byte_length: 4434
  sha256: 1950075a60b13e09d2bab713197416fb8fe3b29be28fe56def8f351fb499e253
  state: IMMUTABLE_BUILD_EVIDENCE
  mutation_forbidden: true

binary:
  realpath: /private/tmp/planloop-commit-retain-writer-build.20260712/bin/commit-retain-writer
  file_type: REGULAR_FILE
  byte_length: 35864
  sha256: 0937fa39135025bf1e7d8a42ff2c36e6c900056f1e00d5df8675741891a99815
  device: 16777231
  inode: 162316995
  mode: "0755"
  old_fixture_binary_reuse: forbidden
  changed_binary_with_old_hash: forbidden
```

Before any future proof authorization is acted on, the controller must
revalidate every byte length, SHA-256, regular-file status, realpath, device,
inode, and mode above. Any mismatch is `BLOCKED_FAIL_CLOSED`; no fixture root
may be created and the binary may not be executed.

## Fresh disposable fixture roots

All paths below are exact absolute paths. Every path must be absent before
execution. A pre-existing path, symlink, non-directory, or unexpected entry
blocks the lane before any creation.

```yaml
fixture_root_base: /private/tmp/planloop-commit-retain-writer-fixture-proof.20260712

fixture_roots:
  success: /private/tmp/planloop-commit-retain-writer-fixture-proof.20260712/fixtures/00-success
  target_drift_after_post: /private/tmp/planloop-commit-retain-writer-fixture-proof.20260712/fixtures/01-target-drift-after-post
  displaced_preimage_drift: /private/tmp/planloop-commit-retain-writer-fixture-proof.20260712/fixtures/02-displaced-preimage-drift
  target_symlink_replacement: /private/tmp/planloop-commit-retain-writer-fixture-proof.20260712/fixtures/03-target-symlink-replacement
  displaced_symlink_replacement: /private/tmp/planloop-commit-retain-writer-fixture-proof.20260712/fixtures/04-displaced-symlink-replacement
  no_clobber_revalidation: /private/tmp/planloop-commit-retain-writer-fixture-proof.20260712/fixtures/05-no-clobber-revalidation
  target_file_fsync_failure: /private/tmp/planloop-commit-retain-writer-fixture-proof.20260712/fixtures/06-target-file-fsync-failure
  unlink_failure_before_removal: /private/tmp/planloop-commit-retain-writer-fixture-proof.20260712/fixtures/07-unlink-failure-before-removal
  rollback_failure: /private/tmp/planloop-commit-retain-writer-fixture-proof.20260712/fixtures/08-rollback-failure
  parent_directory_fsync_failure: /private/tmp/planloop-commit-retain-writer-fixture-proof.20260712/fixtures/09-parent-directory-fsync-failure
  final_target_hash_failure: /private/tmp/planloop-commit-retain-writer-fixture-proof.20260712/fixtures/10-final-target-hash-failure
  final_target_metadata_failure: /private/tmp/planloop-commit-retain-writer-fixture-proof.20260712/fixtures/11-final-target-metadata-failure
  displaced_absence_failure: /private/tmp/planloop-commit-retain-writer-fixture-proof.20260712/fixtures/12-displaced-absence-failure
  temporary_absence_failure: /private/tmp/planloop-commit-retain-writer-fixture-proof.20260712/fixtures/13-temporary-absence-failure

evidence_root: /private/tmp/planloop-commit-retain-writer-fixture-proof.20260712/evidence
temporary_controller_root: /private/tmp/planloop-commit-retain-writer-fixture-proof.20260712/controller-tmp

preconditions:
  fixture_root_base_absent: required
  every_fixture_root_absent: required
  evidence_root_absent: required
  temporary_controller_root_absent: required
  repository_paths_not_under_fixture_root: required
  build_root_not_reused_as_fixture_root: required
```

The fixture controller may create only the listed fixture root, its exact
`target` and `displaced` entries, the listed controller temporary directory,
and the listed evidence files. It may not create a second source authority,
helper binary, package copy, recovery preimage, or unbound evidence path.

## Fixture controller and writer invocation contract

The fixture controller is the same bounded controller process that owns the
fresh fixture directory FD and evidence FD. No shell pipeline, generic `mv`,
generic rename, downloaded dependency, old fixture-only binary, or arbitrary
path argument is allowed.

```yaml
controller:
  execution_model: SAME_BOUND_CONTROLLER_PROCESS
  source_authority: exact_controller_bytes_bound_before_execution
  filesystem_scope:
    allowed:
      - fixture_root_base
      - listed_fixture_roots
      - evidence_root
      - temporary_controller_root
    forbidden:
      - PlanLoopMCP_repository
      - binding_package_path
      - build_root
      - CODEX_HOME
      - config.toml
      - auth.json
      - Phase_1_disposable_root
      - existing_B1_evidence

fixture_entry_names:
  initial_preimage_name: target
  candidate_staging_name: displaced
  post_swap_target_name: target
  post_swap_displaced_name: displaced
  temporary_path_set: exactly_displaced_name

fixture_bytes:
  preimage: ASCII_BYTES_PLANLOOP_FIXTURE_PREIMAGE_V1_WITH_FINAL_LF
  candidate: ASCII_BYTES_PLANLOOP_FIXTURE_CANDIDATE_V1_WITH_FINAL_LF
  byte_contents_must_be_bound_before_each_fixture_write: true

fixture_metadata:
  mode: 0640
  uid: controller_getuid_at_fixture_setup
  gid: controller_getgid_at_fixture_setup
  file_flags: 0
  ACL: copied_transiently_opaque_to_candidate_and_verified_by_digest
  xattrs:
    name: com.planloop.fixture
    value: ASCII_BYTES_PLANLOOP_FIXTURE_XATTR_V1
    transfer: transient_opaque_only
  raw_acl_or_xattr_evidence: forbidden

setup_swap:
  operation: renameatx_np
  flag: RENAME_SWAP
  source_parent_fd: exact_fixture_parent_fd
  target_name: target
  candidate_staging_name: displaced
  expected_after_setup:
    target_identity: candidate_identity
    displaced_identity: bound_preimage_identity
  generic_rename: forbidden

writer_invocation:
  binary_realpath: /private/tmp/planloop-commit-retain-writer-build.20260712/bin/commit-retain-writer
  argv_count: 11
  argv:
    - argv[0]: exact_bound_binary_realpath
    - argv[1]: commit-retain
    - argv[2]: exact_fixture_parent_directory_fd
    - argv[3]: target
    - argv[4]: displaced
    - argv[5]: candidate_sha256
    - argv[6]: candidate_device_decimal
    - argv[7]: candidate_inode_decimal
    - argv[8]: preimage_sha256
    - argv[9]: preimage_device_decimal
    - argv[10]: preimage_inode_decimal
  metadata_manifest_fd: 3
  metadata_manifest_wire_magic: PLCRMET1
  metadata_manifest_wire_encoding: exact_binary_big_endian
  stdin_payload: forbidden
  environment_payload: forbidden
  arbitrary_path_payload: forbidden
```

The controller must capture candidate and preimage identities, byte lengths,
mode, uid, gid, file flags, ACL digest, and xattr manifest digest in memory.
It must send only the exact metadata manifest accepted by the built writer on
FD 3. Raw ACL/xattr values may exist only transiently in memory while setting
up the two synthetic fixture entries; they may not be logged, displayed, or
persisted in evidence.

## Exact disposable proof matrix

Each scenario is independent. It starts from its own fresh absent root, uses
the exact setup above, records only schema-conforming evidence, and terminates
before the next scenario. The matrix is copied from the immutable gate
definition and may not be reduced or merged.

```yaml
proofs:
  success:
    fixture_root: /private/tmp/planloop-commit-retain-writer-fixture-proof.20260712/fixtures/00-success
    expected_result: PASS_COMMIT_RETAIN
    required:
      - candidate_retained_as_target
      - displaced_preimage_unlinked
      - parent_directory_fsync
      - final_target_hash_and_length
      - final_target_metadata
      - temporary_paths_absent

  pre_commit_failures:
    target_drift_after_POST:
      fixture_root: /private/tmp/planloop-commit-retain-writer-fixture-proof.20260712/fixtures/01-target-drift-after-post
      expected_result: BLOCKED_FAIL_CLOSED_OR_EXACT_ROLLBACK
    displaced_preimage_drift:
      fixture_root: /private/tmp/planloop-commit-retain-writer-fixture-proof.20260712/fixtures/02-displaced-preimage-drift
      expected_result: BLOCKED_FAIL_CLOSED_OR_EXACT_ROLLBACK
    target_symlink_or_path_identity_replacement:
      fixture_root: /private/tmp/planloop-commit-retain-writer-fixture-proof.20260712/fixtures/03-target-symlink-replacement
      expected_result: BLOCKED_FAIL_CLOSED_WITHOUT_UNSAFE_SWAP
    displaced_symlink_or_path_identity_replacement:
      fixture_root: /private/tmp/planloop-commit-retain-writer-fixture-proof.20260712/fixtures/04-displaced-symlink-replacement
      expected_result: BLOCKED_FAIL_CLOSED_WITHOUT_UNSAFE_SWAP
    no_clobber_revalidation_failure:
      fixture_root: /private/tmp/planloop-commit-retain-writer-fixture-proof.20260712/fixtures/05-no-clobber-revalidation
      expected_result: BLOCKED_FAIL_CLOSED_OR_EXACT_ROLLBACK
    target_file_fsync_failure:
      fixture_root: /private/tmp/planloop-commit-retain-writer-fixture-proof.20260712/fixtures/06-target-file-fsync-failure
      expected_result: BLOCKED_FAIL_CLOSED_OR_EXACT_ROLLBACK
    exact_atomic_rollback:
      fixture_root: /private/tmp/planloop-commit-retain-writer-fixture-proof.20260712/fixtures/06-target-file-fsync-failure
      required: rollback_target_equals_original_preimage_and_displaced_equals_candidate

  commit_point_failures:
    unlink_failure_before_successful_removal:
      fixture_root: /private/tmp/planloop-commit-retain-writer-fixture-proof.20260712/fixtures/07-unlink-failure-before-removal
      expected_result: BLOCKED_PRECOMMIT_ROLLED_BACK_OR_BLOCKED_FAIL_CLOSED
    rollback_failure_external_BLOCKED_FAIL_CLOSED:
      fixture_root: /private/tmp/planloop-commit-retain-writer-fixture-proof.20260712/fixtures/08-rollback-failure
      expected_result: BLOCKED_FAIL_CLOSED

  post_commit_failures:
    parent_directory_fsync_failure:
      fixture_root: /private/tmp/planloop-commit-retain-writer-fixture-proof.20260712/fixtures/09-parent-directory-fsync-failure
      expected_result: BLOCKED_POST_COMMIT_DURABILITY_UNPROVEN
    final_target_hash_failure:
      fixture_root: /private/tmp/planloop-commit-retain-writer-fixture-proof.20260712/fixtures/10-final-target-hash-failure
      expected_result: BLOCKED_POST_COMMIT_DURABILITY_UNPROVEN
    final_target_metadata_failure:
      fixture_root: /private/tmp/planloop-commit-retain-writer-fixture-proof.20260712/fixtures/11-final-target-metadata-failure
      expected_result: BLOCKED_POST_COMMIT_DURABILITY_UNPROVEN
    displaced_absence_failure:
      fixture_root: /private/tmp/planloop-commit-retain-writer-fixture-proof.20260712/fixtures/12-displaced-absence-failure
      expected_result: BLOCKED_POST_COMMIT_TEMPORARY_PATH_PRESENT
    temporary_absence_failure:
      fixture_root: /private/tmp/planloop-commit-retain-writer-fixture-proof.20260712/fixtures/13-temporary-absence-failure
      expected_result: BLOCKED_POST_COMMIT_TEMPORARY_PATH_PRESENT
    no_rollback_claim_after_commit_point:
      required: post_commit_failure_must_not_claim_exact_atomic_rollback
```

Failure injection for fsync and post-commit cases must be a separately bound,
deterministic controller seam before execution authorization. If a failure
cannot be induced without changing the bound binary, using an unbound dynamic
interposer, or weakening the writer contract, that scenario is `BLOCKED` and
the entire proof lane fails closed. No scenario may be marked PASS from a
static expectation alone.

## Static source review and evidence contract

Static source review is required before any writer invocation. It must inspect
the exact source bytes bound above and record only digests and boolean results.

```yaml
static_source_review:
  source_sha256: 9398ea767b5c17bcf8df383339e14a759febb8e48922087b35e1c1351308112a
  required_result: PASS
  forbidden_constructs:
    - generic_rename
    - shell_mv_or_fallback
    - arbitrary_path_handling
    - production_repository_path
    - binding_package_path
    - config_or_auth_path
    - Phase_1_path
    - Codex_or_MCP_invocation
    - old_fixture_binary_reuse

evidence_paths:
  manifest: /private/tmp/planloop-commit-retain-writer-fixture-proof.20260712/evidence/fixture-proof-manifest.json
  static_source_review: /private/tmp/planloop-commit-retain-writer-fixture-proof.20260712/evidence/static-source-review.json
  scenario_results: /private/tmp/planloop-commit-retain-writer-fixture-proof.20260712/evidence/scenario-results.json
  closeout: /private/tmp/planloop-commit-retain-writer-fixture-proof.20260712/evidence/fixture-proof-closeout.json
  all_paths_absent_before_execution: required
  raw_acl_or_xattr_values: forbidden
  raw_source_bytes: forbidden

evidence_schema:
  manifest_fields:
    - gate_sha256
    - build_envelope_sha256
    - source_sha256
    - post_build_attestation_sha256
    - binary_sha256
    - binary_device
    - binary_inode
    - binary_mode
    - fixture_root_manifest
  scenario_fields:
    - scenario_id
    - fixture_root
    - precondition_result
    - writer_exit_status
    - observed_result
    - target_identity_after_result
    - displaced_path_state
    - target_hash_and_length_result
    - target_metadata_result
    - temporary_paths_result
    - rollback_claim_allowed
  closeout_fields:
    - result
    - all_required_scenarios_present
    - all_required_scenarios_passed
    - binding_package_modified
    - phase_1_execution_authorized
    - b1_rerun_authorized
    - git_stage_commit_push
```

Evidence may contain synthetic fixture hashes, lengths, identities, modes,
and operation results. It may not contain raw source bytes, raw ACL/xattr
values, production paths, binding-package bytes, config/auth bytes, or copied
binary content.

## Stop conditions

Stop immediately and emit external `BLOCKED_FAIL_CLOSED` without retrying the
same scenario if any condition below occurs:

```yaml
stop_conditions:
  - any_bound_gate_envelope_source_attestation_or_binary_identity_mismatch
  - any_fixture_root_or_evidence_path_preexists
  - any_symlink_or_non_regular_fixture_entry_at_a_bound_file_path
  - any_parent_directory_device_or_inode_mismatch
  - any_writer_argv_or_metadata_manifest_mismatch
  - any_static_source_review_failure
  - any_unbound_failure_injection_or_nondeterministic_fault
  - any_unexpected_writer_exit_status_or_output
  - any_precommit_identity_replacement_without_no_swap_fail_closed
  - any_rollback_claim_without_exact_rollback_verification
  - any_post_commit_failure_claiming_rollback_available
  - any_unexpected_fixture_or_evidence_path
  - any_write_outside_listed_fixture_or_evidence_paths
  - any_binding_package_or_production_path_observation_or_mutation
  - any_config_auth_phase_1_codex_mcp_b1_or_git_operation
  - any_unknown_or_inconsistent_scenario_result
```

The first stop condition terminates the controller, preserves the real
binding package untouched, and prevents transition to package rebuild retry.

## Acceptance and transition

The envelope itself remains unauthorized until a separate explicit execution
authorization binds its final bytes, all fresh root absence checks, the exact
controller implementation, and the exact evidence paths above.

```yaml
pass:
  result: PASS_BINDING_PACKAGE_COMMIT_RETAIN_CAPABILITY_PROVEN
  all_required_proofs: PASS
  binding_package_rebuild_retry_authorized: true
  binding_package_mutation_in_fixture_lane: false
  phase_1_execution_authorized: false
  codex_or_mcp_invocation: false
  b1_rerun_authorized: false
  git_stage_commit_push: false

blocked:
  result: BLOCKED_FAIL_CLOSED
  safe_mutation_capability: NOT_PROVEN
  binding_package_rebuild_retry_authorized: false
  binding_package_preimage_unchanged: required
  phase_1_execution_authorized: false
  b1_rerun_authorized: false
  git_stage_commit_push: false
```

Creation closeout for this document is definition-only:

```yaml
creation_lane:
  allowed_file:
    - docs/superpowers/specs/2026-07-12-local-codex-mcp-server-binding-package-commit-retain-writer-fixture-proof-authorization-envelope.md
  direct_validation:
    valid_utf8: required
    carriage_return_bytes: forbidden
    final_newline: exactly_one
    trailing_whitespace: forbidden
    markdown_fences_balanced: required
    byte_length: exact
    sha256: externally_recorded
  fixture_roots_created: false
  evidence_created: false
  writer_binary_executed: false
  binding_package_modified: false
  phase_1_executed: false
  codex_or_mcp_invocation: false
  b1_rerun: false
  git_stage_commit_push: false
```
