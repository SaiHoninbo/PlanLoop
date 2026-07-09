# PLANLOOP_DOGFOOD_E2E_FLOW_REQUEST

## Objective

Use the completed PlanLoopMCP acceleration chain to dogfood a real, low-risk
implementation request.

Add a concise documentation walkthrough that explains how a user should run the
completed GPT to Codex acceleration chain end to end, using the currently
available CLI capabilities.

This request is intended to validate:

- artifact sequence
- artifact naming stability
- Codex handoff consumability
- friction points in the completed acceleration workflow

It is not intended to add a new core acceleration module.

## Target Repo

PlanLoopMCP

## Desired Change

Add a docs-only walkthrough for the completed acceleration chain.

The walkthrough should explain the intended end-to-end flow:

1. GPT starts with a user objective.
2. Codex generates a repo visibility bootstrap pack.
3. GPT or Codex generate or consume an acceleration candidate pack.
4. Repo adapter profile provides routing prior.
5. Execution mode selector produces `execution-mode-decision.md`.
6. Codex handoff compiler produces `codex-execution-handoff.md`.
7. Codex validates live repo truth before any execution.
8. Execution feedback intake captures closeout.
9. Pattern library captures reusable acceleration patterns for future routing.

## Expected Documentation

Create:

- `docs/acceleration-chain-dogfood-walkthrough.md`

Update if needed:

- `docs/MODULE_MAP.md`

Optional:

- `docs/examples/acceleration-chain-dogfood-request.md`

## Required Content

The walkthrough must include:

- purpose of the dogfood flow
- the current completed acceleration chain
- command sequence using the existing npm scripts
- expected artifact names
- boundary statements
- a short friction log section
- a short success criteria section

## Scope Boundary

This is a docs-only dogfood implementation slice.

Do not add a new core module.

Do not modify:

- runtime server
- MCP public API
- local operator scripts
- `src/index.ts`
- `tests/status.test.ts`
- existing closed capability implementations unless a direct broken reference is found
