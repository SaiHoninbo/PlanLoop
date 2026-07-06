# Orchestrator CLI

## Purpose

Personal local CLI for orchestrator run artifact creation only.

This command creates a new local run artifact set on top of the existing library-only
`createOrchestratorRunArtifacts(...)` writer.

## Official Usage

```bash
npm run orchestrator:new -- \
  --request request.md \
  --context repo-context-pack.md \
  --plan plan-draft.md
```

## Inputs

- `--request <file>`: markdown file for the normalized request
- `--context <file>`: markdown file for the repo context pack
- `--plan <file>`: markdown file for the plan draft

All input files are read as UTF-8.

## JSON Output

On success, the CLI prints JSON to `stdout` only:

```json
{
  "run_id": "20260707T123456Z-a1b2c3d4",
  "run_dir": ".orchestrator/runs/20260707T123456Z-a1b2c3d4",
  "artifacts": {
    "request": ".orchestrator/runs/20260707T123456Z-a1b2c3d4/request.md",
    "repo_context_pack": ".orchestrator/runs/20260707T123456Z-a1b2c3d4/repo-context-pack.md",
    "plan_draft": ".orchestrator/runs/20260707T123456Z-a1b2c3d4/plan-draft.md",
    "execution_handoff": ".orchestrator/runs/20260707T123456Z-a1b2c3d4/execution-handoff.md"
  }
}
```

All output paths are repo-relative.

## Generated Artifact Layout

```text
.orchestrator/runs/<run-id>/
  request.md
  repo-context-pack.md
  plan-draft.md
  execution-handoff.md
```

## Non-Goals

- No Web API
- No Zeabur deployment
- No company auth
- No Cloudflare Access
- No Codex CLI wrapper
- No executor
- No MCP tool
- No server route
- No `/status` or `/health` changes
- No Git audit
- No execution audit
