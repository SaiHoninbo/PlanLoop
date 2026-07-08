# Tool-Assisted Plan Consensus Gate

## Purpose

This document defines the pre-execution consensus workflow for governed
PlanLoopMCP development lanes. GPT may use tools and structured evidence to
strengthen a plan candidate, Codex independently validates repository reality,
and a Human remains the execution and closeout authority.

Plan consensus can make a lane safe to request human execution approval. It
does not authorize execution.

## Non-Goals

This design does not:

- implement an executor or any repository mutation
- automate Codex review or objection clearance
- automate GPT, ChatGPT, or Codex transport
- change orchestrator runtime behavior
- add or change a CLI
- add an approval parser or runtime authorization interpreter
- implement final-report schema validation
- add an MCP, server, API, status, health, or product surface
- rename, reorder, migrate, or replace existing artifacts

## Role Contract

### GPT

GPT is the plan intelligence, design synthesis, evidence collection, revision,
and post-execution review role. GPT may use research, diagrams, decision
tables, UI/UX contracts, screenshot critique, and structured reasoning to
improve a plan candidate.

### Codex

Before approval, Codex is the repository reality reviewer, implementation
feasibility checker, and objection issuer. After approval through a separate
execution boundary, Codex may act as the repository executor, checks runner,
and final-report emitter.

### Human

The Human initiates requests, decides unresolved scope questions, authorizes
execution, and closes or redirects lanes.

### PlanLoopMCP

PlanLoopMCP is the artifact governance, state enforcement, and provenance
layer. It preserves evidence and boundaries; it does not infer authorization
from discussion artifacts.

GPT tools may strengthen plan consensus, but Codex must independently validate
repository reality. Human approval is the only execution authorization. No
research note, diagram, screenshot critique, decision table, or handoff
artifact can directly authorize execution.

## Standard Governed Development Lane

The standard workflow is:

1. Human Request
2. GPT Assisted Plan Draft
3. Codex Repo Reality Review
4. GPT Plan Revision
5. Codex Objection Clearance
6. Human Execution Approval
7. Codex Execution
8. Codex Final Report
9. GPT Post-execution Review
10. Human Closeout or Next Lane

The workflow has mandatory boundaries:

- A GPT plan cannot directly trigger execution.
- The Codex review phase is read-only.
- Plan consensus is not execution approval.
- Human approval is the only execution authorization.
- GPT post-execution review is required before lane closure.

## Existing Artifact Alignment

This gate extends the existing artifact chain without renaming, reordering, or
replacing it.

| Artifact | Consensus role |
| --- | --- |
| `request.md` | Records the Human request and original intent. |
| `plan-draft.md` | Records the initial GPT plan candidate. |
| `codex-plan-review-request.md` | Constrains Codex to review-only behavior. |
| `codex-plan-review-result.md` | Preserves the external Codex review evidence. |
| `codex-plan-review-summary.json` | Records Human-selected review metadata and transport provenance. |
| `codex-plan-review-decision.json` | Normalizes the review result into a stable decision. |
| `codex-plan-review-handoff.json` | Represents only a downstream preparation signal. |
| `execution-prep-handoff.md` | Materializes execution preparation but is not execution authorization. |
| `execution-gate-decision.json` | Remains a later, independent execution boundary and is not replaced by this gate. |

`codex-plan-review-handoff.json` must never mean `EXECUTE_NOW`.
`execution-prep-handoff.md` must never be treated as authorization. A separate
Human approval and execution-gate decision remain required.

## Minimal New Consensus Artifacts

This design introduces two future consensus artifacts. It defines their
contracts but does not implement their production or validation.

### `codex-objection-clearance.json`

The minimum fields are:

```json
{
  "result": "PLAN_CONSENSUS_REACHED",
  "blocking_objections": [],
  "non_blocking_notes": [],
  "scope_risks": [],
  "required_contract_changes": [],
  "execution_ready": true,
  "human_approval_required": true
}
```

`execution_ready` means safe to request Human execution approval only. It does
not authorize execution.

### `plan-consensus.json`

