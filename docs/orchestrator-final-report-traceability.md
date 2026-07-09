# Orchestrator Final Report Traceability

## Purpose

This document defines how a future Codex final report should trace execution
evidence back to the governed PlanLoopMCP readiness chain.

It is downstream of:

- `docs/orchestrator-tool-assisted-plan-consensus-gate.md`
- `docs/planloop-product-boundary.md`
- `docs/orchestrator-execution-lane-contract.md`
- `docs/orchestrator-execution-gate.md`
- `docs/orchestrator-artifact-verification.md`

A final report is evidence. It is not authorization and it is not closeout
authority.

This document does not implement a final-report parser, schema validator, CLI,
runtime behavior, executor, or automation.

## Traceability Sources

A governed final report should trace to:

- tool-assisted consensus evidence
- `plan-consensus.json`, when present
- `execution-lane-contract.json`, when present
- Human approval evidence
- `execution-gate-decision.json`, when present
- `execution-prep-handoff.md`
- artifact verifier result or equivalent evidence
- observed execution evidence
- deferred decision debt, if any

The report should preserve enough references for GPT, a Human, Codex, New Pixiu,
or another downstream system to determine whether execution stayed inside the
approved boundary.

## Final Report Is Not Authorization

A final report must not be treated as:

- authorization to execute
- proof that execution was approved
- a replacement for Human approval
- a replacement for `execution-gate-decision.json`
- a replacement for artifact verification
- a replacement for live repository evidence
- lane closeout authority

The final report can state what happened. It cannot grant permission after the
fact.

## Final Report Is Not Closeout

Lane closure still requires:

- Codex final report evidence
- GPT post-execution review
- resolution of blocking deviations
- Human closeout or an explicit closeout policy

If the final report includes unresolved deviations, failed checks,
unapproved scope changes, dirty baseline mismatch, forbidden files, or missing
evidence, the lane is not closed.

## Required Traceability Fields

This field set is documentation only. It is not a runtime schema validator.

```yaml
final_report_required_fields:
  - result
  - source_execution_gate
  - branch
  - base_head
  - head_after_execution
  - files_changed
  - forbidden_diff_result
  - checks_run
  - test_result
  - verification_command_results
  - dirty_baseline_handling
  - stop_conditions_triggered
  - deviations_from_contract
  - unapproved_scope_changes
  - commit_hash
  - committed
  - push_performed
  - remote_aligned
  - pr_created
  - unresolved_risks
  - manual_qa_gaps
  - working_tree_clean_after
  - plan_consensus_reference
  - execution_lane_contract_reference
  - human_approval_reference
  - execution_gate_decision_reference
```

Missing traceability fields should be treated as review risk. A downstream
validator may later enforce this shape, but this document only defines the
contract.

## Formal State Vocabulary

Final reports should use a stable formal state vocabulary so implementation
result is not confused with publication result.

Recommended values:

- `IMPLEMENTED_NOT_COMMITTED`
- `COMMITTED_NOT_PUSHED`
- `PUSHED_REMOTE_ALIGNED`
- `BLOCKED`
- `FAILED`

The report should make clear whether the lane stopped before commit, stopped
before push, or completed push and remote alignment.

## Evidence Boundary

A final report may include observed evidence such as:

- commands run
- check results
- test results
- changed files
- commit hash
- push status
- PR status
- final working tree status
- stop conditions triggered
- forbidden-path check result
- dirty baseline handling result
- remote alignment result

Those evidence fields are not equivalent to live enforcement. If live
repository verification is required, Codex, New Pixiu, or another downstream
governance system must produce that evidence explicitly.

## Deviations From Contract

The final report must explicitly report:

- deviations from the execution lane contract
- unapproved scope changes
- files changed outside allowed files
- package manifest or lockfile drift
- missing required checks
- skipped checks and reasons
- dirty baseline mismatch
- runtime artifacts tracked unexpectedly
- stop conditions triggered

Deviations must not be silently accepted during closeout.

If an execution requires a material scope change, execution should stop and
return to consensus or Human decision rather than documenting the expansion only
after the fact.

## Commit, Push, And Remote Alignment

The final report must distinguish:

- implemented but not committed
- committed but not pushed
- pushed and remote aligned

It should record:

- base commit
- final commit, when committed
- whether push was attempted
- whether push succeeded
- whether `HEAD` equals upstream after push

Passing tests do not erase unresolved risks, missing manual QA, or forbidden
path drift. Those items must remain visible even when automated verification
passes.

## Bounded Batch Closeout

A final report may represent the closeout of a bounded batch execution lane
when the governing contract explicitly allowed batching.

In that case, the report should still distinguish:

- whether the batch completed without a stop condition
- whether the batch halted because a stop condition was triggered
- the last completed phase inside the batch, such as preflight, edit, verify,
  stage, commit, push, or post-push verification

For `COMBINED_IMPLEMENT_VERIFY_COMMIT_PUSH_CLOSE`, the final report should also
include:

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

If a stop condition occurs, the report must stop at the last completed phase
and must not claim lane close success.

Bounded batch closeout does not turn the final report into execution
authorization or lane closeout authority. It remains evidence about what
happened inside the approved boundary.

## Product Boundary

PlanLoopMCP may record and validate declared final-report traceability. It must
not become the live repository enforcement layer.

The final report should support downstream review, but it must not imply that
PlanLoopMCP can:

- repair live Git state
- enforce a live diff
- stage files
- commit
- push
- create a PR
- run CI governance
- manage MCP permissions
- act as executor

## Consensus And Execution Gate Boundary

Consensus means safe to request Human approval. It does not authorize
execution.

`execution-prep-handoff.md` is not authorization.

`execution-gate-decision.json` is separate authorization evidence.

The existing execution gate records `no_execution_performed: true`; this
remains meaningful. A future final report must not blur execution gate evidence
with actual execution behavior.

## Artifact Verification Boundary

Artifact verification checks artifact contracts and produces evidence. It does
not:

- authorize execution
- repair artifacts
- replace Human approval
- replace the execution gate
- enforce live repository state

A final report may reference an artifact verifier result, but it must not treat
the verifier as execution authority.

## Deferred Decision Debt

Deferred decision debt may be referenced when execution intentionally leaves
follow-up work outside the active lane.

Decision debt is not authorization, not backlog execution permission, and not a
reason to expand the current lane. It is traceability for later planning.

## Non-Goals

This document does not implement:

- final-report schema validation
- final-report parsing
- closeout automation
- executor behavior
- Codex invocation
- live Git inspection
- live allowed-files enforcement
- CI governance
- MCP/server/API/status/health/executor surfaces
- package changes
- tests
