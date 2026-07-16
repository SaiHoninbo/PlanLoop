CREATE SCHEMA IF NOT EXISTS "public";

CREATE TYPE "MembershipStatus" AS ENUM ('ACTIVE', 'INVITED', 'SUSPENDED', 'REVOKED');
CREATE TYPE "DeviceStatus" AS ENUM ('PENDING', 'ACTIVE', 'INACTIVE', 'REVOKED');
CREATE TYPE "ProviderResolutionMode" AS ENUM ('ISSUER_AUDIENCE_UNIQUE', 'ISSUER_AUDIENCE_TENANT_CLAIM');

CREATE TABLE "User" (
  "id" UUID NOT NULL,
  "subjectHash" TEXT NOT NULL,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL,
  CONSTRAINT "User_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "Organization" (
  "id" UUID NOT NULL,
  "slug" TEXT NOT NULL,
  "displayName" TEXT NOT NULL,
  "active" BOOLEAN NOT NULL DEFAULT true,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL,
  CONSTRAINT "Organization_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "Workspace" (
  "id" UUID NOT NULL,
  "organizationId" UUID NOT NULL,
  "slug" TEXT NOT NULL,
  "displayName" TEXT NOT NULL,
  "active" BOOLEAN NOT NULL DEFAULT true,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL,
  CONSTRAINT "Workspace_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "Membership" (
  "id" UUID NOT NULL,
  "userId" UUID NOT NULL,
  "workspaceId" UUID NOT NULL,
  "role" TEXT NOT NULL,
  "status" "MembershipStatus" NOT NULL DEFAULT 'ACTIVE',
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL,
  CONSTRAINT "Membership_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "Invitation" (
  "id" UUID NOT NULL,
  "organizationId" UUID NOT NULL,
  "workspaceId" UUID NOT NULL,
  "inviteeEmailHash" TEXT NOT NULL,
  "invitedUserId" UUID,
  "status" "MembershipStatus" NOT NULL DEFAULT 'INVITED',
  "expiresAt" TIMESTAMP(3) NOT NULL,
  "acceptedAt" TIMESTAMP(3),
  "revokedAt" TIMESTAMP(3),
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "Invitation_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "OrganizationIdentityProvider" (
  "id" UUID NOT NULL,
  "organizationId" UUID NOT NULL,
  "normalizedIssuer" TEXT NOT NULL,
  "canonicalAudience" TEXT NOT NULL,
  "resolutionMode" "ProviderResolutionMode" NOT NULL,
  "tenantClaimName" TEXT,
  "canonicalTenantClaimValue" TEXT,
  "jwksUri" TEXT NOT NULL,
  "allowedAlgorithms" TEXT[],
  "enabled" BOOLEAN NOT NULL DEFAULT true,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL,
  CONSTRAINT "OrganizationIdentityProvider_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "Device" (
  "id" UUID NOT NULL,
  "organizationId" UUID NOT NULL,
  "workspaceId" UUID NOT NULL,
  "publicKeyPem" TEXT NOT NULL,
  "status" "DeviceStatus" NOT NULL DEFAULT 'PENDING',
  "lastHeartbeatAt" TIMESTAMP(3),
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL,
  CONSTRAINT "Device_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "EnrollmentChallenge" (
  "id" UUID NOT NULL,
  "workspaceId" UUID NOT NULL,
  "nonce" TEXT NOT NULL,
  "expiresAt" TIMESTAMP(3) NOT NULL,
  "consumedAt" TIMESTAMP(3),
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "EnrollmentChallenge_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "DeviceEnrollment" (
  "id" UUID NOT NULL,
  "deviceId" UUID NOT NULL,
  "challengeId" UUID NOT NULL,
  "approvedByUserId" UUID,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "DeviceEnrollment_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "Heartbeat" (
  "id" UUID NOT NULL,
  "deviceId" UUID NOT NULL,
  "organizationId" UUID NOT NULL,
  "issuedAt" TIMESTAMP(3) NOT NULL,
  "nonce" TEXT NOT NULL,
  "status" TEXT NOT NULL,
  "runtimeVersion" TEXT NOT NULL,
  "receivedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "Heartbeat_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "AuditEvent" (
  "id" UUID NOT NULL,
  "organizationId" UUID NOT NULL,
  "actorUserId" UUID,
  "action" TEXT NOT NULL,
  "resourceType" TEXT NOT NULL,
  "resourceId" TEXT,
  "metadata" JSONB NOT NULL,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "AuditEvent_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "User_subjectHash_key" ON "User"("subjectHash");
CREATE UNIQUE INDEX "Organization_slug_key" ON "Organization"("slug");
CREATE INDEX "Workspace_organizationId_active_idx" ON "Workspace"("organizationId", "active");
CREATE UNIQUE INDEX "Workspace_organizationId_slug_key" ON "Workspace"("organizationId", "slug");
CREATE INDEX "Membership_workspaceId_status_idx" ON "Membership"("workspaceId", "status");
CREATE UNIQUE INDEX "Membership_userId_workspaceId_key" ON "Membership"("userId", "workspaceId");
CREATE INDEX "Invitation_workspaceId_status_expiresAt_idx" ON "Invitation"("workspaceId", "status", "expiresAt");
CREATE INDEX "OrganizationIdentityProvider_normalizedIssuer_canonicalAudience_enabled_idx" ON "OrganizationIdentityProvider"("normalizedIssuer", "canonicalAudience", "enabled");
CREATE INDEX "OrganizationIdentityProvider_organizationId_enabled_idx" ON "OrganizationIdentityProvider"("organizationId", "enabled");
CREATE INDEX "Device_organizationId_workspaceId_status_idx" ON "Device"("organizationId", "workspaceId", "status");
CREATE UNIQUE INDEX "EnrollmentChallenge_nonce_key" ON "EnrollmentChallenge"("nonce");
CREATE INDEX "EnrollmentChallenge_workspaceId_expiresAt_consumedAt_idx" ON "EnrollmentChallenge"("workspaceId", "expiresAt", "consumedAt");
CREATE UNIQUE INDEX "DeviceEnrollment_deviceId_challengeId_key" ON "DeviceEnrollment"("deviceId", "challengeId");
CREATE INDEX "Heartbeat_organizationId_receivedAt_idx" ON "Heartbeat"("organizationId", "receivedAt");
CREATE UNIQUE INDEX "Heartbeat_deviceId_nonce_key" ON "Heartbeat"("deviceId", "nonce");
CREATE INDEX "AuditEvent_organizationId_createdAt_idx" ON "AuditEvent"("organizationId", "createdAt");

ALTER TABLE "Workspace" ADD CONSTRAINT "Workspace_organizationId_fkey" FOREIGN KEY ("organizationId") REFERENCES "Organization"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "Membership" ADD CONSTRAINT "Membership_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "Membership" ADD CONSTRAINT "Membership_workspaceId_fkey" FOREIGN KEY ("workspaceId") REFERENCES "Workspace"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "Invitation" ADD CONSTRAINT "Invitation_organizationId_fkey" FOREIGN KEY ("organizationId") REFERENCES "Organization"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "Invitation" ADD CONSTRAINT "Invitation_workspaceId_fkey" FOREIGN KEY ("workspaceId") REFERENCES "Workspace"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "Invitation" ADD CONSTRAINT "Invitation_invitedUserId_fkey" FOREIGN KEY ("invitedUserId") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;
ALTER TABLE "OrganizationIdentityProvider" ADD CONSTRAINT "OrganizationIdentityProvider_organizationId_fkey" FOREIGN KEY ("organizationId") REFERENCES "Organization"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "Device" ADD CONSTRAINT "Device_organizationId_fkey" FOREIGN KEY ("organizationId") REFERENCES "Organization"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "Device" ADD CONSTRAINT "Device_workspaceId_fkey" FOREIGN KEY ("workspaceId") REFERENCES "Workspace"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "EnrollmentChallenge" ADD CONSTRAINT "EnrollmentChallenge_workspaceId_fkey" FOREIGN KEY ("workspaceId") REFERENCES "Workspace"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "DeviceEnrollment" ADD CONSTRAINT "DeviceEnrollment_deviceId_fkey" FOREIGN KEY ("deviceId") REFERENCES "Device"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "DeviceEnrollment" ADD CONSTRAINT "DeviceEnrollment_challengeId_fkey" FOREIGN KEY ("challengeId") REFERENCES "EnrollmentChallenge"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "Heartbeat" ADD CONSTRAINT "Heartbeat_deviceId_fkey" FOREIGN KEY ("deviceId") REFERENCES "Device"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "AuditEvent" ADD CONSTRAINT "AuditEvent_organizationId_fkey" FOREIGN KEY ("organizationId") REFERENCES "Organization"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "AuditEvent" ADD CONSTRAINT "AuditEvent_actorUserId_fkey" FOREIGN KEY ("actorUserId") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- These partial indexes intentionally replace a single global issuer/audience
-- uniqueness rule so tenant-mode bindings may share issuer and audience.
CREATE UNIQUE INDEX "provider_binding_unique_issuer_audience"
ON "OrganizationIdentityProvider" ("normalizedIssuer", "canonicalAudience")
WHERE "resolutionMode" = 'ISSUER_AUDIENCE_UNIQUE'
  AND "tenantClaimName" IS NULL
  AND "canonicalTenantClaimValue" IS NULL;

CREATE UNIQUE INDEX "provider_binding_unique_tenant"
ON "OrganizationIdentityProvider" (
  "normalizedIssuer",
  "canonicalAudience",
  "tenantClaimName",
  "canonicalTenantClaimValue"
)
WHERE "resolutionMode" = 'ISSUER_AUDIENCE_TENANT_CLAIM'
  AND "tenantClaimName" IS NOT NULL
  AND "canonicalTenantClaimValue" IS NOT NULL;

ALTER TABLE "OrganizationIdentityProvider"
  ADD CONSTRAINT "provider_binding_mode_fields_check" CHECK (
    ("resolutionMode" = 'ISSUER_AUDIENCE_UNIQUE'
      AND "tenantClaimName" IS NULL
      AND "canonicalTenantClaimValue" IS NULL)
    OR
    ("resolutionMode" = 'ISSUER_AUDIENCE_TENANT_CLAIM'
      AND "tenantClaimName" IS NOT NULL
      AND "canonicalTenantClaimValue" IS NOT NULL)
  );
