-- Native human principals are additive to the provider-backed auth boundary.
-- Existing 0024 challenges remain external-provider challenges by default.
CREATE TYPE "HumanAuthAuthorityKind" AS ENUM ('PLANLOOP_NATIVE', 'EXTERNAL_PROVIDER');
CREATE TYPE "HumanAuthChallengePurpose" AS ENUM ('LOGIN', 'ACTIVATION', 'RECOVERY');

ALTER TABLE "User"
  ADD COLUMN "emailNormalized" TEXT,
  ADD COLUMN "active" BOOLEAN NOT NULL DEFAULT true;

CREATE UNIQUE INDEX "User_emailNormalized_key" ON "User"("emailNormalized");

ALTER TABLE "HumanAuthChallenge"
  ADD COLUMN "authorityKind" "HumanAuthAuthorityKind" NOT NULL DEFAULT 'EXTERNAL_PROVIDER',
  ADD COLUMN "purpose" "HumanAuthChallengePurpose" NOT NULL DEFAULT 'LOGIN',
  ALTER COLUMN "identityBindingId" DROP NOT NULL,
  ADD COLUMN "nativeUserId" UUID,
  ADD COLUMN "nativeMembershipId" UUID;

CREATE INDEX "HumanAuthChallenge_nativeUserId_idx" ON "HumanAuthChallenge"("nativeUserId");
CREATE INDEX "HumanAuthChallenge_nativeMembershipId_idx" ON "HumanAuthChallenge"("nativeMembershipId");

ALTER TABLE "HumanAuthChallenge"
  ADD CONSTRAINT "HumanAuthChallenge_nativeUserId_fkey" FOREIGN KEY ("nativeUserId") REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
  ADD CONSTRAINT "HumanAuthChallenge_nativeMembershipId_fkey" FOREIGN KEY ("nativeMembershipId") REFERENCES "Membership"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
  ADD CONSTRAINT "HumanAuthChallenge_principal_xor_check" CHECK (
    ("authorityKind" = 'PLANLOOP_NATIVE'
      AND "identityBindingId" IS NULL
      AND "nativeUserId" IS NOT NULL
      AND "nativeMembershipId" IS NOT NULL)
    OR
    ("authorityKind" = 'EXTERNAL_PROVIDER'
      AND "identityBindingId" IS NOT NULL
      AND "nativeUserId" IS NULL
      AND "nativeMembershipId" IS NULL)
  );
