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
- explicitly configured provider/operator verification must produce exactly
  one validated binding;
- issuer/audience-unique and issuer/audience/tenant modes use separate partial
  PostgreSQL unique indexes;
- enrollment combines a validated human access token with a device-key proof;
- heartbeat uses device proof and does not require a human bearer token;
- revoked/inactive devices and organization mismatches fail closed.

No production database, provider registration, OAuth provider configuration, or
Zeabur deployment is performed by the local test suite.

## Native-only account authentication

Normal product sign-in, Account/Admin, PM readback, Desktop enrollment and
Plugin bearer exchange use PlanLoop Native Auth. The Native bearer validator
checks PlanLoop's signature, issuer, audience and canonical User/Membership
claims. Neither an upstream OIDC bearer nor a Cloudflare Access header can
substitute for this account identity.

Legacy first-party broker login, browser first-user claim/preflight and
internal-beta membership recovery are retired. Login cannot create a User or
rebind a Membership. The Access-based `nativeAccountActivation` command is
also removed. Native password setup, change and recovery, Account/Admin,
Native Initial Admin and the bounded Native owner provisioning commands remain.

`platformBootstrap.firstUser` still carries the fixed organization/workspace
scope consumed by Native Initial Admin. It has no dependency on the retired
first-party broker, provider reconciliation or claim configuration. Historical
eligibility/audit readback and explicitly configured operator/transport
verification keep their separate authority contracts.

Before a separately authorized rollout, remove/disable active
`PLANLOOP_FIRST_PARTY_HUMAN_AUTH_ENABLED`, `PLANLOOP_FIRST_USER_CLAIM_ENABLED`
and `PLANLOOP_INTERNAL_BETA_RECOVERY_HEADER_FILE` settings.
`PLANLOOP_HUMAN_AUTH_MODE` may be omitted or set to `NATIVE_ONLY`; `LEGACY_COMPAT`
is rejected. Startup fails closed on enabled retired login configuration.
No production settings are changed by the local retirement work.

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

## Native owner first-password command

`nativeOwnerPasswordBootstrapCommand` is a one-time trusted server command for
the already-reconciled canonical `it@foodiebro.tech` owner. It has no public
HTTP provisioning route and does not need email delivery, Cloudflare Access,
or an external identity provider. It reuses `provisionNativeHumanPassword`,
the existing scrypt lifecycle, and `PrismaPasswordCredentialStore` with an
insert-only policy inside a serializable transaction.

The separately authorized operator execution context must supply:

- `PLANLOOP_NATIVE_OWNER_PASSWORD_BOOTSTRAP_ENABLED=true`
- `PLANLOOP_NATIVE_OWNER_PASSWORD_BOOTSTRAP_OPERATION_ID` (one operation UUID)
- `PLANLOOP_NATIVE_OWNER_PASSWORD_BOOTSTRAP_ORGANIZATION_ID` (the exact organization UUID)
- `PLANLOOP_NATIVE_OWNER_PASSWORD_BOOTSTRAP_OPERATOR_KEY_SHA256` (the dedicated key digest)
- `PLANLOOP_NATIVE_OWNER_PASSWORD_BOOTSTRAP_OPERATOR_KEY` (the matching raw key, ephemeral only)
- the existing `DATABASE_URL` through server secret custody

After the normal Cloud build, run in a human-controlled terminal on the
trusted server:

```sh
node apps/cloud/dist/nativeOwnerPasswordBootstrapCommand.js bootstrap
```

The command validates the dedicated operator factor, checks the unique active
organization/workspace/owner, canonical email, `planloop` alias and repository
assignment, and refuses any existing password credential, prior bootstrap
audit or conflicting identity/challenge. It then displays only the verified
target IDs and asks the human to type and confirm their final password with
terminal echo disabled. Input must be a TTY; passwords in arguments, redirected
stdin, environment variables, URLs, agent tool input, or chat are unsupported.
There is no temporary password or first-login password-change requirement.

The target is checked again inside the writer transaction after human input.
Only one `PasswordCredential` and one `NATIVE_OWNER_PASSWORD_BOOTSTRAP`
`AuditEvent` can be created. A second run is safely rejected without soliciting
another password; a concurrent credential insert is never replaced. Audit
failure or a target/readback conflict rolls back the transaction. Cancellation,
EOF, signals and input errors restore the terminal; they do not start a write.

Command JSON is allowlisted to IDs, credential existence, active/lockout state,
password-change timestamp and audit reference. Post-write readback selects no
hash or salt. Input buffers are zeroed, and reachable plaintext references are
released after hashing; JavaScript does not guarantee physical erasure of
immutable strings. The raw operator key is removed from process environment.
After execution the operator must disable/remove the temporary bootstrap
configuration and discard the one-time key. No automatic retry or credential
replacement is provided.

`GET /v1/account` validates a native bearer and rechecks the active User and
Membership before returning their non-secret IDs and email with `no-store`.
The existing admin readbacks then project that same owner's workspace,
membership and repository authority. Normal login and password recovery keep
their existing native authentication contracts.
