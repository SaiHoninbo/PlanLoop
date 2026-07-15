# PLANLOOP_LOCAL_CODEX_MCP_COMMIT_RETAIN_WRITER_FIXTURE_PROOF_R8_EXECUTION_AUTHORIZATION_ENVELOPE

```yaml
artifact: PLANLOOP_R8_COMMIT_RETAIN_WRITER_FIXTURE_PROOF_EXECUTION_ENVELOPE
formal_state: FIXTURE_PROOF_R8_EXECUTION_ENVELOPE_DEFINED_NOT_AUTHORIZED
execution_authorized: false
fixture_root_created: false
writer_binary_executed: false
evidence_created: false
phase_1_execution_authorized: false
b1_rerun_authorized: false
automatic_retry: false
cleanup: false
```

## Immutable R8 build binding

```yaml
r8_source_fix_envelope:
  path: docs/superpowers/specs/2026-07-13-local-codex-mcp-commit-retain-writer-fixture-proof-r8-fstatat64-source-fix-rebind-envelope.md
  byte_length: 5226
  sha256: b8b7c1955064db02030939152a5886cec01742e7d6e589f312848737fc571626

source_set:
  controller_source_sha256: 6813ba0b1b3897f44294f31a500ffc3597e253f1b740aa23156d9bfb10440a94
  fault_source_sha256: c188bd22cbb23448355babe20910a386686c463f7f918ee60cde2e6dcc389e30
  fault_source_byte_length: 3616

build_attestation:
  path: /private/tmp/planloop-commit-retain-fixture-proof-controller-build.20260713-r8/evidence/r8-controller-build-attestation.json
  byte_length: 3535
  sha256: f111437b24671bf604a4d998a2221651b3677eb2bb9fd4ccde790c5251701a43

controller_binary:
  path: /private/tmp/planloop-commit-retain-fixture-proof-controller-build.20260713-r8/bin/fixture-proof-controller
  byte_length: 54536
  sha256: 07ef493d7f42d25a20f2c29cafd68ef9ba586dc2dca14059d0a63f22eb0fa127
  device: 16777231
  inode: 164954489
  mode: "0755"

fault_shim:
  path: /private/tmp/planloop-commit-retain-fixture-proof-controller-build.20260713-r8/bin/fault-injection-shim.dylib
  byte_length: 50936
  sha256: f6096b0c7622d128bf1e9eab6b279c2900d0aa4932abe47e7806e2b2315d38aa
  device: 16777231
  inode: 164954521
  mode: "0755"

writer_binary:
  path: /private/tmp/planloop-commit-retain-writer-build.20260712/bin/commit-retain-writer
  byte_length: 35864
  sha256: 0937fa39135025bf1e7d8a42ff2c36e6c900056f1e00d5df8675741891a99815

compiler:
  realpath: /usr/bin/clang
  sha256: a19f4c6c0345bf6066c1efee5aa9e19c97ed887c8c285f0b0b0cdc75d2a48b50
```

## Exact R8 capsule

```yaml
build_root: /private/tmp/planloop-commit-retain-fixture-proof-controller-build.20260713-r8
fixture_root_base: /private/tmp/planloop-commit-retain-writer-fixture-proof.20260713-r8
fixtures_directory: /private/tmp/planloop-commit-retain-writer-fixture-proof.20260713-r8/fixtures
evidence_root: /private/tmp/planloop-commit-retain-writer-fixture-proof.20260713-r8/evidence
temporary_controller_root: /private/tmp/planloop-commit-retain-fixture-proof-controller-build.20260713-r8/controller-tmp
all_bound_roots_pre_state: ABSENT
```

The controller invocation, compiler argv, environment, 14-scenario matrix,
four evidence outputs, permissions, and stop conditions are inherited only
from the R7 exact envelope after exact revalidation; no R7 path or output is
reused. R7 roots remain immutable history.

```yaml
allowed:
  - build_controller
  - build_fault_shim
  - attest_build
  - execute_exact_14_scenario_matrix
  - create_exact_four_evidence_outputs
  - verify_final_closeout

forbidden:
  - execute_any_unbound_procedure
  - layout
  - B1
  - Codex
  - MCP
  - Adapter
  - product_repo_mutation
  - git_mutation
  - network
  - cleanup
  - retry
  - scope_expansion
```

```yaml
pass_result: PASS_R8_FIXTURE_PROOF_CAPABILITY_PROVEN
pass_effect:
  phase_0b: PASS_CLOSED
  phase_0c_readiness: READY_NOT_AUTHORIZED
  phase_1_execution_authorized: false
  b1_rerun_authorized: false
  runtime_integration: false
```

Any identity, source delta, root pre-state, compile, scenario, evidence or
closeout mismatch must stop with
`BLOCKED_R8_SOURCE_OR_FIXTURE_FAILURE`, preserving all partial R8 state.
