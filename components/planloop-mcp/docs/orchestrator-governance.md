# Orchestrator Governance

## Purpose

This document consolidates the orchestrator governance layer:

- plan consensus boundary
- artifact verification
- execution-lane contract
- final-report traceability
- execution-gate boundary
- recorded decision debt

It defines review and execution-prep boundaries only.

## Plan Consensus Boundary

Tool-assisted plan consensus may strengthen a plan candidate through GPT,
Codex, and human roles, but it does not authorize execution.

Core rule:

- GPT may strengthen plan evidence
- Codex validates repository reality independently
- Human remains execution and closeout authority

## Artifact Verification

`orchestrator:verify-artifacts` is a read-only verifier for completed
`EXECUTION_HANDOFF` runs.

It verifies:

- required artifact presence
- transport metadata
- decision consistency
- route alignment
- ownership boundary
- execution-boundary wording

It does not repair artifacts, authorize execution, or support non-`EXECUTION_HANDOFF`
routes.

## Execution-Lane Contract

The orchestrator execution lane remains:

- manual-review driven
- artifact-governed
- fail-closed on route or boundary inconsistency

The contract depends on:

- plan consensus boundary
- product boundary
- execution gate
- artifact verification
- final-report traceability

The execution lane is a governance contract, not an executor.

## Final-Report Traceability

Final-report traceability exists to preserve:

- which decision and gate path was used
- which verification occurred
- which closeout statements are justified

Traceability is documentation and evidence structure only.
It does not perform implementation or imply authority.

## Execution Gate

`orchestrator:execution-gate` establishes an execution authorization boundary
for one completed `EXECUTION_HANDOFF` run.

It produces:

- `execution-gate-decision.json`

Requirements include:

- completed `EXECUTION_HANDOFF` run
- human approval file
- non-empty `allowed_files`
- `dirty_baseline: clean`
- stop conditions
- forbidden operations

The gate authorizes only a future execution lane.
It does not execute anything by itself.

## Decision Debt

Documented decision debt remains a governance reminder that unresolved
questions must not be silently absorbed into implementation.

Open debt stays in documentation space until a separate gate resolves it.

## Shared Non-Authorization Boundary

Nothing in this governance layer:

- executes file edits
- stages, commits, pushes, or deploys
- invokes Codex automatically
- automates GPT transport
- changes MCP runtime behavior
- replaces repo-local validation

It is a contract and evidence layer only.
