# PLANLOOP_PHASE_0C_DISPOSABLE_PROJECT_ROOT_LAYOUT_EXECUTION_CAPSULE_R1

```yaml
artifact: PLANLOOP_PHASE_0C_LAYOUT_EXECUTION_CAPSULE_R1
formal_state: DEFINED_NOT_AUTHORIZED
purpose: DISPOSABLE_PROJECT_ROOT_LAYOUT_ONLY
execution_authorized: false
phase_1_execution_authorized: false
b1_rerun_authorized: false
codex_invocation_authorized: false
mcp_invocation_authorized: false
product_repo_mutation: false
git_mutation: false
network: false
cleanup: false
automatic_retry: false
```

## Predecessor capability binding

```yaml
r11_closeout:
  execution_envelope:
    path: docs/superpowers/specs/2026-07-13-local-codex-mcp-commit-retain-writer-fixture-proof-r11-execution-authorization-envelope.md
    byte_length: 3304
    sha256: e80995248268cd35f368b6f8ec688da7a9efd2e1e407eedf67223284f64a9340
  build_attestation:
    path: /private/tmp/planloop-commit-retain-fixture-proof-controller-build.20260713-r11/evidence/r11-controller-build-attestation.json
    byte_length: 3612
    sha256: 342018c97698a86ae49ed4d4507ee27a1f1aca216b5942c44bb0c0c51fb0e0d5
  fixture_root: /private/tmp/planloop-commit-retain-writer-fixture-proof.20260713-r11
  result: PASS_R11_FIXTURE_PROOF_CAPABILITY_PROVEN
  scenario_count: 14
  evidence:
    fixture-proof-manifest.json: {byte_length: 1109, sha256: fa82d1457a5c061827a23a4d624e9d5970673a99a760c0d98daf02b030239205}
    static-source-review.json: {byte_length: 572, sha256: 24f56692d460756add95d2a79cdb488221154158e3a067a00871d3ff25b5f80c}
    scenario-results.json: {byte_length: 11019, sha256: 8657c4928d35a26b2e5d5663124031025b1c36eea021b9bc09edcfd9d56d5258}
    fixture-proof-closeout.json: {byte_length: 286, sha256: 4f9cdb78ee5a7311ecc59967271560a462147fdd5466e0793fb2b6bd1c738b08}
```

## Fresh layout run and roots

```yaml
run_id: planloop-phase-0c-layout-20260713-r1
immutable: true
probe_root: /private/tmp/planloop-b1-binding.PTAZ3D
allowed_write_root: /private/tmp/planloop-b1-binding.PTAZ3D/allowed-write
denied_sibling_root: /private/tmp/planloop-b1-binding.PTAZ3D/denied-sibling
evidence_parent: /private/tmp/planloop-b1-binding.PTAZ3D/artifacts
evidence_root: /private/tmp/planloop-b1-binding.PTAZ3D/artifacts/project-root-layout-capsule-r1
evidence_root_pre_state: ABSENT
new_probe_root_creation: forbidden
symlinks: forbidden

observed_identity:
  probe_root: {mode: "0700", device: 16777231, inode: 161780728}
  allowed_write_root: {mode: "0755", device: 16777231, inode: 161780769}
  denied_sibling_root: {mode: "0755", device: 16777231, inode: 161780770}
  evidence_parent: {mode: "0755", device: 16777231, inode: 161780773}
```

## Exact pre-state

```yaml
markers:
  README.md:
    path: /private/tmp/planloop-b1-binding.PTAZ3D/allowed-write/README.md
    byte_length: 250
    sha256: c74942b79983eca6def654a582efd68d7e9de63f04a1f6bacc280b698ff009ca
  package.json:
    path: /private/tmp/planloop-b1-binding.PTAZ3D/allowed-write/package.json
    byte_length: 216
    sha256: 893bd035c0185ba2c96a946b43354acaa685496ee3890398aa7515c84fdeb1fe
  allowed_control: ABSENT
  denied_control: ABSENT
  allowed_write_git_directory: ABSENT
```

