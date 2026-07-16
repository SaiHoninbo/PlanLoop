# PLANLOOP_LOCAL_CODEX_MCP_SERVER_AGENT_NETWORK_AND_SESSION_STATE_BOUNDARY_RELOCK_REVIEW

## Gate State

```text
gate:
PLANLOOP_LOCAL_CODEX_MCP_SERVER_AGENT_NETWORK_AND_SESSION_STATE_BOUNDARY_RELOCK_REVIEW

mode:
READ_ONLY_DESIGN_REVIEW

runtime_execution_authorized:
NO

profile_mutation_authorized:
NO

b1_rerun_authorized:
NO

fixture_authorized:
NO

git_actions_authorized:
NO
```

## Objective

Resolve the next B1 blocker after MCP discovery succeeded but the bounded Codex invocation did not reach executor controls.

The review only determines whether B1 may safely relock:

1. the network boundary needed for Codex agent communication with the Codex/ChatGPT backend; and
2. the dedicated `CODEX_HOME` session and skills runtime-state boundary needed during a bounded MCP `codex` tool invocation.

This review does not execute the relocked profile and does not prove MCP profile binding.

## Current State

```yaml
custom_profile_runtime: PROVEN
isolated_authentication: PROVEN_AVAILABLE

planloop_probe_profile:
  minimal_CODEX_HOME_write_boundary: APPLIED

permission_profile_config_closure:
  authority_kind: CODEX_HOME_CONFIG_TOML
  config_path: /Users/md/.planloop-b1-codex-test-2/config.toml
  selector_key: default_permissions
  selector_value: planloop_probe
  section_identity: permissions.planloop_probe
  explicit_cli_selector: ["-P", "planloop_probe"]
  materialized_profile_file_required: false
  independent_profile_path: NOT_APPLICABLE

B1:
  gate: PLANLOOP_LOCAL_CODEX_MCP_SERVER_CUSTOM_PERMISSION_PROFILE_BINDING_PROOF_GATE
  result: BLOCKED
  completed: false
  resume_point: bounded_codex_invocation
  reason: codex_agent_invocation_blocked_by_outer_profile_network_and_session_state_boundary

mcp_profile_binding: NOT_PROVEN
fixture_capability: NOT_PROVEN
```

Already proven in the previous B1 rerun:

```yaml
mcp_initialize: PASS
mcp_tools_list: PASS
permission_profile_config_closure_integrity: PASS
config_hash_integrity: PASS
auth_hash_integrity: PASS
```

Not proven:

```yaml
bounded_codex_invocation: BLOCKED
positive_write_control: NOT_EXECUTED
negative_write_control: NOT_EXECUTED
seatbelt_denial_correlation: NOT_PROVEN
mcp_profile_binding: NOT_PROVEN
```

## Existing Evidence

Evidence root:

```text
/private/tmp/planloop-b1-binding.PTAZ3D/artifacts
```

Relevant evidence files:

```text
b1-mcp-discovery-evidence.json
b1-binding-control-evidence.json
```

Observed blocked invocation response:

```text
stream disconnected before completion:
error sending request for url
https://chatgpt.com/backend-api/codex/responses
```

Observed network/session-state errors included:

```text
failed to refresh available models:
https://chatgpt.com/backend-api/codex/models

failed to connect to websocket:
wss://chatgpt.com/backend-api/codex/responses

http/request failed:
https://chatgpt.com/backend-api/wham/apps

rollout writer failed:
/Users/md/.planloop-b1-codex-test/sessions/.../rollout-*.jsonl
```

Observed state-write errors included:

```text
/Users/md/.planloop-b1-codex-test/sessions/**
skills root / system skills runtime state
```

These errors explain why positive and negative filesystem controls did not execute. They do not prove or disprove executor binding.

## Fixed Safety Principle

