# PlanLoop B1 Codex Runtime-State Sandbox Profile Binding R3

```yaml
artifact: PLANLOOP_B1_CODEX_RUNTIME_STATE_SANDBOX_PROFILE_BINDING_R3
formal_state: DEFINED_NOT_AUTHORIZED
purpose: EXACT_PROFILE_SOURCE_AND_POLICY_PROJECTION_ONLY
execution_authorized: false
sandbox_execution: false
mcp_spawn: false
b1_authorized: false
```

## Predecessor profile review

```yaml
predecessor_source:
  path: /Users/md/.planloop-b1-codex-test-3/config.toml
  byte_length: 674
  sha256: 4c3e84e33bdac4d5ba58ac13b5ee5ec0eb54a475ed62ca1f5116a01802fbcebb
  mutation: forbidden
  preservation: immutable

selector:
  value: planloop_probe
  parser_or_loader: CODEX_HOME/config.toml

confirmed_mismatches:
  runtime_paths_reference: /Users/md/.planloop-b1-codex-test-2
  required_runtime_paths: /Users/md/.planloop-b1-codex-test-3
  network_enabled: true
  required_network_policy: false
  sessions_write_rule: PRESENT_BUT_NOT_REQUIRED_AND_NOT_RETAINED
```

The predecessor config cannot be used for R3. It is preserved unchanged and
is not silently rewritten.

## New profile source definition

```yaml
source:
  proposed_exact_path: /private/tmp/planloop-b1-binding.PTAZ3D/runtime-state-r3/profile/config.toml
  required_pre_state: ABSENT
  source_materialization: NOT_PERFORMED
  serialization: UTF8_LF_TRAILING_LF
  byte_length: 886
  expected_sha256: 10a703e23e3222cf99b577140f669ca46222cb0a91bdce33f38ed47707015f42
  observed_sha256: NOT_AVAILABLE_UNTIL_MATERIALIZATION

source_authority:
  exact_bytes: EMBEDDED_BELOW
  predecessor_modified: false
  automatic_normalization: forbidden
  automatic_path_rewrite: forbidden
```

The exact proposed source bytes are:

```toml
default_permissions = "planloop_probe"

[features]
shell_tool = false
unified_exec = false

[permissions.planloop_probe]
extends = ":read-only"

[permissions.planloop_probe.filesystem]
"/private/tmp/planloop-b1-binding.PTAZ3D/allowed-write" = "write"
"/private/tmp/planloop-b1-binding.PTAZ3D/runtime-state-r3/codex-home/state_5.sqlite" = "write"
"/private/tmp/planloop-b1-binding.PTAZ3D/runtime-state-r3/codex-home/state_5.sqlite-wal" = "write"
"/private/tmp/planloop-b1-binding.PTAZ3D/runtime-state-r3/codex-home/state_5.sqlite-shm" = "write"
"/private/tmp/planloop-b1-binding.PTAZ3D/runtime-state-r3/codex-home/state_5.sqlite-journal" = "write"
"/private/tmp/planloop-b1-binding.PTAZ3D/runtime-state-r3/codex-home/installation_id" = "write"
"/private/tmp/planloop-b1-binding.PTAZ3D/runtime-state-r3/codex-home/tmp/argo" = "write"

[permissions.planloop_probe.network]
enabled = false
```

## Effective policy projection

```yaml
policy_delta:
  allowed:
    - /private/tmp/planloop-b1-binding.PTAZ3D/allowed-write
    - /private/tmp/planloop-b1-binding.PTAZ3D/runtime-state-r3/codex-home/state_5.sqlite
    - /private/tmp/planloop-b1-binding.PTAZ3D/runtime-state-r3/codex-home/state_5.sqlite-wal
    - /private/tmp/planloop-b1-binding.PTAZ3D/runtime-state-r3/codex-home/state_5.sqlite-shm
    - /private/tmp/planloop-b1-binding.PTAZ3D/runtime-state-r3/codex-home/state_5.sqlite-journal
    - /private/tmp/planloop-b1-binding.PTAZ3D/runtime-state-r3/codex-home/installation_id
    - /private/tmp/planloop-b1-binding.PTAZ3D/runtime-state-r3/codex-home/tmp/argo

  readonly:
    - /private/tmp/planloop-b1-binding.PTAZ3D/runtime-state-r3/codex-home/config.toml
    - /private/tmp/planloop-b1-binding.PTAZ3D/runtime-state-r3/codex-home/auth.json
    - /Users/md/.planloop-b1-codex-test-3/config.toml
    - /Users/md/.planloop-b1-codex-test-3/auth.json

  preserved_from_predecessor:
    - allowed project root
    - denied sibling
    - arbitrary path denial
    - product repository denial
    - Git mutation denial
    - existing evidence-root denial
    - personal CODEX_HOME denial
    - inherited environment denial

  forbidden:
    - /Users/md/.planloop-b1-codex-test-2/**
    - /Users/md/.codex/**
    - /Users/md/** outside explicitly bound inputs
    - broad CODEX_HOME write
    - sessions/**
    - credential mutation
    - config mutation
    - network
```

## Required materialization-time checks

```yaml
profile_review:
  source_bytes_hash_match: required
  selector_matches_argv: true
  runtime_state_root_allowed: true
  config_auth_destination_readonly_after_materialization: true
  unrelated_rules_identical: true
  allowed_project_root_unchanged: true
  denied_root_unchanged: true
  network_disabled: true
  unexpected_rules: forbidden
  unexpected_entries: forbidden
```

Parent directories for the disposable runtime root and exact config/auth
destinations must be preflighted and separately bound before execution. This
document does not authorize creating them.

## Exact runtime command projection

```yaml
CODEX_HOME: /private/tmp/planloop-b1-binding.PTAZ3D/runtime-state-r3/codex-home
selector: planloop_probe
inherited_environment: forbidden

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

## Binding outcome

```yaml
profile_binding:
  path: /private/tmp/planloop-b1-binding.PTAZ3D/runtime-state-r3/profile/config.toml
  byte_length: 886
  sha256: 10a703e23e3222cf99b577140f669ca46222cb0a91bdce33f38ed47707015f42
  selector: planloop_probe
  effective_config_path: CODEX_HOME/config.toml
  runtime_state_root_allowed: true
  unrelated_rules_preserved: true
  source_materialized: false
  execution_ready: false
  authorized: false
```

The expected profile source is not materialized in this read-only preparation
step. No runtime-state root, config copy, auth copy, sandbox, MCP process,
initialize, B1 probe, Git, network, or product repository mutation is
authorized.
