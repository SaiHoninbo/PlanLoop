# PLANLOOP_LOCAL_CODEX_MCP_COMMIT_RETAIN_WRITER_FIXTURE_PROOF_R10_CONTROLLER_WRITER_REBIND_ENVELOPE

```yaml
artifact: PLANLOOP_R10_CONTROLLER_NEW_WRITER_REBIND_ENVELOPE
formal_state: R10_CONTROLLER_WRITER_REBIND_DEFINED_NOT_AUTHORIZED
supersedes:
  r9_execution:
    path: docs/superpowers/specs/2026-07-13-local-codex-mcp-commit-retain-writer-fixture-proof-r9-execution-authorization-envelope.md
    state: PRESERVED_IMMUTABLE_BLOCKED_FAIL_CLOSED_HISTORY
  r9_fixture_root:
    path: /private/tmp/planloop-commit-retain-writer-fixture-proof.20260713-r9
    cleanup: forbidden
    reuse: forbidden
```

R10 binds the new writer source and binary from the R10 writer build, and
rebases the controller's bound paths and writer identity into a fresh R10
controller root. No R9 or older root is modified.

```yaml
controller_source_preimage:
  path: /private/tmp/planloop-commit-retain-fixture-proof-controller-build.20260713-r9/src/fixture-proof-controller.c
  byte_length: 51802
  sha256: 8079c64e00912b82575faecebfa9098e42e38776da10eea95bec513609b4dfc2

controller_source_postimage:
  path: /private/tmp/planloop-commit-retain-fixture-proof-controller-build.20260713-r10/src/fixture-proof-controller.c
  byte_length: 51815
  sha256: 02d57193007928c35421c6ba3cf659cf151b7de8cad23065fec7f5de41f74c22
  exact_path_replacement_count: 9
  writer_path_replacement_count: 1
  writer_source_hash_replacement_count: 1
  writer_attestation_hash_replacement_count: 1
  writer_binary_hash_replacement_count: 1
  writer_inode_replacement_count: 1
  all_other_bytes_match: true

new_writer:
  source_path: /private/tmp/planloop-commit-retain-writer-build.20260713-r10/src/commit-retain-writer.c
  source_byte_length: 20453
  source_sha256: 6bf2a3b6de09c8d9bb53dc05b714e47edee8cb3bfb1580ca69a1822bf8200e19
  binary_path: /private/tmp/planloop-commit-retain-writer-build.20260713-r10/bin/commit-retain-writer
  binary_byte_length: 35864
  binary_sha256: 0b583e6057e9a2a4e1996ec105ea037e6894155016cf7c6958e181075da8d467
  device: 16777231
  inode: 164957815
  mode: "0755"
  build_attestation_sha256: 788c1d20fb8febfb5eca62346da72dc0a8162fa19afedc7d9fb2de82d5cc436b
```

Fresh roots:

```yaml
controller_build_root: /private/tmp/planloop-commit-retain-fixture-proof-controller-build.20260713-r10
fixture_root: /private/tmp/planloop-commit-retain-writer-fixture-proof.20260713-r10
pre_state: ABSENT
symlink: forbidden
```

Allowed only: exact controller source rebind, exact controller/fault build,
attestation, then the fixed 14-scenario fixture proof in the separate fresh
fixture root. Forbidden: old-root mutation, product repo, Git, network,
layout, B1, Codex, MCP, Adapter, cleanup, retry, and scope expansion.
