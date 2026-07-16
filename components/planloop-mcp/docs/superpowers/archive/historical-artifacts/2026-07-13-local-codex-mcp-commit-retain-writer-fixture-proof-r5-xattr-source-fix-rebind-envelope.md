# PLANLOOP_LOCAL_CODEX_MCP_COMMIT_RETAIN_WRITER_FIXTURE_PROOF_R5_XATTR_SOURCE_FIX_REBIND_ENVELOPE

```yaml
artifact: PLANLOOP_R5_XATTR_SOURCE_FIX_REBIND_ENVELOPE
formal_state: R5_XATTR_SOURCE_FIX_DEFINED_NOT_AUTHORIZED
supersedes:
  r4_envelope:
    path: docs/superpowers/specs/2026-07-13-local-codex-mcp-commit-retain-writer-fixture-proof-r4-xattr-source-fix-rebind-envelope.md
    byte_length: 3965
    sha256: c9f584036c407fafcdd4562b9db58b0ccaee09a1fc31ed0746a09ac30749df53
  r4_partial_root:
    path: /private/tmp/planloop-commit-retain-fixture-proof-controller-build.20260713-r4
    state: PRESERVED_IMMUTABLE_BUILD_FAILURE
    reuse: forbidden
    cleanup: forbidden
source_fix_authorized: false
build_authorized: false
fixture_execution_authorized: false
automatic_retry: false
```

## R4 failure diagnosis

R4 correctly identified the xattr API issue but produced a three-argument
`flistxattr` call. The SDK contract requires four arguments:

```yaml
failure:
  compiler: /usr/bin/clang
  result: BLOCKED_R4_SOURCE_BUILD
  error: flistxattr_expected_4_arguments_received_3
  compile_error_count: 4
  fixture_execution: false
  partial_build_root: PRESERVE_AS_IS
```

R5 replaces the fourth argument with integer `0`; it does not remove the
argument. This is the only xattr-call correction.

## Exact R5 source binding

```yaml
preimage:
  path: /private/tmp/planloop-commit-retain-fixture-proof-controller-build.20260713-r3/src/fixture-proof-controller.c
  byte_length: 51854
  sha256: 40cbc478633985ef7bd954f42e0dbb26ffc85e9aa0ed8b1a740389a972a4873c

postimage:
  path: /private/tmp/planloop-commit-retain-fixture-proof-controller-build.20260713-r5/src/fixture-proof-controller.c
  expected_byte_length: 51802
  expected_sha256: da03ae718369ec945ae0eabd5085a3b9ec6f8485828167e09804f9a41f8e0cd2
  materialized: false

permitted_delta:
  path_substitutions:
    count: 9
    from_controller_root: /private/tmp/planloop-commit-retain-fixture-proof-controller-build.20260713-r3
    to_controller_root: /private/tmp/planloop-commit-retain-fixture-proof-controller-build.20260713-r5
    from_fixture_root: /private/tmp/planloop-commit-retain-writer-fixture-proof.20260713-r3
    to_fixture_root: /private/tmp/planloop-commit-retain-writer-fixture-proof.20260713-r5
  xattr_flag_replacements:
    count: 4
    old_forms:
      - ", XATTR_NOFOLLOW);"
      - ", XATTR_NOFOLLOW) != names_length"
    new_forms:
      - ", 0);"
      - ", 0) != names_length"
  freeform_editing: forbidden
  broad_replacement: forbidden
  source_normalization: forbidden
  post_compile_patch: forbidden
  all_other_source_bytes_match: required
```

## Immutable inputs and R5 roots

```yaml
fault_source:
  path: /private/tmp/planloop-commit-retain-fixture-proof-controller-build.20260713-r3/src/fault-injection-shim.c
  byte_length: 4394
  sha256: 73dbb61a27a555c3c3b428178498486e21912de690282d72f879275ca6c9570a
  modification: forbidden

writer_binary:
  path: /private/tmp/planloop-commit-retain-writer-build.20260712/bin/commit-retain-writer
  byte_length: 35864
  sha256: 0937fa39135025bf1e7d8a42ff2c36e6c900056f1e00d5df8675741891a99815
  device: 16777231
  inode: 162316995
  mode: "0755"
  modification: forbidden

build_root:
  path: /private/tmp/planloop-commit-retain-fixture-proof-controller-build.20260713-r5
  pre_state: ABSENT

fixture_root:
  path: /private/tmp/planloop-commit-retain-writer-fixture-proof.20260713-r5
  pre_state: ABSENT
  execution_in_source_fix_lane: forbidden
```

R5 may materialize the exact source/fault inputs, build the controller and
fault shim, and write deterministic build evidence. It may not execute any
binary, create fixtures, modify R3/R4 partial roots, or alter product repos.

```yaml
pass_result: PASS_R5_XATTR_SOURCE_REBOUND_AND_BUILT
next_required: NEW_R5_FIXTURE_PROOF_EXECUTION_ENVELOPE
```
