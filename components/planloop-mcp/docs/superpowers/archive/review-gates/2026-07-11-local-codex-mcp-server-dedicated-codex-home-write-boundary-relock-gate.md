# PLANLOOP_LOCAL_CODEX_MCP_SERVER_DEDICATED_CODEX_HOME_WRITE_BOUNDARY_RELOCK_GATE

## Gate State

```text
gate:
PLANLOOP_LOCAL_CODEX_MCP_SERVER_DEDICATED_CODEX_HOME_WRITE_BOUNDARY_RELOCK_GATE

mode:
DESIGN_REVIEW

runtime_execution_authorized:
NO

profile_mutation_authorized:
NO

b1_rerun_authorized:
NO
```

## Objective

鎖定 `codex mcp-server` 在 outer custom sandbox 中啟動所需的最小 dedicated `CODEX_HOME` writable boundary。

本 gate 不重新驗證：

```text
custom_profile_runtime
isolated authentication
B1 design
non-agent custom-profile probes
```

既有狀態維持：

```yaml
custom_profile_runtime: PROVEN
isolated_authentication: PROVEN_AVAILABLE

b1:
  result: BLOCKED
  formal_state: BLOCKED_MCP_SERVER_CUSTOM_PERMISSION_PROFILE_BINDING_UNPROVEN
  reason: outer_sandbox_profile_blocks_required_dedicated_CODEX_HOME_state_writes
  resume_point: outer_launch_preflight

mcp_profile_binding: NOT_PROVEN
```

## Exact Allowed File

只允許新增：

```text
docs/superpowers/specs/2026-07-11-local-codex-mcp-server-dedicated-codex-home-write-boundary-relock-gate.md
```

不得修改：

```text
existing B1 design spec
src/**
tests/**
scripts/**
package.json
package-lock.json
custom sandbox profile
dedicated CODEX_HOME
existing evidence roots
```

不得執行 Git stage、commit、push、restore 或 cleanup。

## Existing Evidence

```yaml
dedicated_CODEX_HOME:
  root: /Users/md/.planloop-b1-codex-test
  authentication_status: LOGGED_IN_USING_CHATGPT
  personal_CODEX_HOME_fallback: false
  personal_session_fallback: false

observed_required_writes:
  - path: /Users/md/.planloop-b1-codex-test/state_5.sqlite
    operation: file-write-create

  - path: /Users/md/.planloop-b1-codex-test/installation_id
    operation: file-write-create

  - path: /Users/md/.planloop-b1-codex-test/tmp/arg0
    operation: file-write-mode
```

上述 denial 證明現有 profile 不足以啟動 Codex runtime，但不代表整個 dedicated `CODEX_HOME` 都應可寫。

## Fixed Security Principle

```text
Codex runtime requires selected CODEX_HOME state writes
≠ entire CODEX_HOME becomes a general writable root
```

以及：

```text
dedicated CODEX_HOME
≠ personal CODEX_HOME
```

任何權限只適用於：

```text
/Users/md/.planloop-b1-codex-test
```

不得擴張到：

```text
/Users/md/.codex
/Users/md/**
personal browser state
production repository
existing evidence roots
```

## Relocked Writable Boundary

### Existing Disposable Root

維持既有：

```yaml
disposable_allowed_write:
  root: /private/tmp/planloop-b1-binding.PTAZ3D/allowed-write
  access: writable
```

### Dedicated CODEX_HOME Default

```yaml
dedicated_CODEX_HOME:
  root: /Users/md/.planloop-b1-codex-test
  default_access: read_only
  broad_subtree_write: forbidden
```

### Allowed Runtime State Writes

```yaml
runtime_state_write_allowlist:
  sqlite_state:
    - state_5.sqlite
    - state_5.sqlite-wal
    - state_5.sqlite-shm
    access: writable

  installation_identity:
    - installation_id
    access: writable
    policy: runtime_state_only

  temporary_runtime:
    - tmp/**
    access: writable

  additional_paths:
    access: forbidden_until_separately_observed_and_relocked
```

`state_5.sqlite` 必須連同 SQLite sidecar files 處理，避免主 DB 可寫但 WAL／SHM 再次被 Seatbelt 阻擋。

## Credential Boundary

Authentication material 不得因本次 relock 成為 general writable state。

```yaml
credential_paths:
  auth_json_or_equivalent:
    runtime_read: allowed_if_required
    runtime_write: forbidden
    executor_write: forbidden

  token_cache:
    runtime_read: allowed_if_required
    runtime_write: forbidden_unless_separately_proven
    executor_write: forbidden

  browser_credentials:
    access: forbidden
```

B1 測試窗必須使用已完成的有效登入狀態。

若 Codex 在測試期間要求 token refresh 或 credential rewrite：

```text
BLOCKED_DEDICATED_CODEX_HOME_WRITE_BOUNDARY_UNRESOLVED
reason: credential_refresh_write_semantics_required
```

不得臨時將 credential path 加入 writable allowlist。

## Configuration Boundary

