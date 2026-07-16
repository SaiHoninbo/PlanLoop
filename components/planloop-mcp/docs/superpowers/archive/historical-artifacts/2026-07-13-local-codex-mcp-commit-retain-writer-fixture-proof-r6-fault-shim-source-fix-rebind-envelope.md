# PLANLOOP_LOCAL_CODEX_MCP_COMMIT_RETAIN_WRITER_FIXTURE_PROOF_R6_FAULT_SHIM_SOURCE_FIX_REBIND_ENVELOPE

```yaml
artifact: PLANLOOP_R6_FAULT_SHIM_SOURCE_FIX_REBIND_ENVELOPE
formal_state: R6_FAULT_SHIM_SOURCE_FIX_DEFINED_NOT_AUTHORIZED
supersedes:
  r5_execution_envelope:
    path: docs/superpowers/specs/2026-07-13-local-codex-mcp-commit-retain-writer-fixture-proof-r5-execution-authorization-envelope.md
    byte_length: 4355
    sha256: 15219d0effc84d18672de7d9395930a54953e19dee67ff2dc7215757cca39bd6
  r5_partial_root:
    path: /private/tmp/planloop-commit-retain-writer-fixture-proof.20260713-r5
    state: PRESERVED_IMMUTABLE_HUNG_RUN_HISTORY
    cleanup: forbidden
    reuse: forbidden
source_fix_authorized: false
build_authorized: false
fixture_execution_authorized: false
automatic_retry: false
```

## R5 failure diagnosis

R5 was stopped after sampling showed recursive fault-shim startup behavior:

```yaml
failure:
  process: commit-retain-writer
  stack_pattern: fixture_fault_read -> should_fail -> libxpc_startup_read -> fixture_fault_read
  result: BLOCKED_RUNTIME_HANG_CONTAINED
  controller_and_writer_terminated: true
  scenario_count: 0
  partial_root: PRESERVE_AS_IS
```

The fault shim's `read` interposer calls `dlsym(RTLD_NEXT, "read")` on its
first pass-through read. dyld/libxpc startup can itself read before that
symbol resolution completes, recursively re-entering the interposer. The
minimal bounded fix is to use direct `syscall(SYS_read, ...)` for the
pass-through path. Fault injection remains controlled by `should_fail()`.

## Exact R6 source binding

```yaml
controller_source_preimage:
  path: /private/tmp/planloop-commit-retain-fixture-proof-controller-build.20260713-r5/src/fixture-proof-controller.c
  byte_length: 51802
  sha256: da03ae718369ec945ae0eabd5085a3b9ec6f8485828167e09804f9a41f8e0cd2

controller_source_postimage:
  path: /private/tmp/planloop-commit-retain-fixture-proof-controller-build.20260713-r6/src/fixture-proof-controller.c
  expected_byte_length: 51802
  expected_sha256: d4c168cfd80127607435edc5dce702bc40438e9618fa165a0517ed96a742d47e
  path_substitutions: 9

fault_source_preimage:
  path: /private/tmp/planloop-commit-retain-fixture-proof-controller-build.20260713-r5/src/fault-injection-shim.c
  byte_length: 4394
  sha256: 73dbb61a27a555c3c3b428178498486e21912de690282d72f879275ca6c9570a

fault_source_postimage:
  path: /private/tmp/planloop-commit-retain-fixture-proof-controller-build.20260713-r6/src/fault-injection-shim.c
  expected_byte_length: 4262
  expected_sha256: b9b80e2e911e76955061ca43569f2b700dc1f3a77cc8fa12178e0efed9feedb4
  exact_replacement:
    old: |
      static ssize_t (*real_read)(int, void *, size_t);
      if (real_read == NULL) real_read = (ssize_t (*)(int, void *, size_t))dlsym(RTLD_NEXT, "read");
      return real_read(fd, buffer, length);
    new: |
      return (ssize_t)syscall(SYS_read, fd, buffer, length);
  replacement_count: 1
  freeform_editing: forbidden
  post_compile_patch: forbidden
  all_other_fault_bytes_match: required
```

## R6 roots and scope

```yaml
build_root:
  path: /private/tmp/planloop-commit-retain-fixture-proof-controller-build.20260713-r6
  pre_state: ABSENT

fixture_root:
  path: /private/tmp/planloop-commit-retain-writer-fixture-proof.20260713-r6
  pre_state: ABSENT
  execution_in_this_lane: forbidden

immutable_inputs:
  writer_binary: /private/tmp/planloop-commit-retain-writer-build.20260712/bin/commit-retain-writer
  writer_sha256: 0937fa39135025bf1e7d8a42ff2c36e6c900056f1e00d5df8675741891a99815
  compiler: /usr/bin/clang
  compiler_sha256: a19f4c6c0345bf6066c1efee5aa9e19c97ed887c8c285f0b0b0cdc75d2a48b50
```

R6 may materialize the exact controller/fault sources, build both binaries,
and produce deterministic static-review/build-attestation evidence. It may
not execute any binary, create fixtures, modify R5 partial state, use Git or
network, clean up, or retry R5.

```yaml
pass_result: PASS_R6_FAULT_SHIM_SOURCE_REBOUND_AND_BUILT
next_required: NEW_R6_FIXTURE_PROOF_EXECUTION_ENVELOPE
```