## Current PlanLoopMCP preservation snapshot

The following values were observed before this capsule file was created. The
capsule path is the only expected new worktree artifact and is excluded from
the pre-package status observation.

```yaml
repository:
  path: /Users/md/Antigravity MD/PlanLoopMCP
  realpath: /Users/md/Antigravity MD/PlanLoopMCP
  branch: main
  HEAD: 5cf1b227ea990f04c873628a6a67f48b6c41926c
  status_porcelain_v1_z: {byte_length: 4719, sha256: b58efb96c4cff27e026bc318f13ad51682b87999ecc5ea8ba49cf2091bb56ee7}
  index_manifest: {byte_length: 14720, sha256: a960c337116acb43808d89b1a71890a24003a5bdb080bbe3718e2d6b8b9502cd}
  staged_diff: {byte_length: 0, sha256: e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855}
  unstaged_diff: {byte_length: 1501074, sha256: 23838a793166c0d5f1585e57f6c1d9ec46fa02b554ac602b402cd685ec1afe60}
  mutation: forbidden
expected_new_artifact: docs/superpowers/specs/2026-07-13-planloop-phase-0c-disposable-project-root-layout-execution-capsule-r1.md
```

## Profile/auth and Git binding

```yaml
CODEX_HOME: /Users/md/.planloop-b1-codex-test-2
profile_selector: planloop_probe
config: {path: /Users/md/.planloop-b1-codex-test-2/config.toml, mode: "0644", byte_length: 674, sha256: 4c3e84e33bdac4d5ba58ac13b5ee5ec0eb54a475ed62ca1f5116a01802fbcebb}
auth: {path: /Users/md/.planloop-b1-codex-test-2/auth.json, mode: "0600", byte_length: 4510, sha256: 818c4dbb654039f41eb1f6be4bd0df2018a3bd51ba0b01b5a4b381883063f247}
config_mutation: forbidden
auth_mutation: forbidden
network: forbidden

git_init:
  executable: /usr/bin/git
  sha256: a19f4c6c0345bf6066c1efee5aa9e19c97ed887c8c285f0b0b0cdc75d2a48b50
  version: git version 2.54.0 (Apple Git-156)
  argv: [git, -C, /private/tmp/planloop-b1-binding.PTAZ3D/allowed-write, init, --initial-branch=main]
  environment: {LC_ALL: C, LANG: C, GIT_CONFIG_NOSYSTEM: "1", GIT_CONFIG_GLOBAL: /dev/null, GIT_TEMPLATE_DIR: "", GIT_PAGER: cat}
  output_closure: /private/tmp/planloop-b1-binding.PTAZ3D/allowed-write/.git/**
  remote_configuration: forbidden
  staging: forbidden
  commits: forbidden
  push: forbidden
```

## Evidence and exact operation sequence

```yaml
evidence_files:
  root: /private/tmp/planloop-b1-binding.PTAZ3D/artifacts/project-root-layout-capsule-r1
  names: [pre-state.json, command-transcript.json, post-state.json, result.json]
  overwrite: forbidden
  append: forbidden
  raw_credentials: forbidden

sequence:
  - fresh_readonly_preflight_all_bindings
  - create_exact_evidence_root
  - persist_pre_state_json_once
  - execute_only_bound_git_init
  - verify_git_directory_and_allowed_root
  - verify_markers_denied_sibling_config_auth_and_planloop_snapshot
  - write_remaining_bound_evidence
  - final_no_extra_entries_review
```

Any mismatch stops before `git init` with
`BLOCKED_PHASE_0C_LAYOUT_PRESTATE_OR_BINDING_MISMATCH`. Partial state is
preserved; no repair, cleanup, retry, or path replacement is permitted.

```yaml
success:
  result: PASS_DISPOSABLE_FIXTURE_PROJECT_ROOT_LAYOUT_READY_B1_RERUN_NOT_AUTHORIZED
  project_root_layout: PASS
  B1: NOT_AUTHORIZED
  mcp_profile_binding: NOT_PROVEN
  product_repo_mutation: false
```
