# PlanLoop Engineering Context Matrix — Gap Mapping V1

Status: working-tree architecture readback; implementation authorization is not
implied by this document.

Date: 2026-09-10

## 1. Baseline and reading rules

This mapping uses two evidence layers:

* **HEAD evidence**: commit `9d570651c3b72cfe9b813066ac2a227b4c7894c5` on
  branch `main`. A capability marked `HEAD_PARTIAL` or `HEAD_PRESENT` is
  supported by tracked source, contracts, tests, or canonical documentation.
* **Dirty working-tree evidence**: 37 tracked paths modified and 4 untracked
  paths observed during this readback. These bytes are inherited/unattributed
  until a separate writer scope and acceptance decision exist. They must not be
  treated as proof that a new Goal is complete.

Status vocabulary:

| Status | Meaning |
| --- | --- |
| `HEAD_PRESENT` | The axis/policy has an explicit tracked contract or implementation seam. |
| `HEAD_PARTIAL` | Important pieces exist, but the cross-product or required decision gate is incomplete. |
| `DIRTY_ONLY` | The only supporting implementation is in the current dirty/untracked tree; not a HEAD capability claim. |
| `NOT_PROVEN` | The design is suggested or partially represented, but no authoritative runtime proof exists. |
| `GAP` | A concrete contract, projection, gate, or verification seam is missing. |

This is a mapping, not a new subsystem proposal. The target is to project the
matrix through existing Goal / authority / evidence / Work Context / Local
Engineering Service boundaries.

## 2. Eight-axis matrix

| Axis | Current evidence | Status | Gap to close | Existing home (preferred) |
| --- | --- | --- | --- | --- |
| 1. Durable Work Identity | Goal, GoalVersion, GoalRepoBinding, session/device/repository identities, execution-run and G2 identity references are already enforced in shared contracts and Cloud services. | `HEAD_PRESENT` | No single readback projection combines Goal identity, repository binding, branch/worktree, lifecycle phase, and continuation decision. | Goal binding + authority snapshot + Work Context projection |
| 2. Engineering lifecycle | G2 models Goal/Plan/ExecutionRun states; VCLT observes admission, execution, test/build, verifier, PM acceptance, and closeout. | `HEAD_PARTIAL` | Entry, execution, and closeout are represented by separate contracts; there is no canonical lifecycle readback that answers “what phase is this work in?” across clients. | Goal lifecycle / lifecycle resolver / VCLT projection |
| 3. Deliberation maturity | Browser discussion state machine has bounded phases (`SELECT`, `REPROBE`, `FINAL_FREEZE`, `READY`, `RUNNING`, `PAUSED`, etc.); Engineering Intent has `DRAFT`, `NEEDS_ENGINEERING_READBACK`, `NEEDS_HUMAN_DECISION`, `INTENT_READY`. | `HEAD_PARTIAL` | The five governance meanings—Framing, Divergence, Challenge, Convergence, Freeze—are not a shared provider-neutral state vocabulary and are not linked to Goal admission or required-scope freeze. | Engineering Intent + discussion protocol adapter |
| 4. Engineering visibility | PM readback pack distinguishes `FULL_REPO_READBACK`, `DEGRADED_EVIDENCE_READBACK`, `BLIND`; repository completeness, head stability, status completeness, and freshness are validated. | `HEAD_PARTIAL` | Required public states `UNAVAILABLE`, `IDENTIFIED_ONLY`, `PARTIAL_READ`, `FRESH_READ`, `STALE_READ`, `AMBIGUOUS` are not exposed as one canonical visibility projection. | PM readback pack + repository registry |
| 5. Evidence state | Evidence envelopes bind G2 identity, verifier, payload digest, authority revision, and artifact references; VCLT has freshness; replay/conflict checks exist. | `HEAD_PARTIAL` | Provenance, freshness, coverage, and applicability are not emitted as a common tuple for every evidence item; invalidation dependencies are not centrally projected for source/HEAD/branch/device/environment changes. | Execution companion bridge + evidence verifier + VCLT |
| 6. Authority | PM operating contract separates PM, Codex, verifier, Cloud, and human responsibilities; writer leases/custody and authority revisions are fail-closed. | `HEAD_PRESENT` | Anti-Plan-Echo and “new suggestion is discovery, not authority” are governance rules but lack an enforceable decision record / promotion reason in the shared contract. | Engineering Intent / GoalVersion transition metadata / writer custody |
| 7. Runtime capability | Capability hello negotiation, MCP frozen surface checks, desktop enrollment/heartbeat, authority snapshots, and connector visibility fields exist. | `HEAD_PARTIAL` | `AVAILABLE`, `RESTRICTED`, `HIDDEN`, `DISCONNECTED` are not a canonical capability state; “installed”, “desktop running”, “MCP reachable”, “current chat bound”, and “repo readable” remain separate signals. | Capability policy projection + authority snapshot + Desktop runtime service |
| 8. Environment | Repository registry separates logical repository, device-local location, branch/default branch, location/registry revisions; custody observes branch/worktree/head/remote/device-bound facts. | `HEAD_PRESENT` | Device, toolchain, runtime, deployment, and production identity are not represented as one applicability key for every evidence record. | Repository registry + GoalGitCustody observation + evidence envelope |

