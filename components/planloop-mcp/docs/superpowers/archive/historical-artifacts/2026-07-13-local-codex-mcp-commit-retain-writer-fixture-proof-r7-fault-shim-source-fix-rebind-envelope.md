# PLANLOOP_LOCAL_CODEX_MCP_COMMIT_RETAIN_WRITER_FIXTURE_PROOF_R7_FAULT_SHIM_SOURCE_FIX_REBIND_ENVELOPE

```yaml
artifact: PLANLOOP_R7_FAULT_SHIM_SOURCE_FIX_REBIND_ENVELOPE
formal_state: R7_FAULT_SHIM_SOURCE_FIX_DEFINED_NOT_AUTHORIZED
supersedes:
  r6_execution_envelope:
    path: docs/superpowers/specs/2026-07-13-local-codex-mcp-commit-retain-writer-fixture-proof-r6-execution-authorization-envelope.md
    byte_length: 4207
    sha256: ef65535832b1563f9d8c5998581314de37b2db1a1ff721aa06bf5e4f8274b72e
  r6_partial_root:
    path: /private/tmp/planloop-commit-retain-writer-fixture-proof.20260713-r6
    state: PRESERVED_IMMUTABLE_HUNG_RUN_HISTORY
    cleanup: forbidden
    reuse: forbidden
source_fix_authorized: false
build_authorized: false
fixture_execution_authorized: false
automatic_retry: false
```

## R6 failure diagnosis

R6 removed recursive `read` resolution, but the same unsafe first-call
`dlsym(RTLD_NEXT, ...)` pattern remains in `fsync`, `unlinkat`, `fstatat`, and
`renameatx_np`. Sampling showed the next recursion at `fstatat`.

```yaml
failure:
  process: commit-retain-writer
  stack_pattern: fixture_fault_fstatat -> should_fail -> loader_or_runtime_fstatat -> fixture_fault_fstatat
  result: BLOCKED_RUNTIME_HANG_CONTAINED
  controller_and_writer_terminated: true
  scenario_count: 0
  partial_root: PRESERVE_AS_IS
```

R7 removes all remaining pass-through `dlsym` calls and uses the bound Darwin
syscalls for the four interposed operations. Fault injection remains in
`should_fail()` before each direct syscall.

## Exact R7 source binding

```yaml
controller_source_preimage:
  path: /private/tmp/planloop-commit-retain-fixture-proof-controller-build.20260713-r6/src/fixture-proof-controller.c
  byte_length: 51802
  sha256: d4c168cfd80127607435edc5dce702bc40438e9618fa165a0517ed96a742d47e

controller_source_postimage:
  path: /private/tmp/planloop-commit-retain-fixture-proof-controller-build.20260713-r7/src/fixture-proof-controller.c
  expected_byte_length: 51802
  expected_sha256: 598f63e797a0aa37a8edd8e58474f338a7c85bfa7b18d1b3d33d3623d0183fb7
  path_substitutions: 9

fault_source_preimage:
  path: /private/tmp/planloop-commit-retain-fixture-proof-controller-build.20260713-r6/src/fault-injection-shim.c
  byte_length: 4262
  sha256: b9b80e2e911e76955061ca43569f2b700dc1f3a77cc8fa12178e0efed9feedb4

fault_source_postimage:
  path: /private/tmp/planloop-commit-retain-fixture-proof-controller-build.20260713-r7/src/fault-injection-shim.c
  expected_byte_length: 3614
  expected_sha256: 935f50b4572e73316faa17cd10176bbc6e7fdf302f8f26df81dbdd7e152e23b9
  direct_syscall_replacements: 4
  replacements:
    - dlsym_RTLD_NEXT_fsync_to_syscall_SYS_fsync
    - dlsym_RTLD_NEXT_unlinkat_to_syscall_SYS_unlinkat
    - dlsym_RTLD_NEXT_fstatat_to_syscall_SYS_fstatat
    - dlsym_RTLD_NEXT_renameatx_np_to_syscall_SYS_renameatx_np
  freeform_editing: forbidden
  post_compile_patch: forbidden
  all_other_fault_bytes_match: required
```

## R7 roots and scope

```yaml
build_root:
  path: /private/tmp/planloop-commit-retain-fixture-proof-controller-build.20260713-r7
  pre_state: ABSENT

fixture_root:
  path: /private/tmp/planloop-commit-retain-writer-fixture-proof.20260713-r7
  pre_state: ABSENT
  execution_in_source_fix_lane: forbidden

immutable_writer_sha256: 0937fa39135025bf1e7d8a42ff2c36e6c900056f1e00d5df8675741891a99815
compiler_sha256: a19f4c6c0345bf6066c1efee5aa9e19c97ed887c8c285f0b0b0cdc75d2a48b50
```

R7 may materialize the exact sources, build both binaries, and produce build
evidence. It may not execute binaries, create fixtures, modify prior partial
roots, use Git/network, clean up, or retry R6.

```yaml
pass_result: PASS_R7_FAULT_SHIM_SOURCE_REBOUND_AND_BUILT
next_required: NEW_R7_FIXTURE_PROOF_EXECUTION_ENVELOPE
```
