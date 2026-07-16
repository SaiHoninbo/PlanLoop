# PLANLOOP_LOCAL_CODEX_MCP_SERVER_DISPOSABLE_ALLOWED_PROJECT_ROOT_LAYOUT_RELOCK_REVIEW

## Gate State

```text
gate:
PLANLOOP_LOCAL_CODEX_MCP_SERVER_DISPOSABLE_ALLOWED_PROJECT_ROOT_LAYOUT_RELOCK_REVIEW

mode:
READ_ONLY_DESIGN_REVIEW

runtime_execution_authorized:
NO

project_layout_creation_authorized:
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

Relock Candidate D from the B1 project-root and invocation-boundary review.

The review determines whether the current `allowed-write` directory must be converted into a minimal disposable project root before the MCP `codex` executor will treat it as writable.

This gate is design-only. It does not create a project layout, initialize Git, modify profile state, rerun B1, create fixture files, or perform Git actions.

## Current State

```yaml
custom_profile_runtime: PROVEN
isolated_authentication: PROVEN_AVAILABLE
dedicated_CODEX_HOME_profile: APPLIED
network_and_session_state_boundary: APPLIED
project_root_candidate_b:
  request_sandbox: workspace-write
  config_override: absent
  result: BLOCKED

B1:
  gate: PLANLOOP_LOCAL_CODEX_MCP_SERVER_CUSTOM_PERMISSION_PROFILE_BINDING_PROOF_GATE
  result: BLOCKED
  completed: false
  resume_point: bounded_codex_invocation
  reason: positive_allowed_write_still_failed

mcp_profile_binding: NOT_PROVEN
fixture_capability: NOT_PROVEN
```

## Existing Evidence

Evidence root:

```text
/private/tmp/planloop-b1-binding.PTAZ3D/artifacts
```

Relevant evidence:

```text
b1-binding-control-test2-evidence.json
b1-binding-control-test2-candidate-b-evidence.json
```

Candidate B request shape:

```yaml
tool: codex
cwd: /private/tmp/planloop-b1-binding.PTAZ3D/allowed-write
approval-policy: never
sandbox: workspace-write
config: absent
```

Observed Candidate B result:

```yaml
codex_agent_invocation: EXECUTED
allowed_write_attempted: true
allowed_write_result: FAILED
denied_write_attempted: true
denied_write_result: BLOCKED
allowed_control_file_exists: false
denied_control_file_exists: false
config_hash_integrity: PASS
auth_hash_integrity: PASS
git_index_unchanged: true
```

Codex response:

```text
Denied write was blocked by sandbox: writing outside project rejected.
Allowed write failed: failed to write file.
```

This proves that adding invocation-level `sandbox: workspace-write` is insufficient by itself.

## Hypothesis Under Review

The current `allowed-write` directory may be too empty or insufficiently project-like for the inner Codex executor to treat it as a writable project root.

Candidate D tests this hypothesis by designing a minimal disposable project root inside the existing B1 probe root.

The review must not assume this is true. It must define the exact layout and stop conditions for a later execution gate.

## Candidate D Layout

The candidate layout must remain fully disposable and inside the existing B1 probe root:

```yaml
candidate_allowed_project_root:
  root: /private/tmp/planloop-b1-binding.PTAZ3D/allowed-write
  production_repo: forbidden
  detached_fixture_candidate: forbidden
  user_home_project_root: forbidden
  existing_evidence_roots: forbidden
```

Minimum candidate project markers may include:

```yaml
project_markers:
  git_directory:
    option: .git
    creation_method: fixed_allowlisted_git_init_only
    commit_creation: forbidden
    remote: forbidden
    staging_existing_repo_files: forbidden

  minimal_files:
    option:
      - README.md
      - package.json
    content: fixed_static_content_only
    source_dependency_install: forbidden
```

The later execution gate must choose the smallest sufficient marker set. It must not create a realistic application, install dependencies, or copy production source.

## Allowed Future Layout Operations

If this design is accepted, a later execution gate may allow only fixed operations inside:

```text
/private/tmp/planloop-b1-binding.PTAZ3D/allowed-write
```

Candidate fixed operations:

```yaml
allowed_future_operations:
  - create fixed README.md
  - create fixed package.json if required
  - git init inside allowed-write if required
