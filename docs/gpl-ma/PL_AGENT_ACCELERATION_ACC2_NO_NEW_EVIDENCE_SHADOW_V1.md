# ACC-2 No New Evidence Shadow V1

Scope: the existing Acceleration Goal, optional observation only. ACC-0/ACC-1 acceptance and VCLT semantics remain unchanged. This phase does not implement enforcement, a new authority, persistence, transport, runtime, schema, dependency change, or Custody repair.

## Information gain

`InformationGainObservationV1` binds one observed execution attempt to exact Goal, repository, run, authority revision, lane, explicitly mapped strategy, and turn. The coordinator records a single monotonically increasing sequence for starts and completions plus timestamps. A later attempt must start after the previous same-strategy attempt completed before a consecutive streak is possible; concurrent executions cannot become repetitions through wall-clock rounding.

The fixed keys are `NEW_EVIDENCE`, `NEW_STATE`, `NEW_CLAIM`, `NEW_ARTIFACT`, `NEW_FAILURE_CLASS`, and `NEW_DEPENDENCY`. Each supplies `true`, `false`, or `NOT_PROVEN`, source references, and an observation timestamp. Explicit true/false requires nonempty bounded provenance; unknown may have no known source. Observations must cover the completed attempt and cannot claim a future observation beyond the readback finish. An exact sourced true proves some information gain. Only all six explicit sourced false values prove `NONE`. Missing, malformed, stale, uncorrelated, replayed, or unknown observations cannot prove `NONE`. Lane PASS/FAIL/reason is not an information-gain source. The parser detaches own data properties once and rejects accessors, then validates and derives only from the immutable copy. The reducer requires a complete start/end event sequence and unique lane/turn identities; an omitted attempt or a replay under fresh ordinals cannot form a streak. Source-reference shape and timestamp checks do not independently prove the referenced product authority; that producer remains an explicit upstream dependency.

## Coordinator composition

`ContinuationCoordinatorInput.accelerationNoNewEvidenceV1` accepts `DISABLED` or `SHADOW`, an explicit lane-to-strategy map, and a readonly `readProgressObservation(attempt)` callback. The managed continuation owner may inject the same optional seam through `semanticProgressProvider`. This does not wire or claim a product information-gain producer, or add the missing V2 runtime composition.

The coordinator records at most 1,024 immutable completed attempt contexts while running the unchanged Normal schedule. Optional configuration and providers are read only after **all** Normal scheduler evaluations and checkpoint writes finish. Provider reads run in parallel under one 250 ms batch timeout. Invalid configuration, incomplete strategy mapping, provider error, timeout, or capacity overflow produces no control. Valid observations are detached and frozen before returning; late resolutions cannot update a returned evaluation. Synchronous provider code must remain bounded/nonblocking because JavaScript cannot preempt it.

Two consecutive nonoverlapping `NONE` attempts of the same strategy produce `WOULD_BLOCK_STRATEGY` for that strategy only. A gain, unknown observation or rejected identity breaks its streak. These are historical observations, not a READY filter or authorization. Every other READY strategy and Normal Goal continuation still executes. History exists only in the returned sidecar for one Normal run; no history, strategy mapping, provider or evidence enters a continuation checkpoint or resumes implicitly from it. `ENFORCE` and `ACTIVE` are unsupported even when injected as malformed runtime input.

## Product source boundaries

The upstream discovery lanes remain blocked by concrete missing authoritative sources:

- Goal DAG: the existing compiler needs an authenticated, version-bound contract payload and digest, coverage/claim bindings, per-obligation applicability, repairability, typed boundary and authority constraints. Current Cloud readbacks and the V2 owner channel do not provide this coherent snapshot. Generic claim coverage cannot supply the missing applicability or authority.
- Evidence applicability: the existing work-status channel returns `NOT_PROVEN` because its evaluator receives empty evidence dependency metadata. `EngineeringClaimEvidence` is a typed contract without a production writer/readback and does not provide the complete current dependency tuple. Generic EvidenceItem JSON or Verification booleans cannot be promoted to applicability.

Reenter these lanes when a source-owned authenticated producer supplies the exact version/binding/context with revision and digest provenance. Until then ACC-1 product comparison remains `NOT_COMPARABLE` and ACC-2 product information gain remains `NOT_PROVEN`.

## Acceptance ceiling

Targeted contract, continuation and managed-composition tests can prove `ACC2_SOURCE_SEAM = PASS_LOCAL` and `ACC2_SHADOW = PASS_LOCAL_WITH_FIXTURES`. They cannot prove a live product semantic-progress feed, real acceleration or enforcement. `ACC2_ENFORCEMENT = DISABLED`; `FAST_PATH_ACTIVE = NO`.
