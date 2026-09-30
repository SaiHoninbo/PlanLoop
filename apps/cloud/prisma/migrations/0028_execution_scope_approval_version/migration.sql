-- Frozen human-approved filesystem mutation scope and canonical plan snapshot.
-- This is a single authority artifact; it does not introduce PlanVersion or
-- ExecutionRun tables.

CREATE TYPE "ExecutionScopeApprovalStatus" AS ENUM ('ACTIVE', 'SUPERSEDED');

-- Composite keys let the scope record enforce that its GoalVersion and
-- GoalRepoBinding belong to the same Goal and authority scope.
CREATE UNIQUE INDEX "GoalVersion_scope_approval_identity_key"
  ON "GoalVersion"("id", "organizationId", "workspaceId", "goalId");
CREATE UNIQUE INDEX "GoalRepoBinding_scope_approval_identity_key"
  ON "GoalRepoBinding"("id", "organizationId", "workspaceId", "goalId", "goalVersionId");

CREATE TABLE "ExecutionScopeApprovalVersion" (
  "id" UUID NOT NULL,
  "organizationId" UUID NOT NULL,
  "workspaceId" UUID NOT NULL,
  "goalId" UUID NOT NULL,
  "goalVersionId" UUID NOT NULL,
  "repositoryBindingId" UUID NOT NULL,
  "planVersionId" UUID NOT NULL,
  "planPayload" JSONB NOT NULL,
  "planDigest" TEXT NOT NULL,
  "scopeVersion" INTEGER NOT NULL,
  "allowedRelativePaths" TEXT[] NOT NULL,
  "scopeDigest" TEXT NOT NULL,
  "status" "ExecutionScopeApprovalStatus" NOT NULL DEFAULT 'ACTIVE',
  "approvedByUserId" UUID NOT NULL,
  "approvedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "ExecutionScopeApprovalVersion_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "ExecutionScopeApprovalVersion_plan_payload_check"
    CHECK (jsonb_typeof("planPayload") = 'object'),
  CONSTRAINT "ExecutionScopeApprovalVersion_plan_digest_check"
    CHECK ("planDigest" ~ '^[0-9a-f]{64}$'),
  CONSTRAINT "ExecutionScopeApprovalVersion_scope_digest_check"
    CHECK ("scopeDigest" ~ '^[0-9a-f]{64}$'),
  CONSTRAINT "ExecutionScopeApprovalVersion_scope_version_check"
    CHECK ("scopeVersion" > 0),
  CONSTRAINT "ExecutionScopeApprovalVersion_paths_check"
    CHECK (cardinality("allowedRelativePaths") > 0 AND array_position("allowedRelativePaths", '') IS NULL),
  CONSTRAINT "ExecutionScopeApprovalVersion_organization_fk"
    FOREIGN KEY ("organizationId") REFERENCES "Organization"("id") ON DELETE RESTRICT ON UPDATE RESTRICT,
  CONSTRAINT "ExecutionScopeApprovalVersion_workspace_scope_fk"
    FOREIGN KEY ("workspaceId", "organizationId") REFERENCES "Workspace"("id", "organizationId") ON DELETE RESTRICT ON UPDATE RESTRICT,
  CONSTRAINT "ExecutionScopeApprovalVersion_goal_scope_fk"
    FOREIGN KEY ("goalId", "organizationId", "workspaceId") REFERENCES "Goal"("id", "organizationId", "workspaceId") ON DELETE RESTRICT ON UPDATE RESTRICT,
  CONSTRAINT "ExecutionScopeApprovalVersion_goal_version_fk"
    FOREIGN KEY ("goalVersionId", "organizationId", "workspaceId", "goalId") REFERENCES "GoalVersion"("id", "organizationId", "workspaceId", "goalId") ON DELETE RESTRICT ON UPDATE RESTRICT,
  CONSTRAINT "ExecutionScopeApprovalVersion_repository_binding_fk"
    FOREIGN KEY ("repositoryBindingId", "organizationId", "workspaceId", "goalId", "goalVersionId") REFERENCES "GoalRepoBinding"("id", "organizationId", "workspaceId", "goalId", "goalVersionId") ON DELETE RESTRICT ON UPDATE RESTRICT,
  CONSTRAINT "ExecutionScopeApprovalVersion_approver_fk"
    FOREIGN KEY ("approvedByUserId") REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE RESTRICT
);

CREATE UNIQUE INDEX "ExecutionScopeApprovalVersion_id_scope_key"
  ON "ExecutionScopeApprovalVersion"("id", "organizationId", "workspaceId");
CREATE UNIQUE INDEX "ExecutionScopeApprovalVersion_plan_version_id_key"
  ON "ExecutionScopeApprovalVersion"("planVersionId");
CREATE UNIQUE INDEX "ExecutionScopeApprovalVersion_binding_version_key"
  ON "ExecutionScopeApprovalVersion"("repositoryBindingId", "scopeVersion");
CREATE UNIQUE INDEX "ExecutionScopeApprovalVersion_one_active_per_binding_key"
  ON "ExecutionScopeApprovalVersion"("repositoryBindingId")
  WHERE "status" = 'ACTIVE';
CREATE INDEX "ExecutionScopeApprovalVersion_scope_lookup_idx"
  ON "ExecutionScopeApprovalVersion"("organizationId", "workspaceId", "goalId", "repositoryBindingId", "status");

CREATE FUNCTION "planloop_reject_execution_scope_approval_mutation"()
RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'execution scope approval records cannot be deleted';
  END IF;

  IF OLD."status" <> 'ACTIVE' OR NEW."status" <> 'SUPERSEDED' THEN
    RAISE EXCEPTION 'execution scope approval status may only transition ACTIVE to SUPERSEDED';
  END IF;

  IF ROW(
    NEW."id", NEW."organizationId", NEW."workspaceId", NEW."goalId",
    NEW."goalVersionId", NEW."repositoryBindingId", NEW."planVersionId",
    NEW."planPayload", NEW."planDigest", NEW."scopeVersion",
    NEW."allowedRelativePaths", NEW."scopeDigest", NEW."approvedByUserId",
    NEW."approvedAt", NEW."createdAt"
  ) IS DISTINCT FROM ROW(
    OLD."id", OLD."organizationId", OLD."workspaceId", OLD."goalId",
    OLD."goalVersionId", OLD."repositoryBindingId", OLD."planVersionId",
    OLD."planPayload", OLD."planDigest", OLD."scopeVersion",
    OLD."allowedRelativePaths", OLD."scopeDigest", OLD."approvedByUserId",
    OLD."approvedAt", OLD."createdAt"
  ) THEN
    RAISE EXCEPTION 'execution scope approval content is immutable';
  END IF;

  RETURN NEW;
END;
$$;

CREATE TRIGGER "ExecutionScopeApprovalVersion_immutable_content_trigger"
  BEFORE UPDATE OR DELETE ON "ExecutionScopeApprovalVersion"
  FOR EACH ROW EXECUTE FUNCTION "planloop_reject_execution_scope_approval_mutation"();
