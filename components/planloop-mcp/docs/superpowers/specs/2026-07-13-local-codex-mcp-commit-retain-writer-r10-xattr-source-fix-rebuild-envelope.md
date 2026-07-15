# PLANLOOP_LOCAL_CODEX_MCP_COMMIT_RETAIN_WRITER_R10_XATTR_SOURCE_FIX_REBUILD_ENVELOPE

```yaml
artifact: PLANLOOP_R10_WRITER_XATTR_SOURCE_FIX_REBUILD_ENVELOPE
formal_state: R10_WRITER_SOURCE_FIX_DEFINED_NOT_AUTHORIZED
supersedes:
  r9_execution:
    path: docs/superpowers/specs/2026-07-13-local-codex-mcp-commit-retain-writer-fixture-proof-r9-execution-authorization-envelope.md
    state: BLOCKED_WRITER_XATTR_FILE_DESCRIPTOR_API
  old_writer_root:
    path: /private/tmp/planloop-commit-retain-writer-build.20260712
    state: PRESERVED_IMMUTABLE_FAILED_INPUT
    mutation: forbidden
    cleanup: forbidden
source_fix_authorized: false
writer_build_authorized: false
fixture_execution_authorized: false
```

## R9 diagnosis

The R9 controller and `fstatat64` shim correction were valid, but the bound
writer binary failed before commit because its `hash_xattrs_fd` still passed
`XATTR_NOFOLLOW` to the file-descriptor form of `flistxattr`. On this Darwin
SDK that descriptor API requires options `0`; R5 had corrected the controller
copy function but the immutable writer binary retained the old call.

R10 is a two-occurrence source-only ABI correction:

```yaml
predecessor_source:
  path: /private/tmp/planloop-commit-retain-writer-build.20260712/src/commit-retain-writer.c
  byte_length: 20479
  sha256: 9398ea767b5c17bcf8df383339e14a759febb8e48922087b35e1c1351308112a

exact_delta:
  old_bytes: "XATTR_NOFOLLOW"
  new_bytes: "0"
  target_calls: 2
  target_function: hash_xattrs_fd
  all_other_bytes_match: true
  policy_and_protocol_change: false

expected_postimage:
  path: /private/tmp/planloop-commit-retain-writer-build.20260713-r10/src/commit-retain-writer.c
  byte_length: 20453
  sha256: 6bf2a3b6de09c8d9bb53dc05b714e47edee8cb3bfb1580ca69a1822bf8200e19
```

## Fresh writer root

```yaml
implementation_root:
  path: /private/tmp/planloop-commit-retain-writer-build.20260713-r10
  pre_state: ABSENT
  symlink: forbidden
  predecessor_root_reuse: forbidden

allowed_outputs:
  - src/commit-retain-writer.c
  - bin/commit-retain-writer
  - evidence/r10-writer-build-attestation.json

forbidden:
  - modify_old_writer_root
  - modify_R7_R8_R9_roots
  - product_repo_mutation
  - Git
  - network
  - fixture_execution
  - layout
  - B1
  - automatic_retry
  - cleanup
```

The exact existing clang contract is retained after live revalidation:
`-std=c11 -Wall -Wextra -Werror -Wno-deprecated-declarations -O2`, the bound
MacOSX SDK, minimum macOS 13.0, arm64, and no post-compile patching.

Success only binds a new writer source and binary. It does not authorize
controller execution; a later R10 controller rebind must use the new writer
identity and a fresh fixture root.
