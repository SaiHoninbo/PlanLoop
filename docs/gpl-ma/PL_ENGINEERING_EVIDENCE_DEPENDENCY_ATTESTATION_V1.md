# Engineering Evidence Dependency Attestation V1

This is the first typed evidence producer in the existing Acceleration Goal.
It composes existing Cloud GoalVersion and GoalRepoBinding authority with the
Cloud-owned explicit contradiction-edge scanner. It introduces no authority,
schema, migration, execution control or additional ACC phase.

## Supported product path

An authenticated `POST /v1/goals/:goalId/contradiction-searches/scan` may select
an exact `sessionId` alongside `workspaceId`. The route supplies the authenticated
membership. In one Serializable transaction the producer reuses the existing
authoritative GoalRepoBinding validator, requires the same current ACTIVE
GoalVersion, reads the persisted claim/evidence graph and executes the existing
bounded contradiction scan. It persists a V1 dependency envelope in the existing
`EvidenceItem.provenance` JSON capacity.

This evidence depends on **only** `goalVersionId` and `repositoryBindingId`.
It observes no local Git state, device runtime, toolchain or source-file
dependencies. Those optional fields remain absent. The envelope records source
revision/digest, producer identity, evidence/payload identity and observation time;
each declared dependency names its existing authority source.

An authenticated `GET /v1/goals/:goalId/claim-graph` with the same exact session
revalidates the current authority, supported producer, persisted payload, proof,
source snapshot, requirement and actual contradiction edge set. Only then does
`evidenceDependencyApplicability` call the existing applicability evaluator.
Normal claim coverage and governance remain independent projections.

`claimEvidenceApplicability` joins that feed to the exact persisted claim's
latest unique Verification and the normalized GoalVersion proof obligations.
It reuses existing obligation coverage, requires every referenced EvidenceItem
to exist uniquely, and requires every corresponding dependency result to be
proven before returning `REUSABLE`. Missing, ambiguous or generic untyped proof
evidence remains `NOT_PROVEN`. A valid contradiction search cannot satisfy an
obligation that requires `TEST`. This per-claim feed enters existing convergence
without creating strict claim governance; absent governance still blocks proof
and grants no execution.

## Legacy records and fresh re-attestation

An ordinary read never fills missing dependencies from today's context. Unscoped
legacy scans remain untyped. An explicit **fresh scan** may re-observe an existing
unique Cloud-owned proof against today's verified binding after checking its
payload, scope, current graph and actual result. A compare-and-set updates only
its dependency envelope. The proof ID, payload and original proof observation
time remain unchanged. The envelope's observation time is the later attestation
time; it does not assert that today's binding existed when the proof was created.
Re-attestation touches the existing Goal semantic revision. It creates no duplicate
contradiction proof and cannot silently repair a malformed prior envelope.

## Trust and claim limits

- Generic evidence JSON cannot write the reserved attestation key or reserved
  contradiction-proof class. The scanner accepts selectors, never caller-authored
  dependency values.
- Parsing a V1 envelope or recomputing its checksum does not prove authority.
  Cloud must revalidate the supported producer and current source.
- The database is the existing Cloud trust boundary. The checksum is not a
  signature and does not defend against arbitrary privileged database rewriting.
- Changed bindings or GoalVersions yield `STALE`; unavailable source/context or
  malformed/unsupported provenance yields `NOT_PROVEN`.
- A reusable graph-search proof does not imply reusable source-verifier evidence,
  verification completeness, claim governance, repairability, continuation-DAG
  authority, product ACC equivalence or real acceleration.
- No invented TTL is added. Freshness for this proof is exact source-snapshot
  revalidation, not an inferred time window.

## Verification scope

Shared parsing/determinism/selective-dependency tests, Cloud producer/readback
tests, authenticated Fastify route tests, legacy scanner regression and existing
GoalRepoBinding validation are affected. Fixture HTTP tests prove local product
composition; they do not prove deployed runtime or persistent production behavior.
