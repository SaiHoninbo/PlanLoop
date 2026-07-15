# PLANLOOP_LOCAL_CODEX_MCP_COMMIT_RETAIN_WRITER_FIXTURE_PROOF_R10_EXECUTION_AUTHORIZATION_ENVELOPE

```yaml
artifact: PLANLOOP_R10_CONTROLLER_AND_WRITER_FIXTURE_PROOF_EXECUTION_ENVELOPE
formal_state: R10_CONTROLLER_AND_WRITER_EXECUTION_DEFINED_NOT_AUTHORIZED
execution_authorized: false
automatic_retry: false
cleanup: false
phase_1_execution_authorized: false
b1_rerun_authorized: false
```

```yaml
controller_rebind_envelope:
  path: docs/superpowers/specs/2026-07-13-local-codex-mcp-commit-retain-writer-fixture-proof-r10-controller-writer-rebind-envelope.md
  byte_length: 2699
  sha256: 63e12d2af27bfdb333d2864c717ab39e7b61c088f5f86b2e1a72967c748536cb

controller_build_root: /private/tmp/planloop-commit-retain-fixture-proof-controller-build.20260713-r10
fixture_root_base: /private/tmp/planloop-commit-retain-writer-fixture-proof.20260713-r10
fixtures_directory: /private/tmp/planloop-commit-retain-writer-fixture-proof.20260713-r10/fixtures
evidence_root: /private/tmp/planloop-commit-retain-writer-fixture-proof.20260713-r10/evidence
temporary_controller_root: /private/tmp/planloop-commit-retain-fixture-proof-controller-build.20260713-r10/controller-tmp
all_bound_roots_pre_state: ABSENT

controller_source_sha256: 02d57193007928c35421c6ba3cf659cf151b7de8cad23065fec7f5de41f74c22
fault_source_sha256: c188bd22cbb23448355babe20910a386686c463f7f918ee60cde2e6dcc389e30
writer_binary_sha256: 0b583e6057e9a2a4e1996ec105ea037e6894155016cf7c6958e181075da8d467
writer_binary_inode: 164957815

build_attestation:
  path: /private/tmp/planloop-commit-retain-fixture-proof-controller-build.20260713-r10/evidence/r10-controller-build-attestation.json
  byte_length: 3612
  sha256: b3fd466e7568bd96180f2210448a63705c6061fb67351834795698ee69706596

controller_binary:
  byte_length: 54536
  sha256: f2ca7a3c479cb6ef55a43b22dce595115b1e7cbc7b006a6941f1d1fead100ae3
  device: 16777231
  inode: 164958807
  mode: "0755"

fault_shim:
  byte_length: 50936
  sha256: f3d377d2dffac842d631b4f008414bc3d55f2f6cbcfccd44e13d3b6fe7c605f9
  device: 16777231
  inode: 164958861
  mode: "0755"
```

The exact compiler argv, environment, 14 scenarios and four evidence outputs
are inherited only after fresh R10 identity validation. The run may build and
execute only this fixed capsule. It cannot authorize layout, B1, or any
product integration.

Success:

```yaml
result: PASS_R10_WRITER_XATTR_FIX_AND_FIXTURE_PROOF_CAPABILITY_PROVEN
phase_0b: PASS_CLOSED
phase_0c_readiness: READY_NOT_AUTHORIZED
phase_1_execution_authorized: false
b1_rerun_authorized: false
```

Any mismatch or partial failure must stop with
`BLOCKED_R10_CONTROLLER_WRITER_OR_FIXTURE_FAILURE`, preserving all R10 state.
