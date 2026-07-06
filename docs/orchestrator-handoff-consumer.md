# Orchestrator Handoff Consumer CLI

## Purpose

Consume `codex-plan-review-handoff.json` and materialize exactly one route-specific downstream
markdown artifact.

This command is handoff-consumption only. It does not execute implementation, call Codex,
automate transport, or modify upstream artifacts.

## Official Usage

```bash
npm run orchestrator:handoff-consume -- --run .orchestrator/runs/<run-id>
```

## Required Input Artifact

The run directory must already contain:

- `codex-plan-review-handoff.json`

## Generated Output Artifact

The consumer creates exactly one route-specific markdown artifact:

- `EXECUTION_HANDOFF` → `execution-prep-handoff.md`
- `HOLD_PATH` → `hold-path.md`
- `BLOCKED_PATH` → `blocked-path.md`
- `REVISION_PATH` → `revision-request.md`
- `REJECTED_PATH` → `rejected-path.md`

## Collision Policy

This MVP is fail-closed:

- no `--force`
- no overwrite
- no append
- no merge
- no partial replace

If the target downstream artifact already exists, the command fails non-zero.

## Source Handoff Snapshot

Each downstream artifact includes a read-only snapshot copied from the source handoff:

- `handoff_source`
- upstream `created_by`
- `review_result`
- `safe_to_proceed`
- `route_reason`

## Execution Boundary

`execution-handoff.md` remains the runArtifacts-owned upstream skeleton and must not be modified by
the consumer.

For `EXECUTION_HANDOFF`, the consumer creates:

- `execution-prep-handoff.md`

That file must explicitly state:

- `This artifact is an execution-prep handoff only.`
- `It does not authorize execution.`
- `Human approval and a separate execution gate are required before any file edits, commits, pushes, PRs, merges, deployments, or destructive operations.`

## Upstream Artifact Mutation Boundary

The consumer must not modify:

- `request.md`
- `repo-context-pack.md`
- `plan-draft.md`
- `codex-plan-review-request.md`
- `codex-plan-review-result.md`
- `codex-plan-review-summary.json`
- `codex-plan-review-decision.json`
- `codex-plan-review-handoff.json`
- `execution-handoff.md`

## Success Stdout JSON Contract

On success, the CLI prints JSON only to `stdout`:

```json
{
  "consume_result": "PASS",
  "run_id": "20260707T123456Z-a1b2c3d4",
  "run_dir": ".orchestrator/runs/20260707T123456Z-a1b2c3d4",
  "handoff_artifact": ".orchestrator/runs/20260707T123456Z-a1b2c3d4/codex-plan-review-handoff.json",
  "downstream_artifact": ".orchestrator/runs/20260707T123456Z-a1b2c3d4/execution-prep-handoff.md",
  "decision_outcome": "PROCEED",
  "route_type": "EXECUTION_HANDOFF",
  "recommended_next_gate": "PLANLOOP_IMPLEMENTATION_GATE"
}
```

## Non-Goals

- no execution
- no Codex invocation
- no transport automation
- no server/API/MCP/status/health/executor changes
