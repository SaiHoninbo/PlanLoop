CREATE TYPE "GoalVersionStatus" AS ENUM ('DRAFT', 'ACTIVE', 'SUPERSEDED', 'ARCHIVED');

CREATE TABLE "Goal" (
  "id" UUID NOT NULL,
  "organizationId" UUID NOT NULL,
  "workspaceId" UUID NOT NULL,
  "codexGoalId" TEXT NOT NULL,
  "status" TEXT NOT NULL DEFAULT 'ACTIVE',
  "createdByUserId" UUID NOT NULL,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL,
  CONSTRAINT "Goal_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "GoalVersion" (
  "id" UUID NOT NULL,
  "organizationId" UUID NOT NULL,
  "workspaceId" UUID NOT NULL,
  "goalId" UUID NOT NULL,
  "version" INTEGER NOT NULL,
  "status" "GoalVersionStatus" NOT NULL DEFAULT 'DRAFT',
  "contractPayload" JSONB NOT NULL,
  "contractDigest" TEXT NOT NULL,
  "contractSchemaVersion" INTEGER NOT NULL,
  "createdByUserId" UUID NOT NULL,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL,
  CONSTRAINT "GoalVersion_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "GoalRepoBinding" (
  "id" UUID NOT NULL,
  "organizationId" UUID NOT NULL,
  "workspaceId" UUID NOT NULL,
  "sessionId" UUID NOT NULL,
  "goalId" UUID NOT NULL,
  "goalVersionId" UUID NOT NULL,
  "goalVersion" INTEGER NOT NULL,
  "legacyActiveGoalRef" TEXT NOT NULL,
  "repositoryId" UUID NOT NULL,
  "canonicalRemoteIdentity" TEXT NOT NULL,
  "branch" TEXT NOT NULL,
  "inheritedHead" TEXT NOT NULL,
  "inheritedStatusDigest" TEXT NOT NULL,
  "authorityRevision" INTEGER NOT NULL,
  "boundAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "boundByUserId" UUID NOT NULL,
  CONSTRAINT "GoalRepoBinding_pkey" PRIMARY KEY ("id")
);

ALTER TABLE "ControlSession"
  ADD COLUMN "currentGoalRepoBindingId" UUID,
  ADD COLUMN "currentGoalRepoBindingOrganizationId" UUID,
  ADD COLUMN "currentGoalRepoBindingWorkspaceId" UUID;

CREATE UNIQUE INDEX "Goal_codexGoalId_key" ON "Goal"("codexGoalId");
CREATE UNIQUE INDEX "Goal_id_organizationId_workspaceId_key" ON "Goal"("id", "organizationId", "workspaceId");
CREATE INDEX "Goal_workspaceId_status_idx" ON "Goal"("workspaceId", "status");
CREATE UNIQUE INDEX "GoalVersion_goalId_version_key" ON "GoalVersion"("goalId", "version");
CREATE UNIQUE INDEX "GoalVersion_one_active_per_goal" ON "GoalVersion"("goalId") WHERE "status" = 'ACTIVE';
CREATE UNIQUE INDEX "GoalVersion_id_organizationId_workspaceId_key" ON "GoalVersion"("id", "organizationId", "workspaceId");
CREATE INDEX "GoalVersion_workspaceId_status_idx" ON "GoalVersion"("workspaceId", "status");
CREATE UNIQUE INDEX "GoalRepoBinding_id_organizationId_workspaceId_key" ON "GoalRepoBinding"("id", "organizationId", "workspaceId");
CREATE UNIQUE INDEX "GoalRepoBinding_goalVersionId_key" ON "GoalRepoBinding"("goalVersionId");
CREATE INDEX "GoalRepoBinding_sessionId_boundAt_idx" ON "GoalRepoBinding"("sessionId", "boundAt");
CREATE INDEX "GoalRepoBinding_workspaceId_sessionId_boundAt_idx" ON "GoalRepoBinding"("workspaceId", "sessionId", "boundAt");
CREATE UNIQUE INDEX "ControlSession_id_organizationId_workspaceId_key" ON "ControlSession"("id", "organizationId", "workspaceId");
CREATE UNIQUE INDEX "ControlSession_currentGoalRepoBinding_scope_key" ON "ControlSession"("currentGoalRepoBindingId", "currentGoalRepoBindingOrganizationId", "currentGoalRepoBindingWorkspaceId");
CREATE INDEX "ControlSession_currentGoalRepoBindingId_idx" ON "ControlSession"("currentGoalRepoBindingId");

