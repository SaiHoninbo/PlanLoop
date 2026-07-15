# PLANLOOP_LOCAL_CODEX_MCP_COMMIT_RETAIN_WRITER_FIXTURE_PROOF_R9_EXECUTION_AUTHORIZATION_ENVELOPE

```yaml
artifact: PLANLOOP_R9_COMMIT_RETAIN_WRITER_FIXTURE_PROOF_EXECUTION_ENVELOPE
formal_state: FIXTURE_PROOF_R9_EXECUTION_ENVELOPE_DEFINED_NOT_AUTHORIZED
execution_authorized: false
automatic_retry: false
cleanup: false
phase_1_execution_authorized: false
b1_rerun_authorized: false
```

## Bound R9 capsule

```yaml
source_fix_rebind:
  path: docs/superpowers/specs/2026-07-13-local-codex-mcp-commit-retain-writer-fixture-proof-r9-prestate-rebind-envelope.md
  byte_length: 3271
  sha256: 837c5da3a9ba1fc34492818edd24f90ad050ea07bae370a170372a47c4b02e9e

build_root: /private/tmp/planloop-commit-retain-fixture-proof-controller-build.20260713-r9
fixture_root_base: /private/tmp/planloop-commit-retain-writer-fixture-proof.20260713-r9
fixtures_directory: /private/tmp/planloop-commit-retain-writer-fixture-proof.20260713-r9/fixtures
evidence_root: /private/tmp/planloop-commit-retain-writer-fixture-proof.20260713-r9/evidence
temporary_controller_root: /private/tmp/planloop-commit-retain-fixture-proof-controller-build.20260713-r9/controller-tmp
all_bound_roots_pre_state: ABSENT

controller_invocation:
  argv:
    - /private/tmp/planloop-commit-retain-fixture-proof-controller-build.20260713-r9/bin/fixture-proof-controller
  argc: 1
  cwd: /private/tmp/planloop-commit-retain-fixture-proof-controller-build.20260713-r9
  inherited_environment: forbidden

source_set:
  controller_source_sha256: 8079c64e00912b82575faecebfa9098e42e38776da10eea95bec513609b4dfc2
  fault_source_sha256: c188bd22cbb23448355babe20910a386686c463f7f918ee60cde2e6dcc389e30
  writer_sha256: 0937fa39135025bf1e7d8a42ff2c36e6c900056f1e00d5df8675741891a99815

build_attestation:
  path: /private/tmp/planloop-commit-retain-fixture-proof-controller-build.20260713-r9/evidence/r9-controller-build-attestation.json
  byte_length: 3347
  sha256: 5778ddd5521fd2ab16057f93973e2aabae0054063eb2aebcaaace0e0a542e178

controller_binary:
  path: /private/tmp/planloop-commit-retain-fixture-proof-controller-build.20260713-r9/bin/fixture-proof-controller
  byte_length: 54536
  sha256: 348077daaf860c10fa1953eb60d6fd95e514975a9a43d58ddc3437c4b9dc16ba
  device: 16777231
  inode: 164956139
  mode: "0755"

fault_shim:
  path: /private/tmp/planloop-commit-retain-fixture-proof-controller-build.20260713-r9/bin/fault-injection-shim.dylib
  byte_length: 50936
  sha256: 9484e6c51a107e0b9bd292b453beea3c74187f54cf325ce8b8041584254e8d99
  device: 16777231
  inode: 164956160
  mode: "0755"
```

The exact 14-scenario matrix and four-output evidence contract are retained
from the R7 capsule only after revalidation. R8 is not reusable. Success may
only produce `PASS_R9_FIXTURE_PROOF_CAPABILITY_PROVEN` and
`Phase_0C: READY_NOT_AUTHORIZED`; it never authorizes layout or B1.

Any source, root, binary, scenario, evidence, or closeout mismatch must stop
with `BLOCKED_R9_PRESTATE_OR_FIXTURE_FAILURE`, preserving partial R9 state.
