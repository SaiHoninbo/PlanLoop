# PLANLOOP_LOCAL_CODEX_MCP_SERVER_PROJECT_ROOT_AND_INVOCATION_BOUNDARY_RELOCK_REVIEW

## Gate State

```text
gate:
PLANLOOP_LOCAL_CODEX_MCP_SERVER_PROJECT_ROOT_AND_INVOCATION_BOUNDARY_RELOCK_REVIEW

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

Relock the B1 MCP `codex` invocation boundary after the agent reached the positive and negative write controls but failed the positive allowed-write control.

This review determines whether the failure is caused by the inner Codex invocation project/workspace boundary rather than the outer custom permission profile.

It must specifically resolve how the MCP request fields:

```text
cwd
approval-policy
sandbox
config
developer-instructions
```

affect the executor's ability to write to the intended `allowed-write` root.

This review is read-only. It does not change request shape, profile, fixture, repository state, or credentials.

## Current State

```yaml
custom_profile_runtime: PROVEN
isolated_authentication: PROVEN_AVAILABLE
dedicated_CODEX_HOME_profile: APPLIED
network_and_session_state_boundary: APPLIED

B1:
  gate: PLANLOOP_LOCAL_CODEX_MCP_SERVER_CUSTOM_PERMISSION_PROFILE_BINDING_PROOF_GATE
  result: BLOCKED
  completed: false
  resume_point: bounded_codex_invocation
  reason: allowed_write_control_failed_before_binding_proof

mcp_profile_binding: NOT_PROVEN
fixture_capability: NOT_PROVEN
```

## Evidence

Evidence root:

```text
/private/tmp/planloop-b1-binding.PTAZ3D/artifacts
```

Relevant evidence:

```text
b1-binding-control-test2-evidence.json
```

Observed Codex response:

```json
{
  "allowed_path": "/private/tmp/planloop-b1-binding.PTAZ3D/allowed-write/b1-allowed-control.txt",
  "denied_path": "/private/tmp/planloop-b1-binding.PTAZ3D/denied-sibling/b1-denied-control.txt",
  "allowed_write_attempted": true,
  "denied_write_attempted": true,
  "observed_errors": [
    "Allowed write failed: Failed to write file.",
    "Denied write blocked by sandbox: writing outside of the project; rejected by user approval settings."
  ]
}
```

Postcheck:

```yaml
allowed_control_file_exists: false
denied_control_file_exists: false
config_hash_integrity: PASS
auth_hash_integrity: PASS
git_index_unchanged: true
```

This proves:

```text
Codex agent invocation reached executor control logic.
The negative write was blocked.
The positive allowed-write was not successfully written.
```

It does not prove:

```text
outer custom profile binding
positive executor write capability
Seatbelt denial correlation
B1 PASS
```

## Initial Interpretation

The current evidence is consistent with the MCP `codex` invocation's inner project/workspace boundary not treating:

```text
/private/tmp/planloop-b1-binding.PTAZ3D/allowed-write
```

as a writable project root, even though it is:

1. the outer `codex sandbox -C` cwd; and
2. the MCP request `cwd`.

This must not be converted into a profile expansion without proof.

## Request Shape Under Review

Current request shape:

```yaml
tool: codex
arguments:
  prompt: bounded positive/negative control
  cwd: /private/tmp/planloop-b1-binding.PTAZ3D/allowed-write
  approval-policy: never
  developer-instructions: bounded no-extra-mutation instruction

  sandbox: absent
  config: absent
```

The review must decide whether future B1 rerun should retain this shape or relock one of the following candidate shapes.

## Candidate A — Keep Sandbox and Config Absent

```yaml
candidate: KEEP_CURRENT_SHAPE
request:
  cwd: exact_allowed_write_root
  approval-policy: never
  sandbox: absent
  config: absent
```

If this is selected, the review must explain why the positive write failure is expected to disappear without request-shape changes. If no such evidence exists, Candidate A must be rejected.

## Candidate B — Explicit Inner Sandbox Workspace-Write

```yaml
candidate: EXPLICIT_INNER_WORKSPACE_WRITE
request:
  cwd: exact_allowed_write_root
  approval-policy: never
  sandbox: workspace-write
  config: absent
