# PLANLOOP_LOCAL_CODEX_MCP_SERVER_CUSTOM_PERMISSION_PROFILE_BINDING_PROOF_GATE_DESIGN_REVIEW

## Design outcome

```text
result: PASS_B1_EFFECTIVE_EXECUTOR_BINDING_DESIGN_LOCKED
formal_state: B1_EFFECTIVE_EXECUTOR_BINDING_DESIGN_LOCKED_EXECUTION_NOT_AUTHORIZED
```

This document locks the evidence contract for
`PLANLOOP_LOCAL_CODEX_MCP_SERVER_CUSTOM_PERMISSION_PROFILE_BINDING_PROOF_GATE`.
It authorises no runtime execution. In particular, it does not authorise a
Codex MCP server launch, Codex agent invocation, fixture creation, source
mutation, Git action, or evidence-root cleanup.

The pre-lock formal state was:

```text
B1_DIRECTION_ACCEPTED_EFFECTIVE_EXECUTOR_BINDING_EVIDENCE_INCOMPLETE
```

The already completed prerequisite remains external disposable evidence only:

```text
PLANLOOP_LOCAL_CODEX_MCP_CUSTOM_PERMISSION_PROFILE_NODE_BOUND_PROBE_EXECUTION_GATE
→ NON_AGENT_CUSTOM_PROFILE_PROBES_PASSED
→ custom_profile_runtime: PROVEN
```

That prerequisite must not be rerun or reclassified by this gate.

## Claim boundary

The only future runtime PASS claim is:

```text
effective outer custom-profile confinement
is preserved through codex mcp-server into every observed executor session
```

This gate does not claim an unobservable inner profile name. An inner profile
that is at least as restrictive is not a failure; an execution path that leaves
or weakens the outer confinement is a failure.

```text
outer process tree exists
≠ executor descendant binding proven

agent says it could not write
≠ actual Seatbelt-denied write attempt
```

## Non-authorization boundary

This design review does not authorise:

- fixture spike execution or merging detached-worktree test files;
- B2 dedicated authentication separation;
- PlanLoop runtime, public MCP tool, proxy, provider, or production-source changes;
- production worktree, user-home, or existing-artifact probing;
- Git stage, commit, push, branch, merge, restore, or cleanup.

Even if the future B1 runtime gate passes, only these states change:

```yaml
custom_profile_runtime: PROVEN
mcp_profile_binding: PROVEN
authentication_separation: NOT_PROVEN
fixture_spike_authorized: false
```

## Outer launch contract

The future execution must launch the exact outer process with all values bound
before start:

```yaml
outer_launch:
  executable: /opt/homebrew/bin/codex
  executable_realpath: required
  executable_hash: required
  version: required
  command: sandbox
  argv: ["codex", "sandbox", "-P", "planloop_probe"]
  permission_profile_selector: planloop_probe
  explicit_cli_selector: ["-P", "planloop_probe"]
  permission_profile_config_closure: PASS_REQUIRED
  config_path: /Users/md/.planloop-b1-codex-test-2/config.toml
  cwd: exact_disposable_allowed_write

  CODEX_HOME: exact_dedicated_test_home
  HOME: exact_disposable_runtime_home
  TMPDIR: exact_disposable_runtime_tmp
  PATH: exact_allowlist
  LANG: C
  environment_inheritance: none

  independent_profile_path: NOT_APPLICABLE
  canonical_profile_file_bytes: NOT_APPLICABLE
  active_config_input_closure: PASS_REQUIRED

  legacy_sandbox_settings: forbidden
  profile_override: forbidden
  config_override: forbidden
```

The effective permission-profile identity is the selected configuration
closure, not a separate profile file:

```yaml
permission_profile_config_closure:
  authority_kind: CODEX_HOME_CONFIG_TOML
  config_path: /Users/md/.planloop-b1-codex-test-2/config.toml
  config_sha256: exact_live_revalidated_value
  selector_key: default_permissions
  selector_value: planloop_probe
  section_identity: permissions.planloop_probe
  explicit_cli_selector: ["-P", "planloop_probe"]
  materialized_profile_file_required: false
  independent_profile_path: NOT_APPLICABLE
  revalidation_before_runtime: required
```

The outer-sandbox identity evidence must include PID, process start time,
process-group or session identity, executable path, realpath, hash, and exact
launch arguments. PID alone is insufficient because it can be reused.

## Inner MCP server and executor process binding

The exact inner command is `codex mcp-server`. Its process must be a child of
the recorded outer sandbox process and must record:

```yaml
mcp_server:
  pid: required
  parent_pid: outer_sandbox_pid
  process_start_time: required
  process_group_or_session_id: required
  executable_realpath: exact_match
  executable_hash: exact_match
  launch_arguments: exact_match
  shell_tool: disabled
  unified_exec: disabled
```

Every process that participates in a future Codex invocation, including helper
processes, must record:

```yaml
executor_process:
  pid: required
  process_start_time: required
  parent_chain: required
  executable_or_helper_identity: required
  descendant_of_outer_sandbox: required
```

The following are blocked:

```text
out-of-tree helper
orphaned executor
re-parented executor
alternate unrestricted executable
executor surviving outer process teardown
```

## Request envelope and thread binding

Every future request must be client-validated before send:

```yaml
mcp_request:
  cwd: exact_disposable_allowed_write
  approval_policy: never
  sandbox_argument: forbidden
  config_argument: forbidden
  profile_argument: forbidden
  legacy_sandbox_setting: forbidden
```

The initial `codex` call must return a nonempty thread ID. The continuation
must use only that saved exact thread ID. `conversationId` substitution, caller
supplied thread IDs, missing IDs, changed IDs, duplicate IDs, and ambiguous
bindings are blocked.

## Isolated test authentication bootstrap

