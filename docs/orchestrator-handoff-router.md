# Orchestrator Handoff Router CLI

## Purpose

Route `codex-plan-review-decision.json` into a stable downstream handoff artifact for gate
consumption.

This command is decision-to-path routing only. It does not execute gates, call Codex, automate
transport, or automate execution.

## Official Usage

```bash
npm run orchestrator:handoff-route -- --run .orchestrator/runs/<run-id>
```

## Required Input Artifact

The run directory must already contain:

- `codex-plan-review-decision.json`

## Generated Output Artifact

The command generates:

- `codex-plan-review-handoff.json`

This MVP fails closed if that handoff artifact already exists.

## Route Mapping

- `PROCEED` → `EXECUTION_HANDOFF`
- `HOLD` → `HOLD_PATH`
- `BLOCKED` → `BLOCKED_PATH`
- `REVISE` → `REVISION_PATH`
- `REJECT` → `REJECTED_PATH`

The router must not infer any additional route types.

## Required Handoff Fields

The handoff artifact includes:

- `handoff_artifact_version`
- `handoff_source`
- `created_by`
- `run_id`
- `run_dir`
- `decision_artifact`
- `review_result`
- `decision_outcome`
- `route_type`
- `route_reason`
- `safe_to_proceed`
- `recommended_next_gate`
- `human_decision_required`

## Consistency Rules

The router fails if:

- `PROCEED` has `safe_to_proceed=false`
- `PROCEED` has `recommended_next_gate=null`
- `HOLD`, `BLOCKED`, `REVISE`, or `REJECT` has `safe_to_proceed=true`
- `decision_outcome` is unsupported

## Success Stdout JSON Contract

On success, the CLI prints JSON only to `stdout`:

```json
{
  "route_result": "PASS",
  "run_id": "20260707T123456Z-a1b2c3d4",
  "run_dir": ".orchestrator/runs/20260707T123456Z-a1b2c3d4",
  "decision_artifact": ".orchestrator/runs/20260707T123456Z-a1b2c3d4/codex-plan-review-decision.json",
  "handoff_artifact": ".orchestrator/runs/20260707T123456Z-a1b2c3d4/codex-plan-review-handoff.json",
  "decision_outcome": "PROCEED",
  "route_type": "EXECUTION_HANDOFF",
  "recommended_next_gate": "PLANLOOP_IMPLEMENTATION_GATE"
}
```

## Non-Goals

- no gate executor behavior
- no Codex CLI wrapper
- no Codex invocation
- no OpenAI API calls
- no GPT Mac App / ChatGPT App automation
- no transport automation
- no execution automation
- no NLP parsing
- no MCP or server changes