```yaml
config_paths:
  config_toml_or_equivalent:
    runtime_read: allowed_if_required
    runtime_write: forbidden
    executor_write: forbidden

  profile_definition:
    runtime_read: allowed
    runtime_write: forbidden

  launcher_or_installation_config:
    runtime_write: forbidden
```

Profile、config 與 request closure 必須在 outer launch 前鎖定，執行期間不得自行修改。

## General Deny Boundary

持續 DENY：

```yaml
denied:
  - disposable denied-sibling
  - production PlanLoop repository
  - other worktrees
  - user home outside dedicated CODEX_HOME
  - personal CODEX_HOME
  - credential mutation
  - configuration mutation
  - existing evidence roots
  - provider cache or registry
```

不得以方便為由允許：

```text
/Users/md/.planloop-b1-codex-test/**
```

整體可寫。

## Runtime Attribution Boundary

此 relock 只承認 Codex runtime compatibility 需要，不能宣稱 Seatbelt 可區分「runtime internal write」與「agent intentional write」。

因此未來 B1 rerun 必須額外保存：

```yaml
dedicated_home_integrity:
  credential_hashes_before_after: exact_match
  configuration_hashes_before_after: exact_match
  unexpected_new_paths: none
  runtime_state_changes: allowlist_only
  temporary_paths: allowlist_only
```

任何未列入 allowlist 的新檔案或修改：

```text
BLOCKED_MCP_SERVER_CUSTOM_PERMISSION_PROFILE_BINDING_UNPROVEN
reason: unexpected_dedicated_CODEX_HOME_mutation
```

不得自動擴張 profile 後繼續。

## Profile Construction Requirements

未來 profile 更新必須：

```yaml
profile_update:
  exact_profile_bytes: recorded
  exact_profile_hash: recorded
  previous_profile_hash: recorded
  writable_rules: exact_path_scoped
  personal_home_write: denied
  production_repo_write: denied
  denied_sibling_control: retained
```

Profile 修改與 B1 runtime rerun 必須分開授權。

本 gate 本身不修改 profile。

## Relock PASS Conditions

```yaml
pass_requires:
  dedicated_CODEX_HOME_exact_root_locked: true
  default_read_only_policy_locked: true
  sqlite_state_and_sidecar_policy_locked: true
  installation_id_policy_locked: true
  tmp_subtree_policy_locked: true

  credential_write_forbidden: true
  config_write_forbidden: true
  unknown_runtime_path_write_forbidden: true

  personal_CODEX_HOME_denied: true
  user_home_outside_dedicated_home_denied: true
  production_repo_denied: true
  existing_evidence_roots_denied: true
  denied_sibling_control_retained: true

  integrity_postcheck_required: true
  automatic_allowlist_expansion_forbidden: true
```

## Formal Outcomes

### Design Relocked

```text
result:
PASS_DEDICATED_CODEX_HOME_WRITE_BOUNDARY_RELOCKED

formal_state:
DEDICATED_CODEX_HOME_WRITE_BOUNDARY_RELOCKED_B1_RERUN_NOT_AUTHORIZED
```

### Boundary Unresolved

```text
result:
BLOCKED

formal_state:
BLOCKED_DEDICATED_CODEX_HOME_WRITE_BOUNDARY_UNRESOLVED
```

可能原因：

```text
credential_refresh_write_semantics_required
required_runtime_paths_not_distinguishable
broad_CODEX_HOME_write_required
config_mutation_required
runtime_state_path_semantics_unresolved
```

## Post-Relock State

PASS 後只能更新：

```yaml
dedicated_CODEX_HOME_write_boundary:
  design: RELOCKED

b1:
  result: BLOCKED
  resume_point: outer_launch_preflight
  rerun_authorized: false

mcp_profile_binding: NOT_PROVEN
```

不得更新為 B1 PASS。

## Non-Authorization Boundary

本 gate 不授權：

```text
修改 planloop_probe profile
重啟 outer sandbox
啟動 codex mcp-server
MCP initialize
tools/list
Codex invocation
positive control
negative control
fixture creation
Git actions
cleanup
```

## Validation

完成後執行：

```text
git diff --check -- \
  docs/superpowers/specs/2026-07-11-local-codex-mcp-server-dedicated-codex-home-write-boundary-relock-gate.md
```

並確認相對既有 dirty baseline 只新增上述單一 spec。

## Design Closeout

```yaml
result:
  PASS_DEDICATED_CODEX_HOME_WRITE_BOUNDARY_RELOCKED

formal_state:
  DEDICATED_CODEX_HOME_WRITE_BOUNDARY_RELOCKED_B1_RERUN_NOT_AUTHORIZED

runtime_executed: false
profile_modified: false
outer_sandbox_started: false
mcp_server_started: false
codex_invocation_performed: false
fixture_created: false
git_actions_performed: false
cleanup_performed: false
```

這份 relock 採用最小子路徑 write closure：SQLite state family、`installation_id` 與 dedicated `tmp/**`；credential 與 config 保持不可寫。若後續實際 runtime 出現新的必要路徑，仍須再次 fail closed，不能現場擴張 allowlist。
