# PlanLoop Cloud Foundation

This is the PlanLoop Cloud metadata plane foundation for Node 24 LTS, Fastify,
Postgres, and Prisma.

The implementation boundary is deliberately metadata-only. It does not store
absolute local paths or file content, does not control a remote local runtime,
and does not treat tunnel reachability as authorization.

The S1 control plane is the Cloud authority for control-session state, logical
repository assignment, active-goal state, and short-lived readonly
capabilities. The MCP runtime may introspect a capability and receive bounded
authority metadata, but Cloud does not select or operate a local filesystem
path and does not provide direct remote local-runtime control.

Security invariants:

- unverified JWT `iss` and `aud` claims are candidate lookup hints only;
- organization authority is established only after algorithm, signature,
  issuer, audience, time claims, and required tenant claims validate;
- provider resolution must produce exactly one validated binding;
- issuer/audience-unique and issuer/audience/tenant modes use separate partial
  PostgreSQL unique indexes;
- enrollment combines a validated human access token with a device-key proof;
- heartbeat uses device proof and does not require a human bearer token;
- revoked/inactive devices and organization mismatches fail closed.

No production database, provider registration, OAuth provider configuration, or
Zeabur deployment is performed by the local test suite.

## B1a runtime wiring

The Prisma runtime uses the `0002_identity_runtime_expand` and
`0003_identity_runtime_enforce` forward migrations. The initial
`0001_identity_foundation` migration is immutable. The enforcement migration
fails closed when existing rows have not been explicitly backfilled or when
device public-key hashes are duplicated; it never fabricates identity or
provider metadata.

The S1 control-plane schema is defined by the local-only
`0004_control_plane` forward migration. It stores logical repository identity,
control sessions, authority revisions, and hashed readonly capabilities; it
does not add `projectRef`, absolute local paths, file content, or a remote
runtime-control channel. Rebinding a repository, changing the active goal, or
closing a session invalidates prior capability authority.

Production startup requires `DATABASE_URL` and a 256-bit-or-longer
`SUBJECT_HASH_SECRET_V1`. Readiness checks the Prisma connection, while liveness
does not require the database. JWKS resolution is HTTPS-only, bounded, cached,
and uses a single refresh attempt for an unknown key id.

The local implementation does not run migrations, `prisma db push`, staging,
or production deployment. Those actions belong to the separately authorized
B1 staging gate. In particular, `0004_control_plane` is created and validated
locally but has not been applied to production.

## S2A trusted authority foundation

The `0005_project_ref_authority_snapshot` forward migration adds an opaque,
nullable `projectRef` for legacy sessions and a durable authority-snapshot
nonce table. New control sessions must receive a human-selected `projectRef`
that matches the shared opaque-reference grammar; Cloud never derives it from
the workspace, repository, remote, folder, or goal. Existing S1 sessions with
`projectRef = NULL` remain compatible with the readonly capability lane but
cannot receive an S2A active authority snapshot until an authorized human
initializes the reference exactly once.

The authority snapshot endpoint accepts only the strict shared request
contract and an Ed25519 device proof. It binds the proof to the request,
purpose, run, session, issued time, and expected authority revision. A valid
fresh proof consumes its `(deviceId, nonce)` in the same database transaction
that reads the current device/session/repository state, including when the
result is a rejected authority decision. Invalid proofs and database failures
do not commit a nonce. `CLOSURE_INTAKE` may return a non-authorizing tombstone
that preserves asserted versus current revision evidence; it never grants
execution or closure-success authority.

The new-session API client must supply the authorized human-selected
`projectRef` before S2A rollout. This compatibility is verified by the API
contract and service tests; no client-side value inference is permitted.

S2A does not implement the Desktop broker, orchestrator identity verifier,
workspace construction, Codex launch, or write sandbox. The migration is
validated locally only and is not applied to production by this repository
change.
