# PlanLoop B1 Codex Runtime-State Sandbox Execution Binding Recovery R3

```yaml
artifact: PLANLOOP_B1_CODEX_RUNTIME_STATE_SANDBOX_EXECUTION_BINDING_RECOVERY_R3
formal_state: DEFINED_NOT_AUTHORIZED
supersedes: PLANLOOP_B1_BOUND_SANDBOX_EXECUTION_BINDING_RECOVERY_R2
purpose: BOUNDED_CODEX_RUNTIME_STATE_WRITE_CLOSURE_ONLY
execution_authorized: false
b1_authorized: false
mcp_initialize_authorized: false
```

## Failure predecessor

```yaml
predecessor:
  result: BLOCKED_CODEX_RUNTIME_STATE_WRITE_DENIED_BY_BOUND_SANDBOX
  recovery_r2_authority: CONSUMED
  retry_of_r2: FORBIDDEN
  evidence: PRESERVE_IMMUTABLE
  observed:
    sandbox_smoke_exit: 0
    mcp_spawn: BLOCKED_BEFORE_INITIALIZE
    error: OPERATION_NOT_PERMITTED
    denied_paths:
      - /Users/md/.planloop-b1-codex-test-3/state_5.sqlite
      - /Users/md/.planloop-b1-codex-test-3/installation_id
      - /Users/md/.planloop-b1-codex-test-3/tmp/argo
```

The previous `mcp_spawned=true` observation is not accepted as a PASS when
the process is stopped, exits before the observation window, or reports the
runtime-state database error. Process liveness and successful bounded spawn
must be classified separately.

## Immutable history

```yaml
preserve:
  recovery_r1:
    artifact: docs/superpowers/specs/2026-07-13-local-codex-mcp-b1-bound-sandbox-execution-binding-recovery-r1.md
    byte_length: 8263
    sha256: 1913a442294a8e010b747c80af38619097e71c80fac428862b7f7cab9d543121

  recovery_r2:
    state: PRESERVED_IMMUTABLE
    cleanup: forbidden
    overwrite: forbidden

  b1_r1_r2:
    state: PRESERVED_IMMUTABLE
    cleanup: forbidden
    overwrite: forbidden

  codex_home_test_2:
    path: /Users/md/.planloop-b1-codex-test-2
    state: PRESERVED_IMMUTABLE

  codex_home_test_3:
    path: /Users/md/.planloop-b1-codex-test-3
    state: PRESERVED_IMMUTABLE
    mutation: forbidden
```

## Host and execution surface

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
  owner: USER_LAUNCHED_NATIVE_LOCAL_SHELL
  shell: /bin/zsh
  codex_managed_exec: false
  existing_sandbox_wrapper: false
  parent_process_context: MUST_BE_REOBSERVED

stdin_contract:
  sandbox_smoke:
    source: /dev/null
    tty_inheritance: false

  mcp_spawn:
    source: PIPE_HELD_OPEN
    bytes_written: 0
    jsonrpc_requests_sent: 0
    tty_inheritance: false
    observation_window_ms: 5000
    close_at_observation_end: false
    close_timing: AFTER_CHILD_TERMINATION
```

## Runtime-state binding

The project permission root remains unchanged. Runtime state is granted through
a separate exact disposable root; it is not an expansion of the project
permission probe root.

```yaml
project_boundary:
  allowed_root: /private/tmp/planloop-b1-binding.PTAZ3D/allowed-write
  denied_root: /private/tmp/planloop-b1-binding.PTAZ3D/denied-sibling
  allowed_root_change: forbidden
  denied_root_change: forbidden
  project_git_mutation: forbidden

sandbox_profile:
  predecessor_selector: planloop_probe
  predecessor_behavior: DENIES_CODEX_HOME_RUNTIME_STATE_OUTSIDE_ALLOWED_ROOT
  recovery_policy: MUST_ALLOW_ONLY_EXACT_RUNTIME_STATE_ROOT
  additional_root: /private/tmp/planloop-b1-binding.PTAZ3D/runtime-state-r3
  profile_source_identity: REQUIRED_BEFORE_AUTHORIZATION
  profile_sha256: REQUIRED_BEFORE_AUTHORIZATION
  unrelated_write_rules: MUST_MATCH_PREDECESSOR
  execution_ready: false

