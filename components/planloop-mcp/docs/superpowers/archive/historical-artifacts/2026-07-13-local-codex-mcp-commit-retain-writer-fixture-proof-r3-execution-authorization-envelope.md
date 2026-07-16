# PLANLOOP_LOCAL_CODEX_MCP_COMMIT_RETAIN_WRITER_FIXTURE_PROOF_R3_EXECUTION_AUTHORIZATION_ENVELOPE

```yaml
artifact: PLANLOOP_COMMIT_RETAIN_WRITER_FIXTURE_PROOF_R3_EXECUTION_AUTHORIZATION_ENVELOPE
formal_state: FIXTURE_PROOF_R3_EXECUTION_ENVELOPE_DEFINED_NOT_AUTHORIZED
execution_authorized: false
fixture_root_created: false
writer_binary_executed: false
evidence_created: false
phase_1_execution_authorized: false
b1_rerun_authorized: false
automatic_retry: false
cleanup: false
```

## Predecessors

```yaml
r2_execution_envelope:
  path: docs/superpowers/specs/2026-07-13-local-codex-mcp-commit-retain-writer-fixture-proof-r2-execution-authorization-envelope.md
  byte_length: 11684
  sha256: a8837ef955ef767866173fbae39e85f082e020e2bf3e7d2d11de10e1d879c9f3
  superseded: true

r2_partial_root:
  path: /private/tmp/planloop-commit-retain-writer-fixture-proof.20260713-r2
  state: PRESERVED_IMMUTABLE_FAILED_HISTORY
  reuse: forbidden
  cleanup: forbidden

r3_build_attestation:
  path: /private/tmp/planloop-commit-retain-fixture-proof-controller-build.20260713-r3/evidence/r3-controller-build-attestation.json
  byte_length: 3558
  sha256: 4171640e91100943dd66588914def49d3b6b91044c47d54dcd50373d8ff34fac
  result: PASS_R3_R1_CONTROLLER_SOURCE_FIX_REBOUND_AND_BUILT
```

## Exact executable bindings

```yaml
controller_source:
  path: /private/tmp/planloop-commit-retain-fixture-proof-controller-build.20260713-r3/src/fixture-proof-controller.c
  byte_length: 51854
  sha256: 40cbc478633985ef7bd954f42e0dbb26ffc85e9aa0ed8b1a740389a972a4873c
  mode: "0600"

controller_binary:
  path: /private/tmp/planloop-commit-retain-fixture-proof-controller-build.20260713-r3/bin/fixture-proof-controller
  byte_length: 54536
  sha256: fb35b28d78186658a90878e38cd6d23bcdc110c310ebd32aaaa6f40ec71c5729
  device: 16777231
  inode: 164908489
  mode: "0755"

fault_source:
  path: /private/tmp/planloop-commit-retain-fixture-proof-controller-build.20260713-r3/src/fault-injection-shim.c
  byte_length: 4394
  sha256: 73dbb61a27a555c3c3b428178498486e21912de690282d72f879275ca6c9570a

fault_shim:
  path: /private/tmp/planloop-commit-retain-fixture-proof-controller-build.20260713-r3/bin/fault-injection-shim.dylib
  byte_length: 51240
  sha256: b63e1c30969b2a4e8fb87f94a452d9096fecf9803332468a2fe0146cd741e9c6
  device: 16777231
  inode: 164908562
  mode: "0755"

controller_static_review:
  path: /private/tmp/planloop-commit-retain-fixture-proof-controller-build.20260713-r3/evidence/controller-static-review.json
  byte_length: 794
  sha256: 0e4f00cbf5def21a313087f7772d7cbcbf32ffbc56175a3914efc085b0347d52

fault_static_review:
  path: /private/tmp/planloop-commit-retain-fixture-proof-controller-build.20260713-r3/evidence/fault-injection-static-review.json
  byte_length: 450
  sha256: 85b7d55db7f80fde38c6ff30e26efb599d08669296ab4ee30bad8ca32b6531e3

writer_binary:
  path: /private/tmp/planloop-commit-retain-writer-build.20260712/bin/commit-retain-writer
  byte_length: 35864
  sha256: 0937fa39135025bf1e7d8a42ff2c36e6c900056f1e00d5df8675741891a99815
  device: 16777231
  inode: 162316995
  mode: "0755"
```

## Exact execution capsule

```yaml
fixture_root_base: /private/tmp/planloop-commit-retain-writer-fixture-proof.20260713-r3
fixtures_directory: /private/tmp/planloop-commit-retain-writer-fixture-proof.20260713-r3/fixtures
evidence_root: /private/tmp/planloop-commit-retain-writer-fixture-proof.20260713-r3/evidence
temporary_controller_root: /private/tmp/planloop-commit-retain-writer-fixture-proof.20260713-r3/controller-tmp
required_pre_state: ALL_ABSENT
symlink_at_bound_path: forbidden

controller_invocation:
  argv:
    - /private/tmp/planloop-commit-retain-fixture-proof-controller-build.20260713-r3/bin/fixture-proof-controller
  argc: 1
  cwd: /private/tmp/planloop-commit-retain-fixture-proof-controller-build.20260713-r3
  inherited_environment: forbidden
  network: forbidden
```

The controller may create only the exact fixture/evidence paths listed in
this envelope and the exact four evidence files:

```yaml
evidence_outputs:
  - fixture-proof-manifest.json
  - static-source-review.json
  - scenario-results.json
  - fixture-proof-closeout.json
output_count: 4
unexpected_entries: forbidden
```

## Required scenario roots

```yaml
scenario_roots:
  success: fixtures/00-success
  target_drift_after_POST: fixtures/01-target-drift-after-post
  displaced_preimage_drift: fixtures/02-displaced-preimage-drift
  target_symlink_replacement: fixtures/03-target-symlink-replacement
  displaced_symlink_replacement: fixtures/04-displaced-symlink-replacement
  no_clobber_revalidation: fixtures/05-no-clobber-revalidation
  target_file_fsync_failure: fixtures/06-target-file-fsync-failure
  unlink_failure_before_removal: fixtures/07-unlink-failure-before-removal
  rollback_failure: fixtures/08-rollback-failure
  parent_directory_fsync_failure: fixtures/09-parent-directory-fsync-failure
  final_target_hash_failure: fixtures/10-final-target-hash-failure
  final_target_metadata_failure: fixtures/11-final-target-metadata-failure
  displaced_absence_failure: fixtures/12-displaced-absence-failure
  temporary_absence_failure: fixtures/13-temporary-absence-failure
scenario_count: 14
```

The predecessor matrix, metadata manifest, atomic swap, writer binding,
deterministic fault seam, ACL/xattr evidence restrictions, and rollback
semantics remain unchanged. Post-commit failures may not claim rollback.

## Stop and pass rules

```yaml
stop_on:
  - any_input_identity_mismatch
  - any_root_pre_state_mismatch
  - any_permission_or_parent_identity_mismatch
  - any_unexpected_entry_or_output
  - any_unbound_fault_or_writer_result
  - any_unknown_scenario_result
  - any_write_outside_bound_paths
  - any_failure_after_partial_state
action_on_stop: BLOCKED_FAIL_CLOSED
retry: forbidden
cleanup: forbidden

pass_result: PASS_BINDING_PACKAGE_COMMIT_RETAIN_CAPABILITY_PROVEN
pass_effect:
  binding_package_rebuild_retry_authorized: true
  binding_package_mutation: false
  phase_1_execution_authorized: false
  b1_rerun_authorized: false
  runtime_integration: false
```

This envelope is ready for a separate named-human execution authorization;
its creation and R3 build do not authorize fixture execution.
