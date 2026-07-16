# PLANLOOP_LOCAL_CODEX_MCP_COMMIT_RETAIN_WRITER_FIXTURE_PROOF_R7_EXECUTION_AUTHORIZATION_ENVELOPE

```yaml
artifact: PLANLOOP_R7_COMMIT_RETAIN_WRITER_FIXTURE_PROOF_EXECUTION_ENVELOPE
formal_state: FIXTURE_PROOF_R7_EXECUTION_ENVELOPE_DEFINED_NOT_AUTHORIZED
execution_authorized: false
fixture_root_created: false
writer_binary_executed: false
evidence_created: false
phase_1_execution_authorized: false
b1_rerun_authorized: false
automatic_retry: false
cleanup: false
```

## Immutable R7 build binding

```yaml
r7_source_fix_envelope:
  path: docs/superpowers/specs/2026-07-13-local-codex-mcp-commit-retain-writer-fixture-proof-r7-fault-shim-source-fix-rebind-envelope.md
  byte_length: 3775
  sha256: 306a0c5f51d620ceed28174b1571c2115cf2e026c22e8ff9990fdc20c3c7c771

r7_build_attestation:
  path: /private/tmp/planloop-commit-retain-fixture-proof-controller-build.20260713-r7/evidence/r7-controller-build-attestation.json
  byte_length: 3536
  sha256: d998151864c49b298515b16aa05b6014739e080f197f1f0d66b75c61ad8593fd
  result: PASS_R7_FAULT_SHIM_SOURCE_REBOUND_AND_BUILT

controller_source:
  path: /private/tmp/planloop-commit-retain-fixture-proof-controller-build.20260713-r7/src/fixture-proof-controller.c
  byte_length: 51802
  sha256: 598f63e797a0aa37a8edd8e58474f338a7c85bfa7b18d1b3d33d3623d0183fb7

controller_binary:
  path: /private/tmp/planloop-commit-retain-fixture-proof-controller-build.20260713-r7/bin/fixture-proof-controller
  byte_length: 54536
  sha256: 8208dbb2735125302f27e81cad8ce6f1456d94e678b1c0e8f7b1702746cc0389
  device: 16777231
  inode: 164949372
  mode: "0755"

fault_shim:
  path: /private/tmp/planloop-commit-retain-fixture-proof-controller-build.20260713-r7/bin/fault-injection-shim.dylib
  byte_length: 50936
  sha256: 0f5a0de096fe8e374f96cd307c4bc637745bfd58d0d8c5a8f8372aec9b75547f
  device: 16777231
  inode: 164949408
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
fixture_root_base: /private/tmp/planloop-commit-retain-writer-fixture-proof.20260713-r7
fixtures_directory: /private/tmp/planloop-commit-retain-writer-fixture-proof.20260713-r7/fixtures
evidence_root: /private/tmp/planloop-commit-retain-writer-fixture-proof.20260713-r7/evidence
temporary_controller_root: /private/tmp/planloop-commit-retain-writer-fixture-proof.20260713-r7/controller-tmp
required_pre_state: ALL_ABSENT
symlink_at_bound_path: forbidden

controller_invocation:
  argv:
    - /private/tmp/planloop-commit-retain-fixture-proof-controller-build.20260713-r7/bin/fixture-proof-controller
  argc: 1
  cwd: /private/tmp/planloop-commit-retain-fixture-proof-controller-build.20260713-r7
  inherited_environment: forbidden
  network: forbidden
```

The fixed matrix contains exactly 14 independent scenarios. Only the bound
fixture/evidence paths and these four evidence outputs may be created:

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
action_on_stop: BLOCKED_FAIL_CLOSED_AND_PROCESS_CONTAINMENT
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
