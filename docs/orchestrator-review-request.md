# Orchestrator Review Request CLI

## Purpose

Generate a Codex plan review handoff artifact from an existing orchestrator run directory.

This command is review-only. It does not call Codex, execute a plan, import a review result,
or modify existing source artifacts.

## Official Usage

```bash
npm run orchestrator:review-request -- --run .orchestrator/runs/<run-id>
```

## Required Input Artifacts

The existing run directory must already contain:

- `request.md`
- `repo-context-pack.md`
- `plan-draft.md`

## Generated Output Artifact

The command generates:

- `codex-plan-review-request.md`

This is a rebuildable derived artifact and may be overwritten on repeated runs.

## Success Stdout JSON Contract

On success, the CLI prints JSON only to `stdout`:

```json
{
  "result": "PASS",
  "run_id": "20260707T123456Z-a1b2c3d4",
  "run_dir": ".orchestrator/runs/20260707T123456Z-a1b2c3d4",
  "codex_plan_review_request": ".orchestrator/runs/20260707T123456Z-a1b2c3d4/codex-plan-review-request.md"
}
```

All paths are repo-relative.

## Review-Only Boundary

The generated handoff explicitly constrains Codex to plan review only.

It forbids:

- file edits
- shell execution
- commits
- pushes
- PR creation
- implementation
- artifact mutation
- inferring repo state not present in provided context

## Deferred Non-Goals

- no Codex invocation
- no review result import
- no execution handoff generation
- no executor changes
- no Web API
- no MCP tool
- no server route
