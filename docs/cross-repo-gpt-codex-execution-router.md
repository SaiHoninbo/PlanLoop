# Cross-Repo Planning, Repo-Local Execution

## Purpose

This document defines a product and implementation planning capability for
PlanLoopMCP.

The capability does not turn PlanLoopMCP into a repo-wide enforcement layer. It
produces a planning artifact that helps GPT propose acceleration candidates and
helps Codex narrow them into repo-compliant execution.

The key boundary is:

- planning across repos
- execution inside one validated target repo

## Operating Model

The operating model is:

- GPT routes across repos.
- Codex executes inside the validated target repo.
- Final execution is the fastest path that survives repo-local validation.

This is a routing and planning capability, not execution authorization.

## What The MVP Produces

The MVP produces one deterministic markdown artifact:

- `cross-repo-execution-plan.md`

That artifact records:

- the product or engineering objective
- GPT's aggressive but plausible acceleration candidate
- target repo routing guidance
- work type classification
- the suggested lightest safe execution mode
- candidate allowed files
- repo-local checks Codex must perform
- stop conditions
- verification requirements
- closure requirements
- the non-authorization boundary

## CLI Entry Point

Use:

```bash
npm run orchestrator:cross-repo-plan -- --request request.md
```

Optional flags:

```bash
--target-repo <repo>
--known-baseline <line>
--candidate-scope <file-or-scope>
--output <markdown-path>
```

Repeated `--known-baseline` and `--candidate-scope` values are allowed.

## Product Boundary

This capability is intentionally narrow.

It does:

- generate a deterministic cross-repo planning artifact
- frame GPT output as an acceleration candidate
- require Codex to perform repo-local validation before execution
- keep actual implementation inside one validated target repo

It does not:

- read external repos automatically
- execute changes across multiple repos
- authorize execution
- replace AGENTS.md, README, docs, tests, or repo-local review patterns
- bypass dirty baseline, staged file, or remote divergence checks
- claim browser evidence when browser evidence was not actually obtained

## Why This Exists

Different repos can have very different governance density, test maturity, and
deployment risk.

This capability keeps the global flow lightweight:

1. identify the objective
2. route to the right repo
3. propose the fastest plausible path
4. let Codex enforce repo-local reality

That keeps repo-specific governance as an adapter, not as the global process.
