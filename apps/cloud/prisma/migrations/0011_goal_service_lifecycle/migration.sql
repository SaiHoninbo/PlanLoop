-- PlanLoop runtime lifecycle. GoalVersionStatus remains DRAFT/ACTIVE/SUPERSEDED/ARCHIVED.
ALTER TABLE "Goal"
  ADD COLUMN "runtimeDisposition" TEXT,
  ADD CONSTRAINT "Goal_runtime_disposition_check" CHECK ("runtimeDisposition" IS NULL OR "runtimeDisposition" = 'BLOCKED_MATERIAL');

CREATE TABLE "GoalLifecycleDisposition" (
  "id" UUID NOT NULL,
  "organizationId" UUID NOT NULL,
  "workspaceId" UUID NOT NULL,
  "goalId" UUID NOT NULL,
  "disposition" TEXT NOT NULL,
  "providerState" TEXT NOT NULL,
  "providerGoalId" TEXT NOT NULL,
  "providerThreadId" TEXT NOT NULL,
  "providerThreadReusable" BOOLEAN NOT NULL DEFAULT false,
  "actorUserId" UUID NOT NULL,
  "reason" TEXT NOT NULL,
  "idempotencyKey" TEXT NOT NULL,
  "requestDigest" TEXT NOT NULL,
  "terminalAt" TIMESTAMP(3) NOT NULL,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "GoalLifecycleDisposition_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "GoalLifecycleDisposition_terminal_values_check" CHECK ("disposition" = 'BLOCKED_MATERIAL' AND "providerState" = 'BLOCKED' AND "providerThreadReusable" = false)
);

CREATE TABLE "GoalSuccession" (
  "id" UUID NOT NULL,
  "organizationId" UUID NOT NULL,
  "workspaceId" UUID NOT NULL,
  "predecessorGoalId" UUID NOT NULL,
  "successorGoalId" UUID NOT NULL,
  "predecessorDispositionId" UUID NOT NULL,
  "predecessorDispositionOrganizationId" UUID NOT NULL,
  "predecessorDispositionWorkspaceId" UUID NOT NULL,
  "predecessorProviderGoalId" TEXT NOT NULL,
  "predecessorProviderThreadId" TEXT NOT NULL,
  "successorProviderGoalId" TEXT NOT NULL,
  "successorProviderThreadId" TEXT NOT NULL,
  "successorProviderState" TEXT NOT NULL,
  "actorUserId" UUID NOT NULL,
  "reason" TEXT NOT NULL,
  "idempotencyKey" TEXT NOT NULL,
  "requestDigest" TEXT NOT NULL,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "GoalSuccession_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "GoalSuccession_distinct_goals_check" CHECK ("predecessorGoalId" <> "successorGoalId"),
  CONSTRAINT "GoalSuccession_distinct_provider_goal_check" CHECK ("predecessorProviderGoalId" <> "successorProviderGoalId"),
  CONSTRAINT "GoalSuccession_distinct_provider_thread_check" CHECK ("predecessorProviderThreadId" <> "successorProviderThreadId"),
  CONSTRAINT "GoalSuccession_successor_provider_state_check" CHECK ("successorProviderState" = 'ACTIVE')
);

