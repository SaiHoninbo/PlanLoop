-- Phase B durable Goal Git custody authority reconciled with the accepted Phase A contract.
--
-- This migration is candidate-only and has no historical backfill. It is
-- intentionally the reconciled 0020 after canonical 0019_projects_card_persistence;
-- the isolated Phase B workspace originally numbered this migration 0019. The
-- evaluation payload preserves the
-- discriminated Phase A input and the decision payload preserves the pure
-- evaluator output. Neither grants Git mutation authority.

CREATE TABLE "GoalGitCustody" (
  "id" UUID NOT NULL,
  "organizationId" UUID NOT NULL,
  "workspaceId" UUID NOT NULL,
  "goalId" UUID NOT NULL,
  "repositoryId" UUID NOT NULL,
  "repositoryBindingId" UUID NOT NULL,
  "goalVersionId" UUID NOT NULL,
  "contractVersion" TEXT NOT NULL,
  "mode" TEXT NOT NULL,
  "custodyRevision" INTEGER,
  "acceptedIdentity" JSONB,
  "identityDigest" TEXT NOT NULL,
  "currentRevision" INTEGER NOT NULL DEFAULT 0,
  "currentState" TEXT,
  "currentDecisionDigest" TEXT,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL,
  CONSTRAINT "GoalGitCustody_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "GoalGitCustody_revision_check" CHECK ("currentRevision" >= 0),
  CONSTRAINT "GoalGitCustody_contract_check" CHECK ("contractVersion" = 'GOAL_GIT_CUSTODY_V1'),
  CONSTRAINT "GoalGitCustody_mode_check" CHECK ("mode" IN ('SOURCE_CHANGE', 'NO_SOURCE_CHANGE')),
  CONSTRAINT "GoalGitCustody_source_identity_check" CHECK (
    ("mode" = 'SOURCE_CHANGE' AND "custodyRevision" > 0 AND "acceptedIdentity" IS NOT NULL)
    OR ("mode" = 'NO_SOURCE_CHANGE' AND "custodyRevision" IS NULL AND "acceptedIdentity" IS NULL)
  ),
  CONSTRAINT "GoalGitCustody_identity_digest_check" CHECK ("identityDigest" ~ '^[0-9a-f]{64}$'),
  CONSTRAINT "GoalGitCustody_scope_fk" FOREIGN KEY ("organizationId") REFERENCES "Organization"("id") ON DELETE RESTRICT ON UPDATE RESTRICT,
  CONSTRAINT "GoalGitCustody_workspace_scope_fk" FOREIGN KEY ("workspaceId", "organizationId") REFERENCES "Workspace"("id", "organizationId") ON DELETE RESTRICT ON UPDATE RESTRICT,
  CONSTRAINT "GoalGitCustody_goal_scope_fk" FOREIGN KEY ("goalId", "organizationId", "workspaceId") REFERENCES "Goal"("id", "organizationId", "workspaceId") ON DELETE RESTRICT ON UPDATE RESTRICT,
  CONSTRAINT "GoalGitCustody_repository_scope_fk" FOREIGN KEY ("repositoryId", "organizationId", "workspaceId") REFERENCES "LogicalRepository"("id", "organizationId", "workspaceId") ON DELETE RESTRICT ON UPDATE RESTRICT,
  CONSTRAINT "GoalGitCustody_binding_scope_fk" FOREIGN KEY ("repositoryBindingId", "organizationId", "workspaceId") REFERENCES "GoalRepoBinding"("id", "organizationId", "workspaceId") ON DELETE RESTRICT ON UPDATE RESTRICT,
  CONSTRAINT "GoalGitCustody_version_scope_fk" FOREIGN KEY ("goalVersionId", "organizationId", "workspaceId") REFERENCES "GoalVersion"("id", "organizationId", "workspaceId") ON DELETE RESTRICT ON UPDATE RESTRICT
);

CREATE UNIQUE INDEX "GoalGitCustody_id_scope_key" ON "GoalGitCustody"("id", "organizationId", "workspaceId");
CREATE UNIQUE INDEX "GoalGitCustody_identity_key" ON "GoalGitCustody"("goalId", "organizationId", "workspaceId", "mode", "identityDigest");
CREATE INDEX "GoalGitCustody_goal_revision_idx" ON "GoalGitCustody"("goalId", "organizationId", "workspaceId", "currentRevision");
CREATE INDEX "GoalGitCustody_binding_idx" ON "GoalGitCustody"("repositoryBindingId", "organizationId", "workspaceId");

