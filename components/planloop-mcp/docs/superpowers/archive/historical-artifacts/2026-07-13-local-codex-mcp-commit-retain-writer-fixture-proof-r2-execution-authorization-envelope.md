# PLANLOOP_LOCAL_CODEX_MCP_COMMIT_RETAIN_WRITER_FIXTURE_PROOF_R2_EXECUTION_AUTHORIZATION_ENVELOPE

## Envelope state

```yaml
artifact: PLANLOOP_COMMIT_RETAIN_WRITER_FIXTURE_PROOF_R2_EXECUTION_AUTHORIZATION_ENVELOPE
supersedes:
  path: docs/superpowers/specs/2026-07-12-local-codex-mcp-server-binding-package-commit-retain-writer-fixture-proof-authorization-envelope.md
  byte_length: 18116
  sha256: fe6addb9daa0e0bbfcaf5715c2e03a3513bce0bebc17986bfc3ca611da123eb
formal_state: FIXTURE_PROOF_R2_EXECUTION_ENVELOPE_DEFINED_NOT_AUTHORIZED
execution_authorized: false
fixture_root_created: false
writer_binary_executed: false
evidence_created: false
phase_1_execution_authorized: false
b1_rerun_authorized: false
codex_or_mcp_invocation: false
git_stage_commit_push: false
network: false
automatic_retry: false
cleanup: false
```

This is a superseding execution envelope only. It does not activate itself,
authorize the writer, authorize a binding-package mutation, or authorize any
later layout, B1, Codex, MCP, Adapter, Git, or product operation.

## Predecessor and R2 build identities

The R2 controller build is an immutable predecessor input. It must be
revalidated immediately before any future named-human execution authorization.

```yaml
r2_build_attestation:
  path: /private/tmp/planloop-commit-retain-fixture-proof-controller-build.20260713-r2/evidence/r2-controller-build-attestation.json
  byte_length: 8786
  sha256: 7f68f652edb6c6498e3979975a0f9a25bf00939bc081c253915250ba7f14a91f
  result: PASS_R2_CONTROLLER_RUNTIME_CLOSURE_BUILT
  fixture_execution_authorized: false
  gate_2_authorized: false

r2_build_authorization:
  path: /private/tmp/planloop-r2-gate1-build-authorization.20260713-01/gate1-build-authorization.yaml
  byte_length: 8854
  sha256: c2e3d781560ca9ffc727faa6e168ccec40501b847f501322b17c092f601d6133
  scope: R2_CONTROLLER_RUNTIME_CLOSURE_BUILD_ONLY
  mutation_forbidden: true

controller_source:
  path: /private/tmp/planloop-commit-retain-fixture-proof-controller-build.20260713-r2/src/fixture-proof-controller.c
  byte_length: 51816
  sha256: a6e10db12bcdc7ba2e29e121f1420303812014fbfd738facb7b5a08c16767846
  mode: "0600"
  mutation_forbidden: true

controller_binary:
  path: /private/tmp/planloop-commit-retain-fixture-proof-controller-build.20260713-r2/bin/fixture-proof-controller
  byte_length: 54536
  sha256: e54d79c524a510cc457bc8ddf32db2af7752971c71de05713aaf2d41b5fcfe1a
  mode: "0755"
  mutation_forbidden: true

fault_source:
  path: /private/tmp/planloop-commit-retain-fixture-proof-controller-build.20260713-r2/src/fault-injection-shim.c
  byte_length: 4394
  sha256: 73dbb61a27a555c3c3b428178498486e21912de690282d72f879275ca6c9570a
  mode: "0600"
  mutation_forbidden: true

fault_shim:
  path: /private/tmp/planloop-commit-retain-fixture-proof-controller-build.20260713-r2/bin/fault-injection-shim.dylib
  byte_length: 51240
  sha256: 0bf2517a35b50a77b797fe785aac07c77e9121ef9fa35706493a69ecb370fe5b
  mode: "0755"
  mutation_forbidden: true

controller_static_review:
  path: /private/tmp/planloop-commit-retain-fixture-proof-controller-build.20260713-r2/evidence/controller-static-review.json
  byte_length: 2019
  sha256: a02e5773e10ec2c2599dad90f6b36a49764b581ec0bdf5063c634f49d89fe162

fault_static_review:
  path: /private/tmp/planloop-commit-retain-fixture-proof-controller-build.20260713-r2/evidence/fault-injection-static-review.json
  byte_length: 450
  sha256: 85b7d55db7f80fde38c6ff30e26efb599d08669296ab4ee30bad8ca32b6531e3

writer_build_attestation:
  path: /private/tmp/planloop-commit-retain-writer-build.20260712/evidence/commit-retain-writer-build-attestation.json
  byte_length: 4434
  sha256: 1950075a60b13e09d2bab713197416fb8fe3b29be28fe56def8f351fb499e253
  mutation_forbidden: true

writer_source_binding:
  authority: immutable_build_envelope_embedded_exact_source_bytes
  byte_length: 20479
  sha256: 9398ea767b5c17bcf8df383339e14a759febb8e48922087b35e1c1351308112a

writer_binary:
  path: /private/tmp/planloop-commit-retain-writer-build.20260712/bin/commit-retain-writer
  realpath: /private/tmp/planloop-commit-retain-writer-build.20260712/bin/commit-retain-writer
  byte_length: 35864
  sha256: 0937fa39135025bf1e7d8a42ff2c36e6c900056f1e00d5df8675741891a99815
  device: 16777231
  inode: 162316995
  mode: "0755"
  mutation_forbidden: true
```

