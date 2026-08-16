CREATE TYPE "RepositoryAliasKind" AS ENUM ('CANONICAL', 'SYNONYM');

ALTER TABLE "Workspace" ADD COLUMN "registryRevision" INTEGER NOT NULL DEFAULT 1;
ALTER TABLE "LogicalRepository" ADD COLUMN "defaultBranch" TEXT;

CREATE TABLE "RepositoryAlias" (
  "id" UUID NOT NULL,
  "organizationId" UUID NOT NULL,
  "workspaceId" UUID NOT NULL,
  "repositoryId" UUID NOT NULL,
  "kind" "RepositoryAliasKind" NOT NULL,
  "alias" TEXT NOT NULL,
  "normalizedAlias" TEXT NOT NULL,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL,
  CONSTRAINT "RepositoryAlias_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "DeviceRepositoryLocation" (
  "id" UUID NOT NULL,
  "organizationId" UUID NOT NULL,
  "workspaceId" UUID NOT NULL,
  "membershipId" UUID NOT NULL,
  "deviceId" UUID NOT NULL,
  "repositoryId" UUID NOT NULL,
  "canonicalRepoPathHash" TEXT NOT NULL,
  "locationRevision" INTEGER NOT NULL DEFAULT 1,
  "observedAt" TIMESTAMP(3) NOT NULL,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL,
  CONSTRAINT "DeviceRepositoryLocation_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "RepositoryAlias_workspaceId_normalizedAlias_key" ON "RepositoryAlias"("workspaceId", "normalizedAlias");
CREATE UNIQUE INDEX "RepositoryAlias_one_canonical_per_repository" ON "RepositoryAlias"("workspaceId", "repositoryId") WHERE "kind" = 'CANONICAL';
CREATE INDEX "RepositoryAlias_workspaceId_repositoryId_kind_idx" ON "RepositoryAlias"("workspaceId", "repositoryId", "kind");
CREATE UNIQUE INDEX "DeviceRepositoryLocation_deviceId_repositoryId_key" ON "DeviceRepositoryLocation"("deviceId", "repositoryId");
CREATE INDEX "DeviceRepositoryLocation_workspaceId_membershipId_repositoryId_idx" ON "DeviceRepositoryLocation"("workspaceId", "membershipId", "repositoryId");

ALTER TABLE "RepositoryAlias"
  ADD CONSTRAINT "RepositoryAlias_organizationId_fkey" FOREIGN KEY ("organizationId") REFERENCES "Organization"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
  ADD CONSTRAINT "RepositoryAlias_workspace_scope_fkey" FOREIGN KEY ("workspaceId", "organizationId") REFERENCES "Workspace"("id", "organizationId") ON DELETE RESTRICT ON UPDATE CASCADE,
  ADD CONSTRAINT "RepositoryAlias_repository_scope_fkey" FOREIGN KEY ("repositoryId", "organizationId", "workspaceId") REFERENCES "LogicalRepository"("id", "organizationId", "workspaceId") ON DELETE RESTRICT ON UPDATE CASCADE;

ALTER TABLE "DeviceRepositoryLocation"
  ADD CONSTRAINT "DeviceRepositoryLocation_organizationId_fkey" FOREIGN KEY ("organizationId") REFERENCES "Organization"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
  ADD CONSTRAINT "DeviceRepositoryLocation_workspace_scope_fkey" FOREIGN KEY ("workspaceId", "organizationId") REFERENCES "Workspace"("id", "organizationId") ON DELETE RESTRICT ON UPDATE CASCADE,
  ADD CONSTRAINT "DeviceRepositoryLocation_membership_scope_fkey" FOREIGN KEY ("membershipId", "workspaceId") REFERENCES "Membership"("id", "workspaceId") ON DELETE RESTRICT ON UPDATE CASCADE,
  ADD CONSTRAINT "DeviceRepositoryLocation_device_scope_fkey" FOREIGN KEY ("deviceId", "organizationId", "workspaceId") REFERENCES "Device"("id", "organizationId", "workspaceId") ON DELETE RESTRICT ON UPDATE CASCADE,
  ADD CONSTRAINT "DeviceRepositoryLocation_repository_scope_fkey" FOREIGN KEY ("repositoryId", "organizationId", "workspaceId") REFERENCES "LogicalRepository"("id", "organizationId", "workspaceId") ON DELETE RESTRICT ON UPDATE CASCADE;
