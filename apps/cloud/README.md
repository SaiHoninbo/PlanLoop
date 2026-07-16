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