ALTER TABLE "Goal"
  ADD CONSTRAINT "Goal_organizationId_fkey" FOREIGN KEY ("organizationId") REFERENCES "Organization"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
  ADD CONSTRAINT "Goal_workspaceId_organizationId_fkey" FOREIGN KEY ("workspaceId", "organizationId") REFERENCES "Workspace"("id", "organizationId") ON DELETE RESTRICT ON UPDATE CASCADE,
  ADD CONSTRAINT "Goal_createdByUserId_fkey" FOREIGN KEY ("createdByUserId") REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

ALTER TABLE "GoalVersion"
  ADD CONSTRAINT "GoalVersion_goal_scope_fkey" FOREIGN KEY ("goalId", "organizationId", "workspaceId") REFERENCES "Goal"("id", "organizationId", "workspaceId") ON DELETE RESTRICT ON UPDATE CASCADE,
  ADD CONSTRAINT "GoalVersion_createdByUserId_fkey" FOREIGN KEY ("createdByUserId") REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

ALTER TABLE "GoalRepoBinding"
  ADD CONSTRAINT "GoalRepoBinding_organizationId_fkey" FOREIGN KEY ("organizationId") REFERENCES "Organization"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
  ADD CONSTRAINT "GoalRepoBinding_workspace_scope_fkey" FOREIGN KEY ("workspaceId", "organizationId") REFERENCES "Workspace"("id", "organizationId") ON DELETE RESTRICT ON UPDATE CASCADE,
  ADD CONSTRAINT "GoalRepoBinding_session_scope_fkey" FOREIGN KEY ("sessionId", "organizationId", "workspaceId") REFERENCES "ControlSession"("id", "organizationId", "workspaceId") ON DELETE RESTRICT ON UPDATE CASCADE,
  ADD CONSTRAINT "GoalRepoBinding_goal_scope_fkey" FOREIGN KEY ("goalId", "organizationId", "workspaceId") REFERENCES "Goal"("id", "organizationId", "workspaceId") ON DELETE RESTRICT ON UPDATE CASCADE,
  ADD CONSTRAINT "GoalRepoBinding_version_scope_fkey" FOREIGN KEY ("goalVersionId", "organizationId", "workspaceId") REFERENCES "GoalVersion"("id", "organizationId", "workspaceId") ON DELETE RESTRICT ON UPDATE CASCADE,
  ADD CONSTRAINT "GoalRepoBinding_repository_scope_fkey" FOREIGN KEY ("repositoryId", "organizationId", "workspaceId") REFERENCES "LogicalRepository"("id", "organizationId", "workspaceId") ON DELETE RESTRICT ON UPDATE CASCADE,
  ADD CONSTRAINT "GoalRepoBinding_boundByUserId_fkey" FOREIGN KEY ("boundByUserId") REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

ALTER TABLE "ControlSession"
  ADD CONSTRAINT "ControlSession_currentGoalRepoBinding_scope_fkey" FOREIGN KEY ("currentGoalRepoBindingId", "currentGoalRepoBindingOrganizationId", "currentGoalRepoBindingWorkspaceId") REFERENCES "GoalRepoBinding"("id", "organizationId", "workspaceId") ON DELETE SET NULL ON UPDATE CASCADE;
