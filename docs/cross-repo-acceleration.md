# Cross-Repo Acceleration

## Purpose

This document consolidates the planning-to-handoff acceleration stack used to
route work across repos while keeping execution repo-local.

It brings together:

- routing model
- repo adapter profile
- execution mode selection
- Codex handoff compilation
- execution feedback intake
- reusable pattern capture

It does not authorize execution or replace live repo truth.

## Routing Model

PlanLoopMCP may plan across repos, but execution happens inside one validated
target repo.

Operating model:

- GPT routes across repos
- Codex executes inside the validated target repo
- final execution is the fastest path that survives repo-local validation

The capability may produce deterministic artifacts such as:

- `cross-repo-execution-plan.md`
- `cross-repo-acceleration-candidate-pack.md`
- `repo-adapter-profile.md`

## Repo Adapter Profile

`repo-adapter-profile.md` acts as a routing prior only.

It captures:

- why a repo is a plausible target
- preferred execution modes
- recurring risk signals
- typical verification defaults
- planning mistakes to avoid
- reminders for Codex before execution

It does not read live repo truth automatically or authorize implementation.

## Execution Mode Selector

`execution-mode-decision.md` narrows planning inputs into one likely execution
shape plus fallback reasoning.

Candidate modes:

- `FAST_IMPLEMENT_VERIFY_COMMIT_PUSH_CLOSE`
- `COMBINED_IMPLEMENT_VERIFY_COMMIT_PUSH_CLOSE`
- `PLAN_THEN_IMPLEMENT`
- `SPLIT_GATE_ONLY_WHEN_NEEDED`
- `BLOCKED_ONLY_ON_REAL_REPO_TRUTH_RISK`

Fast Lane remains selector metadata only:

- not a new execution mode
- not authority change
- not live repo truth certification

Codex still validates the selected mode inside the target repo.

## Codex Handoff Compiler

`codex-execution-handoff.md` compiles prior planning artifacts into one
Codex-facing handoff.

It may preserve:

- selected candidate mode
- fallback mode
- Fast Lane assessment
- allowed-files candidate
- forbidden scope candidate
- risk inputs
- stop conditions
- required Codex validation

It is a handoff artifact only.

## Execution Feedback Intake

`execution-feedback-summary.md` records what happened after Codex closed a
slice so later acceleration candidates can improve.

It summarizes declared closure facts such as:

- target repo
- proposed vs effective mode
- accepted files
- blockers
- verification used
- browser evidence status
- next recommendation changes

When declared in a closeout, token / efficiency evidence may also be
summarized for future acceleration analysis. Such evidence may include actual
Codex token usage, estimated Codex-only baseline tokens, elapsed time, rework
counts, and confidence markers.

If a field is missing in the closure record, the summary should say it was not
declared rather than inventing it. This remains feedback evidence only, not
routing authority or live repo truth.

## Pattern Library

`pattern-library.md` preserves reusable planning and handoff patterns from prior
closed slices.

It captures:

- source artifacts used
- reusable patterns
- applies-when notes
- reuse rules
- avoid rules

It is a reusable pattern artifact only, not execution authority.

## Shared Boundary

Across the acceleration stack:

- not authorization
- not live repo truth
- not target repo governance enforcement
- not cross-repo execution

Codex must still validate target repo state before execution.
