# Orchestrator Execution Lane Contract

## Purpose

This document defines the execution readiness contract vocabulary for PlanLoopMCP.
It is downstream of:

- `docs/orchestrator-tool-assisted-plan-consensus-gate.md`
- `docs/planloop-product-boundary.md`
- `docs/orchestrator-execution-gate.md`
- `docs/orchestrator-artifact-verification.md`

The execution lane contract is an immutable declaration of the approved
execution boundary. It is not live repository verification and it is not
execution authorization.

This document does not define runtime, CLI, MCP, API, server, or executor
behavior.

## Core Terms

**Execution Readiness Contract** is the documentation-level contract layer that
connects plan consensus, product boundary, human approval requirements,
execution gate requirements, and final report traceability.

**Execution Lane Contract** is the immutable declaration artifact proposed for
a future execution lane. It records the boundary that a later executor or
downstream governance system must verify against live repository reality.

**Contract declaration** means the approved boundary as declared by the
governed lane. It does not prove that the live repository currently satisfies
that boundary.

**Requested permissions** are the permissions a lane asks to be granted later,
such as commit, push, or PR creation permission.

**Granted permissions** are permissions actually granted by later Human approval
and `execution-gate-decision.json` evidence.

Requested permissions are not granted permissions.

## Contract Declaration Is Not Live Verification

The execution lane contract may declare:

- `allowed_files`
- `forbidden_files`
- `dirty_baseline`
- `checks_required`
- `stop_conditions`
- authorization requirements
- requested permissions

These declarations describe the approved execution boundary. They do not prove
that the live repository currently satisfies the boundary.

Before execution, Codex, New Pixiu, or another downstream governance system
must independently verify live repository reality against the contract.

PlanLoopMCP must not treat the contract as live Git proof, live diff proof,
dirty-baseline proof, package-state proof, CI proof, or allowed-files
enforcement proof.

## Authorization Boundary

Consensus can make a lane safe to request Human approval. Consensus does not
authorize execution.

Execution readiness does not authorize execution.

The execution lane contract must keep:

```yaml
authorization_requirements:
  human_approval_required: true
  execution_gate_decision_required: true
requested_permissions:
  commit_allowed: false
  push_allowed: false
  pr_allowed: false
execution_authorized: false
human_approval_reference: null
execution_gate_decision_reference: null
```

`execution_authorized` must remain `false` in the execution lane contract. The
contract must not be rewritten into an authorization artifact after approval.

Null approval references do not block contract creation. They do block
execution authorization.

Granted permissions may only be represented by later Human approval and
`execution-gate-decision.json` artifacts. Granted permissions must not exceed
the requested permissions declared in the contract.

## Human Approval And Execution Gate

Human approval is the authority source for execution.

`execution-gate-decision.json` is separate authorization evidence.

The existing execution gate records that it creates an authorization boundary
and does not execute anything itself. The existing `no_execution_performed:
true` evidence remains meaningful and must not be weakened by this contract.

`execution-prep-handoff.md` is not authorization. It is execution preparation
only and still requires Human approval plus a separate execution gate decision.

## Execution Phase Separation

An execution lane must preserve a strict phase boundary between:

- plan review
- execution handoff
- Human approval
- execution gate
- implementation
- final report

Those phases may reference one another, but they must not be collapsed into a
single authority step.

- plan review determines whether a lane is safe to request approval
- execution handoff prepares downstream execution evidence
- Human approval remains the authority source
- execution gate records explicit execution authorization evidence
- implementation performs the approved work
- final report records what actually happened

No upstream planning or handoff artifact may silently become implementation
authorization.

## Route Semantics

The execution readiness contract must preserve the existing route vocabulary:

- `EXECUTION_HANDOFF`
- `HOLD_PATH`
- `BLOCKED_PATH`
- `REVISION_PATH`
- `REJECTED_PATH`

The contract must not introduce a second routing model. Route-specific behavior
continues to come from the existing decision normalizer, handoff router, and
handoff consumer contracts.

