-- G1 S2A forward-only repair: preserve membership lineage on authority rows.
-- Migration 0006 remains immutable; this migration reconciles the live database
-- constraints with the canonical Prisma schema.

ALTER TABLE "ControlSession"
  DROP CONSTRAINT "ControlSession_membershipId_workspaceId_fkey";

ALTER TABLE "ControlSession"
  ADD CONSTRAINT "ControlSession_membershipId_workspaceId_fkey"
    FOREIGN KEY ("membershipId", "workspaceId")
    REFERENCES "Membership"("id", "workspaceId")
    ON DELETE RESTRICT ON UPDATE CASCADE;

ALTER TABLE "ReadonlyCapability"
  DROP CONSTRAINT "ReadonlyCapability_membershipId_workspaceId_fkey";

ALTER TABLE "ReadonlyCapability"
  ADD CONSTRAINT "ReadonlyCapability_membershipId_workspaceId_fkey"
    FOREIGN KEY ("membershipId", "workspaceId")
    REFERENCES "Membership"("id", "workspaceId")
    ON DELETE RESTRICT ON UPDATE CASCADE;
