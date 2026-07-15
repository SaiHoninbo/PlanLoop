# PLANLOOP_LOCAL_CODEX_MCP_COMMIT_RETAIN_WRITER_FIXTURE_PROOF_R11_EXECUTION_AUTHORIZATION_ENVELOPE

```yaml
artifact: PLANLOOP_R11_CONTROLLER_AND_WRITER_FIXTURE_PROOF_EXECUTION_ENVELOPE
formal_state: R11_CONTROLLER_AND_WRITER_EXECUTION_DEFINED_NOT_AUTHORIZED
execution_authorized: false
automatic_retry: false
cleanup: false
phase_1_execution_authorized: false
b1_rerun_authorized: false
```

```yaml
controller_rebind_envelope:
  path: docs/superpowers/specs/2026-07-13-local-codex-mcp-commit-retain-writer-fixture-proof-r11-controller-writer-rebind-envelope.md
  byte_length: 2442
  sha256: 66565d635a90a8dafb34b3259713957c600f9c7e23b250b26bfb82816a6bf20b

controller_build_root: /private/tmp/planloop-commit-retain-fixture-proof-controller-build.20260713-r11
fixture_root_base: /private/tmp/planloop-commit-retain-writer-fixture-proof.20260713-r11
fixtures_directory: /private/tmp/planloop-commit-retain-writer-fixture-proof.20260713-r11/fixtures
evidence_root: /private/tmp/planloop-commit-retain-writer-fixture-proof.20260713-r11/evidence
temporary_controller_root: /private/tmp/planloop-commit-retain-fixture-proof-controller-build.20260713-r11/controller-tmp
required_pre_state: ALL_ABSENT

controller_source_sha256: ebba596898d67cf11e15724b321a4e6f2bb7ab9032e760e3ff6e3d5e53f86b60
fault_source_sha256: c188bd22cbb23448355babe20910a386686c463f7f918ee60cde2e6dcc389e30
writer_binary_sha256: 9e692a97764b0a01e34f96bbe275e8f1adc3409db6a7fb4fff6a5034094faf51
writer_binary_inode: 164960324

build_attestation:
  path: /private/tmp/planloop-commit-retain-fixture-proof-controller-build.20260713-r11/evidence/r11-controller-build-attestation.json
  byte_length: 3612
  sha256: 342018c97698a86ae49ed4d4507ee27a1f1aca216b5942c44bb0c0c51fb0e0d5

controller_binary:
  byte_length: 54536
  sha256: 235971d845b17c740a6c5c525e34a8e8cd67a3d9e6815031abd18256388f2466
  device: 16777231
  inode: 164961286
  mode: "0755"

fault_shim:
  byte_length: 50936
  sha256: f1694cc51801aaedbe903aa34c420c84e61de491f720fcaf39109c0398fa4fe0
  device: 16777231
  inode: 164961440
  mode: "0755"
```

The run may build and execute only the exact controller capsule and fixed
14-scenario matrix after fresh validation. Success can only produce
`PASS_R11_FIXTURE_PROOF_CAPABILITY_PROVEN` and leave Phase 1/B1 unauthorized.
Any mismatch or partial failure must stop with
`BLOCKED_R11_CONTROLLER_WRITER_OR_FIXTURE_FAILURE`, preserving all R11 state.

## R11 closeout evidence

```yaml
result: PASS_R11_FIXTURE_PROOF_CAPABILITY_PROVEN
fixture_root: /private/tmp/planloop-commit-retain-writer-fixture-proof.20260713-r11
scenario_count: 14
all_required_scenarios_present: true
all_required_scenarios_passed: true
unexpected_top_level_entries: 0
phase_1_execution_authorized: false
b1_rerun_authorized: false

outputs:
  fixture-proof-manifest.json:
    byte_length: 1109
    sha256: fa82d1457a5c061827a23a4d624e9d5970673a99a760c0d98daf02b030239205
  static-source-review.json:
    byte_length: 572
    sha256: 24f56692d460756add95d2a79cdb488221154158e3a067a00871d3ff25b5f80c
  scenario-results.json:
    byte_length: 11019
    sha256: 8657c4928d35a26b2e5d5663124031025b1c36eea021b9bc09edcfd9d56d5258
  fixture-proof-closeout.json:
    byte_length: 286
    sha256: 4f9cdb78ee5a7311ecc59967271560a462147fdd5466e0793fb2b6bd1c738b08
```
