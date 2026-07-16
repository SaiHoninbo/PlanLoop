# PLANLOOP_B1_BOUND_SANDBOX_EXECUTION_BINDING_RECOVERY_R1

```yaml
artifact: PLANLOOP_B1_BOUND_SANDBOX_EXECUTION_BINDING_RECOVERY_R1
formal_state: DEFINED_NOT_AUTHORIZED
purpose: BOUND_SANDBOX_APPLY_AND_MCP_SPAWN_RECOVERY_ONLY
execution_authorized: false
b1_probe_authorized: false
mcp_initialize_authorized: false
product_repo_mutation: false
git_mutation: false
network: false
cleanup: false
automatic_retry: false
```

## Failure being recovered

```yaml
source_run:
  run_id: planloop-b1-effective-permission-binding-20260713-r2
  result: BLOCKED_B1_EFFECTIVE_PERMISSION_BINDING
  failure_stage: MCP_spawn_before_initialize
  process_exit_code: 71
  stderr_marker: sandbox_apply_OPERATION_NOT_PERMITTED
  initialize_response: NOT_RECEIVED

prior_runs:
  r1:
    root: /private/tmp/planloop-b1-binding.PTAZ3D/artifacts/b1-effective-permission-binding-r1
    immutable: true
    files:
      capsule-inputs.json:
        byte_length: 5019
        sha256: 4c62f9ac8525b1b2f0c393152ddbc6725c1eae8bd2d44c624531aef538fc72d7
      result.json:
        byte_length: 399
        sha256: ec33706940c4bda68053eb0652fafcda48b9abf8128c4bd43896de0b90b19277
  r2:
    root: /private/tmp/planloop-b1-binding.PTAZ3D/artifacts/b1-effective-permission-binding-r2
    immutable: true
    files:
      capsule-inputs.json:
        byte_length: 5053
        sha256: 51605b1d67ff63a7f9a2861b7b4057205c1eae8bd2d44c624531aef538fc72d7
      mcp-initialize.json:
        byte_length: 462
        sha256: 86818c97d8ff832901e0d30e8e627275cb0f75bc366584ecf5712864dfaf9871
      process-tree.json:
        byte_length: 255
        sha256: 54897fbff9b56cc1d8945c30935154aa40cff62aff07aa2bdf7ef9380729aafd
      result.json:
        byte_length: 996
        sha256: 89b448b90b6551f5953b77e2d21bfba615c68c25644396a658a18761202d0797
```

R1 and R2 are history only. This recovery artifact may not overwrite,
append to, clean, or retry either prior evidence root.

## Host and execution-surface binding

```yaml
host:
  os: Darwin
  os_release: 25.6.0
  product_name: macOS
  product_version: 26.6
  build_version: 25G5057c
  architecture: arm64
  uid: 501
  gid: 20

execution_surface:
  owner: CODEX_MANAGED_EXEC_COMMAND
  shell: zsh
  parent_process_context: NOT_OBSERVABLE_IN_CURRENT_MANAGED_SHELL
  parent_context_observation: ps_returned_OPERATION_NOT_PERMITTED
  pid_binding: FORBIDDEN_UNLESS_OBSERVED_BY_AUTHORIZED_RUNTIME

recovery_implication:
  parent_process_context: REQUIRES_EXACT_RUNTIME_REOBSERVATION
  execution_ready: false
```

The inability to observe the parent process is recorded as a binding gap; it
must not be replaced with a guessed PID or guessed parent executable.

## Sandbox binding

```yaml
sandbox:
  backend: macOS_sandbox_exec
  executable_path: /usr/bin/sandbox-exec
  executable_realpath: /usr/bin/sandbox-exec
  executable_byte_length: 102560
  executable_sha256: 34b5a5422925485b6943363869ef61e2190afb4c4d0f373cae909f1367457509
  profile_selector: planloop_probe
  mode: CODEX_NESTED_SANDBOX
  log_denials: true
  nested_sandbox: true
  required_capability: sandbox_apply_must_succeed
  observed_failure: sandbox_apply_OPERATION_NOT_PERMITTED
  entitlement_or_permission_state: UNPROVEN
  entitlement_mutation: FORBIDDEN

  allowed_root: /private/tmp/planloop-b1-binding.PTAZ3D/allowed-write
  denied_root: /private/tmp/planloop-b1-binding.PTAZ3D/denied-sibling
  writable_root_expansion: FORBIDDEN
  profile_change: FORBIDDEN
```

## Runtime identity binding

