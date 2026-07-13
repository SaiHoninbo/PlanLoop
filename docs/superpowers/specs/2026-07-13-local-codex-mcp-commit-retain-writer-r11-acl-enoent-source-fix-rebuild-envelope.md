# PLANLOOP_LOCAL_CODEX_MCP_COMMIT_RETAIN_WRITER_R11_ACL_ENOENT_SOURCE_FIX_REBUILD_ENVELOPE

```yaml
artifact: PLANLOOP_R11_WRITER_ACL_ENOENT_SOURCE_FIX_REBUILD_ENVELOPE
formal_state: R11_WRITER_SOURCE_FIX_DEFINED_NOT_AUTHORIZED
supersedes:
  r10_execution:
    path: docs/superpowers/specs/2026-07-13-local-codex-mcp-commit-retain-writer-fixture-proof-r10-execution-authorization-envelope.md
    state: PRESERVED_IMMUTABLE_BLOCKED_FAIL_CLOSED_HISTORY
  r10_writer_root:
    path: /private/tmp/planloop-commit-retain-writer-build.20260713-r10
    mutation: forbidden
    cleanup: forbidden
source_fix_authorized: false
writer_build_authorized: false
fixture_execution_authorized: false
```

## R10 diagnosis

R10 corrected the writer's descriptor-form xattr options, but the writer still
rejected the platform's ACL-absent result. The controller already treats
`ENOENT` from `acl_get_fd` as the bound `ACL_ABSENT_V1` state; the writer did
not. R11 aligns that one writer-side classifier with the existing controller
contract.

```yaml
predecessor_source:
  path: /private/tmp/planloop-commit-retain-writer-build.20260713-r10/src/commit-retain-writer.c
  byte_length: 20453
  sha256: 6bf2a3b6de09c8d9bb53dc05b714e47edee8cb3bfb1580ca69a1822bf8200e19

exact_delta:
  target_function: hash_acl_fd
  old_bytes: "if (errno == ENOATTR || errno == EINVAL || errno == ENOTSUP)"
  new_bytes: "if (errno == ENOATTR || errno == ENOENT || errno == EINVAL || errno == ENOTSUP)"
  replacement_count: 1
  all_other_bytes_match: true
  protocol_change: false

postimage:
  path: /private/tmp/planloop-commit-retain-writer-build.20260713-r11/src/commit-retain-writer.c
  byte_length: 20472
  sha256: 20e87bd0c9edcb3761d6b4bcb8108e4e7072238ee97e8bbb1dcfb1d1750685d2
```

```yaml
implementation_root: /private/tmp/planloop-commit-retain-writer-build.20260713-r11
fixture_root: /private/tmp/planloop-commit-retain-writer-fixture-proof.20260713-r11
required_pre_state: ABSENT
predecessor_roots_mutation: forbidden
```

The existing exact compiler contract remains bound. Only source materializing,
writer build, attestation, and a later fresh controller rebind are in scope;
no writer invocation, fixture execution, product repo, Git, network, cleanup,
or retry is authorized by this artifact.
