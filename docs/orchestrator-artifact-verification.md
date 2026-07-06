# Orchestrator Artifact Verification

## Purpose

This verifier checks the artifact contract for one completed `EXECUTION_HANDOFF` manual review run.

It is a read-only verifier:

- no execution
- no execution authorization
- no artifact repair
- no verification artifact output

## MVP Scope

This MVP only supports completed `EXECUTION_HANDOFF` runs.

It does not support:

- partial-stage verification
- `HOLD_PATH`
- `BLOCKED_PATH`
- `REVISION_PATH`
- `REJECTED_PATH`

If a run contains a non-`EXECUTION_HANDOFF` route, the verifier fails closed.

## What It Verifies

- required artifact presence
- transport metadata
- decision consistency
- route alignment
- upstream/downstream ownership boundary
- execution boundary wording

## Relationship to E2E Replay

- E2E replay verifies the manual review chain is reproducible end-to-end
- artifact verification validates one completed run's artifact contract

## Local Usage

```bash
npm run orchestrator:verify-artifacts -- --run .orchestrator/runs/<run-id>
```
