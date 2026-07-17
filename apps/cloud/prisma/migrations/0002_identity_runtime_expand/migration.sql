-- Forward-compatible expansion only. Existing rows remain valid while the
-- application performs explicit backfill and duplicate checks in 0003.
ALTER TABLE "OrganizationIdentityProvider"
  ADD COLUMN "authorizationEndpoint" TEXT,
  ADD COLUMN "tokenEndpoint" TEXT,
  ADD COLUMN "oauthClientId" TEXT,
  ADD COLUMN "oauthScopes" TEXT[],
  ADD COLUMN "pkceMethod" TEXT,
  ADD COLUMN "redirectUri" TEXT;

ALTER TABLE "EnrollmentChallenge"
  ADD COLUMN "organizationId" UUID,
  ADD COLUMN "deviceId" UUID,
  ADD COLUMN "createdByUserId" UUID;

ALTER TABLE "Device"
  ADD COLUMN "publicKeyHash" TEXT,
  ADD COLUMN "revokedAt" TIMESTAMP(3),
  ADD COLUMN "revokedByUserId" UUID;
