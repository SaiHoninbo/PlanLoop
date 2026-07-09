# Pattern Library

## Purpose

This capability distills reusable acceleration patterns from prior planning,
handoff, and feedback artifacts into one deterministic `pattern-library.md`
file.

It exists to preserve what repeatedly works, what should trigger narrowing, and
what should be avoided in later GPT to Codex loops.

## CLI Entry Point

Use:

```bash
npm run orchestrator:pattern-library -- --request request.md
```

Optional inputs:

```bash
--execution-feedback-summary execution-feedback-summary.md
--acceleration-candidate-pack cross-repo-acceleration-candidate-pack.md
--execution-mode-decision execution-mode-decision.md
--codex-execution-handoff codex-execution-handoff.md
--output pattern-library.md
```

## Artifact Output

The library writer creates:

- `pattern-library.md`

The artifact contains at minimum:

- source artifacts used
- reusable patterns
- applies-when notes
- reuse rules
- avoid rules
- non-authorization boundary

## Product Boundary

This capability:

- is a reusable pattern artifact only
- captures loop patterns from prior closed slices
- helps GPT and Codex avoid re-deriving the same route decisions

This capability does not:

- authorize execution
- replace live repo truth
- enforce target repo governance
- execute across repos

Codex must still validate target repo state before execution.
