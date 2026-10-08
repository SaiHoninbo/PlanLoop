# PlanLoop Agent Acceleration ACC-0 / ACC-1 Shadow V1

Status: source acceptance baseline and implementation contract. This document does not grant runtime authority or activate an accelerated execution path.

## Scope

ACC-0 provides deterministic, observation-only baseline traces. ACC-1 compiles a minimum sufficient execution capsule as an immutable projection and compares its six semantic outputs in `DISABLED` or `SHADOW` mode. The normal governed path remains the only product decision and execution path.

This phase does not add a database, migration, authority model, agent runtime, active fast path, model routing, critical-path scheduler, warm runtime, ACC-2 or later controls, or Custody changes. It does not change the semantics or boundary of `verifiedCapabilityLeadTime.ts`.

## ACC-0: `ACCELERATION_TRACE_V1`

`AccelerationTraceEventV1` contains:

- `goalId`, `executionRunId`, `laneId`, `strategyId`
- `eventClass`
- `startedAt`, `completedAt`, `durationMs`
- bounded `classificationReason`
- `provenance`, `sourceRefs`
- explicit `latencyDisposition` (`AVOIDABLE`, `NOT_AVOIDABLE`, or `UNKNOWN`)

The V1 event classes are fixed in `packages/shared-contracts/src/agentAccelerationAcc0Acc1ShadowV1.ts` and match this contract:

`USEFUL_EXECUTION`, `TOOL_WAIT`, `DUPLICATE_CONTEXT`, `DUPLICATE_SEARCH`, `DUPLICATE_REASONING`, `DUPLICATE_GOVERNANCE`, `EVIDENCE_REUSED`, `EVIDENCE_INVALIDATED`, `NO_NEW_EVIDENCE`, `VERIFICATION_EXECUTION`, `VERIFICATION_SKIPPED_REUSABLE`, `ENVIRONMENT_BOOTSTRAP`, `RUNTIME_REUSED`, `REPAIR_EXECUTION`.

`avoidableLatencyMs` is null until a qualifying observation exists. Otherwise it is the sum of durations whose disposition is explicitly `AVOIDABLE`, whose bounded reason is present, and whose provenance is `OBSERVED`. Unknown and invalid observations remain unknown or excluded; there is no `totalLatency - modelLatency` estimate and no model-authored avoidability inference. The breakdown reports summed event durations and does not claim summed parallel lane time is wall-clock time.

The Companion continuation coordinator derives the trace run identity only from a validated execution-resilience record bound to the current Goal, repository, and authority revision. It emits measured normal governed lane events from the existing runner, keeps `latencyDisposition` unknown unless a separate observation explicitly proves otherwise, and returns a deterministic per-event-class baseline. The current producer observes useful lane execution, verifier execution, and repair execution; other classes remain absent/unknown until an existing source can observe them. Parallel lane duration sums are not presented as wall-clock Goal latency. A sink is optional and scheduled best-effort after the normal turn/checkpoint; sink errors are swallowed, trace is not written to the continuation checkpoint, and no trace result changes a Goal, authority, lane, or Writer outcome. Clock, malformed optional config, and trace derivation failures also fail open for the normal path.

## ACC-1: `MINIMUM_SUFFICIENT_EXECUTION_CAPSULE_V1`

The capsule is a deterministic projection of existing authoritative inputs. It is neither memory, a database, truth, nor authority. It contains:

- identity: Goal, GoalVersion, Repository, RepositoryBinding
- repository: branch, HEAD, worktree state
- authority: disposition/reason, authority revision, scope approval, WriterLease identity/epoch/fencing/status
- evidence applicability: reusable, stale, inapplicable, not-proven sets
- continuation: ready and blocked lane sets
- required verification obligations
- material-operation dispositions
- runtime knowledge status and exact runtime identity when ready
- revisions and digests for all ten authoritative input sources
- a deterministic capsule digest