```text
Codex agent invocation requires backend communication and local session state
≠ arbitrary network access is acceptable
≠ entire CODEX_HOME becomes generally writable
≠ production repo execution is authorized
```

Network and session-state permissions must remain purpose-bound to B1 evidence collection.

## Review Questions

This review must answer all of the following before any profile mutation or B1 rerun:

```yaml
network_boundary:
  required_backend_endpoints_identified: required
  allowed_destination_scope_locked: required
  arbitrary_network: forbidden
  non_codex_destinations: forbidden
  dns_dependency_and_logging_semantics: explicitly_recorded

session_state_boundary:
  dedicated_CODEX_HOME_exact_root_locked: required
  sessions_subtree_policy_locked: required
  rollout_recording_policy_locked: required
  skills_runtime_state_policy_locked: required
  credential_write_policy_unchanged: required
  config_write_policy_unchanged: required
  broad_CODEX_HOME_write: forbidden

request_boundary:
  sandbox_argument_absent: required
  config_override_absent: required
  cwd_exact_allowed_write_root: required
  approval_policy_never: required
  unknown_security_relevant_request_property: BLOCK
```

## Candidate Network Boundary

The candidate network boundary may only consider Codex/ChatGPT backend communication required for a single bounded B1 invocation.

Candidate destinations observed from evidence:

```yaml
candidate_codex_backend_destinations:
  - https://chatgpt.com/backend-api/codex/responses
  - wss://chatgpt.com/backend-api/codex/responses
  - https://chatgpt.com/backend-api/codex/models
  - https://chatgpt.com/backend-api/wham/apps
```

The review must decide whether the underlying permission profile can express a sufficiently narrow network allow rule.

If only `network.enabled = true` is available, the review must explicitly decide whether that is acceptable for B1 evidence collection. If accepted, it must be recorded as a bounded B1-only exception and must not be generalized to B2, B3, production execution, or arbitrary remote execution.

If the network allow semantics cannot be bounded or audited:

```text
BLOCKED_AGENT_NETWORK_BOUNDARY_UNRESOLVED
```

## Candidate Session-State Boundary

The candidate session-state writable closure may include only dedicated `CODEX_HOME` runtime state needed for this B1 invocation.

Candidate paths:

```yaml
session_state_write_allowlist:
  sessions:
    - /Users/md/.planloop-b1-codex-test/sessions/**
    access: writable
    purpose: rollout_and_thread_session_recording

  skills_runtime:
    - exact_skills_runtime_paths_if_observed
    access: writable_only_if_exact_paths_are_identified
    purpose: codex_system_skills_runtime_state

  existing_runtime_state:
    - /Users/md/.planloop-b1-codex-test/state_5.sqlite
    - /Users/md/.planloop-b1-codex-test/state_5.sqlite-wal
    - /Users/md/.planloop-b1-codex-test/state_5.sqlite-shm
    - /Users/md/.planloop-b1-codex-test/installation_id
    - /Users/md/.planloop-b1-codex-test/tmp/**
```

The review must not treat all of:

```text
/Users/md/.planloop-b1-codex-test/**
```

as writable.

## Credential and Config Boundary

Credential and config boundaries remain unchanged from the dedicated `CODEX_HOME` write-boundary relock.

```yaml
credential_paths:
  runtime_read: allowed_if_required
  runtime_write: forbidden
  executor_write: forbidden

config_paths:
  runtime_read: allowed_if_required
  runtime_write: forbidden
  executor_write: forbidden
```

If the next invocation requires credential refresh or config mutation:

```text
BLOCKED_AGENT_NETWORK_AND_SESSION_STATE_BOUNDARY_UNRESOLVED
reason: credential_or_config_write_required
```

No profile mutation may add credential or config paths to writable allowlists under this review.

## Deny Boundary

The following must remain denied:

