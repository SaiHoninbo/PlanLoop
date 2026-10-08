# ACC-3 Impact-scoped Delta Verification Shadow V1

Continuation of the existing Acceleration Goal under GPL_MA_ACCELERATED_DAG_V1.
This phase observes a proposed verifier plan. It does not reduce Normal verification.

## Inputs and existing semantics

The optional read-only provider supplies one bounded projection of:

- the exact Goal, repository, execution run, authority revision and post-Normal observation time;
- the existing Normal verifier lane identities;
- the current changed-path inventory and repository/dependency context;
- existing Goal proof-obligation and persisted claim bindings;
- explicit existing obligation-to-verifier mappings with source references, revisions and digests;
- evidence dependencies, sourcePaths, freshness, exact latest verification links and verification quality;
- current Goal coverage of unresolved/conflicted claims and obligations;
- an explicit boundary assessment of that same changed-path inventory.

`evaluateEngineeringEvidenceApplicability` keeps its existing semantics. ACC-3 reuses it
to calculate exact-path applicability and freshness with the captured post-Normal time.
It does not change VCLT, compile an impact graph, discover test filenames, or manufacture
evidence dependency metadata from a digest or aggregate test count.

The V1 omission mapping supports the existing GoalContinuationDagCompiler identity
`verifier:<obligationId>` only. A mapping must be explicit, sourced, exact and complete
over the Normal verifier set. Another obligation's reusable proof cannot attest that lane.

## Plan and conservative fallbacks

Each projected obligation is REQUIRED, REUSABLE or NOT_PROVEN. The overall Shadow plan
is PROPOSED_MINIMUM_VERIFIER_SET or EXPAND_SCOPE. DISABLED creates no proposal.

Every proposed omission retains the exact evidence/verification IDs and digests,
applicability digest, declared source paths and evidence/mapping source references.
It requires exact latest claim/obligation/evidence links, an acceptable evidence class,
SUPPORTED verification with fresh/independent/complete predicates, no unresolved or
conflicted current coverage, complete source dependencies, and REUSABLE applicability.
These are conservative reuse preconditions; source digests are references to upstream
records, not a substitute for authenticated producers of those records.

All of the following force EXPAND_SCOPE / NORMAL_VERIFICATION:

- UNKNOWN_DEPENDENCY
- DYNAMIC_LOADING
- REFLECTION
- GENERATED_CODE
- SCHEMA_BOUNDARY_CHANGE
- MISSING_TEST_MAPPING
- MISSING_SOURCE_DEPENDENCY
- NOT_PROVEN_APPLICABILITY

Missing or malformed projections, context mismatch, provider errors and timeout also
keep the entire Normal verifier set. Missing freshness, an unknown inventory or an
assessment of a different inventory cannot produce an omission. Provider timestamps
cannot rewind applicability evaluation. Unsupported glob, directory-prefix or detected
case-fold ambiguity is conservative uncertainty, not an inferred dependency edge.

The evaluator only knows the supplied explicit boundary assessment. It does not claim
to detect dynamic loading, reflection, generated code or schema effects from source
analysis. Missing assessment coverage remains UNKNOWN_DEPENDENCY.

## Runtime isolation

`ContinuationCoordinator` reads the optional ACC-3 configuration/provider only after
all Normal turns, runner calls and checkpoint writes finish. It derives the exact run
from existing validated execution-resilience/authority correlation. A missing run is
not manufactured from a lane or provider payload.

The optional managed continuation composition exposes the same deferred provider seam.
It is not a new V2 product impact producer. Provider readback has a 250 ms observation
timeout; returned data is bounded, detached and immutable. Error, malformed accessor,
timeout or late resolution cannot modify Normal results or the returned Shadow plan.

Normal lanes are never filtered by the proposal. A verifier proposed as reusable still
runs under Normal scheduling. The plan has `verificationReductionActive = false` and
`executionControl = NONE`. ACTIVE and ENFORCE are rejected as disabled observation modes.
No `VERIFICATION_SKIPPED_REUSABLE` event claims an actual skipped test or saved latency.

ACC-3 providers/plans do not enter governance input or checkpoint serialization.
Checkpoint resume restores only Normal state and cannot revive an old Shadow plan.
The absence of a newly supplied provider leaves Normal continuation unchanged.

## Verification and claim ceiling

Targeted shared fixtures cover stale/reusable dependencies, deterministic ordering,
exact verification/coverage links, freshness rollback, all eight fallbacks, missing
mappings, deletion/rename inventory, path ambiguities, malformed/accessor inputs and
immutable observations. Companion fixtures compare Normal execution/checkpoints with
and without Shadow, prove every Normal verifier runs, cover multi-turn and turn-limit
timing, provider failure/timeout/late completion, managed composition and resume isolation.

When these affected verifiers pass, the maximum claim is:

```text
ACC3_SOURCE_SEAM = PASS_LOCAL
ACC3_SHADOW = PASS_LOCAL_WITH_FIXTURES
ACC3_PRODUCT_IMPACT_MAPPING = NOT_PROVEN
ACC3_VERIFICATION_REDUCTION_ACTIVE = NO
REAL_ACCELERATION_PROVEN = NO
```

The Repo currently lacks a product source-to-test mapping and a live Goal-bound
evidence dependency/applicability feed. Actual managed workspace changed paths exist,
but terminal transport does not supply that full inventory to this continuation seam.
These are upstream dependencies for product proof, not permission to synthesize mappings.

No semantic change-cone DB, affected-tests DB, new authority, schema, dependencies,
lockfile changes, ACC-4 scheduling, Fast Path activation or real test skipping is included.

## Local verification record — 2026-10-04

- Shared ACC-3: 60 tests passed; existing engineering applicability: 25 passed.
- Companion ACC-3 lifecycle: 16 tests passed, including actual Normal verifier execution.
- Affected continuation/managed-runtime/ACC-2 regression: 94 tests passed.
- Shared and Companion check/build passed; `git diff --check` passed.
- Independent read-only contract, runtime and verifier reviews completed. Findings were
  repaired through exact contract/fixture deltas and affected tests rerun.
- Total executed targeted tests: 195 passed, zero skipped. This is fixture/local proof;
  no product impact feed, active reduction or real acceleration is claimed.
