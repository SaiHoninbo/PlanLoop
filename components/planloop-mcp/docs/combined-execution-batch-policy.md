# Combined Execution Batch Policy

## Purpose

This document defines when a governed PlanLoopMCP lane may use
`COMBINED_IMPLEMENT_VERIFY_COMMIT_PUSH_CLOSE` as a bounded execution closeout
shape.

The policy accelerates governance cadence for small, low-risk lanes. It does
not change runtime performance, authorization boundaries, or execution-gate
separation.

## Non-Goals

This policy does not:

- optimize app runtime, bundle size, response time, or console render latency
- relax Human approval requirements
- relax execution gate requirements
- turn `execution-prep-handoff.md` into authorization
- turn a final report into authorization
- authorize mixed governance/runtime expansion without a separate gate
- add executor behavior, schema validation, or CLI behavior

## Core Policy

The intended rule is:

- fewer gates, not looser gates
- governance cadence may be accelerated
- runtime performance is not affected
- combined closeout remains bounded by explicit scope and explicit verification

`COMBINED_IMPLEMENT_VERIFY_COMMIT_PUSH_CLOSE` is an allowed closeout shape only
for a lane that is already safe to execute inside a narrow, predeclared
boundary.

Fast Lane is a selector-level operational label for eligible low-risk combined
slices. It is not a new execution mode, not a new CLI, and not a new artifact.
When eligible, it maps to `COMBINED_IMPLEMENT_VERIFY_COMMIT_PUSH_CLOSE`.
Fast Lane is not a synonym for `FAST_IMPLEMENT_VERIFY_COMMIT_PUSH_CLOSE`.

## Standard Phase Sequence

The standard bounded batch sequence is:

1. `precheck`
2. `implement`
3. `verify`
4. `browser smoke`, if applicable
5. `scope check`
6. `stage`
7. `commit`
8. `push`
9. `close`

The sequence may stop early when a stop condition is triggered. Early stop does
not count as close success.

## Non-Removable Hard Gates

Every combined batch must preserve these hard gates:

1. `live repo truth precheck`
2. `pre-staging worktree scope check`
3. `post-staging cached scope check`

Those gates are mandatory even when the lane is docs-only, small scope, or
otherwise low risk.

## Promotion Rule

A combined gate may be used only when all of the following are explicit:

- scope is small
- risk is low
- allowed files are exact
- forbidden files are exact
- stop conditions are explicit
- verification commands are explicit
- dirty baseline is known and accepted

If any of those items is unclear, the lane must be split or blocked rather than
promoted into a combined closeout.

For Fast Lane usage, `limited` means small enough for a single bounded combined
closeout review, and the allowed files must be explicitly enumerated before
implementation.

## Split-Gate Triggers

The lane must be split into separate gates, or returned for a Human decision,
when any of the following applies:

- cross-module work
- runtime contract expansion
- package or dependency changes
- schema or payload contract changes
- unclear dirty baseline
- new files not pre-authorized
- security-sensitive surface
- unclear verification
- any need for a Human decision before closeout

These triggers keep combined batching narrow. They do not imply that the work
is unsafe in general; they only mean it is not safe for one bounded batch.

## Stop Conditions

Every combined batch must define explicit stop conditions before implementation.

Minimum stop-condition categories should include:

- live repo truth mismatch before edits
- dirty tracked files outside the approved baseline
- changed files outside exact allowed files
- staged files outside exact allowed files
- new file creation outside the approved list
- required verification failure
- wording or behavior drift that changes authorization meaning
- any newly discovered need to touch forbidden paths

When a stop condition is triggered, the lane must halt at the last completed
phase and report the halt explicitly.

## Result Vocabulary

Combined batch reporting should distinguish at least:

- `BLOCKED`
- `FAILED`
- `IMPLEMENTED_NOT_COMMITTED`
- `COMMITTED_NOT_PUSHED`
- `PUSHED_REMOTE_ALIGNED`

The report should make clear whether the lane halted before stage, before
commit, before push, or after push and remote alignment.

## Final Report Expectations

Combined batch final reports should record enough evidence to show that the
lane stayed inside the approved boundary.

Minimum combined-batch evidence should include:

- `batch_mode`
- `batch_completed_without_stop_condition`
- `halt_phase`
- `last_completed_phase`
- `repo_truth_precheck_result`
- `scope_check_before_stage_result`
- `scope_check_after_stage_result`
- `verification_result`
- `commit_result`
- `push_result`
- `remote_alignment_result`

When declared by a lane, final reports may also include
`Token / Efficiency Evidence` as bounded closeout evidence. This evidence may
record actual Codex token usage, estimated Codex-only baseline tokens, elapsed
time, rework counts, and confidence markers. These metrics remain evidence
only and must not be treated as execution authorization, pricing truth,
billing truth, or proof of actual Codex-only usage.

The final report remains evidence only. It must not be described as execution
authorization, Human approval, or a replacement for the execution gate.

## Authorization Boundary

Combined batching does not change the existing authority model:

- Human approval remains the execution authority source
- `execution-gate-decision.json` remains separate authorization evidence
- `execution-prep-handoff.md` remains non-authorizing
- the final report remains evidence only

Combined closeout compresses governance cadence. It does not bypass approval,
execution-gate separation, or governed scope control.
