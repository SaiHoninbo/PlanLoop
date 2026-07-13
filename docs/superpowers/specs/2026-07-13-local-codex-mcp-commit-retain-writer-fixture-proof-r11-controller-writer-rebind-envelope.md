# PLANLOOP_LOCAL_CODEX_MCP_COMMIT_RETAIN_WRITER_FIXTURE_PROOF_R11_CONTROLLER_WRITER_REBIND_ENVELOPE

```yaml
artifact: PLANLOOP_R11_CONTROLLER_NEW_WRITER_REBIND_ENVELOPE
formal_state: R11_CONTROLLER_WRITER_REBIND_DEFINED_NOT_AUTHORIZED
supersedes:
  r10_execution:
    path: docs/superpowers/specs/2026-07-13-local-codex-mcp-commit-retain-writer-fixture-proof-r10-execution-authorization-envelope.md
    state: PRESERVED_IMMUTABLE_BLOCKED_FAIL_CLOSED_HISTORY
  r10_fixture_root:
    path: /private/tmp/planloop-commit-retain-writer-fixture-proof.20260713-r10
    cleanup: forbidden
    reuse: forbidden
```

R11 rebinds the controller to the R11 writer, fresh controller paths and a
fresh fixture root. The R10 and earlier roots remain immutable history.

```yaml
controller_source_preimage:
  path: /private/tmp/planloop-commit-retain-fixture-proof-controller-build.20260713-r10/src/fixture-proof-controller.c
  byte_length: 51815
  sha256: 02d57193007928c35421c6ba3cf659cf151b7de8cad23065fec7f5de41f74c22

controller_source_postimage:
  path: /private/tmp/planloop-commit-retain-fixture-proof-controller-build.20260713-r11/src/fixture-proof-controller.c
  byte_length: 51815
  sha256: ebba596898d67cf11e15724b321a4e6f2bb7ab9032e760e3ff6e3d5e53f86b60
  exact_path_replacement_count: 9
  writer_path_replacement_count: 1
  writer_source_hash_replacement_count: 1
  writer_attestation_hash_replacement_count: 1
  writer_binary_hash_replacement_count: 1
  writer_inode_replacement_count: 1
  all_other_bytes_match: true

new_writer:
  source_sha256: 20e87bd0c9edcb3761d6b4bcb8108e4e7072238ee97e8bbb1dcfb1d1750685d2
  binary_path: /private/tmp/planloop-commit-retain-writer-build.20260713-r11/bin/commit-retain-writer
  binary_byte_length: 35864
  binary_sha256: 9e692a97764b0a01e34f96bbe275e8f1adc3409db6a7fb4fff6a5034094faf51
  device: 16777231
  inode: 164960324
  mode: "0755"
  build_attestation_sha256: 7bb8860e833e881fff059efac0d19a7cf3f48322488a6bfb14c02cd12c5bfc39
```

```yaml
controller_build_root: /private/tmp/planloop-commit-retain-fixture-proof-controller-build.20260713-r11
fixture_root: /private/tmp/planloop-commit-retain-writer-fixture-proof.20260713-r11
required_pre_state: ABSENT
symlink_at_bound_path: forbidden
```

Only exact controller rebind/build and the later fixed 14-scenario proof are
in scope. Product repositories, Git, network, layout, B1, Codex, MCP,
Adapter, cleanup, retry and scope expansion are forbidden.
