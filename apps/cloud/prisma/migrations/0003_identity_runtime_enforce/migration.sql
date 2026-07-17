-- This migration is intentionally fail-closed for a database whose existing
-- rows have not been explicitly backfilled and reviewed. It must never invent
-- organization, device, provider metadata, or public-key identity values.
DO $$
BEGIN
  IF EXISTS (
    SELECT 1 FROM "OrganizationIdentityProvider"
    WHERE "authorizationEndpoint" IS NULL
       OR "tokenEndpoint" IS NULL
       OR "oauthClientId" IS NULL
       OR "oauthScopes" IS NULL
       OR "pkceMethod" IS NULL
       OR "redirectUri" IS NULL
  ) THEN
    RAISE EXCEPTION 'B1A provider metadata backfill is required before constraints can be enforced';
  END IF;

  IF EXISTS (
    SELECT 1 FROM "OrganizationIdentityProvider"
    WHERE "allowedAlgorithms" IS NULL OR cardinality("allowedAlgorithms") = 0
  ) THEN
    RAISE EXCEPTION 'B1A provider allowed algorithms must be backfilled before constraints can be enforced';
  END IF;

  IF EXISTS (
    SELECT 1 FROM "EnrollmentChallenge"
    WHERE "organizationId" IS NULL OR "deviceId" IS NULL
  ) THEN
    RAISE EXCEPTION 'B1A enrollment challenge organization/device backfill is required before constraints can be enforced';
  END IF;

  IF EXISTS (SELECT 1 FROM "Device" WHERE "publicKeyHash" IS NULL) THEN
    RAISE EXCEPTION 'B1A device public-key hash backfill is required before constraints can be enforced';
  END IF;

  IF EXISTS (
    SELECT 1 FROM "Device"
    WHERE ("status" = 'REVOKED' AND "revokedAt" IS NULL)
       OR ("status" <> 'REVOKED' AND "revokedAt" IS NOT NULL)
  ) THEN
    RAISE EXCEPTION 'B1A device revocation timestamps must be backfilled consistently before constraints can be enforced';
  END IF;

  IF EXISTS (
    SELECT "publicKeyHash" FROM "Device"
    GROUP BY "publicKeyHash" HAVING COUNT(*) > 1
  ) THEN
    RAISE EXCEPTION 'B1A duplicate device public-key hashes must be resolved before constraints can be enforced';
  END IF;
END $$;

ALTER TABLE "OrganizationIdentityProvider"
  ALTER COLUMN "allowedAlgorithms" SET NOT NULL,
  ALTER COLUMN "authorizationEndpoint" SET NOT NULL,
  ALTER COLUMN "tokenEndpoint" SET NOT NULL,
  ALTER COLUMN "oauthClientId" SET NOT NULL,
  ALTER COLUMN "oauthScopes" SET NOT NULL,
  ALTER COLUMN "pkceMethod" SET NOT NULL,
  ALTER COLUMN "redirectUri" SET NOT NULL;

ALTER TABLE "EnrollmentChallenge"
  ALTER COLUMN "organizationId" SET NOT NULL,
  ALTER COLUMN "deviceId" SET NOT NULL;

ALTER TABLE "Device"
  ALTER COLUMN "publicKeyHash" SET NOT NULL;

CREATE UNIQUE INDEX "Device_publicKeyHash_key" ON "Device"("publicKeyHash");
CREATE INDEX "EnrollmentChallenge_organizationId_deviceId_idx"
  ON "EnrollmentChallenge"("organizationId", "deviceId", "expiresAt", "consumedAt");

ALTER TABLE "EnrollmentChallenge"
  ADD CONSTRAINT "EnrollmentChallenge_organizationId_fkey"
    FOREIGN KEY ("organizationId") REFERENCES "Organization"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
  ADD CONSTRAINT "EnrollmentChallenge_createdByUserId_fkey"
    FOREIGN KEY ("createdByUserId") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;

ALTER TABLE "Device"
  ADD CONSTRAINT "Device_revokedByUserId_fkey"
    FOREIGN KEY ("revokedByUserId") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;

ALTER TABLE "Device"
  ADD CONSTRAINT "Device_revocation_state_check" CHECK (
    ("status" = 'REVOKED' AND "revokedAt" IS NOT NULL)
    OR ("status" <> 'REVOKED' AND "revokedAt" IS NULL AND "revokedByUserId" IS NULL)
  );

ALTER TABLE "OrganizationIdentityProvider"
  ADD CONSTRAINT "OrganizationIdentityProvider_pkce_method_check"
  CHECK ("pkceMethod" = 'S256');