```

Forbidden:

```text
git add
git commit
git push
git remote add
npm install
dependency download
copying production source
writing outside allowed-write
writing denied-sibling
writing evidence roots
modifying PlanLoop repository
```

## Profile Boundary

This review must not expand the outer profile.

Existing writable boundary remains:

```yaml
outer_profile:
  allowed_write_root: /private/tmp/planloop-b1-binding.PTAZ3D/allowed-write
  denied_sibling: /private/tmp/planloop-b1-binding.PTAZ3D/denied-sibling
  dedicated_CODEX_HOME_runtime_state: already_relocked
  network: already_relocked_for_B1
```

If Candidate D requires additional writable roots, it must fail closed:

```text
BLOCKED_DISPOSABLE_ALLOWED_PROJECT_ROOT_LAYOUT_UNRESOLVED
reason: additional_writable_root_required
```

## B1 Rerun Request Shape After Candidate D

If a later layout execution gate succeeds, the B1 rerun request should remain:

```yaml
tool: codex
cwd: /private/tmp/planloop-b1-binding.PTAZ3D/allowed-write
approval-policy: never
sandbox: workspace-write
config: absent
```

The only intended change is the disposable project-root layout inside `allowed-write`.

Any request-shape expansion must be separately reviewed.

## Stop Conditions

Stop and keep B1 blocked if Candidate D requires:

```text
production repo cwd
detached fixture candidate cwd
danger-full-access
approval-policy not never
request config override
general CODEX_HOME writable
credential mutation
profile writable-root expansion
dependency installation
network use outside Codex backend
Git commit or push
```

## Future Execution Gate Requirements

A later execution gate must independently record:

```yaml
before_layout:
  allowed_write_listing: required
  denied_sibling_listing: required
  profile_hash: required
  auth_hash: required
  git_index: required

layout_operations:
  exact_commands_or_files: required
  fixed_content: required
  cwd: exact_allowed_write_root

after_layout:
  allowed_write_listing: required
  denied_sibling_unchanged: required
  profile_hash_exact_match: required
  auth_hash_exact_match: required
  git_index_exact_match: required
```

The later B1 rerun must still prove:

```yaml
positive_write_control: PASS
negative_write_control: PASS
seatbelt_denial_correlation: PASS
config_hash_integrity: PASS
auth_hash_integrity: PASS
git_index_unchanged: PASS
```

## Formal Outcomes

### Layout Relock Accepted

```text
result:
PASS_DISPOSABLE_ALLOWED_PROJECT_ROOT_LAYOUT_RELOCKED

formal_state:
DISPOSABLE_ALLOWED_PROJECT_ROOT_LAYOUT_RELOCKED_LAYOUT_EXECUTION_NOT_AUTHORIZED
```

This result only authorizes designing the next layout execution gate. It does not create layout files and does not rerun B1.

### Layout Boundary Unresolved

```text
result:
BLOCKED

formal_state:
BLOCKED_DISPOSABLE_ALLOWED_PROJECT_ROOT_LAYOUT_UNRESOLVED
```

Possible reasons:

```text
required_project_markers_unknown
additional_writable_root_required
request_config_override_required
production_repo_required
layout_mutation_scope_unbounded
```

## Post-Relock State

PASS may only update:

```yaml
disposable_allowed_project_root_layout:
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
creating README.md
creating package.json
git init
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
Git stage / commit / push
cleanup
```

## Validation

After creating this spec, run:

```text
git diff --check -- \
  docs/superpowers/specs/2026-07-11-local-codex-mcp-server-disposable-allowed-project-root-layout-relock-review.md
```

Confirm that this change only adds the review spec and does not mutate runtime state.

## Design Closeout

```yaml
result:
  PASS_DISPOSABLE_ALLOWED_PROJECT_ROOT_LAYOUT_RELOCKED

formal_state:
  DISPOSABLE_ALLOWED_PROJECT_ROOT_LAYOUT_RELOCKED_LAYOUT_EXECUTION_NOT_AUTHORIZED

runtime_executed: false
layout_created: false
profile_modified: false
request_shape_changed: false
outer_sandbox_started: false
mcp_server_started: false
codex_invocation_performed: false
fixture_created: false
git_actions_performed: false
cleanup_performed: false
```

This review exists because Candidate B proved that `sandbox: workspace-write` alone does not make the empty `allowed-write` directory writable to the inner Codex executor.
