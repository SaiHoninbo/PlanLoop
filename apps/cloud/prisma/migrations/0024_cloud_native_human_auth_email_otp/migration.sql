-- PlanLoop-native human authentication. Email is an identity lookup key only;
-- no automatic user creation or email-based merge is permitted.
CREATE TYPE "HumanIdentityBindingStatus" AS ENUM ('ACTIVE', 'REVOKED');

CREATE TABLE "HumanIdentityBinding" (
  "id" UUID NOT NULL,
  "organizationId" UUID NOT NULL,
  "userId" UUID NOT NULL,
  "emailNormalized" TEXT NOT NULL,
  "subjectHashIssuer" TEXT NOT NULL,
  "subjectHashSubject" TEXT NOT NULL,
  "providerBindingId" UUID NOT NULL,
  "status" "HumanIdentityBindingStatus" NOT NULL DEFAULT 'ACTIVE',
  "verifiedAt" TIMESTAMP(3),
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL,
  CONSTRAINT "HumanIdentityBinding_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "HumanAuthChallenge" (
  "id" UUID NOT NULL,
  "organizationId" UUID NOT NULL,
  "identityBindingId" UUID NOT NULL,
  "emailNormalized" TEXT NOT NULL,
  "transactionHash" TEXT NOT NULL,
  "otpHash" TEXT NOT NULL,
  "codeChallenge" TEXT NOT NULL,
  "redirectUri" TEXT NOT NULL,
  "clientId" TEXT NOT NULL,
  "stateHash" TEXT NOT NULL,
  "expiresAt" TIMESTAMP(3) NOT NULL,
  "attemptCount" INTEGER NOT NULL DEFAULT 0,
  "maxAttempts" INTEGER NOT NULL,
  "consumedAt" TIMESTAMP(3),
  "authorizationCodeHash" TEXT,
  "authorizationCodeExpiresAt" TIMESTAMP(3),
  "authorizationCodeConsumedAt" TIMESTAMP(3),
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "HumanAuthChallenge_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "HumanIdentityBinding_emailNormalized_key" ON "HumanIdentityBinding"("emailNormalized");
CREATE INDEX "HumanIdentityBinding_organizationId_status_idx" ON "HumanIdentityBinding"("organizationId", "status");
CREATE INDEX "HumanIdentityBinding_subjectHashIssuer_subjectHashSubject_idx" ON "HumanIdentityBinding"("subjectHashIssuer", "subjectHashSubject");
CREATE INDEX "HumanIdentityBinding_providerBindingId_idx" ON "HumanIdentityBinding"("providerBindingId");
CREATE UNIQUE INDEX "HumanAuthChallenge_authorizationCodeHash_key" ON "HumanAuthChallenge"("authorizationCodeHash");
CREATE INDEX "HumanAuthChallenge_emailNormalized_expiresAt_consumedAt_idx" ON "HumanAuthChallenge"("emailNormalized", "expiresAt", "consumedAt");
CREATE INDEX "HumanAuthChallenge_transactionHash_idx" ON "HumanAuthChallenge"("transactionHash");
CREATE INDEX "HumanAuthChallenge_authorizationCodeExpiresAt_authorizationCodeConsumedAt_idx" ON "HumanAuthChallenge"("authorizationCodeExpiresAt", "authorizationCodeConsumedAt");

ALTER TABLE "HumanIdentityBinding"
  ADD CONSTRAINT "HumanIdentityBinding_organizationId_fkey" FOREIGN KEY ("organizationId") REFERENCES "Organization"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
  ADD CONSTRAINT "HumanIdentityBinding_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
  ADD CONSTRAINT "HumanIdentityBinding_providerBindingId_fkey" FOREIGN KEY ("providerBindingId") REFERENCES "OrganizationIdentityProvider"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

ALTER TABLE "HumanAuthChallenge"
  ADD CONSTRAINT "HumanAuthChallenge_organizationId_fkey" FOREIGN KEY ("organizationId") REFERENCES "Organization"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
  ADD CONSTRAINT "HumanAuthChallenge_identityBindingId_fkey" FOREIGN KEY ("identityBindingId") REFERENCES "HumanIdentityBinding"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