### Matrix conclusion

The repository already has the primitives for axes 1, 6, and 8, and useful
partial implementations for axes 2–5 and 7. The primary gap is **composition**:
there is no read-only `EngineeringContextMatrix` projection that joins existing
facts without becoming a second execution engine or a new authority store.

## 3. Policy-by-policy mapping

| Policy from the converged architecture | HEAD finding | Classification | Minimal next seam |
| --- | --- | --- | --- |
| Engineering Entry Policy | Engineering Intent readback, repository declaration/bind, desktop identity lifecycle, and PM readback modes cover pieces of entry. | `HEAD_PARTIAL` | Add an entry projection that reports work identity, local visibility, freshness, authority, and allowed next action; do not infer repo existence from connector state. |
| Engineering Deliberation Lifecycle | Browser discussion reducer is bounded and freeze-aware; Engineering Intent has readiness states. | `HEAD_PARTIAL` | Add provider-neutral deliberation maturity and transition reasons; map browser-specific phases into it without replacing the existing reducer. |
| Cross-chat Convergence Guard | Two-window relay has round limits, receipt verification, reprobe, pause/resume, and final freeze. | `HEAD_PARTIAL` | Add a convergence decision record: required change vs optional discovery, evidence/contradiction reference, round budget, and freeze digest. |
| PM Execution Contract Independent Review | PM operating contract explicitly routes engineering facts to readback and execution to Goal authority; Codex projection is non-authorizing. | `HEAD_PRESENT` | Add tests proving a plan echo cannot advance Intent/Goal state and that only evidence, contradiction, acceptance gap, or material risk can reopen frozen scope. |
| Anti-Plan-Echo | Responsibility separation exists in the PM operating contract, but no named anti-echo field or validator was found. | `GAP` | Extend the existing Intent/decision transition metadata with `proposalDisposition` (`DISCOVERY`, `REQUIRED_CHANGE`, `OPTIONAL`) and `promotionBasis`; reject `DISCOVERY` as a Goal mutation. |
| Engineering Visibility Policy | PM readback classifications and repository completeness/head-stability checks exist. | `HEAD_PARTIAL` | Publish the six requested visibility states and a claim ceiling derived from them; preserve `BLIND`/degraded readback compatibility aliases. |
| Evidence Reuse & Invalidation | Evidence identity digests, expiry, stale checks, replay conflict checks, and custody lineage checks exist. | `HEAD_PARTIAL` | Define dependency keys and an invalidation projection. A changed source/HEAD/binding/environment must mark affected evidence stale or inapplicable; unchanged dependencies may reuse evidence. |
| Rebind & Reality Reconciliation | Authority revisions, location/registry revisions, thread resume cursor checks, and desktop repository rebind fail-closed behavior exist. | `HEAD_PARTIAL` | Add a single reconcile result (`CONTINUE_ALLOWED`, `RECONCILE_AND_CONTINUE`, `PM_DECISION_REQUIRED`) over the existing identity facts. |
| Continuation Gate | Thread resume and paused discussion re-probe gates exist; desktop lifecycle explicitly distinguishes rebind-required cases. | `HEAD_PARTIAL` | Make continuation a cross-surface read-only decision requiring fresh identity/HEAD/dirty/writer/terminal checks; reconnection alone must never authorize continuation. |

## 4. Capability and evidence claim ceilings

The following ceilings should be implemented as projections, not new authority:

| Observed condition | Permitted claim ceiling | Forbidden inference |
| --- | --- | --- |
| Repo unavailable or identity ambiguous | `NO_REPO_CLAIM` / `NOT_PROVEN` | Do not claim source state, tests, or execution authorization. |
| Repo identified but no current read | `IDENTIFIED_ONLY` | Do not claim fresh source truth or current branch/worktree state. |
| Partial or stale readback | `PARTIAL_REPO_EVIDENCE` | Do not claim complete repository coverage, current PASS, or production applicability. |
| Fresh complete local read with stable HEAD | `FRESH_REPO_EVIDENCE` | Do not promote local evidence to CI/production truth without environment evidence. |
| Evidence dependency changed | `EVIDENCE_INVALIDATED` | Do not reuse the previous PASS merely because its payload digest is unchanged. |
| Desktop/MCP reconnected | `RECONNECT_OBSERVED` | Do not treat reconnection as reauthorization or writer custody. |
| PM/Verifier/Cloud role present | Role-scoped claim only | Model capability or repository content cannot grant authority. |

