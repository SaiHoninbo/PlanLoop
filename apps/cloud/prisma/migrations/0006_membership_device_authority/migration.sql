-- G1 Phase 1 membership/device authority contract.
-- This migration is additive only: legacy ownership, session, capability,
-- enrollment, and repository rows are not backfilled, rewritten, or deleted.

CREATE TYPE "EnrollmentRequestStatus" AS ENUM ('PENDING', 'APPROVED', 'REJECTED', 'EXPIRED', 'CANCELLED');
CREATE TYPE "DeviceEndpointStatus" AS ENUM ('ACTIVE', 'REVOKED');

ALTER TABLE "Device"
  ADD COLUMN "membershipId" UUID;

ALTER TABLE "ControlSession"
  ADD COLUMN "membershipId" UUID;

ALTER TABLE "ReadonlyCapability"
  ADD COLUMN "membershipId" UUID;

CREATE TABLE "EnrollmentRequest" (
  "id" UUID NOT NULL,
  "idempotencyKey" TEXT NOT NULL,
  "organizationId" UUID NOT NULL,
  "workspaceId" UUID NOT NULL,
  "membershipId" UUID NOT NULL,
  "deviceId" UUID NOT NULL,
  "status" "EnrollmentRequestStatus" NOT NULL DEFAULT 'PENDING',
  "expiresAt" TIMESTAMP(3),
  "decidedAt" TIMESTAMP(3),
  "decisionReason" TEXT,
  "approvedByUserId" UUID,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL,
  CONSTRAINT "EnrollmentRequest_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "DeviceEndpointRegistration" (
  "id" UUID NOT NULL,
  "deviceId" UUID NOT NULL,
  "endpointIdentity" TEXT NOT NULL,
  "status" "DeviceEndpointStatus" NOT NULL DEFAULT 'ACTIVE',
  "revokedAt" TIMESTAMP(3),
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL,
  CONSTRAINT "DeviceEndpointRegistration_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "DeviceEndpointRegistration_revocation_state_check" CHECK (
    ("status" = 'ACTIVE' AND "revokedAt" IS NULL)
    OR ("status" = 'REVOKED' AND "revokedAt" IS NOT NULL)
  )
);

