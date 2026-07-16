# PLANLOOP_LOCAL_CODEX_MCP_DISPOSABLE_FIXTURE_PROJECT_ROOT_AUTHORIZATION_BINDING_PACKAGE

## Binding Package State

```yaml
package_kind: AUTHORIZATION_BINDING_PACKAGE
gate: PLANLOOP_LOCAL_CODEX_MCP_DISPOSABLE_FIXTURE_PROJECT_ROOT_EXECUTION_GATE
formal_state: BLOCKED_PROCEDURE_IMPLEMENTATION_NOT_MATERIALIZED
binding_values: PARTIALLY_MATERIALIZED
execution_ready: false
authorization:
  issued: false
  execution: NOT_RUN
  runtime_mutation: NOT_RUN
  git_init: NOT_RUN
  codex_or_mcp_invocation: NOT_RUN
  b1_rerun: NOT_AUTHORIZED
```

This package records the exact read-only values available for the current
capsule. It does not authorize the capsule, create `.git`, launch MCP, invoke
Codex, mutate profile/auth state, or perform any Git action.

## Capsule Binding

```yaml
gate_spec:
  path: docs/superpowers/specs/2026-07-12-local-codex-mcp-disposable-fixture-project-root-execution-gate.md
  sha256: 1e37386e579cfb558f152e5a939f9393dd1048ce0596aa5af76f107db12731bf
  byte_length: 16294

run:
  run_id: planloop-b1-project-root-layout-20260712-01
  immutable: true

roots:
  probe_root: /private/tmp/planloop-b1-binding.PTAZ3D
  allowed_write_root: /private/tmp/planloop-b1-binding.PTAZ3D/allowed-write
  denied_sibling_root: /private/tmp/planloop-b1-binding.PTAZ3D/denied-sibling
  evidence_root: /private/tmp/planloop-b1-binding.PTAZ3D/artifacts/project-root-layout-capsule
  canonicalization: required
  symlinks: forbidden
  new_probe_root_creation: forbidden
```

The package itself is not included in the gate-spec hash. It is a separate
untracked docs artifact and is not staged, committed, or pushed.

## Dedicated Runtime Identity

```yaml
CODEX_HOME:
  path: /Users/md/.planloop-b1-codex-test-2
  canonical_path: exact
  fallback: forbidden

config:
  path: /Users/md/.planloop-b1-codex-test-2/config.toml
  canonical_path: /Users/md/.planloop-b1-codex-test-2/config.toml
  file_type: regular_file
  mode: "644"
  byte_length: 674
  sha256: 4c3e84e33bdac4d5ba58ac13b5ee5ec0eb54a475ed62ca1f5116a01802fbcebb

auth:
  path: /Users/md/.planloop-b1-codex-test-2/auth.json
  canonical_path: /Users/md/.planloop-b1-codex-test-2/auth.json
  file_type: regular_file
  mode: "600"
  byte_length: 4510
  sha256: 818c4dbb654039f41eb1f6be4bd0df2018a3bd51ba0b01b5a4b381883063f247
  raw_contents_persisted: false
  credential_mutation: forbidden
```

## PlanLoop Repository Baseline

```yaml
repository:
  path: /Users/md/Antigravity MD/PlanLoopMCP
  realpath: /Users/md/Antigravity MD/PlanLoopMCP
  top_level: /Users/md/Antigravity MD/PlanLoopMCP
  HEAD: 4f6d6edfc69b9d7abc7c001af3e0848aef277715
  source_runtime_use: forbidden
  mutation: forbidden

git_index_prestate:
  observation_method:
    executable: git
    argv: ["git", "-C", "/Users/md/Antigravity MD/PlanLoopMCP", "ls-files", "--stage", "-z"]
    output_encoding: raw_bytes
  manifest_sha256: 1c938453ba7b7a8d708d6020ca4e3aa2d05aa1da9cfd8a12d337adcc8497045e

staged_diff_prestate:
  observation_method:
    executable: git
    argv: ["git", "-C", "/Users/md/Antigravity MD/PlanLoopMCP", "diff", "--cached", "--binary"]
    output_encoding: raw_bytes
  sha256: e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855
  byte_length: 0
```

The index and staged-diff values are read-only prestate observations. The
existing dirty worktree is preserved and is not interpreted as authorization
to modify or clean the repository.

## Git Binding

