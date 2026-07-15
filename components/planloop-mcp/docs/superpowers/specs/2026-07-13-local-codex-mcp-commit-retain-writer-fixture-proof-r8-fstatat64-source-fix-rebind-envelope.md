# PLANLOOP_LOCAL_CODEX_MCP_COMMIT_RETAIN_WRITER_FIXTURE_PROOF_R8_FSTATAT64_SOURCE_FIX_REBIND_ENVELOPE

```yaml
artifact: PLANLOOP_R8_FAULT_SHIM_FSTATAT64_SOURCE_FIX_REBIND_ENVELOPE
formal_state: R8_FAULT_SHIM_SOURCE_FIX_DEFINED_NOT_AUTHORIZED
supersedes:
  r7_execution_envelope:
    path: docs/superpowers/specs/2026-07-13-local-codex-mcp-commit-retain-writer-fixture-proof-r7-execution-authorization-envelope.md
    byte_length: 4033
    sha256: 435e1f8cd3591ea06dbab5daa533b646f6756c3f5a881e4666317decfcb4d9a2
  r7_fixture_root:
    path: /private/tmp/planloop-commit-retain-writer-fixture-proof.20260713-r7
    state: PRESERVED_IMMUTABLE_BLOCKED_FAIL_CLOSED_HISTORY
    cleanup: forbidden
    reuse: forbidden
source_fix_authorized: false
build_authorized: false
fixture_execution_authorized: false
automatic_retry: false
```

## R7 diagnosis

R7 completed all 14 scenarios but every writer invocation exited with status 2
and no scenario passed. The retained R7 fixture state shows the candidate and
preimage have matching mode, uid, gid, flags, ACL absence and xattr values;
therefore the failure is not the writer metadata-policy comparison.

The R7 shim forwards `fstatat` through `syscall(SYS_fstatat, ...)`. On the
bound Darwin SDK, `SYS_fstatat` and `SYS_fstatat64` are distinct ABI entries,
while the writer and shim use `struct stat`, requiring the 64-bit entry. The
R8 correction is a Darwin ABI correction, not a policy relaxation.

```yaml
r7_result:
  scenario_count: 14
  all_required_scenarios_present: true
  all_required_scenarios_passed: false
  closeout: BLOCKED_FAIL_CLOSED
  mutation_outside_r7_fixture_root: false

r8_source_delta:
  file: fault-injection-shim.c
  exact_replacement_count: 1
  predecessor_bytes: "syscall(SYS_fstatat, fd, name, state, flags)"
  replacement_bytes: "syscall(SYS_fstatat64, fd, name, state, flags)"
  all_other_bytes_match: required
  warning_policy_change: forbidden
  fault_plan_semantics_change: forbidden
```

## Exact source identities

```yaml
controller_source_preimage:
  path: /private/tmp/planloop-commit-retain-fixture-proof-controller-build.20260713-r7/src/fixture-proof-controller.c
  byte_length: 51802
  sha256: 598f63e797a0aa37a8edd8e58474f338a7c85bfa7b18d1b3d33d3623d0183fb7

controller_source_postimage:
  path: /private/tmp/planloop-commit-retain-fixture-proof-controller-build.20260713-r8/src/fixture-proof-controller.c
  byte_length: 51802
  sha256: 6813ba0b1b3897f44294f31a500ffc3597e253f1b740aa23156d9bfb10440a94
  path_replacement: "20260713-r7 -> 20260713-r8"
  path_replacement_count: 9
  all_other_bytes_match: true

fault_source_preimage:
  path: /private/tmp/planloop-commit-retain-fixture-proof-controller-build.20260713-r7/src/fault-injection-shim.c
  byte_length: 3614
  sha256: 935f50b4572e73316faa17cd10176bbc6e7fdf302f8f26df81dbdd7e152e23b9

fault_source_postimage:
  path: /private/tmp/planloop-commit-retain-fixture-proof-controller-build.20260713-r8/src/fault-injection-shim.c
  expected_byte_length: 3616
  expected_sha256: c188bd22cbb23448355babe20910a386686c463f7f918ee60cde2e6dcc389e30
  replacement_count: 1
  freeform_editing: forbidden
  post_compile_patch: forbidden

writer_binary:
  path: /private/tmp/planloop-commit-retain-writer-build.20260712/bin/commit-retain-writer
  byte_length: 35864
  sha256: 0937fa39135025bf1e7d8a42ff2c36e6c900056f1e00d5df8675741891a99815
  device: 16777231
  inode: 162316995
  mode: "0755"

compiler:
  realpath: /usr/bin/clang
  sha256: a19f4c6c0345bf6066c1efee5aa9e19c97ed887c8c285f0b0b0cdc75d2a48b50
```

## Root separation

```yaml
predecessor_r7_build_root:
  path: /private/tmp/planloop-commit-retain-fixture-proof-controller-build.20260713-r7
  mutation: forbidden
  cleanup: forbidden

predecessor_r7_fixture_root:
  path: /private/tmp/planloop-commit-retain-writer-fixture-proof.20260713-r7
  mutation: forbidden
  cleanup: forbidden

r8_build_root:
  path: /private/tmp/planloop-commit-retain-fixture-proof-controller-build.20260713-r8
  pre_state: ABSENT
  symlink: forbidden

r8_fixture_root:
  path: /private/tmp/planloop-commit-retain-writer-fixture-proof.20260713-r8
  pre_state: ABSENT
  symlink: forbidden
```

## Bounded action

The only source mutation is materializing the R7 controller source unchanged
and the fault shim with the one exact `SYS_fstatat` to `SYS_fstatat64`
replacement. The next bounded run may compile the controller and shim, then
execute the fixed 14-scenario fixture matrix with the already-bound writer.

```yaml
allowed:
  - materialize_exact_r8_sources
  - compile_controller_with_existing_exact_argv
  - compile_fault_shim_with_existing_exact_argv
  - attest_source_and_binary_identities
  - execute_fixed_14_scenario_fixture_matrix
  - write_bound_four_evidence_outputs
  - verify_closeout

forbidden:
  - modify_r7_roots
  - modify_product_repositories
  - git_mutation
  - network
  - layout
  - B1
  - Codex
  - MCP
  - Adapter
  - arbitrary_procedure
  - automatic_retry
  - cleanup
  - scope_expansion
```

Success may only report controller/fault build PASS, all 14 fixture scenarios
PASS, and `Phase_0C: READY_NOT_AUTHORIZED`. Any mismatch or partial failure
must preserve R8 evidence and report `BLOCKED_R8_SOURCE_OR_FIXTURE_FAILURE`.