CREATE TABLE "MembershipRepositoryAssignment" (
  "id" UUID NOT NULL,
  "organizationId" UUID NOT NULL,
  "workspaceId" UUID NOT NULL,
  "membershipId" UUID NOT NULL,
  "repositoryId" UUID NOT NULL,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL,
  CONSTRAINT "MembershipRepositoryAssignment_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "Workspace_id_organizationId_key"
  ON "Workspace"("id", "organizationId");
CREATE UNIQUE INDEX "Membership_id_workspaceId_key"
  ON "Membership"("id", "workspaceId");
CREATE UNIQUE INDEX "Device_id_organizationId_workspaceId_key"
  ON "Device"("id", "organizationId", "workspaceId");
CREATE UNIQUE INDEX "LogicalRepository_id_organizationId_workspaceId_key"
  ON "LogicalRepository"("id", "organizationId", "workspaceId");

CREATE UNIQUE INDEX "EnrollmentRequest_idempotencyKey_key"
  ON "EnrollmentRequest"("idempotencyKey");
CREATE UNIQUE INDEX "DeviceEndpointRegistration_deviceId_key"
  ON "DeviceEndpointRegistration"("deviceId");
CREATE UNIQUE INDEX "DeviceEndpointRegistration_endpointIdentity_key"
  ON "DeviceEndpointRegistration"("endpointIdentity");
CREATE UNIQUE INDEX "MembershipRepositoryAssignment_membershipId_repositoryId_key"
  ON "MembershipRepositoryAssignment"("membershipId", "repositoryId");

CREATE INDEX "Device_membershipId_status_idx"
  ON "Device"("membershipId", "status");
CREATE INDEX "ControlSession_membershipId_status_idx"
  ON "ControlSession"("membershipId", "status");
CREATE INDEX "ReadonlyCapability_membershipId_revokedAt_expiresAt_idx"
  ON "ReadonlyCapability"("membershipId", "revokedAt", "expiresAt");
CREATE INDEX "EnrollmentRequest_membershipId_status_createdAt_idx"
  ON "EnrollmentRequest"("membershipId", "status", "createdAt");
CREATE INDEX "EnrollmentRequest_deviceId_status_createdAt_idx"
  ON "EnrollmentRequest"("deviceId", "status", "createdAt");
CREATE INDEX "EnrollmentRequest_workspaceId_status_expiresAt_idx"
  ON "EnrollmentRequest"("workspaceId", "status", "expiresAt");
CREATE INDEX "DeviceEndpointRegistration_status_endpointIdentity_idx"
  ON "DeviceEndpointRegistration"("status", "endpointIdentity");
CREATE INDEX "MembershipRepositoryAssignment_organizationId_workspaceId_membershipId_idx"
  ON "MembershipRepositoryAssignment"("organizationId", "workspaceId", "membershipId");
CREATE INDEX "MembershipRepositoryAssignment_repositoryId_workspaceId_idx"
  ON "MembershipRepositoryAssignment"("repositoryId", "workspaceId");

ALTER TABLE "Device"
  ADD CONSTRAINT "Device_membershipId_workspaceId_fkey"
    FOREIGN KEY ("membershipId", "workspaceId")
    REFERENCES "Membership"("id", "workspaceId")
    ON DELETE RESTRICT ON UPDATE CASCADE;

ALTER TABLE "ControlSession"
  ADD CONSTRAINT "ControlSession_membershipId_workspaceId_fkey"
    FOREIGN KEY ("membershipId", "workspaceId")
    REFERENCES "Membership"("id", "workspaceId")
    ON DELETE SET NULL ON UPDATE CASCADE;

ALTER TABLE "ReadonlyCapability"
  ADD CONSTRAINT "ReadonlyCapability_membershipId_workspaceId_fkey"
    FOREIGN KEY ("membershipId", "workspaceId")
    REFERENCES "Membership"("id", "workspaceId")
    ON DELETE SET NULL ON UPDATE CASCADE;

ALTER TABLE "EnrollmentRequest"
  ADD CONSTRAINT "EnrollmentRequest_organizationId_fkey"
    FOREIGN KEY ("organizationId") REFERENCES "Organization"("id")
    ON DELETE RESTRICT ON UPDATE CASCADE,
  ADD CONSTRAINT "EnrollmentRequest_workspaceId_organizationId_fkey"
    FOREIGN KEY ("workspaceId", "organizationId")
    REFERENCES "Workspace"("id", "organizationId")
    ON DELETE RESTRICT ON UPDATE CASCADE,
  ADD CONSTRAINT "EnrollmentRequest_membershipId_workspaceId_fkey"
    FOREIGN KEY ("membershipId", "workspaceId")
    REFERENCES "Membership"("id", "workspaceId")
    ON DELETE RESTRICT ON UPDATE CASCADE,
  ADD CONSTRAINT "EnrollmentRequest_deviceId_organizationId_workspaceId_fkey"
    FOREIGN KEY ("deviceId", "organizationId", "workspaceId")
    REFERENCES "Device"("id", "organizationId", "workspaceId")
    ON DELETE RESTRICT ON UPDATE CASCADE,
  ADD CONSTRAINT "EnrollmentRequest_approvedByUserId_fkey"
    FOREIGN KEY ("approvedByUserId") REFERENCES "User"("id")
    ON DELETE SET NULL ON UPDATE CASCADE;

ALTER TABLE "DeviceEndpointRegistration"
  ADD CONSTRAINT "DeviceEndpointRegistration_deviceId_fkey"
    FOREIGN KEY ("deviceId") REFERENCES "Device"("id")
    ON DELETE RESTRICT ON UPDATE CASCADE;

ALTER TABLE "MembershipRepositoryAssignment"
  ADD CONSTRAINT "MembershipRepositoryAssignment_organizationId_fkey"
    FOREIGN KEY ("organizationId") REFERENCES "Organization"("id")
    ON DELETE RESTRICT ON UPDATE CASCADE,
  ADD CONSTRAINT "MembershipRepositoryAssignment_workspaceId_organizationId_fkey"
    FOREIGN KEY ("workspaceId", "organizationId")
    REFERENCES "Workspace"("id", "organizationId")
    ON DELETE RESTRICT ON UPDATE CASCADE,
  ADD CONSTRAINT "MembershipRepositoryAssignment_membershipId_workspaceId_fkey"
    FOREIGN KEY ("membershipId", "workspaceId")
    REFERENCES "Membership"("id", "workspaceId")
    ON DELETE RESTRICT ON UPDATE CASCADE,
  ADD CONSTRAINT "MembershipRepositoryAssignment_repositoryId_organizationId_workspaceId_fkey"
    FOREIGN KEY ("repositoryId", "organizationId", "workspaceId")
    REFERENCES "LogicalRepository"("id", "organizationId", "workspaceId")
    ON DELETE RESTRICT ON UPDATE CASCADE;

CREATE OR REPLACE FUNCTION "device_membership_scope_guard"()
RETURNS TRIGGER
LANGUAGE plpgsql
AS $$
DECLARE
  membershipWorkspaceId UUID;
  membershipOrganizationId UUID;
BEGIN
  IF NEW."membershipId" IS NULL THEN
    RETURN NEW;
  END IF;

  SELECT m."workspaceId", w."organizationId"
    INTO membershipWorkspaceId, membershipOrganizationId
    FROM "Membership" m
    JOIN "Workspace" w ON w."id" = m."workspaceId"
   WHERE m."id" = NEW."membershipId";

  IF NOT FOUND
     OR membershipWorkspaceId IS DISTINCT FROM NEW."workspaceId"
     OR membershipOrganizationId IS DISTINCT FROM NEW."organizationId" THEN
    RAISE EXCEPTION 'device membership must match organization and workspace';
  END IF;

  RETURN NEW;
END;
$$;

CREATE TRIGGER "Device_membership_scope_guard"
  BEFORE INSERT OR UPDATE OF "membershipId", "organizationId", "workspaceId"
  ON "Device"
  FOR EACH ROW
  EXECUTE FUNCTION "device_membership_scope_guard"();

CREATE OR REPLACE FUNCTION "device_endpoint_registration_immutable_identity_guard"()
RETURNS TRIGGER
LANGUAGE plpgsql
AS $$
BEGIN
  IF NEW."deviceId" IS DISTINCT FROM OLD."deviceId"
     OR NEW."endpointIdentity" IS DISTINCT FROM OLD."endpointIdentity" THEN
    RAISE EXCEPTION 'device endpoint identity and device binding are immutable';
  END IF;

  IF OLD."status" = 'REVOKED' AND NEW."status" <> 'REVOKED' THEN
    RAISE EXCEPTION 'revoked device endpoint registration cannot be reactivated';
  END IF;

  RETURN NEW;
END;
$$;

CREATE TRIGGER "DeviceEndpointRegistration_immutable_identity_guard"
  BEFORE UPDATE OF "deviceId", "endpointIdentity", "status", "revokedAt"
  ON "DeviceEndpointRegistration"
  FOR EACH ROW
  EXECUTE FUNCTION "device_endpoint_registration_immutable_identity_guard"();
