# Orchestrator Execution Gate

## Purpose

This command establishes an execution authorization boundary for one completed
`EXECUTION_HANDOFF` manual review run.

`execution-prep-handoff.md` is not execution authorization.

The gate produces:

- `execution-gate-decision.json`

This artifact authorizes only a future execution lane. It does not execute anything itself.

## MVP Scope

This MVP:

- requires a completed `EXECUTION_HANDOFF` run
- requires a human approval file
- requires non-empty `allowed_files`
- requires `dirty_baseline: clean`
- requires stop conditions
- requires forbidden operations

This MVP does not:

- execute file edits
- stage, commit, push, merge, or deploy
- invoke Codex
- automate GPT transport
- support `declared_dirty`
- support non-`EXECUTION_HANDOFF` routes

## Relationship to Existing Commands

- `orchestrator:handoff-consume` produces `execution-prep-handoff.md`
- `orchestrator:verify-artifacts` verifies the completed run contract
- `orchestrator:execution-gate` adds an authorization boundary
- a future execution runner, if it exists, must be a separate lane

## Local Usage

```bash
npm run orchestrator:execution-gate -- --run .orchestrator/runs/<run-id> --approval execution-approval.md
```
