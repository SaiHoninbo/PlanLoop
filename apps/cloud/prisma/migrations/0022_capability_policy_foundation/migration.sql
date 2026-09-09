-- Additive workspace-scoped capability policy override foundation.
-- No historical backfill, subject grants, capability registry, or production
-- mutation is performed by this candidate migration. Effective capability
-- projection and execution authority are derived outside this persistence.

CREATE TABLE "WorkspaceCapabilityPolicy" (
  "id" UUID NOT NULL,
  "organizationId" UUID NOT NULL,
  "workspaceId" UUID NOT NULL,
  "revision" INTEGER NOT NULL DEFAULT 1,
  "policyVersion" INTEGER NOT NULL DEFAULT 1,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL,
  CONSTRAINT "WorkspaceCapabilityPolicy_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "WorkspaceCapabilityPolicy_revision_check" CHECK ("revision" > 0),
  CONSTRAINT "WorkspaceCapabilityPolicy_policy_version_check" CHECK ("policyVersion" = 1),
  CONSTRAINT "WorkspaceCapabilityPolicy_organization_fk" FOREIGN KEY ("organizationId") REFERENCES "Organization"("id") ON DELETE RESTRICT ON UPDATE RESTRICT,
  CONSTRAINT "WorkspaceCapabilityPolicy_workspace_scope_fk" FOREIGN KEY ("workspaceId", "organizationId") REFERENCES "Workspace"("id", "organizationId") ON DELETE RESTRICT ON UPDATE RESTRICT
);

CREATE UNIQUE INDEX "WorkspaceCapabilityPolicy_workspace_scope_key"
  ON "WorkspaceCapabilityPolicy"("workspaceId", "organizationId");
CREATE UNIQUE INDEX "WorkspaceCapabilityPolicy_id_scope_key"
  ON "WorkspaceCapabilityPolicy"("id", "organizationId", "workspaceId");
CREATE INDEX "WorkspaceCapabilityPolicy_organization_revision_idx"
  ON "WorkspaceCapabilityPolicy"("organizationId", "revision");

CREATE TABLE "WorkspaceCapabilityPolicyOverride" (
  "id" UUID NOT NULL,
  "policyId" UUID NOT NULL,
  "organizationId" UUID NOT NULL,
  "workspaceId" UUID NOT NULL,
  "capabilityId" TEXT NOT NULL,
  "effect" TEXT NOT NULL,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL,
  CONSTRAINT "WorkspaceCapabilityPolicyOverride_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "WorkspaceCapabilityPolicyOverride_effect_check" CHECK ("effect" IN ('ALLOW', 'RESTRICT')),
  CONSTRAINT "WorkspaceCapabilityPolicyOverride_policy_scope_fk" FOREIGN KEY ("policyId", "organizationId", "workspaceId") REFERENCES "WorkspaceCapabilityPolicy"("id", "organizationId", "workspaceId") ON DELETE RESTRICT ON UPDATE RESTRICT,
  CONSTRAINT "WorkspaceCapabilityPolicyOverride_organization_fk" FOREIGN KEY ("organizationId") REFERENCES "Organization"("id") ON DELETE RESTRICT ON UPDATE RESTRICT,
  CONSTRAINT "WorkspaceCapabilityPolicyOverride_workspace_scope_fk" FOREIGN KEY ("workspaceId", "organizationId") REFERENCES "Workspace"("id", "organizationId") ON DELETE RESTRICT ON UPDATE RESTRICT
);

CREATE UNIQUE INDEX "WorkspaceCapabilityPolicyOverride_policy_capability_key"
  ON "WorkspaceCapabilityPolicyOverride"("policyId", "capabilityId");
CREATE UNIQUE INDEX "WorkspaceCapabilityPolicyOverride_id_scope_key"
  ON "WorkspaceCapabilityPolicyOverride"("id", "organizationId", "workspaceId");
CREATE INDEX "WorkspaceCapabilityPolicyOverride_scope_capability_idx"
  ON "WorkspaceCapabilityPolicyOverride"("organizationId", "workspaceId", "capabilityId");