CREATE TABLE "ProviderThreadBinding" (
  "id" UUID NOT NULL,
  "organizationId" UUID NOT NULL,
  "workspaceId" UUID NOT NULL,
  "goalId" UUID NOT NULL,
  "providerGoalId" TEXT NOT NULL,
  "providerThreadId" TEXT NOT NULL,
  "reusable" BOOLEAN NOT NULL DEFAULT true,
  "terminalDisposition" TEXT,
  "terminalAt" TIMESTAMP(3),
  "actorUserId" UUID NOT NULL,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL,
  CONSTRAINT "ProviderThreadBinding_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "GoalLifecycleDisposition_goal_scope_key"
  ON "GoalLifecycleDisposition"("goalId", "organizationId", "workspaceId");
CREATE UNIQUE INDEX "GoalLifecycleDisposition_id_organizationId_workspaceId_key"
  ON "GoalLifecycleDisposition"("id", "organizationId", "workspaceId");
CREATE UNIQUE INDEX "GoalLifecycleDisposition_idempotency_key"
  ON "GoalLifecycleDisposition"("goalId", "organizationId", "workspaceId", "idempotencyKey");
CREATE INDEX "GoalLifecycleDisposition_provider_idx"
  ON "GoalLifecycleDisposition"("providerGoalId", "providerThreadId");

CREATE UNIQUE INDEX "GoalSuccession_predecessor_scope_key"
  ON "GoalSuccession"("predecessorGoalId", "organizationId", "workspaceId");
CREATE UNIQUE INDEX "GoalSuccession_id_organizationId_workspaceId_key"
  ON "GoalSuccession"("id", "organizationId", "workspaceId");
CREATE UNIQUE INDEX "GoalSuccession_predecessorDisposition_scope_key"
  ON "GoalSuccession"("predecessorDispositionId", "predecessorDispositionOrganizationId", "predecessorDispositionWorkspaceId");
CREATE UNIQUE INDEX "GoalSuccession_successor_scope_key"
  ON "GoalSuccession"("successorGoalId", "organizationId", "workspaceId");
CREATE UNIQUE INDEX "GoalSuccession_successor_provider_goal_key"
  ON "GoalSuccession"("successorProviderGoalId");
CREATE UNIQUE INDEX "GoalSuccession_successor_provider_thread_key"
  ON "GoalSuccession"("successorProviderThreadId");
CREATE UNIQUE INDEX "GoalSuccession_idempotency_key"
  ON "GoalSuccession"("predecessorGoalId", "organizationId", "workspaceId", "idempotencyKey");
CREATE INDEX "GoalSuccession_workspace_predecessor_idx"
  ON "GoalSuccession"("workspaceId", "predecessorGoalId");

CREATE UNIQUE INDEX "ProviderThreadBinding_provider_goal_key"
  ON "ProviderThreadBinding"("providerGoalId");
CREATE UNIQUE INDEX "ProviderThreadBinding_provider_thread_key"
  ON "ProviderThreadBinding"("providerThreadId");
CREATE INDEX "ProviderThreadBinding_workspace_goal_reusable_idx"
  ON "ProviderThreadBinding"("workspaceId", "goalId", "reusable");

ALTER TABLE "GoalLifecycleDisposition"
  ADD CONSTRAINT "GoalLifecycleDisposition_organization_fkey" FOREIGN KEY ("organizationId") REFERENCES "Organization"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
  ADD CONSTRAINT "GoalLifecycleDisposition_workspace_scope_fkey" FOREIGN KEY ("workspaceId", "organizationId") REFERENCES "Workspace"("id", "organizationId") ON DELETE RESTRICT ON UPDATE CASCADE,
  ADD CONSTRAINT "GoalLifecycleDisposition_goal_scope_fkey" FOREIGN KEY ("goalId", "organizationId", "workspaceId") REFERENCES "Goal"("id", "organizationId", "workspaceId") ON DELETE RESTRICT ON UPDATE CASCADE,
  ADD CONSTRAINT "GoalLifecycleDisposition_actor_fkey" FOREIGN KEY ("actorUserId") REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

ALTER TABLE "GoalSuccession"
  ADD CONSTRAINT "GoalSuccession_organization_fkey" FOREIGN KEY ("organizationId") REFERENCES "Organization"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
  ADD CONSTRAINT "GoalSuccession_workspace_scope_fkey" FOREIGN KEY ("workspaceId", "organizationId") REFERENCES "Workspace"("id", "organizationId") ON DELETE RESTRICT ON UPDATE CASCADE,
  ADD CONSTRAINT "GoalSuccession_predecessor_goal_scope_fkey" FOREIGN KEY ("predecessorGoalId", "organizationId", "workspaceId") REFERENCES "Goal"("id", "organizationId", "workspaceId") ON DELETE RESTRICT ON UPDATE CASCADE,
  ADD CONSTRAINT "GoalSuccession_successor_goal_scope_fkey" FOREIGN KEY ("successorGoalId", "organizationId", "workspaceId") REFERENCES "Goal"("id", "organizationId", "workspaceId") ON DELETE RESTRICT ON UPDATE CASCADE,
  ADD CONSTRAINT "GoalSuccession_disposition_scope_fkey" FOREIGN KEY ("predecessorDispositionId", "predecessorDispositionOrganizationId", "predecessorDispositionWorkspaceId") REFERENCES "GoalLifecycleDisposition"("id", "organizationId", "workspaceId") ON DELETE RESTRICT ON UPDATE CASCADE,
  ADD CONSTRAINT "GoalSuccession_actor_fkey" FOREIGN KEY ("actorUserId") REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

ALTER TABLE "ProviderThreadBinding"
  ADD CONSTRAINT "ProviderThreadBinding_organization_fkey" FOREIGN KEY ("organizationId") REFERENCES "Organization"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
  ADD CONSTRAINT "ProviderThreadBinding_workspace_scope_fkey" FOREIGN KEY ("workspaceId", "organizationId") REFERENCES "Workspace"("id", "organizationId") ON DELETE RESTRICT ON UPDATE CASCADE,
  ADD CONSTRAINT "ProviderThreadBinding_goal_scope_fkey" FOREIGN KEY ("goalId", "organizationId", "workspaceId") REFERENCES "Goal"("id", "organizationId", "workspaceId") ON DELETE RESTRICT ON UPDATE CASCADE,
  ADD CONSTRAINT "ProviderThreadBinding_actor_fkey" FOREIGN KEY ("actorUserId") REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

ALTER TABLE "ProviderThreadBinding"
  ADD CONSTRAINT "ProviderThreadBinding_terminal_consistency_check" CHECK ("reusable" = true OR ("terminalDisposition" IS NOT NULL AND "terminalAt" IS NOT NULL));
