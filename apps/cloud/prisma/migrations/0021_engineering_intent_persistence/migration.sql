-- Additive P2 persistence for the pre-Goal Engineering Intent lifecycle.
-- No historical backfill, Goal/Session/Audit rewrites, or production data
-- mutation is performed by this candidate migration.

CREATE TABLE "EngineeringIntent" (
  "id" TEXT NOT NULL,
  "organizationId" UUID NOT NULL,
  "workspaceId" UUID NOT NULL,
  "currentRevision" INTEGER NOT NULL,
  "currentState" TEXT NOT NULL,
  "goalId" UUID,
  "createdByUserId" UUID NOT NULL,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL,
  CONSTRAINT "EngineeringIntent_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "EngineeringIntent_revision_check" CHECK ("currentRevision" > 0),
  CONSTRAINT "EngineeringIntent_state_check" CHECK ("currentState" IN ('INTENT_DRAFT', 'NEEDS_ENGINEERING_READBACK', 'NEEDS_HUMAN_DECISION', 'INTENT_READY')),
  CONSTRAINT "EngineeringIntent_scope_fk" FOREIGN KEY ("organizationId") REFERENCES "Organization"("id") ON DELETE RESTRICT ON UPDATE RESTRICT,
  CONSTRAINT "EngineeringIntent_workspace_scope_fk" FOREIGN KEY ("workspaceId", "organizationId") REFERENCES "Workspace"("id", "organizationId") ON DELETE RESTRICT ON UPDATE RESTRICT,
  CONSTRAINT "EngineeringIntent_goal_scope_fk" FOREIGN KEY ("goalId", "organizationId", "workspaceId") REFERENCES "Goal"("id", "organizationId", "workspaceId") ON DELETE RESTRICT ON UPDATE RESTRICT,
  CONSTRAINT "EngineeringIntent_actor_fk" FOREIGN KEY ("createdByUserId") REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE RESTRICT
);

CREATE UNIQUE INDEX "EngineeringIntent_id_scope_key" ON "EngineeringIntent"("id", "organizationId", "workspaceId");
CREATE INDEX "EngineeringIntent_workspace_state_updated_idx" ON "EngineeringIntent"("workspaceId", "currentState", "updatedAt");
CREATE INDEX "EngineeringIntent_goal_scope_idx" ON "EngineeringIntent"("goalId", "organizationId", "workspaceId");

CREATE TABLE "EngineeringIntentRevision" (
  "id" TEXT NOT NULL,
  "intentId" TEXT NOT NULL,
  "organizationId" UUID NOT NULL,
  "workspaceId" UUID NOT NULL,
  "revisionNumber" INTEGER NOT NULL,
  "payload" JSONB NOT NULL,
  "payloadDigest" TEXT NOT NULL,
  "reason" TEXT NOT NULL,
  "recordedByUserId" UUID NOT NULL,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "EngineeringIntentRevision_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "EngineeringIntentRevision_version_check" CHECK ("revisionNumber" > 0),
  CONSTRAINT "EngineeringIntentRevision_digest_check" CHECK ("payloadDigest" ~ '^[0-9a-f]{64}$'),
  CONSTRAINT "EngineeringIntentRevision_scope_fk" FOREIGN KEY ("organizationId") REFERENCES "Organization"("id") ON DELETE RESTRICT ON UPDATE RESTRICT,
  CONSTRAINT "EngineeringIntentRevision_workspace_scope_fk" FOREIGN KEY ("workspaceId", "organizationId") REFERENCES "Workspace"("id", "organizationId") ON DELETE RESTRICT ON UPDATE RESTRICT,
  CONSTRAINT "EngineeringIntentRevision_intent_scope_fk" FOREIGN KEY ("intentId", "organizationId", "workspaceId") REFERENCES "EngineeringIntent"("id", "organizationId", "workspaceId") ON DELETE RESTRICT ON UPDATE RESTRICT,
  CONSTRAINT "EngineeringIntentRevision_actor_fk" FOREIGN KEY ("recordedByUserId") REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE RESTRICT
);

CREATE UNIQUE INDEX "EngineeringIntentRevision_id_scope_key" ON "EngineeringIntentRevision"("id", "organizationId", "workspaceId");
CREATE UNIQUE INDEX "EngineeringIntentRevision_version_key" ON "EngineeringIntentRevision"("intentId", "revisionNumber");
CREATE INDEX "EngineeringIntentRevision_scope_created_idx" ON "EngineeringIntentRevision"("organizationId", "workspaceId", "createdAt");

CREATE FUNCTION "reject_engineering_intent_revision_mutation"()
RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
  RAISE EXCEPTION 'EngineeringIntentRevision rows are immutable' USING ERRCODE = '55000';
END;
$$;

CREATE TRIGGER "EngineeringIntentRevision_immutable_guard"
BEFORE UPDATE OR DELETE ON "EngineeringIntentRevision"
FOR EACH ROW EXECUTE FUNCTION "reject_engineering_intent_revision_mutation"();
