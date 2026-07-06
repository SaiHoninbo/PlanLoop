# GPT-Codex Orchestrator Proposal

## Summary

This document defines a generic GPT ↔ Codex repo workflow orchestration model for planning, review, execution gating, and post-execution review. It is a design proposal only. It does not implement runtime behavior, executor code, MCP tools, permission changes, orchestration directories, or automation.

The current `readonly-filesystem-mcp` remains a generic repo context and audit component. It is not an executor, not a branch controller, and not a commit, push, or pull request automation layer.

## Goals

- Define a reusable orchestration boundary that can work across multiple repos.
- Separate repo context collection from execution authority.
- Make human approval an explicit gate before execution and before commit-or-revision decisions.
- Standardize the artifacts and contracts needed for a GPT ↔ Codex plan-review-execution loop.

## Non-Goals

- Implementing an orchestrator runtime in this repo.
- Implementing a Codex CLI wrapper in this repo.
- Adding write-capable MCP tools.
- Changing MCP permissions, profile behavior, or tool surface.
- Adding branch, commit, push, or pull request automation.
- Making the proposal specific to any single consuming repo.

Pixiu may be a future consumer example, but this proposal is not Pixiu-specific and must remain reusable across repos.

## Three-Layer Boundary

### 1. `readonly-filesystem-mcp`

Role:

- Context / Audit Layer only.
- Exposes repo context through controlled read-only access.
- Provides file listing, file reading, text search, health/status reporting, and audit signals.

Responsibilities:

- Read only from the active allowlisted profile.
- Enforce deny rules, traversal protection, symlink escape protection, and read/output limits.
- Provide repo context inputs that an outer controller can use to draft or review plans.
- Report readonly status, active profile, and audit information.

Explicitly out of scope:

- No execution authority.
- No shell execution.
- No branch creation.
- No commit, push, pull request, or merge control.
- No orchestration state ownership.

### 2. `Orchestrator Controller`

Role:

- Generic repo workflow controller.
- Owns the workflow state machine, artifacts, gates, and handoff contracts.

Responsibilities:

- Collect context from the read-only MCP layer.
- Produce a plan draft.
- Request Codex plan review in a non-executing mode.
- Consolidate plan feedback into a final execution handoff.
- Enforce explicit user confirmation before execution.
- Enforce explicit user confirmation before commit-or-revision decisions.
- Store future orchestration artifacts in an orchestrator-owned location.

Explicitly out of scope in this slice:

- No runtime implementation.
- No artifact directory creation.
- No executable API or CLI implementation.

### 3. `Codex Executor`

Role:

- Future execution layer for code-aware plan review and approved implementation work.

MVP reference assumption:

- A future `Codex CLI wrapper` is the reference executor assumption for MVP orchestration.
- This is only a design assumption for future implementation planning.
- No wrapper code or shell integration is added in this slice.

Responsibilities in a future implementation:

- Review plans in `PLAN_REVIEW_ONLY` mode without editing files.
- After explicit user approval, perform approved implementation work and return execution results.
- Provide evidence, changed files, test outcomes, and unresolved risks back to the controller.

## State Machine

The generic orchestration state machine is:

1. `REQUEST_RECEIVED`
2. `REPO_CONTEXT_COLLECTED`
3. `PLAN_DRAFT_CREATED`
4. `CODEX_PLAN_REVIEW_REQUESTED`
5. `CODEX_PLAN_REVIEW_RECEIVED`
6. `PLAN_FINALIZED_PENDING_USER_CONFIRMATION`
7. `USER_APPROVED_EXECUTION`
8. `CODEX_EXECUTION_STARTED`
9. `CODEX_EXECUTION_RESULT_RECEIVED`
10. `POST_EXECUTION_REVIEW_PENDING`
11. `USER_APPROVED_COMMIT_OR_REVISION`

### State Intent

`REQUEST_RECEIVED`

- A user request is accepted for planning.
- No execution is allowed at this stage.

`REPO_CONTEXT_COLLECTED`

- The controller has gathered repo context from the read-only MCP layer.
- Context should be sufficient to produce an informed draft without granting execution authority.

`PLAN_DRAFT_CREATED`

- GPT or the outer planner produces an initial implementation plan.
- The draft identifies likely scope, constraints, and review targets.

`CODEX_PLAN_REVIEW_REQUESTED`

- The plan is handed to Codex in review-only mode.
- Codex must not edit files or start implementation.

`CODEX_PLAN_REVIEW_RECEIVED`

- Codex returns review findings, risks, missing evidence, and scope corrections.
- The controller consolidates review output into the final handoff.

`PLAN_FINALIZED_PENDING_USER_CONFIRMATION`

- A final execution handoff is ready.
- Human approval is required before any execution can begin.

`USER_APPROVED_EXECUTION`

- Explicit human approval has been granted for execution.
- Only after this state may a future executor begin modifying code.

`CODEX_EXECUTION_STARTED`

- The future executor begins approved implementation work.
- This state is defined for completeness only; no execution is implemented here.

`CODEX_EXECUTION_RESULT_RECEIVED`

- The future executor returns changed files, evidence, test outcomes, and unresolved risks.

`POST_EXECUTION_REVIEW_PENDING`

- A post-execution review is prepared for human evaluation.
- Additional revision or approval is required before any commit-oriented step.

`USER_APPROVED_COMMIT_OR_REVISION`

- Human approval is granted either to proceed toward a future commit path or to request further revision.
- This proposal does not implement commit or revision automation.

## Generic Contracts

### `repo-context-pack`

Purpose:

- A normalized context package gathered from the read-only MCP layer and any allowed repo metadata sources.

Expected contents:

