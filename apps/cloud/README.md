# PlanLoop Cloud Foundation

This is the internal-beta metadata plane foundation for Node 24 LTS, Fastify,
Postgres, and Prisma.

The implementation boundary is deliberately metadata-only. It does not store
absolute local paths or file content, does not control a remote local runtime,
and does not treat tunnel reachability as authorization.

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

Production startup requires `DATABASE_URL` and a 256-bit-or-longer
`SUBJECT_HASH_SECRET_V1`. Readiness checks the Prisma connection, while liveness
does not require the database. JWKS resolution is HTTPS-only, bounded, cached,
and uses a single refresh attempt for an unknown key id.

The local implementation does not run migrations, `prisma db push`, staging,
or production deployment. Those actions belong to the separately authorized
B1 staging gate.
