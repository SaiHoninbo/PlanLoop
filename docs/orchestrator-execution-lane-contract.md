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
