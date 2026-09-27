# PlanLoop Semantic Runtime Convergence V1

This document records the additive V1 convergence slice for
`PLANLOOP_SEMANTIC_RUNTIME_CONVERGENCE_V1`. It is an implementation contract
and readback guide, not a second execution runtime.

## Semantic boundaries

- The canonical Goal lifecycle remains exactly `ACTIVE`, `CLOSED_PASS`,
  `CLOSED_PASS_WITH_DECLARED_LIMITS`, `CLOSED_NOT_ACHIEVED`, and `CANCELLED`.
- Runtime operability is a projection (`RUNNABLE`, `AUTO_WAIT`,
  `HUMAN_REQUIRED`, `TERMINAL`) and is never written as a new Goal lifecycle
  state. Provider `BLOCKED` remains a provider/runtime fact. It must first be
  classified from bounded reason/evidence (for example `CI_PENDING`,
  `OAUTH_CONSENT_REQUIRED`, `EXTERNAL_OWNER_REQUIRED`, or
  `TERMINATED_NO_SUCCESSOR`) before the resolver can project `AUTO_WAIT`,
  `HUMAN_REQUIRED`, or `TERMINAL`; an unclassified block is epistemic
  uncertainty and therefore enters `AUTO_WAIT / DISCOVERY_REQUIRED` until a
  safe classification or authoritative fact is available.
- V1 `acceptanceCriteria` parsing is exact and unchanged. V2 is selected only
  by an explicit `contractSchemaVersion: 2` dispatch and uses
  `acceptanceClaims` plus `proofObligations`.
- A V2 claim contains proposition, scope, explicit requiredness, criticality,
  and applicability. Requiredness is the closure necessity dimension;
  criticality is importance and is never silently substituted for requiredness.
  A
  proof obligation contains acceptable evidence classes, freshness,
  independence, and completeness requirements. Verifier identity, version,
  and command strategy are evidence metadata, not claim semantics.
- Durable claim/evidence/verification facts use the epistemic states
  `UNVERIFIED`, `SUPPORTED`, and `CONTRADICTED`. Historical V1 `BLOCKED` is
  preserved in `sourceV1State` and classified as
  `HISTORICAL_BLOCKED_NOT_MAPPED`; it is not silently treated as proof.
- Verification results intentionally use a normalized truth state plus a
  classification reason. `INSUFFICIENT_EVIDENCE`, `STALE_EVIDENCE`, and
  `SCOPE_MISMATCH` are reasons attached to `UNVERIFIED` (or a rejected
  verification), not additional truth states. This is the approved semantic
  refinement of the earlier frozen wording and is compatibility-preserving at
  the V1 boundary.

## Existing seams used

The slice extends the existing GoalVersion binding, lifecycle, AuditEvent,
admission, Git custody, and Prisma persistence seams. It does not introduce a
second event database or a fourth execution subsystem. Claim-graph closure is
computed from durable facts and updates the existing Goal status only after a
successful proof evaluation. PM acceptance remains a historical acceptance
source; it is not required for every graph-based closure.

Execution admission still requires capability, authority, policy, fresh
reality, preconditions, writer custody, and resource permission. Unknown
authority is denied. An unknown execution outcome is classified first: a safe
authoritative readback projects to `AUTO_WAIT / REOBSERVE_REQUIRED`; an
irreversible or duplicate-risk effect without safe reconciliation projects to
`HUMAN_REQUIRED / IRREVERSIBLE_AMBIGUITY`; an unclassified outcome is denied.
The five human-gate reasons are the only reasons that project to
`HUMAN_REQUIRED`.

The Cloud closure service resolves action-specific authority inside the same
Goal closure transaction. It never trusts a route-level
`closureAuthorityValid` boolean: organization, workspace, membership role, and
an optional ControlSession authority revision are locked and re-read before
the Goal row is evaluated. Closure authority is not coupled to repository-writer
custody or mutation capability; the evaluated graph and the semantic revision
CAS are the closure facts. A separate canonical mutation admission consumes
the fresh Goal status and denies every `CLOSED_*`/`CANCELLED` status before
mutation authority is used.

The authoritative GoalRepoBinding readback keeps its exact V1 shape frozen and
adds lifecycle status only in explicitly negotiated V2 responses. The HTTP
route defaults to V1 for old consumers, while the MCP consumer requests V2.
The V1 and V2 parsers are deliberately separate, so a V2 response is rejected
by the V1 exact parser rather than being silently accepted by a mixed-version
consumer. The existing engineering-work-status projection remains compatible
with its `goal.terminal` field; Companion requires an explicit ACTIVE/non-terminal
lifecycle observation (missing state is `NOT_PROVEN`) and fences the same four
terminal states before workspace or transport admission. The V2 service test
therefore exercises one admission-gated chain:

`GoalVersion (V2) → strict parser → Cloud persistence → closure authority →
Claim → Evidence → Verification → resource finalization → semanticRevision CAS`.

## Durable schema and ledger

Migration `0027_semantic_claim_evidence_resource_core` adds the monotonic
`Goal.semanticRevision` closure head and the append-only
`Claim`, `EvidenceItem`, `Verification`, `ClaimEvidenceEdge`, and
`ResourceLedgerEntry` models. Organization, workspace, and Goal composite
scope is enforced by foreign keys and indexes. Verification, edge, and
resource rows have immutable database triggers.

