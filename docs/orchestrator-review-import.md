# Orchestrator Review Import CLI

## Purpose

Import Codex plan review evidence into an existing orchestrator run directory.

This command is import-only. It does not call Codex, execute a plan, parse natural-language
decisions, or modify the existing planning artifacts.

## Review Transport Role

This MVP assumes Codex review happens outside PlanLoopMCP through a manual human-in-the-loop
transport flow.

- `GPT Mac App / ChatGPT App` is the manual review transport UI.
- The user manually pastes `codex-plan-review-request.md` into GPT Mac App / ChatGPT App.
- The user manually saves the resulting Codex review response as `codex-review.md`.
- PlanLoopMCP imports only that saved markdown file.

Fixed transport metadata:

- `review_transport: GPT_MAC_APP_MANUAL_PASTE`
- `codex_invocation: MANUAL_EXTERNAL_CHAT`
- `human_decision_required: true`

## Official Usage

```bash
npm run orchestrator:review-import -- \
  --run .orchestrator/runs/<run-id> \
  --review codex-review.md \
  --result PASS_WITH_NOTES \
  --safe-to-proceed true \
  --next-gate PLANLOOP_IMPLEMENTATION_GATE
```

## Required Input Artifacts

The existing run directory must already contain:

- `request.md`
- `repo-context-pack.md`
- `plan-draft.md`
- `codex-plan-review-request.md`

The external review markdown file must be provided via `--review`.

## Generated Output Artifacts

The command generates:

- `codex-plan-review-result.md`
- `codex-plan-review-summary.json`

These are evidence artifacts, not rebuildable derived artifacts.

## Collision Policy

This MVP fails closed if either output artifact already exists.

- no overwrite
- no append
- no merge
- no partial replace
- no `--force` flag

## Success Stdout JSON Contract

On success, the CLI prints JSON only to `stdout`:

```json
{
  "import_result": "PASS",
  "run_id": "20260707T123456Z-a1b2c3d4",
  "run_dir": ".orchestrator/runs/20260707T123456Z-a1b2c3d4",
  "codex_plan_review_result": ".orchestrator/runs/20260707T123456Z-a1b2c3d4/codex-plan-review-result.md",
  "codex_plan_review_summary": ".orchestrator/runs/20260707T123456Z-a1b2c3d4/codex-plan-review-summary.json",
  "review_result": "PASS_WITH_NOTES",
  "safe_to_proceed": true,
  "recommended_next_gate": "PLANLOOP_IMPLEMENTATION_GATE",
  "review_transport": "GPT_MAC_APP_MANUAL_PASTE",
  "codex_invocation": "MANUAL_EXTERNAL_CHAT",
  "human_decision_required": true
}
```

Artifact paths under the run directory are repo-relative.

## Review-Only Boundary

PlanLoopMCP acts only as the importer and artifact-governance layer.

It does not:

- call Codex directly
- use Codex CLI
- use OpenAI API
- scrape GPT Mac App / ChatGPT App
- automate ChatGPT UI
- infer review result from live conversation state
- execute implementation
- modify `codex-plan-review-request.md`
- modify `execution-handoff.md`

## Deferred Non-Goals

- no Codex CLI wrapper
- no direct Codex invocation
- no GPT Mac App automation
- no ChatGPT UI scraping
- no natural-language decision parsing
- no execution handoff generation
- no executor changes
- no Web API
- no MCP tool
- no server route
