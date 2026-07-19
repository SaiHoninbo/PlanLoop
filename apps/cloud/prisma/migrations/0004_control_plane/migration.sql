CREATE TYPE "LogicalRepositoryStatus" AS ENUM ('ACTIVE', 'INACTIVE');
CREATE TYPE "ControlSessionStatus" AS ENUM ('ACTIVE', 'CLOSED');

CREATE TABLE "LogicalRepository" (
  "id" UUID NOT NULL,
  "organizationId" UUID NOT NULL,
  "workspaceId" UUID NOT NULL,
  "logicalKey" TEXT NOT NULL,
  "displayName" TEXT NOT NULL,
  "normalizedRemoteIdentity" TEXT,
  "status" "LogicalRepositoryStatus" NOT NULL DEFAULT 'ACTIVE',
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL,
  CONSTRAINT "LogicalRepository_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "ControlSession" (
  "id" UUID NOT NULL,
  "organizationId" UUID NOT NULL,
  "workspaceId" UUID NOT NULL,
  "deviceId" UUID NOT NULL,
  "repositoryId" UUID,
  "activeGoalRef" TEXT,
  "authorityRevision" INTEGER NOT NULL DEFAULT 1,
  "status" "ControlSessionStatus" NOT NULL DEFAULT 'ACTIVE',
  "createdByUserId" UUID,
  "closedAt" TIMESTAMP(3),
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL,
  CONSTRAINT "ControlSession_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "ReadonlyCapability" (
  "id" UUID NOT NULL,
  "sessionId" UUID NOT NULL,
  "workspaceId" UUID NOT NULL,
  "deviceId" UUID NOT NULL,
  "repositoryId" UUID NOT NULL,
  "activeGoalRef" TEXT NOT NULL,
  "authorityRevision" INTEGER NOT NULL,
  "tokenHash" TEXT NOT NULL,
  "scope" TEXT[] NOT NULL,
  "expiresAt" TIMESTAMP(3) NOT NULL,
  "revokedAt" TIMESTAMP(3),
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "ReadonlyCapability_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "LogicalRepository_workspaceId_logicalKey_key" ON "LogicalRepository"("workspaceId", "logicalKey");
CREATE INDEX "LogicalRepository_organizationId_workspaceId_status_idx" ON "LogicalRepository"("organizationId", "workspaceId", "status");
CREATE INDEX "ControlSession_workspaceId_status_idx" ON "ControlSession"("workspaceId", "status");
CREATE INDEX "ControlSession_deviceId_status_idx" ON "ControlSession"("deviceId", "status");
CREATE UNIQUE INDEX "ReadonlyCapability_tokenHash_key" ON "ReadonlyCapability"("tokenHash");
CREATE INDEX "ReadonlyCapability_sessionId_revokedAt_expiresAt_idx" ON "ReadonlyCapability"("sessionId", "revokedAt", "expiresAt");
CREATE INDEX "ReadonlyCapability_workspaceId_deviceId_repositoryId_idx" ON "ReadonlyCapability"("workspaceId", "deviceId", "repositoryId");

ALTER TABLE "LogicalRepository"
  ADD CONSTRAINT "LogicalRepository_organizationId_fkey"
    FOREIGN KEY ("organizationId") REFERENCES "Organization"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
  ADD CONSTRAINT "LogicalRepository_workspaceId_fkey"
    FOREIGN KEY ("workspaceId") REFERENCES "Workspace"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

ALTER TABLE "ControlSession"
  ADD CONSTRAINT "ControlSession_organizationId_fkey"
    FOREIGN KEY ("organizationId") REFERENCES "Organization"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
  ADD CONSTRAINT "ControlSession_workspaceId_fkey"
    FOREIGN KEY ("workspaceId") REFERENCES "Workspace"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
  ADD CONSTRAINT "ControlSession_deviceId_fkey"
    FOREIGN KEY ("deviceId") REFERENCES "Device"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
  ADD CONSTRAINT "ControlSession_repositoryId_fkey"
    FOREIGN KEY ("repositoryId") REFERENCES "LogicalRepository"("id") ON DELETE SET NULL ON UPDATE CASCADE,
  ADD CONSTRAINT "ControlSession_createdByUserId_fkey"
    FOREIGN KEY ("createdByUserId") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;

ALTER TABLE "ReadonlyCapability"
  ADD CONSTRAINT "ReadonlyCapability_sessionId_fkey"
    FOREIGN KEY ("sessionId") REFERENCES "ControlSession"("id") ON DELETE CASCADE ON UPDATE CASCADE,
  ADD CONSTRAINT "ReadonlyCapability_workspaceId_fkey"
    FOREIGN KEY ("workspaceId") REFERENCES "Workspace"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
  ADD CONSTRAINT "ReadonlyCapability_deviceId_fkey"
    FOREIGN KEY ("deviceId") REFERENCES "Device"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
  ADD CONSTRAINT "ReadonlyCapability_repositoryId_fkey"
    FOREIGN KEY ("repositoryId") REFERENCES "LogicalRepository"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