The semantic head is one closure-truth revision domain, not only a claim-graph
counter. GoalVersion creation and transition, GoalRepoBinding mutation, claim,
evidence, verification, edge, and resource mutations all bump it in their
transaction. Closure reads revision `N`, evaluates the GoalVersion, binding,
authority, graph, and ledger facts, then updates the ACTIVE Goal only when the
same revision is still `N`, committing the terminal status with `N + 1`.

The resource ledger supports `RESERVE`, `CONSUME`, `RELEASE`, and signed,
non-zero `ADJUST` operations for `COMPUTE`, `TOKEN`, `COST_ATTRIBUTION`, `TOOL_CALL`,
`HUMAN_ATTENTION`, and `VERIFICATION`. Balances are keyed by Goal and resource
type, so one Goal cannot consume another Goal's budget. Idempotency is scoped
to the Goal. `COST_ATTRIBUTION` is explicitly non-settlement observability;
legacy `MONEY` input is normalized to that name and is never financial truth.
Reserve and negative-adjust candidates are rejected when they would make the
available envelope invalid. Closure rejects any durable open reservation; a
reservation must be consumed or released before a Goal can close.

## Migration/readback order

The implemented order is:

1. **M0** — record fresh local/remote Git identity and preserve inherited dirty
   bytes.
2. **M1** — retain the frozen V1 semantic baseline and exact parser.
3. **M2** — add the four-state Goal operability projection without changing
   lifecycle state.
4. **M3** — converge admission over the existing capability, authority,
   policy, reality, custody, and resource seams.
5. **M4** — add durable Claim/Evidence/Verification/Edge storage, the typed
   AuditEvent semantic projection, and historical criterion mapping without
   rewriting source state.
6. **M5** — evaluate generic claim-graph closure and preserve legacy provider
   closeout behavior.
7. **M6** — add the append-only resource ledger and Goal-scoped balances.
8. **M7** — stop introducing new universal `BLOCKED_MATERIAL`/PM-closeout
   semantics while keeping the historical readback path intact.
9. **M8** — publish this compatibility, evidence, limitation, and explicit
   supersession record.

No commit, push, merge, deploy, or production migration was performed as part
of this working-tree implementation. Desktop's existing Genesis carrier
continues to emit the V1 shape; V2 persistence/closure is exposed through the
Cloud GoalVersion path and remains explicitly versioned rather than silently
changing the Desktop V1 carrier.

## Declared limits

- `0027_semantic_claim_evidence_resource_core` has passed schema validation,
  client generation, migration-lineage tests, and fake service-boundary tests,
  but no live PostgreSQL migration or Claim/Evidence closure run was executed;
  database runtime remains `NOT_PROVEN`.
- The full closure-truth CAS and transaction-local authority boundary are
  source-level proven with targeted version/binding race, authority-revocation,
  and writer-lease-independence regressions. A live concurrent PostgreSQL
  transaction race has not been exercised, so durable database concurrency
  remains `NOT_PROVEN`.
- `COST_ATTRIBUTION` remains a finite numeric, non-settlement observation; exact
  Decimal monetary semantics remain outside this slice.

## Supersession and historical compatibility

This document is the current semantic runtime baseline for the bounded V2
slice. The older artifacts remain immutable historical/provenance inputs, but
they are not a second current authority:

| Historical artifact | Current interpretation |
| --- | --- |
| `docs/PL_GOAL_DRIVEN_EXECUTION_G2_CONTRACT_V1.json` | Frozen G2 compatibility and historical Goal-specific policy; semantic runtime facts and closure use this V1 only when explicitly dispatched. |
| `docs/gpl-ma/PL_GPL_MA_FOUNDATION_CONTRACT_V1.json` and its companion goal/master-plan artifacts | Historical GPL-MA foundation governance record; it does not authorize or define the current Goal execution runtime. |
| `PLANLOOP_SEMANTIC_RUNTIME_CONVERGENCE_V1` | Current shared semantic baseline for V2 Goal claims, evidence, operability, admission, closure, and resource attribution. |

The machine-readable manifest
`docs/PLANLOOP_SEMANTIC_RUNTIME_SUPERSESSION_V1.json` carries the explicit
marker for each immutable historical path (`status:
HISTORICAL_COMPATIBILITY`, `supersededBy:
PLANLOOP_SEMANTIC_RUNTIME_CONVERGENCE_V1`) so a reader cannot mistake the
legacy `FROZEN` or foundation contract status for current runtime authority.
The shared precedence resolver consumes this manifest shape and ranks the
current convergence baseline above G2 and GPL-MA historical compatibility;
manifest parsing alone is not the authority decision.

## Verification commands

The final report should include the exact `HEAD`, fresh `origin/main` readback,
working-tree patch digest, changed paths, and the results of shared checks and
tests, Cloud Prisma validation/build/tests, and Companion build/tests. Any
runtime or integration surface not actually exercised must be reported as
`NOT_PROVEN` rather than inferred from a unit-test pass.