Only `EXECUTION_HANDOFF` can lead toward execution preparation. The other route
types remain non-execution paths unless a later governed lane defines separate
handling without changing this vocabulary.

## Suggested Contract Shape

This shape is documentation only. It is not a runtime schema validator.

```yaml
execution_lane_contract:
  contract_version: "1"
  source_plan_consensus: "plan-consensus.json"
  source_product_boundary: "docs/planloop-product-boundary.md"
  reviewed_branch: "main"
  reviewed_HEAD: "<sha>"
  reviewed_package_state:
    package_json: "declared_unchanged | declared_changed | not_applicable"
    package_lock_json: "declared_unchanged | declared_changed | not_applicable"
    package_policy: "no package manifest change unless separately authorized"
  consensus_valid_until_repo_change: true
  objective: ""
  scope: []
  non_goals: []
  allowed_files: []
  forbidden_files: []
  dirty_baseline:
    status: "clean | declared_dirty"
    allowed_dirty_files: []
    notes: ""
  checks_required: []
  stop_conditions: []
  authorization_requirements:
    human_approval_required: true
    execution_gate_decision_required: true
  requested_permissions:
    commit_allowed: false
    push_allowed: false
    pr_allowed: false
  execution_authorized: false
  human_approval_reference: null
  execution_gate_decision_reference: null
  stale_consensus_policy: "REVIEW_AGAIN_OR_REPORT_STALE_CONSENSUS"
  final_report_required_fields: []
```

The contract should be treated as append-only evidence for the reviewed
boundary. Later approval artifacts should reference it rather than mutate it.

## Required Execution Gate Metadata

Every governed execution lane should declare, at minimum:

- gate name
- objective and scope
- reviewed branch
- base commit
- allowed files
- forbidden files
- runtime allowed or not
- verification commands
- commit rules
- push rules
- stop conditions
- dirty baseline declaration

The contract may represent these as documentation fields, JSON fields, or
other structured evidence, but the meaning must stay stable across lanes.

Suggested documentation vocabulary:

```yaml
gate_metadata:
  gate_name: ""
  scope: []
  base_commit: "<sha>"
  allowed_files: []
  forbidden_files: []
  runtime_change_allowed: false
  verification_commands: []
  commit_rules: []
  push_rules: []
  stop_conditions: []
  dirty_baseline_declared: "clean | declared_dirty"
```

For a combined batch closeout shape, the contract should also declare:

- `batch_mode`
- `combined_gate_eligible`
- `last_completed_phase`
- `halt_phase`
- `scope_check_before_stage_result`
- `scope_check_after_stage_result`
- `repo_truth_precheck_result`

Those fields document bounded batch evidence only. They do not authorize a
lane to skip Human approval, skip the execution gate, or reinterpret
`execution-prep-handoff.md` as authorization.

## Combined Batch Closeout Shape

`COMBINED_IMPLEMENT_VERIFY_COMMIT_PUSH_CLOSE` is an allowed execution lane
closeout shape when a governed lane has already been bounded by explicit scope,
explicit stop conditions, explicit verification, and exact allowed files.

That closeout shape:

- does not override execution gate separation
- does not change Human approval requirements
- does not turn `execution-prep-handoff.md` into authorization
- does not turn the final report into authorization

Combined batching changes cadence only. It does not change the authority model
or the requirement to verify live repository reality before execution.

## Stale Consensus Handling

The contract is valid only for the reviewed branch, reviewed HEAD, dirty
baseline declaration, package state, allowed files, forbidden files, and
architecture assumptions.

If any of those inputs changes before execution, Codex, New Pixiu, or a
downstream governance system must re-run repository reality review or return
`STALE_CONSENSUS`.

PlanLoopMCP must not repair stale consensus. It may record that the contract is
stale and stop at the handoff or authorization boundary.

## Dirty Baseline And Package State

`dirty_baseline` in the contract is a declaration, not a live working tree
check.

The current execution gate MVP supports `dirty_baseline: clean` only.
`declared_dirty` may be documented as a future declaration, but it does not
make the current execution gate support dirty execution.