The compiler sorts set-valued projections, rejects missing required inputs, represents evidence marked not-proven without making it eligible for Shadow comparison, deep-freezes the result, and hashes the complete projection. `minimumSufficientExecutionCapsuleV1MatchesCurrentInput` verifies both the saved capsule digest and a fresh compilation from the complete current input; changed projection data is rejected even if a caller leaves its source-version rows unchanged. Any changed GoalVersion, authority revision, repository binding, scope approval, WriterLease epoch/fencing, evidence applicability, continuation DAG, verification obligation, material-operation disposition, or runtime knowledge version invalidates an older capsule. No capsule is reused as authority.

## Fast execution eligibility and Shadow

The only modes are `DISABLED` and `SHADOW`. There is no `ACTIVE` mode in this phase. Complete known inputs may produce `SHADOW_ELIGIBLE`; the result explicitly carries `executionControl: NONE`. Missing or unproven inputs select `NORMAL_GOVERNED_PATH`.

The Companion coordinator accepts an optional `DISABLED`/`SHADOW` projection input after Normal Governed work and checkpointing. A single `advance` evaluates it only after that turn is complete. `runUntilStop` defers both Shadow evaluation and trace-sink dispatch until its Normal loop has ended, so optional observation work cannot consume authority lifetime between governed turns. It receives a previously compiled capsule and then calls `readCurrentProjection` to obtain one coherent, fresh authoritative input projection, the Normal Path source-version rows, and the six Normal semantic outputs. The evaluator verifies capsule integrity and recompiles against every field in the current input; it also requires Normal Path source-version rows to equal the current projection's source versions. The coordinator binds Goal/repository, authority revision, scope approval, and ready/blocked lanes to its live evaluation. A mismatch, missing source, non-executable normal turn, read error, timeout, or compiler error yields `NOT_COMPARABLE` and leaves the already-computed normal evaluation untouched. The asynchronous projection read is bounded to 250 ms; timeout is observation-only and cannot hold the scheduler indefinitely. JavaScript cannot preempt synchronous callback code, so a future provider must keep that read-only projection callback bounded and non-blocking as well. The Normal semantic outputs must be passed through from the existing Normal Governed projection; the capsule is not used to reconstruct or replace them. The current coordinator does not manufacture the absent evidence, WriterLease, or verification source projections, so no live Shadow comparison is claimed unless its caller supplies the complete current projection and Normal outputs from those sources.

Shadow compares only these outputs:

1. `AUTHORITY_DISPOSITION`
2. `EVIDENCE_APPLICABILITY`
3. `READY_LANE_SET`
4. `WRITER_ELIGIBILITY`
5. `REQUIRED_VERIFICATION_OBLIGATIONS`
6. `MATERIAL_OPERATION_DISPOSITION`

It normalizes and compares those typed fields only; it does not compare whole planner objects or raw JSON. Results are `EQUIVALENT`, `DIVERGED`, or `NOT_COMPARABLE`. Divergence, missing inputs, or a shadow exception are observation-only and continue the normal governed path. A material operation remains a material gate; Shadow cannot authorize it.

## Acceptance checks

- Trace derivation is deterministic; avoidable latency requires explicit disposition, reason, and observed provenance.
- Trace absence, malformed events, or sink failure cannot affect continuation decisions or checkpoint contents.
- VCLT and its existing boundary remain unchanged.
- Identical authoritative inputs compile the same immutable capsule and compare as `EQUIVALENT`.
- Changes to authority revision, WriterLease epoch/fencing, GoalVersion, RepositoryBinding, evidence applicability, or continuation DAG invalidate or diverge from the old projection.
- Material operations stay gated; unknown required inputs yield `NOT_COMPARABLE` and the normal path.
- Shadow exceptions and semantic divergence never alter the normal result.
- No database, migration, dependency/lockfile change, new authority, new agent runtime, Custody repair, or active fast path is introduced.

ACC-0 and ACC-1 completion may be reported as source wired plus targeted verification passed. It does not prove real acceleration or authorize an active fast path.
