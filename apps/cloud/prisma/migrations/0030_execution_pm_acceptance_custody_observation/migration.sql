-- Durable PM decision and signed Goal Git custody observation support.
-- This migration is source-only until separately authorized for application.

CREATE TABLE "EngineeringExecutionPmAcceptance" (
  "id" UUID NOT NULL,
  "jobId" UUID NOT NULL,
  "organizationId" UUID NOT NULL,
  "workspaceId" UUID NOT NULL,
  "goalId" UUID NOT NULL,
  "goalVersionId" UUID NOT NULL,
  "repositoryBindingId" UUID NOT NULL,
  "repositoryId" UUID NOT NULL,
  "deviceId" UUID NOT NULL,
  "executionRunId" UUID NOT NULL,
  "terminalProofDigest" TEXT NOT NULL,
  "reviewedCustodyRevision" INTEGER NOT NULL,
  "reviewedBaselineCommit" TEXT NOT NULL,
  "reviewedEscrowDigest" TEXT NOT NULL,
  "reviewedDiffSha256" TEXT NOT NULL,
  "reviewedChangedPathsDigest" TEXT NOT NULL,
  "decision" TEXT NOT NULL,
  "acceptedClaimCeiling" TEXT,
  "verificationId" UUID NOT NULL,
  "verifierId" TEXT NOT NULL,
  "verifierVersion" TEXT NOT NULL,
  "evidenceItemIds" JSONB NOT NULL,
  "evidenceDigest" TEXT NOT NULL,
  "actorUserId" UUID NOT NULL,
  "idempotencyKey" TEXT NOT NULL,
  "requestDigest" TEXT NOT NULL,
  "decisionDigest" TEXT NOT NULL,
  "auditEventId" UUID NOT NULL,
  "decidedAt" TIMESTAMP(3) NOT NULL,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "EngineeringExecutionPmAcceptance_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "EngineeringExecutionPmAcceptance_decision_check" CHECK ("decision" IN ('ACCEPTED', 'ACCEPTED_WITH_DECLARED_LIMITS', 'NOT_ACCEPTED')),
  CONSTRAINT "EngineeringExecutionPmAcceptance_claim_ceiling_check" CHECK (
    ("decision" = 'NOT_ACCEPTED' AND "acceptedClaimCeiling" IS NULL)
    OR ("decision" IN ('ACCEPTED', 'ACCEPTED_WITH_DECLARED_LIMITS')
      AND "acceptedClaimCeiling" IS NOT NULL
      AND "acceptedClaimCeiling" IN ('NO_LOCAL_REPO_CLAIM', 'IDENTIFIED_ONLY', 'PARTIAL_REPO_EVIDENCE', 'FRESH_REPO_EVIDENCE', 'VERIFIED_EVIDENCE', 'EXECUTION_EVIDENCE'))
  ),
  CONSTRAINT "EngineeringExecutionPmAcceptance_evidence_ids_check" CHECK (jsonb_typeof("evidenceItemIds") = 'array' AND jsonb_array_length("evidenceItemIds") BETWEEN 1 AND 64),
  CONSTRAINT "EngineeringExecutionPmAcceptance_digest_check" CHECK (
    "terminalProofDigest" ~ '^[0-9a-f]{64}$'
    AND "reviewedBaselineCommit" ~ '^([0-9a-f]{40}|[0-9a-f]{64})$'
    AND "reviewedEscrowDigest" ~ '^[0-9a-f]{64}$'
    AND "reviewedDiffSha256" ~ '^[0-9a-f]{64}$'
    AND "reviewedChangedPathsDigest" ~ '^[0-9a-f]{64}$'
    AND "evidenceDigest" ~ '^[0-9a-f]{64}$'
    AND "requestDigest" ~ '^[0-9a-f]{64}$'
    AND "decisionDigest" ~ '^[0-9a-f]{64}$'
  ),
  CONSTRAINT "EngineeringExecutionPmAcceptance_custody_revision_check" CHECK ("reviewedCustodyRevision" > 0),
  CONSTRAINT "EngineeringExecutionPmAcceptance_id_scope_key" UNIQUE ("id", "organizationId", "workspaceId"),
  CONSTRAINT "EngineeringExecutionPmAcceptance_job_run_key" UNIQUE ("jobId", "executionRunId"),
  CONSTRAINT "EngineeringExecutionPmAcceptance_idempotency_key" UNIQUE ("jobId", "idempotencyKey"),
  CONSTRAINT "EngineeringExecutionPmAcceptance_audit_key" UNIQUE ("auditEventId"),
  CONSTRAINT "EngineeringExecutionPmAcceptance_organization_fk" FOREIGN KEY ("organizationId") REFERENCES "Organization"("id") ON DELETE RESTRICT ON UPDATE RESTRICT,
  CONSTRAINT "EngineeringExecutionPmAcceptance_workspace_fk" FOREIGN KEY ("workspaceId", "organizationId") REFERENCES "Workspace"("id", "organizationId") ON DELETE RESTRICT ON UPDATE RESTRICT,
  CONSTRAINT "EngineeringExecutionPmAcceptance_job_fk" FOREIGN KEY ("jobId", "organizationId", "workspaceId") REFERENCES "EngineeringExecutionJob"("id", "organizationId", "workspaceId") ON DELETE RESTRICT ON UPDATE RESTRICT,
  CONSTRAINT "EngineeringExecutionPmAcceptance_goal_fk" FOREIGN KEY ("goalId", "organizationId", "workspaceId") REFERENCES "Goal"("id", "organizationId", "workspaceId") ON DELETE RESTRICT ON UPDATE RESTRICT,
  CONSTRAINT "EngineeringExecutionPmAcceptance_goal_version_fk" FOREIGN KEY ("goalVersionId", "organizationId", "workspaceId", "goalId") REFERENCES "GoalVersion"("id", "organizationId", "workspaceId", "goalId") ON DELETE RESTRICT ON UPDATE RESTRICT,
  CONSTRAINT "EngineeringExecutionPmAcceptance_binding_fk" FOREIGN KEY ("repositoryBindingId", "organizationId", "workspaceId", "goalId", "goalVersionId", "repositoryId") REFERENCES "GoalRepoBinding"("id", "organizationId", "workspaceId", "goalId", "goalVersionId", "repositoryId") ON DELETE RESTRICT ON UPDATE RESTRICT,
  CONSTRAINT "EngineeringExecutionPmAcceptance_device_fk" FOREIGN KEY ("deviceId", "organizationId", "workspaceId") REFERENCES "Device"("id", "organizationId", "workspaceId") ON DELETE RESTRICT ON UPDATE RESTRICT,
  CONSTRAINT "EngineeringExecutionPmAcceptance_verification_fk" FOREIGN KEY ("verificationId", "organizationId", "workspaceId") REFERENCES "Verification"("id", "organizationId", "workspaceId") ON DELETE RESTRICT ON UPDATE RESTRICT,
  CONSTRAINT "EngineeringExecutionPmAcceptance_actor_fk" FOREIGN KEY ("actorUserId") REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE RESTRICT,
  CONSTRAINT "EngineeringExecutionPmAcceptance_audit_fk" FOREIGN KEY ("auditEventId") REFERENCES "AuditEvent"("id") ON DELETE RESTRICT ON UPDATE RESTRICT
);

CREATE INDEX "EngineeringExecutionPmAcceptance_goal_time_idx" ON "EngineeringExecutionPmAcceptance"("goalId", "goalVersionId", "decidedAt");

CREATE FUNCTION "reject_engineering_execution_pm_acceptance_mutation"()
RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
  RAISE EXCEPTION 'EngineeringExecutionPmAcceptance rows are immutable' USING ERRCODE = '55000';
END;
$$;

CREATE TRIGGER "EngineeringExecutionPmAcceptance_immutable_guard"
BEFORE UPDATE OR DELETE ON "EngineeringExecutionPmAcceptance"
FOR EACH ROW EXECUTE FUNCTION "reject_engineering_execution_pm_acceptance_mutation"();

CREATE TRIGGER "EngineeringExecutionPmAcceptance_no_truncate_guard"
BEFORE TRUNCATE ON "EngineeringExecutionPmAcceptance"
FOR EACH STATEMENT EXECUTE FUNCTION "reject_engineering_execution_pm_acceptance_mutation"();