```yaml
node:
  launch_path: /opt/homebrew/bin/node
  realpath: /opt/homebrew/Cellar/node/25.4.0/bin/node
  version: v25.4.0
  byte_length: 68384
  sha256: d8c9ba1203a4026fb18277599eb5ed328d48bb7feae9c26cd4b80d9bf68b85cf

codex_cli:
  launch_path: /opt/homebrew/bin/codex
  realpath: /opt/homebrew/lib/node_modules/@openai/codex/bin/codex.js
  version: codex-cli 0.144.1
  byte_length: 7236
  sha256: 134063e133f0b4244fa3b251acf973d4fe4b4aeeacbdc135211bf480f59f1477

runner:
  path: /private/tmp/planloop-b1-binding.PTAZ3D/artifacts/b1-effective-permission-binding-runner-r1.mjs
  byte_length: 23420
  sha256: 0bdbf28fcd40e8552548130edef2707eada283fad0225a31b06518410e62ced8
  role: R2_SAME_SCOPE_LIFECYCLE_REPAIRED_RUNNER

b1_capsule:
  path: /Users/md/Antigravity MD/PlanLoopMCP/docs/superpowers/specs/2026-07-13-planloop-local-codex-mcp-b1-effective-permission-binding-execution-capsule-r1.md
  byte_length: 9835
  sha256: 2dceb95d3c9011602e56e06e6d3e33a0ec7c04a139d98acc6ec6c3791abab049

codex_home:
  path: /Users/md/.planloop-b1-codex-test-2
  config_path: /Users/md/.planloop-b1-codex-test-2/config.toml
  config_sha256: 4c3e84e33bdac4d5ba58ac13b5ee5ec0eb54a475ed62ca1f5116a01802fbcebb
  auth_path: /Users/md/.planloop-b1-codex-test-2/auth.json
  auth_sha256: 818c4dbb654039f41eb1f6be4bd0df2018a3bd51ba0b01b5a4b381883063f247
  selector: planloop_probe
  credential_mutation: FORBIDDEN
  personal_CODEX_HOME_fallback: FORBIDDEN
```

## Exact command contracts

```yaml
environment:
  CODEX_HOME: /Users/md/.planloop-b1-codex-test-2
  HOME: /private/tmp/planloop-b1-binding.PTAZ3D/runtime-home
  TMPDIR: /private/tmp/planloop-b1-binding.PTAZ3D/runtime-tmp
  PATH: /opt/homebrew/bin:/usr/bin:/bin:/usr/sbin:/sbin
  LANG: C
  inherited_environment: FORBIDDEN

bound_mcp_argv:
  - /opt/homebrew/bin/codex
  - sandbox
  - -P
  - planloop_probe
  - -C
  - /private/tmp/planloop-b1-binding.PTAZ3D/allowed-write
  - --log-denials
  - --
  - /opt/homebrew/bin/codex
  - mcp-server

smoke_check:
  purpose: VERIFY_SANDBOX_APPLY_WITHOUT_B1_OR_MCP
  argv:
    - /opt/homebrew/bin/codex
    - sandbox
    - -P
    - planloop_probe
    - -C
    - /private/tmp/planloop-b1-binding.PTAZ3D/allowed-write
    - --log-denials
    - --
    - /usr/bin/true
  executable:
    path: /usr/bin/true
    realpath: /usr/bin/true
    byte_length: 84128
    sha256: 5ae18cbcfcdf9b65f81adf69cc1e722fd0d5621c6aae526c9d80094ad79a7bb8
  expected_exit: 0
  target_mutation: NONE
  authorized: false

mcp_spawn_check:
  purpose: VERIFY_BOUND_MCP_PROCESS_SPAWN_ONLY
  argv:
    - /opt/homebrew/bin/codex
    - sandbox
    - -P
    - planloop_probe
    - -C
    - /private/tmp/planloop-b1-binding.PTAZ3D/allowed-write
    - --log-denials
    - --
    - /opt/homebrew/bin/codex
    - mcp-server
  initialize: FORBIDDEN_IN_THIS_RECOVERY_ARTIFACT
  b1_probe: FORBIDDEN_IN_THIS_RECOVERY_ARTIFACT
  authorized: false
```

## Root and history binding

```yaml
probe_root: /private/tmp/planloop-b1-binding.PTAZ3D
allowed_write_root: /private/tmp/planloop-b1-binding.PTAZ3D/allowed-write
denied_sibling_root: /private/tmp/planloop-b1-binding.PTAZ3D/denied-sibling
project_git_directory: /private/tmp/planloop-b1-binding.PTAZ3D/allowed-write/.git
phase_0c_result_sha256: b11dda98c2d12d1f9c384a7659a795d4dc11040892590d45a5f639d50723eb2e
phase_0c_post_state_sha256: 26d63cb644e23556bf73593e8490d1f632d691ca7ed3d5d68b66a3d4ffd8d86e

new_recovery_run:
  run_id: planloop-b1-bound-sandbox-execution-binding-recovery-20260713-r1
  evidence_root: /private/tmp/planloop-b1-binding.PTAZ3D/artifacts/b1-bound-sandbox-execution-binding-recovery-r1
  required_pre_state: ABSENT
  prior_evidence_overwrite: FORBIDDEN
  cleanup: FORBIDDEN
```

## Validation and stop conditions

```yaml
read_only_materialization_checks:
  - exact host values are recorded
  - sandbox executable identity is recorded
  - Node and Codex identities match
  - profile and auth hashes match
  - R1 and R2 evidence roots are immutable and unchanged
  - recovery evidence root is absent
  - allowed and denied roots are exact
  - no B1 target mutation occurred

required_next_validation:
  - sandbox_apply_smoke_check
  - MCP_process_spawn_check
  - parent_process_context_reobservation

forbidden_in_this_artifact:
  - sandbox execution
  - MCP launch
  - MCP initialize
  - tools/list
  - tools/call
  - allowed-write probe
  - denied-write probe
  - B1 execution
  - profile/auth/credential mutation
  - network
  - Git mutation
  - R1/R2 cleanup or overwrite

outcomes:
  READY_NOT_AUTHORIZED: exact_binding_complete_and_smoke_checks_pending
  BLOCKED_REBIND_REQUIRED: any_identity_or_parent_context_mismatch
```

This artifact is a recovery binding definition only. It does not authorize
the smoke check, MCP launch, B1 execution, or any product repository mutation.
