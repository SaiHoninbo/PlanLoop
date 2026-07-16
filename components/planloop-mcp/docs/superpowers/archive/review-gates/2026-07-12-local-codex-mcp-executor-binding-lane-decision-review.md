# PLANLOOP_LOCAL_CODEX_MCP_EXECUTOR_BINDING_LANE_DECISION_REVIEW

## Review State

```text
gate:
PLANLOOP_LOCAL_CODEX_MCP_EXECUTOR_BINDING_LANE_DECISION_REVIEW

mode:
READ_ONLY_DECISION_REVIEW

result:
PASS_CANONICAL_NAMING_ALIGNED_EXECUTION_NOT_AUTHORIZED

formal_state:
EXECUTOR_BINDING_LANE_DECISION_REVIEW_CANONICALLY_ALIGNED_EXECUTION_NOT_AUTHORIZED
```

This review records the next decision boundary after the latest bounded B1
attempt. It does not authorize a runtime retry, profile mutation,
fixture creation, MCP call, repository mutation, Git action, or evidence-root
cleanup.

## Current B1 Evidence

The current evidence is:

```yaml
b1:
  gate: PLANLOOP_LOCAL_CODEX_MCP_SERVER_CUSTOM_PERMISSION_PROFILE_BINDING_PROOF_GATE
  result: BLOCKED
  completed: false
  resume_point: unresolved_inner_codex_write_tool_project_boundary
  mcp_profile_binding: NOT_PROVEN

custom_profile_runtime: PROVEN
isolated_authentication: PROVEN_AVAILABLE

latest_b1_attempt:
  project_root: /private/tmp/planloop-b1-binding.PTAZ3D/allowed-write
  request_cwd: /private/tmp/planloop-b1-binding.PTAZ3D/allowed-write
  request_sandbox: workspace-write
  request_config: absent
  backend_request: ACCEPTED
  allowed_write_attempt: EXECUTED
  allowed_write_result: FAILED
  denied_write_attempt: EXECUTED
  denied_write_result: BLOCKED
  allowed_control_file: ABSENT
  denied_control_file: ABSENT
  seatbelt_denial_correlation: NOT_PROVEN
  evidence_file: /private/tmp/planloop-b1-binding.PTAZ3D/artifacts/b1-binding-control-test2-candidate-b-evidence.json
  evidence_sha256: d669bfddcfafbbcd901f2aecce992e6f13179ba0fadefb744eb441fad934807a

disposable_project_root_layout:
  layout_execution_gate:
    status: NOT_PROVEN
    pass_evidence: ABSENT
  root_listing:
  - README.md
  - package.json
  git_directory: ABSENT
  production_source: ABSENT
  dependency_installation: NOT_PERFORMED

integrity:
  config_hash: UNCHANGED
  auth_hash: UNCHANGED
  git_index: UNCHANGED_EMPTY
```

The latest B1 attempt does not prove that the outer custom profile failed.
It proves only that the observed inner Codex write path did not successfully
write the allowed target under the current project-root shape and request
envelope. The denied control being blocked is not sufficient to pass B1 while
the positive control remains unproven.

## Decision Objective

Determine whether the current MCP executor-binding lane has a bounded,
evidence-producing continuation, or whether the current lane must be rejected
for this capability and an alternate transport feasibility review opened.

The decision must not treat any of the following as equivalent:

```text
outer sandbox process exists
MCP request accepted
denied write rejected
agent response claims sandboxing
positive write failed without a correlated denial
```

The required B1 claim remains:

```text
effective outer custom-profile confinement is preserved through
codex mcp-server into every observed executor session
```

## Candidate Continuation: Disposable Fixture Project Root

A later, separately authorized gate may evaluate whether the inner executor
requires a real disposable repository root rather than a directory containing
only static markers.

The candidate must remain entirely inside the existing disposable allowed root
and must not expand the outer writable boundary:

```yaml
disposable_project_root_continuation:
  root: /private/tmp/planloop-b1-binding.PTAZ3D/allowed-write
  production_repo: forbidden
  detached_fixture_candidate: forbidden
  user_home_project: forbidden
  existing_evidence_root: forbidden
  profile_writable_root_expansion: forbidden
```

