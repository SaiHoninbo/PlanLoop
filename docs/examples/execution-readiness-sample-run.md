# Execution Readiness Sample Run

## Purpose

This sample illustrates one documentation-only flow from consensus through
execution gate request.

It is illustrative only.
It is not runnable executor behavior.
It is not normative authority.
It does not authorize execution.
It does not override Batch A contract docs.
It does not imply live repo enforcement.
It does not imply autonomous execution.

Batch A remains authoritative. This sample is explanatory only.

## Route Vocabulary

This sample reuses the existing route semantics exactly:

- `EXECUTION_HANDOFF`
- `HOLD_PATH`
- `BLOCKED_PATH`
- `REVISION_PATH`
- `REJECTED_PATH`

It does not introduce a second route taxonomy.

## Example Flow

1. A Human request is recorded in `request.md`.
2. GPT produces `plan-draft.md`.
3. Codex performs review-only validation and the review is normalized into:
   - `codex-plan-review-summary.json`
   - `codex-plan-review-decision.json`
   - `codex-plan-review-handoff.json`
4. The handoff route resolves to `EXECUTION_HANDOFF`.
5. `execution-prep-handoff.md` is created as preparation evidence only.
6. Artifact verification checks the completed handoff run and produces evidence.
7. A future execution lane contract may be declared.
8. The declared lane records:
   - `allowed_files`
   - `forbidden_files`
   - dirty baseline status
   - verification commands
   - commit and push rules
9. Human approval may be requested.
10. `execution-gate-decision.json` may later provide separate authorization evidence.
11. Verification may pass for the declared lane.
12. A final report may record implementation result, commit state, and push state.

## Boundary Map

The important boundaries in this sample are:

- plan consensus result: safe to request Human approval, not execution authorization
- execution lane contract: immutable boundary declaration, not live verification
- `execution-prep-handoff.md`: execution preparation only, not authorization
- artifact verifier result: evidence only, not authorization
- Human approval: authority source
- `execution-gate-decision.json`: separate authorization evidence
- final report: evidence of what happened, not closeout authority
- decision debt, if present: follow-up governance only, not permission

## Example Trace

```yaml
sample_run:
  route_type: EXECUTION_HANDOFF
  plan_consensus:
    safe_to_request_human_execution_approval: true
    execution_authorized: false
  execution_lane_contract:
    execution_authorized: false
    allowed_files:
      - "docs/example-a.md"
    forbidden_files:
      - "package-lock.json"
    dirty_baseline:
      status: clean
    verification_commands:
      - "git diff --check"
      - "npm test"
    requested_permissions:
      commit_allowed: true
      push_allowed: true
      pr_allowed: false
  artifact_verifier:
    verification_result: PASS
    authority_granted: false
  human_approval:
    required: true
    granted: false
  execution_gate_decision:
    present: true
    execution_authorized: true
  implementation:
    verification_passed: true
    commit_state: COMMITTED_NOT_PUSHED
  final_report:
    present: true
    formal_state: COMMITTED_NOT_PUSHED
```

This trace shows evidence progression only. It does not describe a runnable
executor lifecycle.

## Non-Goals

This sample must not be read as:

- an execution runner contract
- a live Git enforcement flow
- an automatic approval flow
- a replacement for the product boundary
- a replacement for execution lane contract docs
- a replacement for final report traceability docs
