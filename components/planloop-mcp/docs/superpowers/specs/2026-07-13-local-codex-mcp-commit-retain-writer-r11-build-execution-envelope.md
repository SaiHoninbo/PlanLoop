# PLANLOOP_LOCAL_CODEX_MCP_COMMIT_RETAIN_WRITER_R11_BUILD_EXECUTION_ENVELOPE

```yaml
artifact: PLANLOOP_R11_WRITER_BUILD_EXECUTION_ENVELOPE
formal_state: R11_WRITER_BUILD_DEFINED_NOT_AUTHORIZED
execution_authorized: false
fixture_execution: false
automatic_retry: false
cleanup: false
```

```yaml
source_fix_envelope:
  path: docs/superpowers/specs/2026-07-13-local-codex-mcp-commit-retain-writer-r11-acl-enoent-source-fix-rebuild-envelope.md
  byte_length: 2271
  sha256: 0e767111db5d32c940650b1b5658ee05eae7ec232ac495687e667c7f7eb9160b

implementation_root: /private/tmp/planloop-commit-retain-writer-build.20260713-r11
source_path: /private/tmp/planloop-commit-retain-writer-build.20260713-r11/src/commit-retain-writer.c
binary_path: /private/tmp/planloop-commit-retain-writer-build.20260713-r11/bin/commit-retain-writer
evidence_root: /private/tmp/planloop-commit-retain-writer-build.20260713-r11/evidence
required_pre_state: ALL_ABSENT

compiler:
  realpath: /usr/bin/clang
  sha256: a19f4c6c0345bf6066c1efee5aa9e19c97ed887c8c285f0b0b0cdc75d2a48b50
  sdk: /Library/Developer/CommandLineTools/SDKs/MacOSX27.0.sdk
  architecture: arm64

outputs:
  source:
    byte_length: 20472
    sha256: 20e87bd0c9edcb3761d6b4bcb8108e4e7072238ee97e8bbb1dcfb1d1750685d2
  binary:
    byte_length: 35864
    sha256: 9e692a97764b0a01e34f96bbe275e8f1adc3409db6a7fb4fff6a5034094faf51
    device: 16777231
    inode: 164960324
    mode: "0755"
  static_review:
    path: /private/tmp/planloop-commit-retain-writer-build.20260713-r11/evidence/r11-writer-static-review.json
    byte_length: 485
    sha256: 2b950748d1d7a2f7f1cf4626d1b09bf36df71ec9393bde377d3c077efcebb12e
```

Only exact source materialization, exact compilation and static attestation
are allowed. Runtime proof remains a separate fresh controller capsule.
