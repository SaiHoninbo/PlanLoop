# Repo Adapter Profile

## Purpose

This capability lets PlanLoopMCP generate a deterministic repo adapter profile:

- `repo-adapter-profile.md`

The profile is a routing prior only. It helps GPT reason about which repo is a
plausible target and helps Codex narrow likely execution modes before Codex
performs repo-local validation.

## Why It Exists

The acceleration layer is still incomplete if every cross-repo decision starts
from zero.

Repo Adapter Profile gives GPT a reusable per-repo planning hint without
turning PlanLoopMCP into a governance controller.

The profile captures:

- why a repo is a plausible routing target
- which execution modes are usually a better default
- what recurring risks should trigger more narrowing
- which verification defaults are usually expected
- which planning mistakes GPT should avoid
- what Codex should remember before execution

## CLI Entry Point

Use:

```bash
npm run orchestrator:repo-adapter-profile -- --repo Pixiu
```

Optional repeated flags:

```bash
--routing-prior <line>
--preferred-mode <mode>
--common-risk <line>
--verification-default <line>
--avoid-pattern <line>
--codex-reminder <line>
--output <markdown-path>
```

## Product Boundary

This capability:

- writes a deterministic repo adapter profile
- acts as a routing prior for GPT
- acts as a narrowing hint for Codex

This capability does not:

- read live repo truth automatically
- enforce target repo governance
- execute across repos
- replace AGENTS.md, README, tests, or repo-local rules
- authorize implementation

Codex must still apply target-repo rules inside the selected repo.
