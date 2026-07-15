# Orchestrator Walkthroughs

## Purpose

This document consolidates the operator-facing walkthrough material for the
orchestrator chain and broader acceleration flow.

It is explanatory only.
It does not authorize execution or runtime changes.

## Demo Flow

The orchestrator demo flow exists to present the execution-readiness layer
without implying:

- autonomous execution
- runtime behavior beyond what is implemented
- new CLI behavior
- demo flow as authority

It should stay within already documented behavior and focus on bounded
artifacts and review surfaces.

## Chain Replay

The orchestrator chain E2E replay validates that the manual review chain is
reproducible end-to-end:

`orchestrator:new -> review-request -> review-import -> decision-normalize -> handoff-route -> handoff-consume`

It is replay and regression safety, not execution authorization.

## Acceleration Chain Walkthrough

The acceleration walkthrough covers the higher-level planning-to-handoff flow:

1. generate repo visibility bootstrap pack
2. generate acceleration candidate pack
3. generate repo adapter profile
4. generate execution mode decision
5. compile Codex execution handoff
6. let Codex validate live repo truth and execute in the target repo
7. generate execution feedback summary
8. update pattern library

Typical artifact names in that flow include:

- `request.md`
- `cross-repo-acceleration-candidate-pack.md`
- `repo-adapter-profile.md`
- `execution-mode-decision.md`
- `codex-execution-handoff.md`
- `execution-feedback-summary.md`
- `pattern-library.md`

## Token Savings Measurement Cycle

After the token savings contract and calculator are in place, the next
operational step is a forward-only measurement cycle.

That cycle means:

1. future lanes add `## Token / Efficiency Evidence` when available
2. missing evidence stays `not declared`
3. old artifacts are not backfilled
4. aggregate review uses `npm run orchestrator:token-savings -- --runs .orchestrator/runs`

The first provisional review should happen after 5 closed lanes.
The first-cycle review should happen after 10 closed lanes.

During this measurement cycle:

- no new implementation work is implied
- no dashboard work is implied
- no pricing or billing work is implied
- no `.orchestrator` artifact mutation is implied
- multiplier changes are deferred until the 10-lane review

## Walkthrough Boundaries

All walkthroughs remain:

- docs-only
- non-authorization
- not live repo truth
- not target repo governance enforcement
- not cross-repo execution

Codex still validates target repo state before any implementation work begins.
