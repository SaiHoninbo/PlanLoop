# PLANLOOP_LOCAL_CODEX_MCP_COMMIT_RETAIN_WRITER_R10_BUILD_EXECUTION_ENVELOPE

```yaml
artifact: PLANLOOP_R10_WRITER_BUILD_EXECUTION_ENVELOPE
formal_state: R10_WRITER_BUILD_DEFINED_NOT_AUTHORIZED
execution_authorized: false
fixture_execution: false
cleanup: false
automatic_retry: false
```

```yaml
source_fix_envelope:
  path: docs/superpowers/specs/2026-07-13-local-codex-mcp-commit-retain-writer-r10-xattr-source-fix-rebuild-envelope.md
  byte_length: 2687
  sha256: 802bad1aaec201444612b20cf8543cfc56a8d1fd74ea8ef06de5f698c61be2a8

implementation_root: /private/tmp/planloop-commit-retain-writer-build.20260713-r10
source_path: /private/tmp/planloop-commit-retain-writer-build.20260713-r10/src/commit-retain-writer.c
binary_path: /private/tmp/planloop-commit-retain-writer-build.20260713-r10/bin/commit-retain-writer
evidence_root: /private/tmp/planloop-commit-retain-writer-build.20260713-r10/evidence
required_pre_state: ALL_ABSENT

compiler:
  realpath: /usr/bin/clang
  sha256: a19f4c6c0345bf6066c1efee5aa9e19c97ed887c8c285f0b0b0cdc75d2a48b50
  sdk: /Library/Developer/CommandLineTools/SDKs/MacOSX27.0.sdk
  architecture: arm64

outputs:
  source:
    byte_length: 20453
    sha256: 6bf2a3b6de09c8d9bb53dc05b714e47edee8cb3bfb1580ca69a1822bf8200e19
  binary:
    byte_length: 35864
    sha256: 0b583e6057e9a2a4e1996ec105ea037e6894155016cf7c6958e181075da8d467
    device: 16777231
    inode: 164957815
    mode: "0755"
  attestation:
    path: /private/tmp/planloop-commit-retain-writer-build.20260713-r10/evidence/r10-writer-build-attestation.json
    byte_length: 2032
    sha256: 788c1d20fb8febfb5eca62346da72dc0a8162fa19afedc7d9fb2de82d5cc436b
```

Only exact source materialization, exact writer build, source-delta review,
binary attestation and static review are allowed. No writer invocation,
fixture matrix, controller, product repository, Git, network, cleanup or
retry is authorized by this envelope.

Success state:

```yaml
writer_source: MATERIALIZED_AND_VERIFIED
writer_binary: BUILT_AND_ATTESTED
fixture_execution: NOT_PERFORMED
next: R10_CONTROLLER_REBIND_REQUIRED
```