CREATE TABLE "GoalGitCustodyRevision" (
  "id" UUID NOT NULL,
  "custodyId" UUID NOT NULL,
  "organizationId" UUID NOT NULL,
  "workspaceId" UUID NOT NULL,
  "goalId" UUID NOT NULL,
  "revision" INTEGER NOT NULL,
  "contractVersion" TEXT NOT NULL,
  "mode" TEXT NOT NULL,
  "identityDigest" TEXT NOT NULL,
  "evaluation" JSONB NOT NULL,
  "evaluationDigest" TEXT NOT NULL,
  "state" TEXT NOT NULL,
  "commitEligible" BOOLEAN NOT NULL,
  "pushEligible" BOOLEAN NOT NULL,
  "sourceCustodyClosed" BOOLEAN NOT NULL,
  "retirementEligible" BOOLEAN NOT NULL,
  "successorAdmission" TEXT NOT NULL,
  "decision" JSONB NOT NULL,
  "decisionDigest" TEXT NOT NULL,
  "idempotencyKey" TEXT NOT NULL,
  "requestDigest" TEXT NOT NULL,
  "observedAt" TIMESTAMP(3) NOT NULL,
  "auditEventId" UUID NOT NULL,
  "writerLeaseAuditEventId" UUID,
  "recordedByUserId" UUID,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "GoalGitCustodyRevision_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "GoalGitCustodyRevision_version_check" CHECK ("revision" > 0),
  CONSTRAINT "GoalGitCustodyRevision_contract_check" CHECK ("contractVersion" = 'GOAL_GIT_CUSTODY_V1'),
  CONSTRAINT "GoalGitCustodyRevision_mode_check" CHECK ("mode" IN ('SOURCE_CHANGE', 'NO_SOURCE_CHANGE')),
  CONSTRAINT "GoalGitCustodyRevision_state_check" CHECK ("state" IN ('WORKING', 'CANDIDATE_ACCEPTED', 'COMMIT_ELIGIBLE', 'COMMITTED', 'PUSH_ELIGIBLE', 'PUSH_OBSERVED', 'INTEGRATION_PROVEN', 'SOURCE_CUSTODY_CLOSED', 'RETIREMENT_ELIGIBLE', 'RETIRED', 'RECONCILIATION_REQUIRED', 'CUSTODY_STALE')),
  CONSTRAINT "GoalGitCustodyRevision_admission_check" CHECK ("successorAdmission" IN ('ALLOWED', 'BLOCKED')),
  CONSTRAINT "GoalGitCustodyRevision_digest_check" CHECK (
    "identityDigest" ~ '^[0-9a-f]{64}$'
    AND "evaluationDigest" ~ '^[0-9a-f]{64}$'
    AND "decisionDigest" ~ '^[0-9a-f]{64}$'
    AND "requestDigest" ~ '^[0-9a-f]{64}$'
  ),
  CONSTRAINT "GoalGitCustodyRevision_scope_fk" FOREIGN KEY ("organizationId") REFERENCES "Organization"("id") ON DELETE RESTRICT ON UPDATE RESTRICT,
  CONSTRAINT "GoalGitCustodyRevision_workspace_scope_fk" FOREIGN KEY ("workspaceId", "organizationId") REFERENCES "Workspace"("id", "organizationId") ON DELETE RESTRICT ON UPDATE RESTRICT,
  CONSTRAINT "GoalGitCustodyRevision_goal_scope_fk" FOREIGN KEY ("goalId", "organizationId", "workspaceId") REFERENCES "Goal"("id", "organizationId", "workspaceId") ON DELETE RESTRICT ON UPDATE RESTRICT,
  CONSTRAINT "GoalGitCustodyRevision_custody_fk" FOREIGN KEY ("custodyId") REFERENCES "GoalGitCustody"("id") ON DELETE RESTRICT ON UPDATE RESTRICT,
  CONSTRAINT "GoalGitCustodyRevision_audit_fk" FOREIGN KEY ("auditEventId") REFERENCES "AuditEvent"("id") ON DELETE RESTRICT ON UPDATE RESTRICT,
  CONSTRAINT "GoalGitCustodyRevision_writer_audit_fk" FOREIGN KEY ("writerLeaseAuditEventId") REFERENCES "AuditEvent"("id") ON DELETE RESTRICT ON UPDATE RESTRICT,
  CONSTRAINT "GoalGitCustodyRevision_actor_fk" FOREIGN KEY ("recordedByUserId") REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE RESTRICT
);