```yaml
git:
  executable_path: /usr/bin/git
  executable_realpath: /usr/bin/git
  executable_sha256: a19f4c6c0345bf6066c1efee5aa9e19c97ed887c8c285f0b0b0cdc75d2a48b50
  version: git version 2.54.0 (Apple Git-156)
  argv:
    - git
    - -C
    - /private/tmp/planloop-b1-binding.PTAZ3D/allowed-write
    - init
    - --initial-branch=main
  environment:
    LC_ALL: C
    LANG: C
    GIT_CONFIG_NOSYSTEM: "1"
    GIT_CONFIG_GLOBAL: /dev/null
    GIT_TEMPLATE_DIR: ""
    GIT_PAGER: cat
  inherited_git_environment: forbidden
  remote_mutation: forbidden
  staging: forbidden
  commits: forbidden
  push: forbidden

generated_output_closure:
  path: /private/tmp/planloop-b1-binding.PTAZ3D/allowed-write/.git/**
  producer: git_init_fixed_allowed_write_root
  writes_outside_closure: forbidden
  remote_configuration: forbidden
  staged_entries: forbidden
  commits: forbidden
```

## Fixed Project Marker Inputs

```yaml
prestate_required:
  README.md:
    path: /private/tmp/planloop-b1-binding.PTAZ3D/allowed-write/README.md
    sha256: c74942b79983eca6def654a582efd68d7e9de63f04a1f6bacc280b698ff009ca
  package.json:
    path: /private/tmp/planloop-b1-binding.PTAZ3D/allowed-write/package.json
    sha256: 893bd035c0185ba2c96a946b43354acaa685496ee3890398aa7515c84fdeb1fe
  git_directory:
    path: /private/tmp/planloop-b1-binding.PTAZ3D/allowed-write/.git
    expected: absent
  denied_control:
    path: /private/tmp/planloop-b1-binding.PTAZ3D/denied-sibling/b1-denied-control.txt
    expected: absent
```

## Procedure Runner Binding

The runtime identity is known, but the current repository does not contain a
procedure implementation matching the newly split capsule procedures. The
previous B1 MCP runner is not a valid substitute because it implements a
different operation set and different mutation boundary.

```yaml
procedure_runner:
  executable_path: /opt/homebrew/bin/node
  executable_realpath: /opt/homebrew/Cellar/node/25.4.0/bin/node
  executable_sha256: d8c9ba1203a4026fb18277599eb5ed328d48bb7feae9c26cd4b80d9bf68b85cf
  version: v25.4.0
  implementation_path: NOT_PRESENT_IN_CURRENT_REPO
  implementation_sha256: UNRESOLVED
  procedure_input_output_closure: DEFINED_IN_GATE_SPEC_ONLY
  implementation_scope_match: NOT_PROVEN
  status: BLOCKED_PROCEDURE_IMPLEMENTATION_NOT_MATERIALIZED

required_procedures:
  - assert_git_directory_absent_exact
  - assert_not_git_repository_exact
  - observe_planloop_toplevel_exact
  - observe_planloop_head_exact
  - observe_planloop_index_manifest_exact
  - observe_planloop_staged_diff_exact
  - mkdir_exact_evidence_root
  - persist_pre_state_json
  - git_init_fixed_allowed_write_root
  - lstat_git_directory_exact
  - git_rev_parse_show_toplevel_allowed_root_exact_after
  - git_status_porcelain_v1_allowed_root_exact_after
  - git_remote_list_allowed_root_exact
  - git_rev_parse_head_absent_allowed_root_exact
  - write_command_transcript_json
  - write_post_state_json
  - write_result_json
```

No authorization can be issued until a procedure runner is supplied with an
exact implementation hash and each procedure's input/output closure is
mechanically verified against the gate spec.

## Binding Package Closeout

```yaml
binding_package:
  gate_spec_identity: MATERIALIZED
  run_and_root_identity: MATERIALIZED
  planloop_baseline_identity: MATERIALIZED
  git_identity: MATERIALIZED
  dedicated_auth_metadata: MATERIALIZED_REDACTED
  procedure_implementation_identity: UNRESOLVED

result: BLOCKED_PROCEDURE_IMPLEMENTATION_NOT_MATERIALIZED
execution_ready: false
execution_authorized: false
execution_completed: false
```

The unresolved procedure implementation is a design/materialization blocker,
not a runtime failure. This package does not permit creating `.git`, repairing
the runner, launching MCP, invoking Codex, or retrying B1.

