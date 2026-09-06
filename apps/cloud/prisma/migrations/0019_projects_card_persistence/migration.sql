CREATE TABLE "Project" (
  "id" UUID NOT NULL,
  "organizationId" UUID NOT NULL,
  "workspaceId" UUID NOT NULL,
  "name" TEXT NOT NULL,
  "createdByUserId" UUID NOT NULL,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL,
  CONSTRAINT "Project_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "ProjectCard" (
  "id" UUID NOT NULL,
  "organizationId" UUID NOT NULL,
  "workspaceId" UUID NOT NULL,
  "projectId" UUID NOT NULL,
  "title" TEXT NOT NULL,
  "createdByUserId" UUID NOT NULL,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL,
  "deletedAt" TIMESTAMP(3),
  CONSTRAINT "ProjectCard_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "Project_id_organizationId_workspaceId_key"
  ON "Project"("id", "organizationId", "workspaceId");
CREATE INDEX "Project_workspaceId_createdAt_idx"
  ON "Project"("workspaceId", "createdAt");
CREATE INDEX "ProjectCard_projectId_workspaceId_deletedAt_createdAt_idx"
  ON "ProjectCard"("projectId", "workspaceId", "deletedAt", "createdAt");
CREATE INDEX "ProjectCard_workspaceId_createdByUserId_deletedAt_idx"
  ON "ProjectCard"("workspaceId", "createdByUserId", "deletedAt");

ALTER TABLE "Project"
  ADD CONSTRAINT "Project_organizationId_fkey"
    FOREIGN KEY ("organizationId") REFERENCES "Organization"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
  ADD CONSTRAINT "Project_workspaceId_organizationId_fkey"
    FOREIGN KEY ("workspaceId", "organizationId") REFERENCES "Workspace"("id", "organizationId") ON DELETE RESTRICT ON UPDATE CASCADE,
  ADD CONSTRAINT "Project_createdByUserId_fkey"
    FOREIGN KEY ("createdByUserId") REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

ALTER TABLE "ProjectCard"
  ADD CONSTRAINT "ProjectCard_organizationId_fkey"
    FOREIGN KEY ("organizationId") REFERENCES "Organization"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
  ADD CONSTRAINT "ProjectCard_workspaceId_organizationId_fkey"
    FOREIGN KEY ("workspaceId", "organizationId") REFERENCES "Workspace"("id", "organizationId") ON DELETE RESTRICT ON UPDATE CASCADE,
  ADD CONSTRAINT "ProjectCard_projectId_organizationId_workspaceId_fkey"
    FOREIGN KEY ("projectId", "organizationId", "workspaceId") REFERENCES "Project"("id", "organizationId", "workspaceId") ON DELETE RESTRICT ON UPDATE CASCADE,
  ADD CONSTRAINT "ProjectCard_createdByUserId_fkey"
    FOREIGN KEY ("createdByUserId") REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
