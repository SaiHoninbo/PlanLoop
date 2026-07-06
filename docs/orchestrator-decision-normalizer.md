# Orchestrator Decision Normalizer CLI

## Purpose

Normalize `codex-plan-review-summary.json` into a stable decision artifact for downstream
gate consumption.

This command is decision-layer only. It does not call Codex, automate transport, execute code,
or modify review evidence artifacts.

## Official Usage

```bash
npm run orchestrator:decision-normalize -- --run .orchestrator/runs/<run-id>
```

## Required Input Artifact

The run directory must already contain:

- `codex-plan-review-summary.json`

## Generated Output Artifact

The command generates:

- `codex-plan-review-decision.json`

This is a derived artifact and may be overwritten on repeated runs.

## Decision Mapping

The normalizer maps review summary state into a stable `decision_outcome`:

- `PASS` or `PASS_WITH_NOTES` + `safe_to_proceed=true` → `PROCEED`
- `PASS` or `PASS_WITH_NOTES` + `safe_to_proceed=false` → `HOLD`
- `BLOCKED` → `BLOCKED`
- `NEEDS_REVISION` → `REVISE`
- `REJECTED` → `REJECT`

## Consistency Rules

The command fails if:

- `safe_to_proceed=true` but `recommended_next_gate` is missing
- `BLOCKED`, `NEEDS_REVISION`, or `REJECTED` sets `safe_to_proceed=true`
- the review summary JSON is invalid

## Success Stdout JSON Contract

On success, the CLI prints JSON only to `stdout`:

```json
{
  "normalize_result": "PASS",
  "run_id": "20260707T123456Z-a1b2c3d4",
  "run_dir": ".orchestrator/runs/20260707T123456Z-a1b2c3d4",
  "review_summary": ".orchestrator/runs/20260707T123456Z-a1b2c3d4/codex-plan-review-summary.json",
  "decision_artifact": ".orchestrator/runs/20260707T123456Z-a1b2c3d4/codex-plan-review-decision.json",
  "review_result": "PASS_WITH_NOTES",
  "decision_outcome": "PROCEED",
  "safe_to_proceed": true,
  "recommended_next_gate": "PLANLOOP_IMPLEMENTATION_GATE"
}
```

## Non-Goals

- no Codex CLI wrapper
- no direct Codex invocation
- no GPT Mac App / ChatGPT App automation
- no OpenAI API calls
- no natural-language decision parsing
- no execution automation
- no MCP or server changes
