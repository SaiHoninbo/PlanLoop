# Orchestrator Chain E2E Replay

## Purpose

This fixture lane hardens the completed manual review orchestrator chain with a deterministic
end-to-end replay test.

It validates:

- artifact governance
- replayability
- regression safety

It does not authorize execution.

## Chain Covered

The replay test covers:

```text
orchestrator:new
-> orchestrator:review-request
-> orchestrator:review-import
-> orchestrator:decision-normalize
-> orchestrator:handoff-route
-> orchestrator:handoff-consume
```

## CLI-Controlled vs Manual Transport

CLI-controlled steps:

- `orchestrator:new`
- `orchestrator:review-request`
- `orchestrator:review-import`
- `orchestrator:decision-normalize`
- `orchestrator:handoff-route`
- `orchestrator:handoff-consume`

Manual external transport step in production usage:

- GPT Mac App / ChatGPT App review transport

The E2E replay does not automate GPT Mac App / ChatGPT App. It uses a committed
`tests/fixtures/orchestrator-chain/codex-review.md` file to simulate the saved manual review
result.

## Boundaries

- no execution behavior
- no Codex invocation
- no transport automation
- no MCP/server/API/status/health/executor changes
- no route mapping changes
- no decision policy changes
- no collision policy changes
- no artifact ownership changes

`execution-handoff.md` remains the upstream run-artifacts skeleton.

`execution-prep-handoff.md` remains the downstream handoff-consumer artifact.

## Local Rerun

Run the full project test suite:

```bash
npm test
```

Run only the orchestrator chain replay test:

```bash
npx tsx --test tests/orchestrator.chainE2E.test.ts
```
