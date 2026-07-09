# Execution Feedback Intake

## Purpose

This capability lets PlanLoopMCP ingest a Codex closure record and produce a
deterministic feedback artifact:

- `execution-feedback-summary.md`

The goal is not to re-execute, re-validate live repo truth, or replace Codex.
The goal is to summarize what actually happened so the next GPT acceleration
candidate can be smaller, cleaner, and more accurate.

## Why It Exists

The acceleration layer is incomplete if GPT can propose paths but cannot learn
from the way Codex actually narrowed or closed them.

Execution feedback intake closes that loop by recording:

- what target repo was involved
- what mode GPT appears to have proposed
- what mode Codex effectively selected
- what files were accepted
- what blockers were encountered
- what verification was actually used
- what browser evidence status was reported
- what reusable pattern can be inferred
- what next acceleration recommendation should change

## CLI Entry Point

Use:

```bash
npm run orchestrator:feedback-intake -- --closure closure.md
```

Optional flags:

```bash
--output <markdown-path>
```

## Product Boundary

This capability:

- reads a closure markdown artifact
- writes a deterministic execution feedback summary
- helps GPT refine later acceleration candidates

This capability does not:

- validate live repo truth
- authorize execution
- override repo-local rules
- replace Codex closure evidence
- claim facts not declared in the closure artifact

If a field is missing in the closure record, the summary should say it was not
declared rather than inventing it.
