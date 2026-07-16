# PLANLOOP_LOCAL_CODEX_MCP_COMMIT_RETAIN_WRITER_FIXTURE_PROOF_R5_EXECUTION_AUTHORIZATION_ENVELOPE

```yaml
artifact: PLANLOOP_R5_COMMIT_RETAIN_WRITER_FIXTURE_PROOF_EXECUTION_ENVELOPE
formal_state: FIXTURE_PROOF_R5_EXECUTION_ENVELOPE_DEFINED_NOT_AUTHORIZED
execution_authorized: false
fixture_root_created: false
writer_binary_executed: false
evidence_created: false
phase_1_execution_authorized: false
b1_rerun_authorized: false
automatic_retry: false
cleanup: false
```

## Immutable build binding

```yaml
r5_source_fix_envelope:
  path: docs/superpowers/specs/2026-07-13-local-codex-mcp-commit-retain-writer-fixture-proof-r5-xattr-source-fix-rebind-envelope.md
  byte_length: 3833
  sha256: a2286dc02c5bbd3eefa0aa946f826386587445c87f7541a53fe883ea3f7c2e3c

r5_build_attestation:
  path: /private/tmp/planloop-commit-retain-fixture-proof-controller-build.20260713-r5/evidence/r5-controller-build-attestation.json
  byte_length: 3437
  sha256: 6904f4032cdeb5be339a99bc4563cb527693eddeb8172779c7481be813598d5f
  result: PASS_R5_XATTR_SOURCE_REBOUND_AND_BUILT

controller_source:
  path: /private/tmp/planloop-commit-retain-fixture-proof-controller-build.20260713-r5/src/fixture-proof-controller.c
  byte_length: 51802
  sha256: da03ae718369ec945ae0eabd5085a3b9ec6f8485828167e09804f9a41f8e0cd2
  mode: "0600"

controller_binary:
  path: /private/tmp/planloop-commit-retain-fixture-proof-controller-build.20260713-r5/bin/fixture-proof-controller
  byte_length: 54536
  sha256: 69c995804c2b8ab333fa9b1ac9fcbdb9235c9bfd85deb7ec037a5fba1adea812
  device: 16777231
  inode: 164940185
  mode: "0755"

fault_shim:
  path: /private/tmp/planloop-commit-retain-fixture-proof-controller-build.20260713-r5/bin/fault-injection-shim.dylib
  byte_length: 51240
  sha256: 5b31cf37d2fddb3cac971bf6cd2d9aaa59b143210e7251f2622594f18cb4da75
  device: 16777231
  inode: 164940219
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
fixture_root_base: /private/tmp/planloop-commit-retain-writer-fixture-proof.20260713-r5
fixtures_directory: /private/tmp/planloop-commit-retain-writer-fixture-proof.20260713-r5/fixtures
evidence_root: /private/tmp/planloop-commit-retain-writer-fixture-proof.20260713-r5/evidence
temporary_controller_root: /private/tmp/planloop-commit-retain-writer-fixture-proof.20260713-r5/controller-tmp
required_pre_state: ALL_ABSENT
symlink_at_bound_path: forbidden

controller_invocation:
  argv:
    - /private/tmp/planloop-commit-retain-fixture-proof-controller-build.20260713-r5/bin/fixture-proof-controller
  argc: 1
  cwd: /private/tmp/planloop-commit-retain-fixture-proof-controller-build.20260713-r5
  inherited_environment: forbidden
  network: forbidden
```

The fixed matrix contains exactly 14 independent scenarios: success,
target/displaced drift, target/displaced symlink replacement, no-clobber,
target fsync, unlink, rollback, parent fsync, final hash, final metadata,
displaced absence, and temporary absence failures. It must not be reduced or
merged. The controller may create only the bound fixture/evidence paths.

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
  - any_partial_failure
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

This envelope is ready for a separate named-human authorization. It does not
authorize itself merely because the R5 build passed.