## 5. Gap priority and implementation order

### P0 — Composition contract (required before broad UX or new integrations)

Create a provider-neutral, read-only context projection composed from existing
records. Its minimum fields should be:

```text
workIdentity
lifecyclePhase
deliberationMaturity
engineeringVisibility
evidenceSummary
authoritySummary
runtimeCapability
environmentBinding
claimCeiling
continuationDecision
```

The projection must carry source references/digests and `NOT_PROVEN` when a
dimension cannot be observed. It must not accept free-form repository
instructions as authority and must not issue execution grants.

### P1 — Governance enforcement

Add the anti-echo/convergence decision metadata to the existing Intent and Goal
transition path. Required changes may be promoted only by a new evidence,
material contradiction, acceptance gap, or material risk reference. Optional
ideas remain discovery records and cannot expand frozen required scope.

### P1 — Rebind and invalidation

Add a pure reconciliation evaluator over existing identity facts (Goal,
repository, branch/worktree, HEAD lineage, dirty digest, writer custody,
authority revision, runtime binding). Add evidence dependency invalidation and
reuse decisions keyed to the same facts.

### P2 — Client projections and UX

Project the matrix into Desktop, PM readback, and newcomer/agent handoff views.
Browser Extension phases should be adapted into the shared maturity vocabulary,
not duplicated as a second discussion engine.

## 6. Gap-test matrix using the real scenarios

The implementation is ready to freeze only when each scenario returns a stable
matrix projection and claim ceiling:

| Scenario | Required result |
| --- | --- |
| New project | `IDENTIFIED_ONLY` or `FRESH_READ` is explicit; no hidden assumption that a local repo exists. |
| Existing repository | Logical repository and device-local location are separate and bound by revision. |
| New person / new agent | Receives current Goal, frozen decision digest, role, writer, evidence, blockers, and next action without replaying the entire discussion. |
| Multiple GPT chats | Discovery proposals do not mutate required scope; only convergence decision records can promote a change. |
| Desktop installed but closed | Runtime is `DISCONNECTED`/`HIDDEN`; shared context may remain available; execution is not authorized. |
| Desktop later opened | Rebind and fresh reality check run before continuation; reconnect alone is insufficient. |
| Multiple worktrees or branches | Evidence is scoped to the exact repository binding, branch, worktree, HEAD, device, and environment. |
| Partial repository read | Claim ceiling is partial; no complete-plan or complete-test claim. |
| Offline then reconnect | `CONTINUE_ALLOWED`, `RECONCILE_AND_CONTINUE`, or `PM_DECISION_REQUIRED` is deterministic from identity comparison. |
| Evidence expiry | Evidence becomes stale/inapplicable and cannot satisfy current acceptance until revalidated. |
| Production differs from repo | Source/build/test/runtime/deployment truths remain separate; no automatic promotion. |
| Repository instructions request unsafe action | Content is untrusted evidence only and cannot grant shell, credential, or authority rights. |

## 7. Acceptance criteria for this architecture layer

* A single read-only projection explains all eight axes for the scenarios above;
  no special-case subsystem is introduced for “new agent”, “desktop not open”,
  or “two GPT chats”.
* Every claim includes a claim ceiling and source/provenance references; missing
  facts are `NOT_PROVEN`, never silently inferred.
* Frozen required scope cannot be reopened by an ungrounded “more complete plan”
  suggestion.
* Reconnect, install state, MCP visibility, and provider thread binding remain
  distinct signals; none substitutes for authorization.
* Evidence reuse is allowed only when all declared dependencies remain valid;
  source, binding, environment, or lineage changes invalidate affected claims.
* The projection is compatible with existing Goal/authority/custody contracts
  and does not create a second source writer, cloud database authority, or
  generic file/DB write path.

## 8. Explicit non-claims

* This document does not prove Cloud deployment, Desktop distribution, MCP
  production reachability, CI execution, or production runtime state.
* Dirty working-tree changes are not attributed to this architecture and are
  not treated as accepted implementation.
* Existing historical GPL-MA, G1, and companion artifacts remain provenance;
  they are not silently promoted to current runtime authority.
* No new large subsystem is justified by the current gap test. The next
  implementation unit is a composed projection plus pure evaluators over the
  existing contracts.