Dirty baseline declaration is mandatory whenever a lane is prepared for
execution. A lane must state whether dirty files are expected, which files they
are, and whether they are inside or outside the allowed execution boundary.

Dirty baseline must not be normalized, cleaned, reverted, or silently ignored
unless the gate explicitly permits that action.

Package state must be declared separately because package manifest or
lockfile drift can materially change execution risk. A package change requires
separate authorization unless the contract explicitly permits it.

## Allowed Files And Forbidden Files

`allowed_files` and `forbidden_files` declare the intended execution boundary.
They do not enforce a live diff.

Live enforcement belongs to Codex, New Pixiu, or another downstream governance
system during execution.

If execution requires a file outside the declared boundary, execution must stop
and return to consensus or Human decision. Codex must not silently expand the
contract during execution.

## Checks And Stop Conditions

`checks_required` declares which checks an executor must run or report as
unavailable.

`stop_conditions` declares conditions that must halt execution. Typical stop
conditions include:

- dirty baseline mismatch
- diff outside allowed files
- package manifest or lockfile drift without approval
- test or check failure
- force push requirement
- runtime artifact tracking
- scope expansion

Stop conditions are contract declarations. They do not run checks by
themselves.

## Bounded Batch Execution

PlanLoopMCP governance requires execution boundaries, traceability, Human
approval, allowed files, forbidden files, required checks, and stop
conditions. It does not require every execution step inside a low-risk lane to
be split into a separate micro-gate.

When a lane is explicitly authorized and all of the following are true, Codex
should execute the lane as a bounded batch to completion unless a stop
condition is hit:

- the lane is low-risk or already reviewed
- the objective is explicit
- exact allowed files are known
- forbidden files are known
- stop conditions are explicit
- verification commands are known
- the lane does not cross into auth, secret, destructive cleanup, or other
  unreviewed high-risk scope

A bounded batch may include:

- preflight
- exact file verification
- approved docs or code change
- check, build, or test execution
- staged-file verification
- commit
- push
- post-push verification
- lane close report

Bounded batch execution does not weaken any existing authority boundary. It
does not collapse plan review, Human approval, execution gate, implementation,
and final report into one step. It only clarifies that an already-approved
lane may complete multiple execution phases without unnecessary relay between
micro-gates when the contract is explicit and risk remains low.

Micro-gates remain required when execution involves:

- dirty baseline ambiguity
- unknown authority
- secret or token exposure risk
- destructive cleanup
- cross-lane scope drift
- failed verification
- unclear allowed files
- unclear approval boundary
- auth or security boundary change

## Commit And Push Boundary

The execution lane contract may request commit or push permission, but it must
not grant those permissions by itself.

Commit rules should declare:

- whether commit is allowed
- which files may be staged
- whether explicit staging is required
- whether package or lockfile changes are forbidden

Push rules should declare:

- whether push is allowed
- whether remote alignment must be verified
- whether push depends on a clean index
- whether pre-existing dirty baseline must remain untouched

Implementation may proceed only after separate Human approval and execution gate
decision evidence align with the declared boundary.

## Product Boundary

PlanLoopMCP remains:

- artifact governance
- contract governance
- operator-facing readiness flow
- documentation-level execution readiness

PlanLoopMCP must not be described as:

- live repo enforcement
- an executor
- a dirty baseline repair system
- a CI governance system
- a GitHub permission control plane
- an MCP, server, API, status, health, or executor surface

## Relationship To Final Reports

A final report must trace back to the execution lane contract. The final report
is evidence of what happened; it is not authorization and it is not closeout
authority.

The final report traceability contract is defined in
`docs/orchestrator-final-report-traceability.md`.

## Non-Goals

This document does not implement:

- parser behavior
- schema validation
- CLI behavior
- runtime artifact generation
- executor behavior
- Codex invocation
- live Git inspection
- live allowed-files enforcement
- dirty baseline repair
- staging, commit, push, or PR behavior
- CI governance
- MCP permission governance
- artifact migration