CREATE UNIQUE INDEX "GoalGitCustodyRevision_id_scope_key" ON "GoalGitCustodyRevision"("id", "organizationId", "workspaceId");
CREATE UNIQUE INDEX "GoalGitCustodyRevision_auditEventId_key" ON "GoalGitCustodyRevision"("auditEventId");
CREATE UNIQUE INDEX "GoalGitCustodyRevision_revision_key" ON "GoalGitCustodyRevision"("custodyId", "revision");
CREATE UNIQUE INDEX "GoalGitCustodyRevision_idempotency_key" ON "GoalGitCustodyRevision"("custodyId", "idempotencyKey");
CREATE INDEX "GoalGitCustodyRevision_goal_idx" ON "GoalGitCustodyRevision"("goalId");
CREATE INDEX "GoalGitCustodyRevision_observed_idx" ON "GoalGitCustodyRevision"("organizationId", "workspaceId", "observedAt");

CREATE FUNCTION "reject_goal_git_custody_revision_mutation"()
RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
  RAISE EXCEPTION 'GoalGitCustodyRevision rows are immutable' USING ERRCODE = '55000';
END;
$$;

CREATE TRIGGER "GoalGitCustodyRevision_immutable_guard"
BEFORE UPDATE OR DELETE ON "GoalGitCustodyRevision"
FOR EACH ROW EXECUTE FUNCTION "reject_goal_git_custody_revision_mutation"();

CREATE FUNCTION "reject_goal_git_custody_identity_mutation"()
RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
  IF TG_OP = 'DELETE'
     OR OLD."organizationId" IS DISTINCT FROM NEW."organizationId"
     OR OLD."workspaceId" IS DISTINCT FROM NEW."workspaceId"
     OR OLD."goalId" IS DISTINCT FROM NEW."goalId"
     OR OLD."repositoryId" IS DISTINCT FROM NEW."repositoryId"
     OR OLD."repositoryBindingId" IS DISTINCT FROM NEW."repositoryBindingId"
     OR OLD."goalVersionId" IS DISTINCT FROM NEW."goalVersionId"
     OR OLD."contractVersion" IS DISTINCT FROM NEW."contractVersion"
     OR OLD."mode" IS DISTINCT FROM NEW."mode"
     OR OLD."custodyRevision" IS DISTINCT FROM NEW."custodyRevision"
     OR OLD."acceptedIdentity" IS DISTINCT FROM NEW."acceptedIdentity"
     OR OLD."identityDigest" IS DISTINCT FROM NEW."identityDigest"
     OR OLD."id" IS DISTINCT FROM NEW."id"
  THEN
    RAISE EXCEPTION 'GoalGitCustody identity rows are immutable' USING ERRCODE = '55000';
  END IF;
  RETURN NEW;
END;
$$;

CREATE TRIGGER "GoalGitCustody_identity_guard"
BEFORE UPDATE OR DELETE ON "GoalGitCustody"
FOR EACH ROW EXECUTE FUNCTION "reject_goal_git_custody_identity_mutation"();

-- Closeout rows created after this candidate migration carry the exact
-- authoritative custody aggregate and revision. Legacy closeouts remain
-- readable but have no fabricated custody assertion.
ALTER TABLE "GoalLifecycleCloseout"
  ADD COLUMN "goalGitCustodyId" UUID,
  ADD COLUMN "goalGitCustodyRevisionId" UUID,
  ADD COLUMN "goalGitCustodyRevision" INTEGER,
  ADD COLUMN "goalGitCustodyIdentityDigest" TEXT;

ALTER TABLE "GoalLifecycleCloseout"
  ADD CONSTRAINT "GoalLifecycleCloseout_custody_assertion_check" CHECK (
    ("goalGitCustodyId" IS NULL AND "goalGitCustodyRevisionId" IS NULL AND "goalGitCustodyRevision" IS NULL AND "goalGitCustodyIdentityDigest" IS NULL)
    OR ("goalGitCustodyId" IS NOT NULL AND "goalGitCustodyRevisionId" IS NOT NULL AND "goalGitCustodyRevision" > 0 AND "goalGitCustodyIdentityDigest" ~ '^[0-9a-f]{64}$')
  ),
  ADD CONSTRAINT "GoalLifecycleCloseout_custody_fk" FOREIGN KEY ("goalGitCustodyId") REFERENCES "GoalGitCustody"("id") ON DELETE RESTRICT ON UPDATE RESTRICT,
  ADD CONSTRAINT "GoalLifecycleCloseout_custody_revision_fk" FOREIGN KEY ("goalGitCustodyRevisionId") REFERENCES "GoalGitCustodyRevision"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;

CREATE INDEX "GoalLifecycleCloseout_custody_idx" ON "GoalLifecycleCloseout"("goalGitCustodyId", "goalGitCustodyRevision");
