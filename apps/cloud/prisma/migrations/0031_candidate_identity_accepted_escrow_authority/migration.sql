-- Separate pre-acceptance candidate identity from the final accepted escrow
-- manifest identity. This migration is source-only until separately applied.

ALTER TABLE "EngineeringExecutionPmAcceptance"
  ADD COLUMN "reviewedCandidateSchemaVersion" INTEGER NOT NULL DEFAULT 1,
  ADD COLUMN "reviewedCandidateContentDigest" TEXT,
  ALTER COLUMN "reviewedEscrowDigest" DROP NOT NULL;

ALTER TABLE "EngineeringExecutionPmAcceptance"
  ADD CONSTRAINT "EngineeringExecutionPmAcceptance_candidate_identity_check" CHECK (
    ("reviewedCandidateSchemaVersion" = 1
      AND "reviewedEscrowDigest" IS NOT NULL
      AND "reviewedCandidateContentDigest" IS NULL)
    OR
    ("reviewedCandidateSchemaVersion" = 2
      AND "reviewedEscrowDigest" IS NULL
      AND "reviewedCandidateContentDigest" ~ '^[0-9a-f]{64}$')
  );

CREATE TABLE "AcceptedCandidateEscrowAuthority" (
  "id" UUID NOT NULL,
  "organizationId" UUID NOT NULL,
  "workspaceId" UUID NOT NULL,
  "goalId" UUID NOT NULL,
  "goalVersionId" UUID NOT NULL,
  "repositoryBindingId" UUID NOT NULL,
  "repositoryId" UUID NOT NULL,
  "deviceId" UUID NOT NULL,
  "jobId" UUID NOT NULL,
  "executionRunId" UUID NOT NULL,
  "pmAcceptanceId" UUID NOT NULL,
  "terminalProofDigest" TEXT NOT NULL,
  "candidateContentDigest" TEXT NOT NULL,
  "custodyRevision" INTEGER NOT NULL,
  "baselineCommit" TEXT NOT NULL,
  "acceptedDiffSha256" TEXT NOT NULL,
  "changedPathsDigest" TEXT NOT NULL,
  "reviewEvidenceSetDigest" TEXT NOT NULL,
  "verifierEvidenceDigest" TEXT NOT NULL,
  "pmAcceptanceDigest" TEXT NOT NULL,
  "acceptedEscrowDigest" TEXT NOT NULL,
  "manifest" JSONB NOT NULL,
  "durableEscrowProven" BOOLEAN NOT NULL DEFAULT FALSE,
  "idempotencyKey" TEXT NOT NULL,
  "requestDigest" TEXT NOT NULL,
  "auditEventId" UUID NOT NULL,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "AcceptedCandidateEscrowAuthority_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "AcceptedCandidateEscrowAuthority_digest_check" CHECK (
    "terminalProofDigest" ~ '^[0-9a-f]{64}$'
    AND "candidateContentDigest" ~ '^[0-9a-f]{64}$'
    AND "baselineCommit" ~ '^([0-9a-f]{40}|[0-9a-f]{64})$'
    AND "acceptedDiffSha256" ~ '^[0-9a-f]{64}$'
    AND "changedPathsDigest" ~ '^[0-9a-f]{64}$'
    AND "reviewEvidenceSetDigest" ~ '^[0-9a-f]{64}$'
    AND "verifierEvidenceDigest" ~ '^[0-9a-f]{64}$'
    AND "pmAcceptanceDigest" ~ '^[0-9a-f]{64}$'
    AND "acceptedEscrowDigest" ~ '^[0-9a-f]{64}$'
    AND "requestDigest" ~ '^[0-9a-f]{64}$'
  ),
  CONSTRAINT "AcceptedCandidateEscrowAuthority_revision_check" CHECK ("custodyRevision" > 0),
  CONSTRAINT "AcceptedCandidateEscrowAuthority_not_external_durable_check" CHECK ("durableEscrowProven" = FALSE),
  CONSTRAINT "AcceptedCandidateEscrowAuthority_manifest_binding_check" CHECK (
    "manifest"->>'schemaVersion' = '2'
    AND "manifest"->>'status' = 'PM_ACCEPTED'
    AND "manifest"->>'organizationId' = "organizationId"::text
    AND "manifest"->>'workspaceId' = "workspaceId"::text
    AND "manifest"->>'goalId' = "goalId"::text
    AND "manifest"->>'goalVersionId' = "goalVersionId"::text
    AND "manifest"->>'repositoryBindingId' = "repositoryBindingId"::text
    AND "manifest"->>'repositoryId' = "repositoryId"::text
    AND "manifest"->>'deviceId' = "deviceId"::text
    AND "manifest"->>'jobId' = "jobId"::text
    AND "manifest"->>'executionRunId' = "executionRunId"::text
    AND "manifest"->>'terminalProofDigest' = "terminalProofDigest"
    AND "manifest"->>'candidateContentDigest' = "candidateContentDigest"
    AND "manifest"->>'custodyRevision' = "custodyRevision"::text
    AND "manifest"->>'baselineCommit' = "baselineCommit"
    AND "manifest"->>'acceptedDiffSha256' = "acceptedDiffSha256"
    AND "manifest"->>'changedPathsDigest' = "changedPathsDigest"
    AND "manifest"->>'escrowDigest' = "acceptedEscrowDigest"
    AND "manifest"->>'durableEscrowProven' = 'false'
  ),
  CONSTRAINT "AcceptedCandidateEscrowAuthority_id_scope_key" UNIQUE ("id", "organizationId", "workspaceId"),
  CONSTRAINT "AcceptedCandidateEscrowAuthority_job_run_key" UNIQUE ("jobId", "executionRunId"),
  CONSTRAINT "AcceptedCandidateEscrowAuthority_pm_acceptance_scope_key" UNIQUE ("pmAcceptanceId", "organizationId", "workspaceId"),
  CONSTRAINT "AcceptedCandidateEscrowAuthority_idempotency_key" UNIQUE ("jobId", "idempotencyKey"),
  CONSTRAINT "AcceptedCandidateEscrowAuthority_audit_event_key" UNIQUE ("auditEventId"),
  CONSTRAINT "AcceptedCandidateEscrowAuthority_organization_fk" FOREIGN KEY ("organizationId") REFERENCES "Organization"("id") ON DELETE RESTRICT ON UPDATE RESTRICT,
  CONSTRAINT "AcceptedCandidateEscrowAuthority_workspace_fk" FOREIGN KEY ("workspaceId", "organizationId") REFERENCES "Workspace"("id", "organizationId") ON DELETE RESTRICT ON UPDATE RESTRICT,
  CONSTRAINT "AcceptedCandidateEscrowAuthority_goal_fk" FOREIGN KEY ("goalId", "organizationId", "workspaceId") REFERENCES "Goal"("id", "organizationId", "workspaceId") ON DELETE RESTRICT ON UPDATE RESTRICT,
  CONSTRAINT "AcceptedCandidateEscrowAuthority_goal_version_fk" FOREIGN KEY ("goalVersionId", "organizationId", "workspaceId", "goalId") REFERENCES "GoalVersion"("id", "organizationId", "workspaceId", "goalId") ON DELETE RESTRICT ON UPDATE RESTRICT,
  CONSTRAINT "AcceptedCandidateEscrowAuthority_binding_fk" FOREIGN KEY ("repositoryBindingId", "organizationId", "workspaceId", "goalId", "goalVersionId", "repositoryId") REFERENCES "GoalRepoBinding"("id", "organizationId", "workspaceId", "goalId", "goalVersionId", "repositoryId") ON DELETE RESTRICT ON UPDATE RESTRICT,
  CONSTRAINT "AcceptedCandidateEscrowAuthority_device_fk" FOREIGN KEY ("deviceId", "organizationId", "workspaceId") REFERENCES "Device"("id", "organizationId", "workspaceId") ON DELETE RESTRICT ON UPDATE RESTRICT,
  CONSTRAINT "AcceptedCandidateEscrowAuthority_job_fk" FOREIGN KEY ("jobId", "organizationId", "workspaceId") REFERENCES "EngineeringExecutionJob"("id", "organizationId", "workspaceId") ON DELETE RESTRICT ON UPDATE RESTRICT,
  CONSTRAINT "AcceptedCandidateEscrowAuthority_pm_acceptance_fk" FOREIGN KEY ("pmAcceptanceId", "organizationId", "workspaceId") REFERENCES "EngineeringExecutionPmAcceptance"("id", "organizationId", "workspaceId") ON DELETE RESTRICT ON UPDATE RESTRICT,
  CONSTRAINT "AcceptedCandidateEscrowAuthority_audit_event_fk" FOREIGN KEY ("auditEventId") REFERENCES "AuditEvent"("id") ON DELETE RESTRICT ON UPDATE RESTRICT
);

CREATE INDEX "AcceptedCandidateEscrowAuthority_goal_time_idx"
  ON "AcceptedCandidateEscrowAuthority"("goalId", "goalVersionId", "createdAt");

CREATE FUNCTION "reject_accepted_candidate_escrow_authority_mutation"()
RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
  RAISE EXCEPTION 'AcceptedCandidateEscrowAuthority rows are immutable' USING ERRCODE = '55000';
END;
$$;

CREATE TRIGGER "AcceptedCandidateEscrowAuthority_immutable_guard"
BEFORE UPDATE OR DELETE ON "AcceptedCandidateEscrowAuthority"
FOR EACH ROW EXECUTE FUNCTION "reject_accepted_candidate_escrow_authority_mutation"();

CREATE TRIGGER "AcceptedCandidateEscrowAuthority_no_truncate_guard"
BEFORE TRUNCATE ON "AcceptedCandidateEscrowAuthority"
FOR EACH STATEMENT EXECUTE FUNCTION "reject_accepted_candidate_escrow_authority_mutation"();
