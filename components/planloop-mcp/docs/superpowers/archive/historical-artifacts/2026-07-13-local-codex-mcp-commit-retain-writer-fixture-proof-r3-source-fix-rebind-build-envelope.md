# PLANLOOP_LOCAL_CODEX_MCP_COMMIT_RETAIN_WRITER_FIXTURE_PROOF_R3_SOURCE_FIX_REBIND_BUILD_ENVELOPE

## Envelope state

```yaml
artifact: PLANLOOP_COMMIT_RETAIN_WRITER_FIXTURE_PROOF_R3_SOURCE_FIX_REBIND_BUILD_ENVELOPE
supersedes:
  r2_execution_envelope:
    path: docs/superpowers/specs/2026-07-13-local-codex-mcp-commit-retain-writer-fixture-proof-r2-execution-authorization-envelope.md
    byte_length: 11684
    sha256: a8837ef955ef767866173fbae39e85f082e020e2bf3e7d2d11de10e1d879c9f3
  r2_partial_root:
    path: /private/tmp/planloop-commit-retain-writer-fixture-proof.20260713-r2
    state: PRESERVED_IMMUTABLE_FAILED_PROOF_HISTORY
    cleanup: forbidden
    reuse: forbidden
formal_state: R3_SOURCE_FIX_REBIND_BUILD_DEFINED_NOT_AUTHORIZED
source_fix_authorized: false
build_authorized: false
fixture_execution_authorized: false
runtime_execution: false
automatic_retry: false
cleanup: false
```

## R2 failure evidence

The R2 controller stopped before the first scenario result. This evidence is
preserved and is not an authorization to reuse the R2 root.

```yaml
r2_failure:
  process_result: BLOCKED_FAIL_CLOSED
  exit_code: 2
  failure: get_fixture_acl:No such file or directory
  scenario_count: 0
  scenario_results:
    path: /private/tmp/planloop-commit-retain-writer-fixture-proof.20260713-r2/evidence/scenario-results.json
    byte_length: 125
    sha256: fcbca583d24e6820a083981936ae6fdd85670aac6175bebb66cd1838c3caa841
  closeout:
    path: /private/tmp/planloop-commit-retain-writer-fixture-proof.20260713-r2/evidence/fixture-proof-closeout.json
    byte_length: 302
    sha256: 7a1a210c5f101226e3947165ef518cb0b101bd4a6c788e758f4b2ae77581f1fc
    result: BLOCKED_FAIL_CLOSED
  partial_state: PRESERVE_AS_IS
```

The observed partial fixture had no extended ACL. The platform returned
`ENOENT` from `acl_get_fd()` for that absent ACL state. The R2 source accepts
`ENOATTR`, `EINVAL`, and `ENOTSUP`, but not `ENOENT`, in both the ACL-copy and
ACL-hash absent-ACL branches. This R3 change makes those two branches agree
with the observed platform result without changing behavior when an ACL is
present.

## Exact source rebind

The R2 source is the immutable preimage. The R3 source is defined in memory
as an exact derived byte sequence; it has not been materialized or built.

```yaml
source_preimage:
  path: /private/tmp/planloop-commit-retain-fixture-proof-controller-build.20260713-r2/src/fixture-proof-controller.c
  byte_length: 51816
  sha256: a6e10db12bcdc7ba2e29e121f1420303812014fbfd738facb7b5a08c16767846
  mutation: forbidden

source_postimage:
  path: /private/tmp/planloop-commit-retain-fixture-proof-controller-build.20260713-r3/src/fixture-proof-controller.c
  expected_byte_length: 51854
  expected_sha256: 40cbc478633985ef7bd954f42e0dbb26ffc85e9aa0ed8b1a740389a972a4873c
  materialized: false

permitted_delta:
  path_substitutions:
    count: 9
    from_controller_build_root: /private/tmp/planloop-commit-retain-fixture-proof-controller-build.20260713-r2
    to_controller_build_root: /private/tmp/planloop-commit-retain-fixture-proof-controller-build.20260713-r3
    from_fixture_root: /private/tmp/planloop-commit-retain-writer-fixture-proof.20260713-r2
    to_fixture_root: /private/tmp/planloop-commit-retain-writer-fixture-proof.20260713-r3
  absent_acl_insertions:
    count: 2
    exact_inserted_bytes: "ENOENT || "
    locations:
      - copy_acl_opaque: saved predicate immediately after ENOATTR
      - hash_acl_fd: errno predicate immediately after ENOATTR
  freeform_editing: forbidden
  broad_replacement: forbidden
  source_normalization: forbidden
  post_compile_patch: forbidden
  all_other_source_bytes_match: required
```

