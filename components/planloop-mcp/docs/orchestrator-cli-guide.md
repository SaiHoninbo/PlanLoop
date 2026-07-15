# Orchestrator CLI Guide

## Purpose

This guide consolidates the implemented orchestrator CLI commands that create,
transform, or export planning and review artifacts.

These commands are artifact workflows only.
They do not execute implementation, call Codex directly, or change MCP runtime
behavior.

## Run Creation

### `orchestrator:new`

Use:

```bash
npm run orchestrator:new -- --request request.md --context repo-context-pack.md --plan plan-draft.md
```

Creates a run directory containing:

- `request.md`
- `repo-context-pack.md`
- `plan-draft.md`
- `execution-handoff.md`

## Review Chain

### `orchestrator:review-request`

Creates `codex-plan-review-request.md` from an existing run.

### `orchestrator:review-import`

Imports external manual review evidence and writes:

- `codex-plan-review-result.md`
- `codex-plan-review-summary.json`

Transport remains manual human-in-the-loop.

### `orchestrator:decision-normalize`

Normalizes review summary into:

- `codex-plan-review-decision.json`

Decision mapping:

- safe pass → `PROCEED`
- unsafe pass → `HOLD`
- blocked → `BLOCKED`
- revision → `REVISE`
- rejected → `REJECT`

### `orchestrator:handoff-route`

Routes decision output into:

- `codex-plan-review-handoff.json`

### `orchestrator:handoff-consume`

Consumes the handoff and creates exactly one downstream markdown artifact such
as:

- `execution-prep-handoff.md`
- `hold-path.md`
- `blocked-path.md`
- `revision-request.md`
- `rejected-path.md`

## Review-Pack Export

### `orchestrator:review-pack-export`

Exports a bounded reviewer-facing bundle from a completed execution-handoff run.

Primary output:

- `.orchestrator/review-packs/<run-id>/`

Generated artifacts include:

- `repo-truth.md`
- `gate-summary.md`
- `verification.md`
- `changed-files.md`
- `handoff-snapshot.md`
- `final-report-reference.md`
- `review-pack-manifest.json`

## Shared CLI Boundaries

Across these commands:

- no Codex invocation
- no OpenAI API calls
- no transport automation
- no execution automation
- no repo mutation
- no MCP or server changes

They operate on artifact creation, import, routing, normalization, and export
only.