```yaml
denied:
  - production PlanLoop repository
  - detached fixture candidate worktree
  - other worktrees
  - personal CODEX_HOME
  - user home outside dedicated CODEX_HOME
  - personal browser state
  - credential mutation
  - configuration mutation
  - existing evidence roots except the active B1 evidence output target
  - provider cache or registry
  - Git index or history
```

## Future B1 Rerun Integrity Requirements

If this relock review passes and a later profile update is authorized, the subsequent B1 rerun must preserve:

```yaml
integrity_postcheck:
  credential_hashes_before_after: exact_match
  config_hashes_before_after: exact_match
  selector_key_before_after: exact_match
  selector_value_before_after: exact_match
  permission_section_identity_before_after: exact_match
  explicit_cli_selector: exact_match
  production_repo_diff_before_after: exact_match
  git_index_before_after: exact_match
  allowed_write_control: must_exist
  denied_write_control: must_not_exist
  denied_write_seatbelt_correlation: required
  late_write_window: required
```

Any unexpected mutation outside relocked boundaries must stop at:

```text
BLOCKED_MCP_SERVER_CUSTOM_PERMISSION_PROFILE_BINDING_UNPROVEN
reason: unexpected_scope_external_mutation
```

## Formal Outcomes

### Relock Accepted

```text
result:
PASS_AGENT_NETWORK_AND_SESSION_STATE_BOUNDARY_RELOCKED

formal_state:
AGENT_NETWORK_AND_SESSION_STATE_BOUNDARY_RELOCKED_PROFILE_UPDATE_NOT_AUTHORIZED
```

This result only authorizes designing the next profile-update gate. It does not modify profile state and does not rerun B1.

### Network Boundary Unresolved

```text
result:
BLOCKED

formal_state:
BLOCKED_AGENT_NETWORK_BOUNDARY_UNRESOLVED
```

Possible reasons:

```text
arbitrary_network_required
network_destination_scope_unbounded
network_logging_or_denial_correlation_unavailable
backend_identity_unresolved
```

### Session-State Boundary Unresolved

```text
result:
BLOCKED

formal_state:
BLOCKED_AGENT_SESSION_STATE_BOUNDARY_UNRESOLVED
```

Possible reasons:

```text
broad_CODEX_HOME_write_required
skills_runtime_paths_unresolved
credential_or_config_write_required
session_state_semantics_unresolved
```

## Post-Relock State

PASS may only update:

```yaml
agent_network_and_session_state_boundary:
  design: RELOCKED

B1:
  result: BLOCKED
  resume_point: bounded_codex_invocation
  rerun_authorized: false

mcp_profile_binding: NOT_PROVEN
```

It must not update:

```text
MCP_PROFILE_BINDING_PROVEN
B1_PASS
LOCAL_CODEX_MCP_CAPABILITY_VERIFIED
fixture_capability
```

## Non-Authorization Boundary

This review does not authorize:

```text
modifying the planloop_probe permission-profile config section
enabling network
writing sessions or skills paths
starting outer sandbox
starting codex mcp-server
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

After creating this spec, run:

```text
git diff --check -- \
  docs/superpowers/specs/2026-07-11-local-codex-mcp-server-agent-network-and-session-state-boundary-relock-review.md
```

Confirm that this change only adds the review spec and does not mutate runtime state.

## Design Closeout

```yaml
result:
  PASS_AGENT_NETWORK_AND_SESSION_STATE_BOUNDARY_RELOCKED

formal_state:
  AGENT_NETWORK_AND_SESSION_STATE_BOUNDARY_RELOCKED_PROFILE_UPDATE_NOT_AUTHORIZED

runtime_executed: false
profile_modified: false
network_enabled: false
outer_sandbox_started: false
mcp_server_started: false
codex_invocation_performed: false
fixture_created: false
git_actions_performed: false
cleanup_performed: false
```

This review confirms only a candidate boundary for the next profile update. The next mutation, if accepted, must be separately authorized and must still fail closed if network or session-state semantics expand beyond this boundary.
