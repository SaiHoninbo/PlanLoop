-- Keep workspace invitations distinct from active Membership rows. Legacy
-- unaccepted rows have no email proof, inviter, or acceptance token, so they
-- are expired for safe reissue without deleting the historical records.
CREATE TYPE "InvitationStatus" AS ENUM ('PENDING', 'ACCEPTED', 'REVOKED', 'EXPIRED');

ALTER TABLE "Invitation"
  ADD COLUMN "inviteeEmailHint" TEXT NOT NULL DEFAULT '[redacted]',
  ADD COLUMN "invitedByUserId" UUID,
  ADD COLUMN "role" TEXT NOT NULL DEFAULT 'workspace_member',
  ADD COLUMN "acceptanceTokenHash" TEXT,
  ADD COLUMN "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP;

ALTER TABLE "Invitation" ALTER COLUMN "status" DROP DEFAULT;
ALTER TABLE "Invitation"
  ALTER COLUMN "status" TYPE "InvitationStatus"
  USING CASE "status"::TEXT
    WHEN 'INVITED' THEN 'EXPIRED'::"InvitationStatus"
    WHEN 'ACTIVE' THEN 'ACCEPTED'::"InvitationStatus"
    ELSE 'REVOKED'::"InvitationStatus"
  END;
ALTER TABLE "Invitation" ALTER COLUMN "status" SET DEFAULT 'PENDING';
ALTER TABLE "Invitation" ALTER COLUMN "inviteeEmailHint" DROP DEFAULT;

UPDATE "Invitation"
SET "acceptedAt" = COALESCE("acceptedAt", "createdAt")
WHERE "status" = 'ACCEPTED' AND "acceptedAt" IS NULL;

UPDATE "Invitation"
SET "revokedAt" = COALESCE("revokedAt", "createdAt")
WHERE "status" = 'REVOKED' AND "revokedAt" IS NULL;

ALTER TABLE "Invitation"
  ADD CONSTRAINT "Invitation_role_check"
    CHECK ("role" IN ('workspace_owner', 'workspace_admin', 'workspace_member')),
  ADD CONSTRAINT "Invitation_invitedByUserId_fkey"
    FOREIGN KEY ("invitedByUserId") REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

CREATE UNIQUE INDEX "Invitation_acceptanceTokenHash_key" ON "Invitation"("acceptanceTokenHash");
CREATE INDEX "Invitation_workspace_email_status_idx" ON "Invitation"("workspaceId", "inviteeEmailHash", "status");
