# PLANLOOP_LOCAL_CODEX_MCP_COMMIT_RETAIN_WRITER_FIXTURE_PROOF_R4_XATTR_SOURCE_FIX_REBIND_ENVELOPE

```yaml
artifact: PLANLOOP_R4_XATTR_SOURCE_FIX_REBIND_ENVELOPE
formal_state: R4_XATTR_SOURCE_FIX_DEFINED_NOT_AUTHORIZED
supersedes:
  r3_execution_envelope:
    path: docs/superpowers/specs/2026-07-13-local-codex-mcp-commit-retain-writer-fixture-proof-r3-execution-authorization-envelope.md
    byte_length: 6226
    sha256: 6a42acb30f39cc473477f3259999881c1097b63c34384e8b2c4c054de6d12d77
source_fix_authorized: false
build_authorized: false
fixture_execution_authorized: false
automatic_retry: false
cleanup: false
```

## R3 failure diagnosis

R3 passed the ACL boundary but stopped during the first fixture xattr copy:

```yaml
failure:
  result: BLOCKED_FAIL_CLOSED
  operation: list_fixture_xattrs
  errno: EINVAL
  scenario_count: 0
  partial_root: /private/tmp/planloop-commit-retain-writer-fixture-proof.20260713-r3
  partial_root_disposition: PRESERVE_IMMUTABLE
  retry: forbidden
  cleanup: forbidden
```

The bound fixture has a real xattr. Treating `EINVAL` as absent would hide a
real API-contract error. The minimal fix is to call the descriptor-based
`flistxattr` API with flags `0`; descriptor ownership already prevents path
following, so `XATTR_NOFOLLOW` is not passed to that API.

## Exact R4 source binding

```yaml
preimage:
  path: /private/tmp/planloop-commit-retain-fixture-proof-controller-build.20260713-r3/src/fixture-proof-controller.c
  byte_length: 51854
  sha256: 40cbc478633985ef7bd954f42e0dbb26ffc85e9aa0ed8b1a740389a972a4873c

postimage:
  path: /private/tmp/planloop-commit-retain-fixture-proof-controller-build.20260713-r4/src/fixture-proof-controller.c
  expected_byte_length: 51790
  expected_sha256: 22b3da623659b277533c692fe4fa2ba497ef6728054be1c551dee72ad6185a6d
  materialized: false

permitted_delta:
  path_substitutions:
    count: 9
    from_controller_root: /private/tmp/planloop-commit-retain-fixture-proof-controller-build.20260713-r3
    to_controller_root: /private/tmp/planloop-commit-retain-fixture-proof-controller-build.20260713-r4
    from_fixture_root: /private/tmp/planloop-commit-retain-writer-fixture-proof.20260713-r3
    to_fixture_root: /private/tmp/planloop-commit-retain-writer-fixture-proof.20260713-r4
  xattr_flag_removals:
    count: 4
    exact_old_forms:
      - ", XATTR_NOFOLLOW);"
      - ", XATTR_NOFOLLOW) != names_length"
    exact_new_forms:
      - ");"
      - ") != names_length"
  freeform_editing: forbidden
  broad_replacement: forbidden
  source_normalization: forbidden
  post_compile_patch: forbidden
  all_other_source_bytes_match: required
```

## Immutable inputs and R4 roots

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
  path: /private/tmp/planloop-commit-retain-fixture-proof-controller-build.20260713-r4
  pre_state: ABSENT

fixture_root:
  path: /private/tmp/planloop-commit-retain-writer-fixture-proof.20260713-r4
  pre_state: ABSENT
  execution_in_source_fix_lane: forbidden
```

The R4 source-fix lane may materialize the exact postimage, copy the bound
fault source, build both binaries with the existing compiler contract, and
write deterministic static-review/build-attestation evidence. It may not
execute a binary, create fixture roots, modify R3 partial state, modify a
product repository, use Git/network, clean up, or retry.

```yaml
pass_result: PASS_R4_XATTR_SOURCE_FIX_REBOUND_AND_BUILT
next_required: NEW_R4_FIXTURE_PROOF_EXECUTION_ENVELOPE
```
