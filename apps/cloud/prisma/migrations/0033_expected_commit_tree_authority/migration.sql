CREATE TABLE "ExpectedCommitTreeAuthority" (
  "id" UUID NOT NULL,
  "schemaVersion" INTEGER NOT NULL DEFAULT 1,
  "organizationId" UUID NOT NULL,
  "workspaceId" UUID NOT NULL,
  "goalId" UUID NOT NULL,
  "goalVersionId" UUID NOT NULL,
  "repositoryBindingId" UUID NOT NULL,
  "repositoryId" UUID NOT NULL,
  "deviceId" UUID NOT NULL,
  "jobId" UUID NOT NULL,
  "executionRunId" UUID NOT NULL,
  "acceptedCandidateEscrowAuthorityId" UUID NOT NULL,
  "writerLeaseId" TEXT NOT NULL,
  "writerEpoch" INTEGER NOT NULL,
  "writerFencingToken" INTEGER NOT NULL,
  "terminalProofDigest" TEXT NOT NULL,
  "candidateContentDigest" TEXT NOT NULL,
  "custodyRevision" INTEGER NOT NULL,
  "baselineCommit" TEXT NOT NULL,
  "expectedCommitTreeOid" TEXT NOT NULL,
  "acceptedEscrowDigest" TEXT NOT NULL,
  "acceptedDiffSha256" TEXT NOT NULL,
  "changedPathsDigest" TEXT NOT NULL,
  "eligibilityDecisionDigest" TEXT NOT NULL,
  "requestDigest" TEXT NOT NULL,
  "idempotencyKey" TEXT NOT NULL,
  "auditEventId" UUID NOT NULL,
  "observedAt" TIMESTAMP(3) NOT NULL,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "ExpectedCommitTreeAuthority_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "ExpectedCommitTreeAuthority_identity_check" CHECK (
    "schemaVersion" = 1
    AND "terminalProofDigest" ~ '^[0-9a-f]{64}$'
    AND "candidateContentDigest" ~ '^[0-9a-f]{64}$'
    AND "baselineCommit" ~ '^([0-9a-f]{40}|[0-9a-f]{64})$'
    AND "expectedCommitTreeOid" ~ '^([0-9a-f]{40}|[0-9a-f]{64})$'
    AND "acceptedEscrowDigest" ~ '^[0-9a-f]{64}$'
    AND "acceptedDiffSha256" ~ '^[0-9a-f]{64}$'
    AND "changedPathsDigest" ~ '^[0-9a-f]{64}$'
    AND "eligibilityDecisionDigest" ~ '^[0-9a-f]{64}$'
    AND "requestDigest" ~ '^[0-9a-f]{64}$'
    AND "writerEpoch" > 0
    AND "writerFencingToken" > 0
    AND "custodyRevision" > 0
    AND length("writerLeaseId") BETWEEN 1 AND 128
    AND length("idempotencyKey") BETWEEN 1 AND 256
    AND "idempotencyKey" = btrim("idempotencyKey")
  ),
  CONSTRAINT "ExpectedCommitTreeAuthority_authority_key" UNIQUE ("acceptedCandidateEscrowAuthorityId"),
  CONSTRAINT "ExpectedCommitTreeAuthority_authority_scope_key" UNIQUE ("acceptedCandidateEscrowAuthorityId", "organizationId", "workspaceId"),
  CONSTRAINT "ExpectedCommitTreeAuthority_job_run_key" UNIQUE ("jobId", "executionRunId"),
  CONSTRAINT "ExpectedCommitTreeAuthority_idempotency_key" UNIQUE ("jobId", "idempotencyKey"),
  CONSTRAINT "ExpectedCommitTreeAuthority_audit_event_key" UNIQUE ("auditEventId"),
  CONSTRAINT "ExpectedCommitTreeAuthority_authority_scope_fk"
    FOREIGN KEY ("acceptedCandidateEscrowAuthorityId", "organizationId", "workspaceId")
    REFERENCES "AcceptedCandidateEscrowAuthority"("id", "organizationId", "workspaceId") ON DELETE RESTRICT ON UPDATE RESTRICT,
  CONSTRAINT "ExpectedCommitTreeAuthority_authority_job_run_fk"
    FOREIGN KEY ("jobId", "executionRunId")
    REFERENCES "AcceptedCandidateEscrowAuthority"("jobId", "executionRunId") ON DELETE RESTRICT ON UPDATE RESTRICT,
  CONSTRAINT "ExpectedCommitTreeAuthority_audit_event_fk"
    FOREIGN KEY ("auditEventId") REFERENCES "AuditEvent"("id") ON DELETE RESTRICT ON UPDATE RESTRICT
);

CREATE INDEX "ExpectedCommitTreeAuthority_goal_time_idx"
  ON "ExpectedCommitTreeAuthority"("goalId", "goalVersionId", "createdAt");

CREATE FUNCTION "reject_expected_commit_tree_authority_mutation"()
RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
  RAISE EXCEPTION 'ExpectedCommitTreeAuthority rows are immutable' USING ERRCODE = '55000';
END;
$$;

CREATE TRIGGER "ExpectedCommitTreeAuthority_immutable_guard"
BEFORE UPDATE OR DELETE ON "ExpectedCommitTreeAuthority"
FOR EACH ROW EXECUTE FUNCTION "reject_expected_commit_tree_authority_mutation"();

CREATE TRIGGER "ExpectedCommitTreeAuthority_no_truncate_guard"
BEFORE TRUNCATE ON "ExpectedCommitTreeAuthority"
FOR EACH STATEMENT EXECUTE FUNCTION "reject_expected_commit_tree_authority_mutation"();