The minimum fields are:

```json
{
  "result": "PLAN_CONSENSUS_REACHED",
  "safe_to_request_human_execution_approval": true,
  "execution_authorized": false,
  "blocking_objections": [],
  "required_contract_changes_resolved": true,
  "human_approval_required": true,
  "reviewed_branch": "main",
  "reviewed_HEAD": "<commit>",
  "dirty_baseline": "clean",
  "consensus_valid_until_repo_change": true
}
```

`safe_to_request_human_execution_approval` may be true while
`execution_authorized` remains false. Authorization requires a separate Human
approval and execution-gate decision.

## GPT Assisted Plan Draft Contract

The first GPT package must include:

- Objective
- Current Known State
- Scope
- Non-goals
- Candidate Allowed Files
- Forbidden Files
- Expected Artifacts
- Test Strategy
- Stop Conditions
- Codex Review Questions
- Consensus Promotion Rule

For a UI/UX lane, the package must also include:

- user flow
- state table
- before and after behavior
- interaction contract
- edge cases
- screenshot critique when an image exists

## Codex First-Round Review-Only Contract

The first Codex round is read-only. Codex must not modify files, stage changes,
commit, or push.

Codex must return:

- `result`
- `branch`
- `HEAD`
- `git_status`
- `dirty_baseline`
- `allowed_files_sufficient`
- `missing_allowed_files`
- `forbidden_file_risks`
- `architecture_findings`
- `test_strategy_findings`
- `package_lock_risk`
- `runtime_artifact_risk`
- `blocking_objections`
- `non_blocking_notes`
- `required_plan_changes`
- `execution_ready`

`execution_ready` means that the plan is safe to advance to consensus and
request Human approval. It is not execution authorization.

Blocking objections must be actionable. Each objection must include a required
resolution or a concrete decision needed from GPT or the Human. Concerns that
do not require a resolution belong in `non_blocking_notes`.

## GPT Revision Responsibilities

GPT must:

- consume every Codex finding
- update scope, allowed files, stop conditions, and test strategy as needed
- produce a revised plan candidate
- resolve each blocking finding explicitly
- preserve unresolved issues instead of silently dropping them

## Codex Objection-Clearance Contract

The second Codex round is objection clearance only and must not perform
execution. It must return:

- `result`: `PLAN_CONSENSUS_REACHED` or `PLAN_CONSENSUS_NOT_REACHED`
- `blocking_objections`
- `non_blocking_notes`
- `execution_contract_complete`
- `human_approval_required`
- `safe_to_request_execution_approval`

## Promotion Rule

A lane may be promoted to request Human execution approval only when:

- `blocking_objections` is empty
- required contract changes are resolved
- repository reality has not invalidated the reviewed baseline
- `execution_ready` means only safe to request Human approval
- `execution_authorized` remains false

Promotion creates no permission to edit files, run mutation commands, commit,
push, open a PR, merge, or deploy.

## Tool-Assisted Evidence Policy

Optional support evidence may include:

- `research-notes.md`
- `architecture-diagram.md`
- `decision-table.md`
- `ui-state-table.md`
- `interaction-contract.md`
- `risk-notes.md`

Required promotion evidence is:

- `plan-draft.md`
- `codex-plan-review-result.md`
- `codex-plan-review-summary.json`
- `codex-plan-review-decision.json`
- `codex-objection-clearance.json`
- `plan-consensus.json`

Evidence policy:

- Repository truth overrides external evidence.
- Diagrams are explanatory, not authoritative.
- GPT tools support discussion, not execution.
- Hidden or undocumented UI/client features are not contract dependencies.
- Machine-facing contracts remain in stable `.md`, `.json`, or optional
  `.yaml` artifacts.
- Optional support evidence is useful when applicable, but its absence alone
  does not block promotion unless the lane type explicitly requires it.

## Consensus Strictness

Consensus strictness must be proportional to lane risk:

| Level | Typical use |
| --- | --- |
| `CONSENSUS_LIGHT` | Low-risk docs-only or wording lanes |
| `CONSENSUS_STANDARD` | Normal governed implementation lanes |
| `CONSENSUS_STRICT` | UI/UX, runtime, security, MCP surface, package/dependency, CI, execution-gate, or cross-module lanes |

Tool-assisted evidence is selected by lane type and risk level, not by default
volume. Consensus should produce the minimum evidence needed to safely request
Human execution approval, not maximum documentation by default.

## Bounded Batch Gate Generation

This gate preserves the requirement for explicit boundaries and reviewability.
It does not require every future execution lane to be decomposed into
micro-gates when a bounded batch is safer and clearer.

When a future lane is low-risk or already reviewed, GPT and Codex should not
split it into unnecessary micro-gates if all of the following are explicit in
the lane contract:

- objective
- allowed files
- forbidden files
- verification commands
- stop conditions
- requested commit and push behavior

In those cases, the lane may be prepared as a bounded batch that runs to
completion unless a stop condition is hit.

Bounded batching must not be used when the lane has:

- dirty baseline ambiguity
- unknown authority
- secret or token exposure risk
- destructive cleanup
- auth or security boundary changes
- cross-lane scope drift
- failed verification that requires replanning
- unclear allowed files
- unclear Human approval boundary

This rule changes execution batching policy only. It does not weaken consensus,
Human approval, execution-gate decision, or final-report traceability
requirements.

## Stale Consensus Rule

Consensus is valid only against the reviewed branch, HEAD, dirty baseline,
allowed files, package state, and relevant architecture.

If any of those inputs changes before execution, Codex must re-run repository
reality review or return `STALE_CONSENSUS`. An existing consensus artifact must
not be reused against an unreviewed repository state.

## Revision Loop Limit

GPT may make at most two revision attempts after the initial Codex review. If
consensus is still not reached, the lane returns to the Human for a scope
decision.

Supported Human scope decisions should include:

- `REQUEST_REVISION`
- `REDUCE_SCOPE`
- `HOLD`
- `REJECT`
- `SPLIT_NEW_LANE`

## Post-Execution Traceability

The Codex final report and GPT closeout review must be traceable to:

- `plan-consensus.json`
- the Human execution approval
- `execution-gate-decision.json`, when present
- approved allowed files
- stop conditions
- required checks

This is a traceability requirement, not a final-report schema implementation.
Unapproved scope changes or deviations from consensus must be reported
explicitly and cannot be silently accepted during closeout.

## Additional Consensus Quality Rules

1. **Minimum sufficient consensus:** Produce the minimum evidence needed to
   request Human execution approval safely; do not require maximum
   documentation by default.
2. **Actionable objections:** Blocking objections must identify a required
   resolution or a concrete decision needed from GPT or the Human.
3. **Human approval normalization:** Human approval should be represented by
   explicit fields such as `execution_authorized`, `commit_allowed`,
   `push_allowed`, and `pr_allowed`. This gate defines the normalization
   requirement only; it does not implement an approval parser or runtime
   authorization interpreter.
4. **Scope change requires re-consensus:** Material changes to allowed files,
   checks, package state, runtime behavior, or other approved scope must return
   to GPT/Codex consensus or a Human decision. Codex must not expand scope
   silently during execution.
5. **Final report is not closeout:** A Codex final report is evidence, not lane
   closure. GPT post-execution review and Human closeout remain required.

## Governance Rules

- Every governed development lane starts with consensus, not direct execution.
- Codex review must not edit files, stage, commit, or push.
- UI/UX lanes require an interaction contract.
- Human approval is the only execution authorization.
- A governed lane final-report schema must be fixed, not free-form.

A lane reaches `LANE_CLOSED` only after a Codex final report, GPT
post-execution review, resolution of blocking deviations, and Human closeout
or an explicit closeout policy.

## Deferred Follow-up Gates

This gate intentionally does not implement or fully define:

- lane type classifier implementation
- final-report schema validation
- artifact bundle index
- execution contract full schema
- UI/UX interaction contract standard
- decision debt and follow-up queue
- MCP/server or transport automation

These concerns require separate lanes after this consensus gate is accepted.