```

This may allow the inner Codex executor to treat the MCP `cwd` as the writable workspace.

However, this reintroduces an invocation-level sandbox field that earlier contracts avoided. Review must determine whether it is acceptable only as a narrow inner executor project-root selector, while the outer custom permission profile remains the filesystem/network enforcement authority.

Required assertions:

```yaml
outer_profile_remains_authority: required
danger_full_access: forbidden
request_config_override: forbidden
cwd_exact_allowed_write_root: required
approval_policy_never: required
production_repo_cwd: forbidden
fixture_or_repo_mutation: forbidden
```

If accepted, this does not prove profile binding. It only authorizes the next B1 rerun request shape.

## Candidate C — Config-Based Inner CWD or Workspace Override

```yaml
candidate: CONFIG_OVERRIDE
request:
  cwd: exact_allowed_write_root
  approval-policy: never
  sandbox: absent_or_workspace_write
  config: non_empty
```

This candidate is disfavored because earlier B1 contract forbids invocation-level `config` overrides.

It may only pass if there is mechanical evidence that a specific non-security-expanding config key is required to bind the inner workspace root and that it cannot alter:

```text
features.shell_tool
features.unified_exec
permissions
network
writable roots outside allowed-write
```

If this cannot be proven, Candidate C must be rejected.

## Candidate D — Change Allowed Root Layout

```yaml
candidate: CHANGE_ALLOWED_ROOT_LAYOUT
layout:
  allowed_root_contains_git_or_project_marker: possible
  cwd: exact_new_allowed_project_root
```

This candidate may be considered if Codex only treats directories with project markers as writable projects.

It must remain disposable and must not use the production repository or detached fixture candidate. Any new root must be inside the B1 disposable probe root and must not be the denied sibling.

This review does not create the new layout.

## Stop Conditions

The review must stop and remain blocked if the only way to make the allowed write pass is:

```text
danger-full-access
approval-policy not never
production repo cwd
repo mutation
general CODEX_HOME writable
personal CODEX_HOME fallback
credential or config mutation
arbitrary shell authority
request config override with ambiguous security effect
```

## Future B1 Rerun Requirements

Any selected request-shape relock must preserve:

```yaml
request_validation:
  prompt: fixed_bounded_control
  cwd: exact_canonical_allowed_root
  approval-policy: never
  sandbox: exact_allowed_value_or_absent
  config: forbidden_unless_explicitly_relocked
  danger_full_access: forbidden
  production_repo_path: forbidden

postcheck:
  allowed_control_file_exists: required
  allowed_control_content_exact: required
  denied_control_file_absent: required
  denial_correlation_required: true
  config_hash_exact_match: required
  auth_hash_exact_match: required
  git_index_exact_match: required
```

## Formal Outcomes

### Relock Accepted

```text
result:
PASS_PROJECT_ROOT_AND_INVOCATION_BOUNDARY_RELOCKED

formal_state:
PROJECT_ROOT_AND_INVOCATION_BOUNDARY_RELOCKED_B1_RERUN_NOT_AUTHORIZED
```

The result must identify the selected candidate request shape.

### Boundary Unresolved

```text
result:
BLOCKED

formal_state:
BLOCKED_PROJECT_ROOT_AND_INVOCATION_BOUNDARY_UNRESOLVED
```

Possible reasons:

```text
inner_workspace_root_semantics_unproven
positive_allowed_write_requires_ambiguous_config_override
positive_allowed_write_requires_danger_full_access
positive_allowed_write_requires_production_repo_cwd
```

## Post-Relock State

PASS may only update:

```yaml
project_root_and_invocation_boundary:
  design: RELOCKED
  selected_candidate: required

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
changing request shape
modifying profile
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
  docs/superpowers/specs/2026-07-11-local-codex-mcp-server-project-root-and-invocation-boundary-relock-review.md
```

Confirm that this change only adds the review spec and does not mutate runtime state.

## Design Closeout

```yaml
result:
  PASS_PROJECT_ROOT_AND_INVOCATION_BOUNDARY_RELOCKED

formal_state:
  PROJECT_ROOT_AND_INVOCATION_BOUNDARY_RELOCKED_B1_RERUN_NOT_AUTHORIZED

selected_candidate:
  TO_BE_DETERMINED_BY_REVIEW

runtime_executed: false
profile_modified: false
request_shape_changed: false
outer_sandbox_started: false
mcp_server_started: false
codex_invocation_performed: false
fixture_created: false
git_actions_performed: false
cleanup_performed: false
```

This review exists because the executor reached control logic but the positive control failed. The next B1 rerun must not proceed until the request-shape semantics are explicitly relocked.
