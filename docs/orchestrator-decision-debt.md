# Orchestrator Decision Debt

## Purpose

This document defines how PlanLoopMCP records deferred items, out-of-scope
findings, unresolved questions, and future gate candidates without expanding
the active lane.

It is downstream of:

- `docs/orchestrator-execution-lane-contract.md`
- `docs/orchestrator-final-report-traceability.md`

Batch A remains authoritative. This document is explanatory only.

## Decision Debt Is Not Authorization

Decision debt is traceability and follow-up governance only.

Decision debt is not:

- execution authorization
- queued execution
- future file permission
- automatic promotion to the next lane
- a replacement for Human approval
- a replacement for `execution-gate-decision.json`

Recording deferred work does not grant scope, permissions, or execution rights.

## What Decision Debt Records

Decision debt may record:

- deferred follow-up items
- out-of-scope findings
- unresolved design questions
- recommended next gates
- rationale for keeping an item outside the active lane

It preserves why an item was not handled now and where it should be revisited.

## Relationship to Batch A Vocabulary

Decision debt must preserve the Batch A authority vocabulary:

- requested permissions are not granted permissions
- Human approval remains a separate authority source
- `execution-gate-decision.json` remains separate authorization evidence
- stale consensus must be handled by review or re-consensus, not by silent scope expansion
- artifact evidence remains evidence only
- final-report traceability remains evidence, not closeout authority

This document must not redefine those terms.

## Suggested Record Shape

This shape is documentation only. It is not a runtime schema validator.

```yaml
decision_debt:
  item: ""
  reason_deferred: ""
  active_lane_expansion_allowed: false
  execution_authorized: false
  granted_permissions: []
  recommended_next_gate: ""
  references: []
```

The point of the record is to preserve context for later planning, not to
queue execution automatically.

## Scope Preservation Rule

If a deferred item would require:

- additional files
- broader permissions
- new runtime behavior
- new CLI behavior
- new MCP, API, or server surface

then it must stay outside the active lane until a later gate or a Human
decision explicitly approves it.

## Product Boundary

Decision debt does not turn PlanLoopMCP into:

- a backlog executor
- a live repo enforcement layer
- an approval system
- a mutation planner for unapproved work

It is only a traceability mechanism for follow-up governance.