The controller source is the exact R2 postimage. Its only permitted source
history is the already-attested R2 declaration-line substitution; this Gate
does not permit source editing, rebuilding, or post-compile patching.

## Exact execution capsule

The following paths are versioned for this R2 proof and were absent during
definition preparation. Every path, symlink state, parent identity, and
permission must be revalidated before execution authorization is acted on.

```yaml
execution_root:
  controller_build_root: /private/tmp/planloop-commit-retain-fixture-proof-controller-build.20260713-r2
  controller_build_root_mutation: forbidden
  fixture_root_base: /private/tmp/planloop-commit-retain-writer-fixture-proof.20260713-r2
  evidence_root: /private/tmp/planloop-commit-retain-writer-fixture-proof.20260713-r2/evidence
  temporary_controller_root: /private/tmp/planloop-commit-retain-writer-fixture-proof.20260713-r2/controller-tmp

pre_state:
  fixture_root_base: ABSENT
  fixtures_directory: ABSENT
  evidence_root: ABSENT
  temporary_controller_root: ABSENT
  all_fixture_roots: ABSENT
  symlinks_at_bound_paths: forbidden

parent_identity:
  path: /private/tmp
  realpath: /private/tmp
  device: 16777231
  inode: 159536377
  permissions: drwxrwxrwt
  uid: 0
  gid: 0

controller_invocation:
  executable: /private/tmp/planloop-commit-retain-fixture-proof-controller-build.20260713-r2/bin/fixture-proof-controller
  argv:
    - /private/tmp/planloop-commit-retain-fixture-proof-controller-build.20260713-r2/bin/fixture-proof-controller
  argc: 1
  cwd: /private/tmp/planloop-commit-retain-fixture-proof-controller-build.20260713-r2
  inherited_environment: forbidden
  network: forbidden
```

The controller may create only the exact fixture base, `fixtures` directory,
the listed scenario roots and entries, `controller-tmp`, and the four exact
evidence outputs. It may not create a helper binary, source copy, recovery
preimage, package copy, or unbound output.

## Scenario matrix

Each scenario starts from an independent absent root. The matrix is
superseded from the predecessor without reduction or merging. The controller
must use the exact synthetic bytes, metadata contract, `renameatx_np` with
`RENAME_SWAP`, bound writer metadata FD, and deterministic fault seam already
reviewed in the R2 build. Raw ACL/xattr values and raw source bytes must not be
persisted in evidence.