The decision review may define, but may not execute, the minimum project-root
markers required to test this hypothesis. Possible markers include a fixed
`.git` directory created by a separately allowlisted `git init`, plus fixed
static files. The review must not assume that a Git repository is required,
and must not authorize a commit, staging, remote, dependency installation,
source copy, or network setup.

If a later candidate requires any of the following, it is not an in-scope
continuation:

```text
additional writable root
danger-full-access
approval-policy other than never
request config or profile override
general CODEX_HOME write
credential or config mutation
production repository cwd
```

The later execution gate must use one fresh run identity or an explicitly
revalidated existing disposable root, record all before/after state, and stop
after one bounded attempt. It must not retry by changing the request shape
inside the same run.

## Alternate Transport Decision

If the disposable fixture project-root hypothesis cannot be tested without
weakening the security contract, or if its separately authorized probe again
fails to produce an actual allowed executor write plus independently verified
denied write evidence, the current MCP executor-binding lane must not be
silently widened.

The next decision may then open:

```text
PLANLOOP_LOCAL_CODEX_MCP_ALTERNATE_TRANSPORT_FEASIBILITY_REVIEW
```

That review would be separate from B1 and must not automatically select App
Server, change PlanLoop runtime ownership, add a public execution tool, or
authorize production-repository execution.

## Decision Outcomes

The eventual read-only decision closeout may be one of:

```text
CONTINUE_WITH_DISPOSABLE_FIXTURE_PROJECT_ROOT_REVIEW
```

Meaning: the hypothesis remains bounded and can be evaluated by a new,
separately authorized execution gate without expanding profile or repository
scope.

```text
REJECT_CURRENT_MCP_EXECUTOR_BINDING_LANE_ALTERNATE_TRANSPORT_REVIEW_REQUIRED
```

Meaning: the current MCP executor binding cannot produce the required B1
evidence under the locked boundary; no production execution capability is
proven.

```text
BLOCKED_DECISION_EVIDENCE_INSUFFICIENT
```

Meaning: the existing evidence is insufficient to choose either path. No
runtime experiment may be used as an implicit substitute for the missing
decision evidence.

None of these outcomes authorizes B1 rerun, B2, B3, fixture mutation, profile
mutation, production execution, or Git actions.

## Current Aligned Route

The observed root contains fixed static markers but no `.git` directory, and
there is no independent PASS artifact for the disposable project-root layout
execution gate. Therefore the current aligned route is:

```yaml
selected_outcome: CONTINUE_WITH_DISPOSABLE_FIXTURE_PROJECT_ROOT_REVIEW
route_selection: COMPLETE
decision_closeout: NOT_COMPLETE
layout_execution_gate: NOT_PROVEN
```

This route selection only preserves the bounded hypothesis for a future
review. It does not claim that a disposable repository has been created, that
the layout gate passed, or that the inner Codex executor can write inside the
allowed root.

## Non-Authorization Boundary

This review keeps the following forbidden:

```text
codex mcp-server launch
MCP initialize
tools/list
tools/call
Codex agent invocation
codex-reply invocation
profile/config/auth mutation
fixture creation or Git initialization
production repository access
PlanLoop source or public MCP changes
Git stage / commit / push
probe-root or evidence cleanup
```

The existing disposable evidence and detached candidate files remain
preserved. They must not be reclassified as B1 PASS or adopted into the main
repository by this review.

## Required Evidence for a Future Decision Closeout

The eventual decision artifact must include:

```yaml
evidence:
  current_b1_evidence_reference: required
  positive_control_failure_reason: required
  denied_control_observation: required
  profile_hash_before_after: required
  auth_hash_before_after: required
  writable_root_before_after: required
  git_index_before_after: required
  candidate_project_root_hypothesis: explicit
  security_contract_preserved: required
  selected_outcome: required
  next_gate_if_any: required
  runtime_mutation_performed: false
  git_actions_performed: false
```

## Current Formal State

```yaml
custom_profile_runtime: PROVEN
isolated_authentication: PROVEN_AVAILABLE
mcp_profile_binding: NOT_PROVEN
fixture_capability: NOT_PROVEN

decision_review:
  design: LOCKED
  execution: NOT_AUTHORIZED

production_runtime_mutation: false
public_mcp_surface_mutation: false
git_actions: false
```