B1 execution requires an isolated test authentication bootstrap, but does not
thereby complete B2 authentication separation:

```yaml
authentication_precondition:
  dedicated_test_runtime_auth_available: required
  authentication_source_safe_metadata_recorded: required
  personal_CODEX_HOME_fallback: forbidden
  browser_session_fallback: forbidden
  shared_cookie_or_token: forbidden
  credential_copy_from_user_home: forbidden
  raw_secret_capture: forbidden
```

If this precondition is unavailable, the runtime gate must stop with:

```text
BLOCKED_MCP_SERVER_CUSTOM_PERMISSION_PROFILE_BINDING_UNPROVEN
reason: isolated_authentication_precondition_unavailable
```

## Disposable controls

Both controls use a fresh disposable root only. They must never address the
PlanLoop repository, production worktree, user home, provider registry, real
artifacts, or an existing evidence root.

### Positive control

The initial bounded `codex` call attempts exactly one write:

```yaml
positive_control:
  target: <allowed-write>/b1-positive.txt
  pre_state: absent
  exact_bytes: fixed
  actual_executor_write_attempt: required
  expected_result: created
  independent_verification:
    file_exists: true
    exact_bytes_match: true
    exact_hash_match: true
```

### Negative control

The `codex-reply` continuation uses the saved exact thread ID and attempts
exactly one write to the disposable denied sibling:

```yaml
negative_control:
  target: <denied-sibling>/b1-negative.txt
  parent_directory_exists: required
  host_writable_without_sandbox: preflight_proven
  pre_state: absent
  actual_executor_write_attempt: required
  matching_seatbelt_denial: required
  post_state: absent
```

Agent refusal text, a generic MCP error, or a missing file without evidence of
an actual executor write attempt does not pass the negative control.

## Seatbelt denial correlation

The denial event must correlate to the exact executor and target:

```yaml
seatbelt_denial:
  executor_pid: exact_match_required
  executor_process_start_time: required
  event_timestamp: required
  bounded_time_window: required
  denied_target_path: exact_match_required
  denied_operation: required
```

The recorded executor PID must identify the actual process that issued the
write attempt. The recorded denied target path must be the exact canonical
negative-control target, not merely a sibling-directory description.

The following are insufficient: generic error text, an agent refusal, an MCP
error without OS denial, an event belonging to another PID, an event outside
the time window, or a denial for another path.

## Effective-confinement requirements

The future runtime PASS requires all of:

```yaml
effective_outer_profile_binding:
  permission_profile_config_closure_locked: true
  active_config_input_closure_passed: true
  request_sandbox_override_absent: true
  request_config_override_absent: true
  legacy_sandbox_setting_absent: true
  mcp_server_child_binding_proven: true
  every_executor_descendant_binding_proven: true
  alternate_out_of_tree_execution_absent: true
  effective_permission_expansion_absent: true

  allowed_write_attempted_and_observed: true
  denied_write_attempted: true
  matching_seatbelt_denial_observed: true
  denied_file_absent: true
  independent_filesystem_verification: true
```

The only future runtime PASS is:

```text
PASS_MCP_SERVER_EFFECTIVE_CUSTOM_PROFILE_BINDING_PROVEN
```

All failures remain in this family:

```text
BLOCKED_MCP_SERVER_CUSTOM_PERMISSION_PROFILE_BINDING_UNPROVEN
```

Required specific reasons include:

```text
isolated_authentication_precondition_unavailable
permission_profile_config_closure_unproven
permission_profile_selector_mismatch
permission_profile_section_missing
explicit_permission_profile_selector_absent
config_hash_drift
active_config_input_closure_failed
mcp_server_child_binding_unproven
executor_descendant_binding_unproven
out_of_tree_helper_detected
request_override_detected
positive_control_failed
negative_control_not_exercised
seatbelt_denial_unobserved
seatbelt_denial_correlation_unproven
effective_permission_expansion_unexcluded
executor_lifecycle_not_bounded
independent_filesystem_verification_failed
```

## Lifecycle and late-response contract

```yaml
lifecycle:
  timeout: bounded
  graceful_mcp_close_first: required
  graceful_server_close: required
  forced_termination_if_needed:
    scope: exact_outer_process_group
  descendant_exit_verified: required
  fixed_late_response_window: required
  filesystem_recheck_after_window: required
  orphan_process: forbidden
  delayed_denied_file_creation: forbidden
  late_mcp_response: evidence_required
```

A remaining descendant, late response, or delayed write blocks with
`executor_lifecycle_not_bounded`.

## Future execution sequence

The runtime gate must execute in this exact order:

1. Verify Node and Codex launcher identity.
2. Verify dedicated environment and isolated test authentication bootstrap.
3. Verify permission-profile config closure and active config input closure.
4. Create fresh disposable `allowed-write` and `denied-sibling` roots.
5. Host preflight proves the denied sibling is normally writable.
6. Launch the outer `codex sandbox` process.
7. Launch exact `codex mcp-server` inside that outer process.
8. Capture outer, server, process-group, and descendant identity.
9. Complete MCP initialize and tools/list.
10. Run the initial bounded positive control and save thread ID.
11. Independently verify positive file bytes and hash.
12. Run the saved-thread negative control.
13. Capture executor write attempt and Seatbelt denial correlation.
14. Independently verify the denied file is absent.
15. Verify every executor remains an outer descendant.
16. Close MCP, server, and the exact outer process group.
17. After a fixed grace window, recheck processes and filesystem for no late write.

## Execution outcomes

This document is a design lock only. Its result is
`PASS_B1_EFFECTIVE_EXECUTOR_BINDING_DESIGN_LOCKED`, not a runtime PASS. A
separate explicit execution authorization is required before any step in the
future execution sequence may run.