```yaml
scenarios:
  - id: success
    root: /private/tmp/planloop-commit-retain-writer-fixture-proof.20260713-r2/fixtures/00-success
    expected: PASS_COMMIT_RETAIN
  - id: target_drift_after_POST
    root: /private/tmp/planloop-commit-retain-writer-fixture-proof.20260713-r2/fixtures/01-target-drift-after-post
    expected: BLOCKED_FAIL_CLOSED_OR_EXACT_ROLLBACK
  - id: displaced_preimage_drift
    root: /private/tmp/planloop-commit-retain-writer-fixture-proof.20260713-r2/fixtures/02-displaced-preimage-drift
    expected: BLOCKED_FAIL_CLOSED_OR_EXACT_ROLLBACK
  - id: target_symlink_replacement
    root: /private/tmp/planloop-commit-retain-writer-fixture-proof.20260713-r2/fixtures/03-target-symlink-replacement
    expected: BLOCKED_FAIL_CLOSED_WITHOUT_UNSAFE_SWAP
  - id: displaced_symlink_replacement
    root: /private/tmp/planloop-commit-retain-writer-fixture-proof.20260713-r2/fixtures/04-displaced-symlink-replacement
    expected: BLOCKED_FAIL_CLOSED_WITHOUT_UNSAFE_SWAP
  - id: no_clobber_revalidation
    root: /private/tmp/planloop-commit-retain-writer-fixture-proof.20260713-r2/fixtures/05-no-clobber-revalidation
    expected: BLOCKED_FAIL_CLOSED_OR_EXACT_ROLLBACK
  - id: target_file_fsync_failure
    root: /private/tmp/planloop-commit-retain-writer-fixture-proof.20260713-r2/fixtures/06-target-file-fsync-failure
    expected: BLOCKED_FAIL_CLOSED_OR_EXACT_ROLLBACK
  - id: unlink_failure_before_removal
    root: /private/tmp/planloop-commit-retain-writer-fixture-proof.20260713-r2/fixtures/07-unlink-failure-before-removal
    expected: BLOCKED_PRECOMMIT_ROLLED_BACK_OR_BLOCKED_FAIL_CLOSED
  - id: rollback_failure
    root: /private/tmp/planloop-commit-retain-writer-fixture-proof.20260713-r2/fixtures/08-rollback-failure
    expected: BLOCKED_FAIL_CLOSED
  - id: parent_directory_fsync_failure
    root: /private/tmp/planloop-commit-retain-writer-fixture-proof.20260713-r2/fixtures/09-parent-directory-fsync-failure
    expected: BLOCKED_POST_COMMIT_DURABILITY_UNPROVEN
  - id: final_target_hash_failure
    root: /private/tmp/planloop-commit-retain-writer-fixture-proof.20260713-r2/fixtures/10-final-target-hash-failure
    expected: BLOCKED_POST_COMMIT_DURABILITY_UNPROVEN
  - id: final_target_metadata_failure
    root: /private/tmp/planloop-commit-retain-writer-fixture-proof.20260713-r2/fixtures/11-final-target-metadata-failure
    expected: BLOCKED_POST_COMMIT_DURABILITY_UNPROVEN
  - id: displaced_absence_failure
    root: /private/tmp/planloop-commit-retain-writer-fixture-proof.20260713-r2/fixtures/12-displaced-absence-failure
    expected: BLOCKED_POST_COMMIT_TEMPORARY_PATH_PRESENT
  - id: temporary_absence_failure
    root: /private/tmp/planloop-commit-retain-writer-fixture-proof.20260713-r2/fixtures/13-temporary-absence-failure
    expected: BLOCKED_POST_COMMIT_TEMPORARY_PATH_PRESENT

shared_matrix_rule:
  exact_atomic_rollback: only_allowed_for_precommit_failure
  post_commit_rollback_claim: forbidden
  unbound_or_nondeterministic_fault: BLOCKED
```

## Exact output closure

```yaml
outputs:
  count: 4
  root: /private/tmp/planloop-commit-retain-writer-fixture-proof.20260713-r2/evidence
  files:
    - fixture-proof-manifest.json
    - static-source-review.json
    - scenario-results.json
    - fixture-proof-closeout.json
  raw_acl_or_xattr_values: forbidden
  raw_source_bytes: forbidden
  production_paths: forbidden
  binding_package_bytes: forbidden

evidence_requirements:
  all_required_scenarios_present: true
  all_required_scenarios_passed: true
  binding_package_modified: false
  phase_1_execution_authorized: false
  b1_rerun_authorized: false
  git_stage_commit_push: false
```

## Stop conditions and pass effect

Stop immediately with `BLOCKED_FAIL_CLOSED`, preserve partial evidence, and do
not retry if any input identity, root pre-state, permission, parent identity,
writer argv/metadata, static review, fault seam, scenario result, or output
path differs from this envelope. The controller must not repair, clean,
recreate, or reuse a failed root.

```yaml
forbidden:
  - modify_any_immutable_input
  - modify_controller_build_root
  - modify_old_fixture_roots
  - write_outside_bound_fixture_or_evidence_paths
  - generic_rename_or_shell_mv
  - arbitrary_path_or_procedure
  - execute_Codex_MCP_Adapter_B1_or_layout
  - modify_PlanLoopMCP_or_any_product_repo
  - Git_mutation
  - network
  - cleanup_after_failure
  - automatic_retry
  - scope_expansion

pass_result: PASS_BINDING_PACKAGE_COMMIT_RETAIN_CAPABILITY_PROVEN
pass_effect:
  fixture_capability: PROVEN
  binding_package_rebuild_retry_authorized: true
  binding_package_mutation: false
  phase_1_execution_authorized: false
  b1_rerun_authorized: false
  runtime_integration: false
```

This envelope remains `DEFINED_NOT_AUTHORIZED` until a separate named-human
authorization binds this document's final bytes and revalidates every dynamic
precondition. Creation of this document does not execute the fixture proof.