- Request summary.
- Active profile name.
- Resolved repo root identity.
- Readonly status.
- Tool inventory relevant to context collection.
- Relevant files, modules, or docs discovered during context gathering.
- Constraints and denied paths that shape what can be inspected.
- Known risks, ambiguity, or missing evidence.

Requirements:

- Must contain enough evidence to explain why the draft plan was formed.
- Must use repo-relative file references.
- Must not include secrets or denied content.

### `PLAN_REVIEW_ONLY`

Purpose:

- A handoff contract for Codex to review the plan without performing execution.

Expected contents:

- Problem statement.
- Scope boundaries.
- Repo context summary.
- Candidate file set or allowed review surface.
- Known assumptions.
- Requested review questions.

Required behavior:

- Codex may critique scope, risks, missing tests, and unclear assumptions.
- Codex must not modify files.
- Codex must not start execution.

### `FINAL_EXECUTION_HANDOFF`

Purpose:

- A finalized, user-reviewable handoff that defines what execution is allowed after explicit approval.

Expected contents:

- Final plan summary.
- Approved scope.
- Allowed files expectation.
- Dirty baseline expectation.
- Required evidence and validation.
- Known non-goals.
- Explicit statement that execution is blocked until human approval.

### Execution Result

Purpose:

- A normalized future result payload from the executor after approved implementation work.

Expected contents:

- Files changed.
- Diff summary.
- Validation or test results.
- Remaining risks or follow-up items.
- Evidence for why the change satisfies the approved handoff.
- Scope guard results.

### Post-Execution Review

Purpose:

- A review contract that lets a human evaluate whether the execution result should move toward a future commit path or return for revision.

Expected contents:

- Summary of implementation outcome.
- Comparison against the approved handoff.
- Validation evidence.
- Outstanding concerns.
- Recommendation: revise or approve next gate.

### User Confirmation Gate

Purpose:

- Prevent execution from starting without explicit human approval.

Requirements:

- Must exist between plan finalization and execution.
- Must exist again between post-execution review and any future commit-oriented step.
- Must be explicit, not implied by earlier discussion.

### Evidence Expectations

Evidence should be concrete and auditable:

- Repo-relative file references.
- Explicit rationale tied to observed context.
- Validation output or test evidence when applicable in a future implementation.
- Scope compliance statements.

Evidence should not rely on:

- Pure chat-history memory.
- Unverifiable assumptions.
- Hidden local state.

### Allowed-Files Expectations

The controller should define an allowed working surface before execution:

- Expected file set or module surface.
- Known out-of-scope files.
- Any exceptions that require additional approval.

This expectation exists to reduce scope drift and make reviews auditable.

### Dirty-Baseline Expectations

Before future execution starts, the controller should record:

- Current dirty status.
- Pre-existing changed files, if any.
- Known baseline constraints that affect scope attribution.

This expectation exists so execution results can distinguish new changes from existing workspace state.

## Future Artifact Layout Spec

The future orchestrator-owned artifact layout is:

```text
.orchestrator/
  runs/
    <run-id>/
      request.md
      repo-context-pack.md
      plan-draft.md
      codex-plan-review.md
      execution-handoff.md
      execution-result.md
      post-execution-review.md
```

Artifact purpose:

- `request.md`: normalized request intake.
- `repo-context-pack.md`: collected repo context and constraints.
- `plan-draft.md`: initial plan before Codex review.
- `codex-plan-review.md`: review-only feedback from Codex.
- `execution-handoff.md`: finalized, approval-gated execution handoff.
- `execution-result.md`: future execution outcome and evidence.
- `post-execution-review.md`: future post-execution review and next-step recommendation.

Important constraints:

- This layout is a future specification only.
- This slice does not create `.orchestrator/`.
- This slice does not create run artifacts.
- `.mcp-runtime/` must not become a hidden orchestrator state store.

## Forbidden Behavior

The following are explicitly forbidden in this slice and are not implied by this proposal:

- Adding write-capable MCP tools.
- Adding arbitrary root switching.
- Adding hidden fallback to arbitrary local paths.
- Adding runtime scaffold.
- Implementing a Codex CLI wrapper.
- Adding branch, commit, push, or pull request automation.
- Allowing Codex execution without explicit user approval.
- Assigning executor responsibilities to `readonly-filesystem-mcp`.
- Making the design Pixiu-specific.
- Adding Pixiu-specific gates, paths, repo rules, or artifacts.

## Public Interfaces

This slice adds no executable interface.

It does not add:

- API endpoints.
- CLI commands.
- MCP tools.
- Executor code.
- Runtime directories.
- Artifact persistence logic.

This document only defines future interface expectations and boundary contracts for a possible later implementation slice.

## Acceptance Criteria

This proposal is acceptable if:

- It reads as a generic orchestration design, not a Pixiu integration.
- `readonly-filesystem-mcp` is clearly limited to `Context / Audit Layer only`.
- `Orchestrator Controller` is clearly defined as the workflow owner.
- `Codex Executor` is described only as a future execution layer.
- `Codex CLI wrapper` is treated only as an MVP reference executor assumption.
- The state machine is fully listed and clearly sequenced.
- The generic contracts are defined for context, review, handoff, result, and approval gates.
- The future artifact layout is specified without implying runtime creation.
- Forbidden behavior is explicit.
- No executable interface is introduced by this slice.

## Assumptions

- This repo remains a generic readonly filesystem MCP project.
- The orchestration controller is a future independent capability that may be reused by multiple repos.
- Actual runtime, executor integration, persistence, and UX belong to a future implementation slice, not this docs-only slice.

## Future Implementation Notes

- A future implementation may choose a local controller plus Codex CLI wrapper path for MVP execution, but that decision belongs to a later slice.
- A future implementation should preserve human approval as a hard gate before execution and before any commit-oriented next step.
- A future implementation should keep orchestrator-owned state separate from MCP runtime state.