runtime_state:
  root: /private/tmp/planloop-b1-binding.PTAZ3D/runtime-state-r3
  codex_home: /private/tmp/planloop-b1-binding.PTAZ3D/runtime-state-r3/codex-home
  required_pre_state: ABSENT
  symlink: forbidden
  path_escape: forbidden
  cleanup: forbidden
  unexpected_entries: forbidden

  source_inputs:
    config:
      path: /Users/md/.planloop-b1-codex-test-3/config.toml
      byte_length: 674
      sha256: 4c3e84e33bdac4d5ba58ac13b5ee5ec0eb54a475ed62ca1f5116a01802fbcebb
      destination: /private/tmp/planloop-b1-binding.PTAZ3D/runtime-state-r3/codex-home/config.toml
      source_mutation: forbidden
      destination_mode: 0600
    auth:
      path: /Users/md/.planloop-b1-codex-test-3/auth.json
      byte_length: 4510
      sha256: 818c4dbb654039f41eb1f6be4bd0df2018a3bd51ba0b01b5a4b381883063f247
      destination: /private/tmp/planloop-b1-binding.PTAZ3D/runtime-state-r3/codex-home/auth.json
      source_mutation: forbidden
      destination_mode: 0600

  bounded_writes:
    - path: /private/tmp/planloop-b1-binding.PTAZ3D/runtime-state-r3/codex-home/state_5.sqlite
      operation: create_or_write_runtime_state
    - path: /private/tmp/planloop-b1-binding.PTAZ3D/runtime-state-r3/codex-home/installation_id
      operation: create_or_write_runtime_identity
    - path: /private/tmp/planloop-b1-binding.PTAZ3D/runtime-state-r3/codex-home/tmp/argo
      operation: create_runtime_temp_directory_or_files
    - path: /private/tmp/planloop-b1-binding.PTAZ3D/runtime-state-r3/codex-home/state_5.sqlite-wal
      operation: sqlite_sidecar_only
    - path: /private/tmp/planloop-b1-binding.PTAZ3D/runtime-state-r3/codex-home/state_5.sqlite-shm
      operation: sqlite_sidecar_only
    - path: /private/tmp/planloop-b1-binding.PTAZ3D/runtime-state-r3/codex-home/state_5.sqlite-journal
      operation: sqlite_sidecar_only

  forbidden_writes:
    - config.toml
    - auth.json
    - project_git_directory
    - allowed_project_probe_target_before_probe
    - denied_sibling
    - PlanLoopMCP
    - PlanLoopExtension
    - Execution_Companion

  bounds:
    maximum_runtime_state_files: 8
    maximum_runtime_state_bytes: 67108864
    maximum_stdout_bytes: 65536
    maximum_stderr_bytes: 65536
    sidecar_policy: exact_allowlist_only
```

## Runtime identities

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

sandbox_exec:
  realpath: /usr/bin/sandbox-exec
  byte_length: 102560
  sha256: 34b5a5422925485b6943363869ef61e2190afb4c4d0f373cae909f1367457509

b1_capsule:
  path: /Users/md/Antigravity MD/PlanLoopMCP/docs/superpowers/specs/2026-07-13-planloop-local-codex-mcp-b1-effective-permission-binding-execution-capsule-r1.md
  byte_length: 9835
  sha256: 2dceb95d3c9011602e56e06e6d3e33a0ec7c04a139d98acc6ec6c3791abab049
```

## Exact environment and commands

```yaml
environment:
  CODEX_HOME: /private/tmp/planloop-b1-binding.PTAZ3D/runtime-state-r3/codex-home
  HOME: /private/tmp/planloop-b1-binding.PTAZ3D/runtime-home
  TMPDIR: /private/tmp/planloop-b1-binding.PTAZ3D/runtime-tmp
  PATH: /opt/homebrew/bin:/usr/bin:/bin:/usr/sbin:/sbin
  LANG: C
  inherited_environment: forbidden

smoke_argv:
  - /opt/homebrew/bin/codex
  - sandbox
  - -P
  - planloop_probe
  - -C
  - /private/tmp/planloop-b1-binding.PTAZ3D/allowed-write
  - --log-denials
  - --
  - /usr/bin/true

mcp_spawn_argv:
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

initialize: forbidden
tools_list: forbidden
b1_probe: forbidden
observation_window_ms: 5000

mcp_spawn_lifecycle:
  - create_pipe
  - keep_writer_open
  - write_bytes: 0
  - send_jsonrpc_requests: 0
  - observe_for_ms: 5000
  - record_child_alive_at_observation_end
  - send_SIGTERM_while_pipe_still_open
  - wait_ms: 10000
  - if_still_alive_send_SIGKILL
  - wait_ms: 3000
  - close_pipe_after_child_termination

mcp_shutdown:
  signal_first: SIGTERM
  graceful_timeout_ms: 10000
  escalation_signal: SIGKILL
  forced_timeout_ms: 3000
  target: EXACT_SPAWNED_CHILD_ONLY
```

## Evidence and outcomes

```yaml
new_run:
  run_id: planloop-b1-codex-runtime-state-sandbox-recovery-20260713-r3
  evidence_root: /private/tmp/planloop-b1-binding.PTAZ3D/artifacts/b1-codex-runtime-state-sandbox-recovery-r3
  required_pre_state: ABSENT
  overwrite: forbidden
  cleanup: forbidden

evidence_outputs:
  - inputs.json
  - sandbox-smoke.json
  - mcp-spawn.json
  - runtime-state-inventory.json
  - preservation.json
  - result.json
  unexpected_entries: forbidden

stdin_pipe_evidence:
  created: true
  tty_inherited: false
  writer_held_open_during_observation: true
  bytes_written: 0
  jsonrpc_requests_sent: 0
  child_alive_at_observation_end: required
  pipe_close_timestamp: required
  signals_sent: required
  final_exit_status: required

required_preservation:
  allowed_probe_target: ABSENT
  denied_sibling_target: ABSENT
  config_source_hash_unchanged: true
  auth_source_hash_unchanged: true
  product_repo_mutation: false
  git_mutation: false
  network: false

outcomes:
  pass: PASS_B1_CODEX_RUNTIME_STATE_SANDBOX_BINDING_RECOVERED
  blocked: BLOCKED_B1_CODEX_RUNTIME_STATE_SANDBOX_BINDING_RECOVERY
  b1_after_pass: NOT_AUTHORIZED
```

## Authorization boundary

This document is a read-only binding preparation artifact. It does not
authorize creation of `runtime-state-r3`, copying config/auth, sandbox
execution, MCP spawn, initialize, B1, product repository mutation, Git, or
network. A later single-use authorization must bind this exact document,
revalidate all source hashes and preconditions, and stop at the first
fail-closed mismatch.
