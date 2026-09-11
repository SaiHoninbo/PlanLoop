-- Additive candidate migration for PlanLoop-owned account authentication.
--
-- Existing external subject hashes are preserved and no historical User or
-- Membership rows are backfilled. Raw passwords, OAuth codes, access tokens,
-- refresh tokens, client secrets, and provider credentials are intentionally
-- outside this schema. Production deployment remains a separate gate.

ALTER TABLE "User"
  ALTER COLUMN "subjectHash" DROP NOT NULL;

CREATE TYPE "PlanLoopAccountStatus" AS ENUM ('ACTIVE', 'SUSPENDED', 'REVOKED');
CREATE TYPE "PlanLoopAuthSessionStatus" AS ENUM ('ACTIVE', 'REVOKED', 'EXPIRED');
CREATE TYPE "PlanLoopAuthGrantStatus" AS ENUM ('ISSUED', 'CONSUMED', 'REVOKED', 'EXPIRED');

CREATE TABLE "PlanLoopAccount" (
  "id" UUID NOT NULL,
  "userId" UUID NOT NULL,
  "status" "PlanLoopAccountStatus" NOT NULL DEFAULT 'ACTIVE',
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL,
  CONSTRAINT "PlanLoopAccount_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "PlanLoopAccount_user_fk"
    FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE RESTRICT
);

CREATE UNIQUE INDEX "PlanLoopAccount_userId_key" ON "PlanLoopAccount"("userId");
CREATE INDEX "PlanLoopAccount_status_updated_idx" ON "PlanLoopAccount"("status", "updatedAt");

CREATE TABLE "PlanLoopAccountIdentity" (
  "id" UUID NOT NULL,
  "accountId" UUID NOT NULL,
  "provider" TEXT NOT NULL,
  "normalizedIssuer" TEXT NOT NULL,
  "subjectHash" TEXT NOT NULL,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "lastSeenAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "PlanLoopAccountIdentity_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "PlanLoopAccountIdentity_account_fk"
    FOREIGN KEY ("accountId") REFERENCES "PlanLoopAccount"("id") ON DELETE RESTRICT ON UPDATE RESTRICT,
  CONSTRAINT "PlanLoopAccountIdentity_subject_check"
    CHECK (length(trim("provider")) > 0 AND length(trim("normalizedIssuer")) > 0 AND length(trim("subjectHash")) > 0)
);

CREATE UNIQUE INDEX "PlanLoopAccountIdentity_provider_subject_key"
  ON "PlanLoopAccountIdentity"("provider", "normalizedIssuer", "subjectHash");
CREATE INDEX "PlanLoopAccountIdentity_account_provider_idx"
  ON "PlanLoopAccountIdentity"("accountId", "provider");

CREATE TABLE "PlanLoopAuthSession" (
  "id" UUID NOT NULL,
  "accountId" UUID NOT NULL,
  "organizationId" UUID NOT NULL,
  "provider" TEXT NOT NULL,
  "normalizedIssuer" TEXT NOT NULL,
  "subjectHash" TEXT NOT NULL,
  "refreshTokenDigest" TEXT NOT NULL,
  "refreshGeneration" INTEGER NOT NULL DEFAULT 0,
  "status" "PlanLoopAuthSessionStatus" NOT NULL DEFAULT 'ACTIVE',
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "lastSeenAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "expiresAt" TIMESTAMP(3) NOT NULL,
  "revokedAt" TIMESTAMP(3),
  CONSTRAINT "PlanLoopAuthSession_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "PlanLoopAuthSession_account_fk"
    FOREIGN KEY ("accountId") REFERENCES "PlanLoopAccount"("id") ON DELETE RESTRICT ON UPDATE RESTRICT,
  CONSTRAINT "PlanLoopAuthSession_organization_fk"
    FOREIGN KEY ("organizationId") REFERENCES "Organization"("id") ON DELETE RESTRICT ON UPDATE RESTRICT,
  CONSTRAINT "PlanLoopAuthSession_generation_check" CHECK ("refreshGeneration" >= 0),
  CONSTRAINT "PlanLoopAuthSession_digest_check" CHECK ("refreshTokenDigest" ~ '^[0-9a-f]{64}$'),
  CONSTRAINT "PlanLoopAuthSession_identity_check" CHECK (length(trim("provider")) > 0 AND length(trim("normalizedIssuer")) > 0 AND length(trim("subjectHash")) > 0)
);

CREATE UNIQUE INDEX "PlanLoopAuthSession_refreshTokenDigest_key"
  ON "PlanLoopAuthSession"("refreshTokenDigest");
CREATE INDEX "PlanLoopAuthSession_account_status_expiry_idx"
  ON "PlanLoopAuthSession"("accountId", "status", "expiresAt");
CREATE INDEX "PlanLoopAuthSession_org_status_expiry_idx"
  ON "PlanLoopAuthSession"("organizationId", "status", "expiresAt");

CREATE TABLE "PlanLoopAuthGrant" (
  "id" UUID NOT NULL,
  "accountId" UUID NOT NULL,
  "identityId" UUID NOT NULL,
  "organizationId" UUID NOT NULL,
  "provider" TEXT NOT NULL,
  "clientId" TEXT NOT NULL,
  "redirectUri" TEXT NOT NULL,
  "codeDigest" TEXT NOT NULL,
  "codeChallenge" TEXT NOT NULL,
  "stateHash" TEXT NOT NULL,
  "status" "PlanLoopAuthGrantStatus" NOT NULL DEFAULT 'ISSUED',
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "issuedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "expiresAt" TIMESTAMP(3) NOT NULL,
  "consumedAt" TIMESTAMP(3),
  CONSTRAINT "PlanLoopAuthGrant_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "PlanLoopAuthGrant_account_fk"
    FOREIGN KEY ("accountId") REFERENCES "PlanLoopAccount"("id") ON DELETE RESTRICT ON UPDATE RESTRICT,
  CONSTRAINT "PlanLoopAuthGrant_identity_fk"
    FOREIGN KEY ("identityId") REFERENCES "PlanLoopAccountIdentity"("id") ON DELETE RESTRICT ON UPDATE RESTRICT,
  CONSTRAINT "PlanLoopAuthGrant_organization_fk"
    FOREIGN KEY ("organizationId") REFERENCES "Organization"("id") ON DELETE RESTRICT ON UPDATE RESTRICT,
  CONSTRAINT "PlanLoopAuthGrant_digest_check" CHECK (
    "codeDigest" ~ '^[0-9a-f]{64}$' AND
    "stateHash" ~ '^[0-9a-f]{64}$' AND
    length(trim("clientId")) > 0 AND
    length(trim("redirectUri")) > 0 AND
    length(trim("codeChallenge")) > 0
  ),
  CONSTRAINT "PlanLoopAuthGrant_status_check" CHECK ("status" IN ('ISSUED', 'CONSUMED', 'REVOKED', 'EXPIRED'))
);

CREATE UNIQUE INDEX "PlanLoopAuthGrant_codeDigest_key" ON "PlanLoopAuthGrant"("codeDigest");
CREATE INDEX "PlanLoopAuthGrant_account_created_idx" ON "PlanLoopAuthGrant"("accountId", "createdAt");
CREATE INDEX "PlanLoopAuthGrant_org_created_idx" ON "PlanLoopAuthGrant"("organizationId", "createdAt");
