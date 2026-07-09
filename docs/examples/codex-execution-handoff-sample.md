# Codex Execution Handoff

## Objective
Implement the next bounded slice using the compiled planning artifacts.

## Purpose
This artifact compiles prior planning artifacts into a single Codex-facing execution handoff.
It is designed to reduce handoff friction, not to skip repo-local validation.

## Product Boundary
- handoff artifact only
- not authorization
- not live repo truth
- not target repo governance enforcement
- not cross-repo execution
- Codex still validates target repo state before execution

## Source Artifacts Used
- Repo adapter profile: repo-adapter-profile.md
- Acceleration candidate pack: cross-repo-acceleration-candidate-pack.md
- Repo visibility bootstrap summary: bootstrap-summary.md
- Execution mode decision: execution-mode-decision.md

## Selected Candidate Mode
COMBINED_IMPLEMENT_VERIFY_COMMIT_PUSH_CLOSE

## Fallback Mode
PLAN_THEN_IMPLEMENT

## Narrowed Allowed Files Candidate
- src/orchestrator/codexHandoffCompiler.ts
- src/orchestrator/codexHandoffCompilerCli.ts

## Forbidden Scope Candidate
- scripts/*
- src/index.ts

## Risk Inputs
- bounded scope
- exact allowed files

## Stop Conditions
- allowed files need expansion beyond the declared slice

## Required Codex Validation
- validate live repo truth inside the selected target repo before execution
- confirm exact allowed files and forbidden files before editing

## Non-Authorization Boundary
This handoff does not authorize execution.
It only compiles planning artifacts so Codex can start from a narrower, more stable execution context.
