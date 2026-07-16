# PLANLOOP_LOCAL_CODEX_MCP_COMMIT_RETAIN_WRITER_FIXTURE_PROOF_R6_EXECUTION_AUTHORIZATION_ENVELOPE

```yaml
artifact: PLANLOOP_R6_COMMIT_RETAIN_WRITER_FIXTURE_PROOF_EXECUTION_ENVELOPE
formal_state: FIXTURE_PROOF_R6_EXECUTION_ENVELOPE_DEFINED_NOT_AUTHORIZED
execution_authorized: false
fixture_root_created: false
writer_binary_executed: false
evidence_created: false
phase_1_execution_authorized: false
b1_rerun_authorized: false
automatic_retry: false
cleanup: false
```

## Immutable R6 build binding

```yaml
r6_source_fix_envelope:
  path: docs/superpowers/specs/2026-07-13-local-codex-mcp-commit-retain-writer-fixture-proof-r6-fault-shim-source-fix-rebind-envelope.md
  byte_length: 4046
  sha256: 339f46555afe48de9f430149d83bd588b8b7200d78260cbf39a3517840a14181

r6_build_attestation:
  path: /private/tmp/planloop-commit-retain-fixture-proof-controller-build.20260713-r6/evidence/r6-controller-build-attestation.json
  byte_length: 3525
  sha256: 2da78df8d86b74edac51ad455c28cfb0c7663cfd8976f0f48513a5d015b310be
  result: PASS_R6_FAULT_SHIM_SOURCE_REBOUND_AND_BUILT

controller_source:
  path: /private/tmp/planloop-commit-retain-fixture-proof-controller-build.20260713-r6/src/fixture-proof-controller.c
  byte_length: 51802
  sha256: d4c168cfd80127607435edc5dce702bc40438e9618fa165a0517ed96a742d47e
  mode: "0600"

controller_binary:
  path: /private/tmp/planloop-commit-retain-fixture-proof-controller-build.20260713-r6/bin/fixture-proof-controller
  byte_length: 54536
  sha256: 158007c4cee83b0622e39e162c33675cc6a0627c50c819716bfc8bb2ee747826
  device: 16777231
  inode: 164946932
  mode: "0755"

fault_shim:
  path: /private/tmp/planloop-commit-retain-fixture-proof-controller-build.20260713-r6/bin/fault-injection-shim.dylib
  byte_length: 51192
  sha256: c018dc5bb62be30379d25793b95827e7c980f335ba1ceabdf84b8b0ba60c3ef7
  device: 16777231
  inode: 164946942
  mode: "0755"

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
fixture_root_base: /private/tmp/planloop-commit-retain-writer-fixture-proof.20260713-r6
fixtures_directory: /private/tmp/planloop-commit-retain-writer-fixture-proof.20260713-r6/fixtures
evidence_root: /private/tmp/planloop-commit-retain-writer-fixture-proof.20260713-r6/evidence
temporary_controller_root: /private/tmp/planloop-commit-retain-writer-fixture-proof.20260713-r6/controller-tmp
required_pre_state: ALL_ABSENT
symlink_at_bound_path: forbidden

controller_invocation:
  argv:
    - /private/tmp/planloop-commit-retain-fixture-proof-controller-build.20260713-r6/bin/fixture-proof-controller
  argc: 1
  cwd: /private/tmp/planloop-commit-retain-fixture-proof-controller-build.20260713-r6
  inherited_environment: forbidden
  network: forbidden
```

The fixed matrix contains exactly 14 independent scenarios and may not be
reduced or merged. Only the bound fixture/evidence paths and four evidence
outputs may be created:

```yaml
evidence_outputs:
  count: 4
  files:
    - fixture-proof-manifest.json
    - static-source-review.json
    - scenario-results.json
    - fixture-proof-closeout.json
  raw_acl_or_xattr_values: forbidden
  raw_source_bytes: forbidden
  unexpected_entries: forbidden
```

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
  - any_partial_failure_or_hang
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

This envelope is ready for the current standing bounded execution policy but
does not grant layout, B1, Codex, MCP, Adapter, or product-repository access.
