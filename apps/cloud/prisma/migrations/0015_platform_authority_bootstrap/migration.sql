-- Platform Authority Genesis durability. This migration adds a platform-wide
-- one-time guard that can be inserted before any Organization exists, plus an
-- immutable audit record written after the initial authority rows are created.

CREATE TABLE "PlatformBootstrapGuard" (
  "id" UUID NOT NULL,
  "platformKey" TEXT NOT NULL,
  "operationId" UUID NOT NULL,
  "requestDigest" TEXT NOT NULL,
  "resultDigest" TEXT,
  "status" TEXT NOT NULL DEFAULT 'CONSUMED',
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "consumedAt" TIMESTAMP(3),
  CONSTRAINT "PlatformBootstrapGuard_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "PlatformBootstrapGuard_platform_key_check" CHECK ("platformKey" = 'PLANLOOP_PLATFORM_AUTHORITY_GENESIS_V1'),
  CONSTRAINT "PlatformBootstrapGuard_status_check" CHECK ("status" = 'CONSUMED' AND "consumedAt" IS NOT NULL),
  CONSTRAINT "PlatformBootstrapGuard_digest_check" CHECK ("requestDigest" ~ '^[0-9a-f]{64}$' AND ("resultDigest" IS NULL OR "resultDigest" ~ '^[0-9a-f]{64}$'))
);

CREATE UNIQUE INDEX "PlatformBootstrapGuard_platformKey_key" ON "PlatformBootstrapGuard"("platformKey");
CREATE UNIQUE INDEX "PlatformBootstrapGuard_operationId_key" ON "PlatformBootstrapGuard"("operationId");
CREATE INDEX "PlatformBootstrapGuard_status_created_idx" ON "PlatformBootstrapGuard"("status", "createdAt");

CREATE TABLE "PlatformBootstrapAuditEvent" (
  "id" UUID NOT NULL,
  "guardId" UUID NOT NULL,
  "operationId" UUID NOT NULL,
  "organizationId" UUID NOT NULL,
  "workspaceId" UUID NOT NULL,
  "providerId" UUID NOT NULL,
  "userId" UUID NOT NULL,
  "membershipId" UUID NOT NULL,
  "actorUserId" UUID NOT NULL,
  "action" TEXT NOT NULL,
  "requestDigest" TEXT NOT NULL,
  "resultDigest" TEXT NOT NULL,
  "auditDigest" TEXT NOT NULL,
  "metadata" JSONB NOT NULL,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "PlatformBootstrapAuditEvent_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "PlatformBootstrapAuditEvent_action_check" CHECK ("action" = 'PLATFORM_AUTHORITY_BOOTSTRAPPED'),
  CONSTRAINT "PlatformBootstrapAuditEvent_digest_check" CHECK ("requestDigest" ~ '^[0-9a-f]{64}$' AND "resultDigest" ~ '^[0-9a-f]{64}$' AND "auditDigest" ~ '^[0-9a-f]{64}$')
);

CREATE UNIQUE INDEX "PlatformBootstrapAuditEvent_guardId_key" ON "PlatformBootstrapAuditEvent"("guardId");
CREATE UNIQUE INDEX "PlatformBootstrapAuditEvent_operationId_key" ON "PlatformBootstrapAuditEvent"("operationId");
CREATE UNIQUE INDEX "PlatformBootstrapAuditEvent_operation_scope_key" ON "PlatformBootstrapAuditEvent"("operationId", "organizationId", "workspaceId");
CREATE INDEX "PlatformBootstrapAuditEvent_scope_created_idx" ON "PlatformBootstrapAuditEvent"("organizationId", "workspaceId", "createdAt");

ALTER TABLE "PlatformBootstrapAuditEvent"
  ADD CONSTRAINT "PlatformBootstrapAuditEvent_guard_fkey"
    FOREIGN KEY ("guardId") REFERENCES "PlatformBootstrapGuard"("id") ON DELETE RESTRICT ON UPDATE RESTRICT,
  ADD CONSTRAINT "PlatformBootstrapAuditEvent_organization_fkey"
    FOREIGN KEY ("organizationId") REFERENCES "Organization"("id") ON DELETE RESTRICT ON UPDATE RESTRICT,
  ADD CONSTRAINT "PlatformBootstrapAuditEvent_workspace_scope_fkey"
    FOREIGN KEY ("workspaceId", "organizationId") REFERENCES "Workspace"("id", "organizationId") ON DELETE RESTRICT ON UPDATE RESTRICT,
  ADD CONSTRAINT "PlatformBootstrapAuditEvent_provider_fkey"
    FOREIGN KEY ("providerId") REFERENCES "OrganizationIdentityProvider"("id") ON DELETE RESTRICT ON UPDATE RESTRICT,
  ADD CONSTRAINT "PlatformBootstrapAuditEvent_user_fkey"
    FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE RESTRICT,
  ADD CONSTRAINT "PlatformBootstrapAuditEvent_membership_scope_fkey"
    FOREIGN KEY ("membershipId", "workspaceId") REFERENCES "Membership"("id", "workspaceId") ON DELETE RESTRICT ON UPDATE RESTRICT,
  ADD CONSTRAINT "PlatformBootstrapAuditEvent_actor_fkey"
    FOREIGN KEY ("actorUserId") REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;

CREATE FUNCTION "reject_platform_bootstrap_mutation"()
RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
  RAISE EXCEPTION '% is immutable', TG_TABLE_NAME USING ERRCODE = '55000';
END;
$$;

CREATE TRIGGER "PlatformBootstrapGuard_immutable"
BEFORE UPDATE OR DELETE ON "PlatformBootstrapGuard"
FOR EACH ROW EXECUTE FUNCTION "reject_platform_bootstrap_mutation"();

CREATE TRIGGER "PlatformBootstrapAuditEvent_immutable"
BEFORE UPDATE OR DELETE ON "PlatformBootstrapAuditEvent"
FOR EACH ROW EXECUTE FUNCTION "reject_platform_bootstrap_mutation"();