## Immutable reused inputs

```yaml
fault_source:
  path: /private/tmp/planloop-commit-retain-fixture-proof-controller-build.20260713-r2/src/fault-injection-shim.c
  byte_length: 4394
  sha256: 73dbb61a27a555c3c3b428178498486e21912de690282d72f879275ca6c9570a
  materialization_in_r3: exact_copy_only

writer_binary:
  path: /private/tmp/planloop-commit-retain-writer-build.20260712/bin/commit-retain-writer
  byte_length: 35864
  sha256: 0937fa39135025bf1e7d8a42ff2c36e6c900056f1e00d5df8675741891a99815
  device: 16777231
  inode: 162316995
  mode: "0755"
  mutation: forbidden

compiler:
  realpath: /usr/bin/clang
  sha256: a19f4c6c0345bf6066c1efee5aa9e19c97ed887c8c285f0b0b0cdc75d2a48b50
  version: Apple clang version 21.0.0 (clang-2100.3.20.102)

sdk:
  realpath: /Library/Developer/CommandLineTools/SDKs/MacOSX27.0.sdk
  version: "27.0"
  architecture: arm64
```

## R3 roots and allowed build outputs

```yaml
new_build_root:
  path: /private/tmp/planloop-commit-retain-fixture-proof-controller-build.20260713-r3
  pre_state: ABSENT
  symlink: forbidden

new_fixture_root:
  path: /private/tmp/planloop-commit-retain-writer-fixture-proof.20260713-r3
  pre_state: ABSENT
  symlink: forbidden
  execution_in_this_envelope: forbidden

build_outputs:
  directories:
    - src
    - bin
    - build
    - evidence
  files:
    - src/fixture-proof-controller.c
    - src/fault-injection-shim.c
    - bin/fixture-proof-controller
    - bin/fault-injection-shim.dylib
    - evidence/controller-static-review.json
    - evidence/fault-injection-static-review.json
    - evidence/r3-controller-build-attestation.json
  unexpected_entries: forbidden
```

The R3 build step may materialize the derived source, copy the immutable fault
source, compile both outputs with the already-bound compiler contract, run
static review, and create build attestation. It may not execute either binary,
create fixture roots, or write any product repository.

## Required R3 build result

```yaml
pass_result: PASS_R3_CONTROLLER_SOURCE_FIX_REBOUND_AND_BUILT
pass_effect:
  source_identity: BOUND
  controller_build: PASS
  fault_shim_build: PASS
  static_review: PASS
  fixture_execution: NOT_PERFORMED
  next_action: NEW_R3_FIXTURE_PROOF_EXECUTION_ENVELOPE_REQUIRED

blocked_result: BLOCKED_R3_CONTROLLER_SOURCE_FIX_OR_BUILD
blocked_effect:
  old_r2_root: preserved
  new_r3_root: partial_state_preserved
  retry: forbidden
  cleanup: forbidden
```

Any source-delta mismatch, root pre-state mismatch, compiler/writer identity
mismatch, warning/error, unexpected output, or static-review failure stops the
lane. No R3 fixture proof authorization is implied by this definition.
