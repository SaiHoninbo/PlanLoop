-- Durable PlanLoop-native human-auth transaction aggregate.
-- This candidate migration is additive and intentionally has no backfill or
-- production application side effect. Raw email, OTP, source/IP, bearer, and
-- delivery credentials are not represented by this schema. The runtime store
-- performs admission in a SERIALIZABLE transaction (or equivalent CAS).

CREATE TABLE "HumanAuthChallenge" (
  "id" UUID NOT NULL,
  "organizationId" UUID NOT NULL,
  "stateHash" TEXT NOT NULL,
  "clientId" TEXT NOT NULL,
  "redirectUri" TEXT NOT NULL,
  "audience" TEXT NOT NULL,
  "codeChallenge" TEXT NOT NULL,
  "codeChallengeMethod" TEXT NOT NULL,
  "subjectHash" TEXT,
  "rateSourceKeyHash" TEXT,
  "challengeHash" TEXT,
  "attemptCount" INTEGER NOT NULL DEFAULT 0,
  "maxAttempts" INTEGER NOT NULL,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "expiresAt" TIMESTAMP(3) NOT NULL,
  "challengeExpiresAt" TIMESTAMP(3),
  "authorizationCodeHash" TEXT,
  "authorizationCodeExpiresAt" TIMESTAMP(3),
  "consumedAt" TIMESTAMP(3),
  "lockedAt" TIMESTAMP(3),
  "authorizationCodeConsumedAt" TIMESTAMP(3),
  "status" TEXT NOT NULL DEFAULT 'EMAIL_PENDING',
  CONSTRAINT "HumanAuthChallenge_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "HumanAuthChallenge_attempt_count_check" CHECK ("attemptCount" >= 0),
  CONSTRAINT "HumanAuthChallenge_max_attempts_check" CHECK ("maxAttempts" > 0),
  CONSTRAINT "HumanAuthChallenge_code_challenge_method_check" CHECK ("codeChallengeMethod" = 'S256'),
  CONSTRAINT "HumanAuthChallenge_status_check" CHECK ("status" IN ('EMAIL_PENDING', 'CHALLENGE_PENDING', 'AUTHORIZED', 'CONSUMED', 'LOCKED', 'EXPIRED')),
  CONSTRAINT "HumanAuthChallenge_organization_fk" FOREIGN KEY ("organizationId") REFERENCES "Organization"("id") ON DELETE RESTRICT ON UPDATE RESTRICT
);

CREATE UNIQUE INDEX "HumanAuthChallenge_stateHash_key" ON "HumanAuthChallenge"("stateHash");
CREATE UNIQUE INDEX "HumanAuthChallenge_authorizationCodeHash_key" ON "HumanAuthChallenge"("authorizationCodeHash");
CREATE INDEX "HumanAuthChallenge_org_status_expiry_idx"
  ON "HumanAuthChallenge"("organizationId", "status", "expiresAt");
CREATE INDEX "HumanAuthChallenge_org_subject_created_idx"
  ON "HumanAuthChallenge"("organizationId", "subjectHash", "createdAt");
CREATE INDEX "HumanAuthChallenge_org_source_created_idx"
  ON "HumanAuthChallenge"("organizationId", "rateSourceKeyHash", "createdAt");
