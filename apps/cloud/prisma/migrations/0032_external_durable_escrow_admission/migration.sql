CREATE TABLE "ExternalDurableEscrowAdmission" (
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
  "acceptedCandidateEscrowAuthorityId" UUID NOT NULL,
  "writerLeaseId" TEXT NOT NULL,
  "writerEpoch" INTEGER NOT NULL,
  "writerFencingToken" INTEGER NOT NULL,
  "terminalProofDigest" TEXT NOT NULL,
  "candidateContentDigest" TEXT NOT NULL,
  "custodyRevision" INTEGER NOT NULL,
  "baselineCommit" TEXT NOT NULL,
  "acceptedEscrowDigest" TEXT NOT NULL,
  "acceptedDiffSha256" TEXT NOT NULL,
  "changedPathsDigest" TEXT NOT NULL,
  "providerKind" TEXT NOT NULL,
  "providerAuthorityDigest" TEXT NOT NULL,
  "objectIdentityDigest" TEXT NOT NULL,
  "objectVersion" TEXT NOT NULL,
  "objectByteLength" BIGINT NOT NULL,
  "objectContentDigest" TEXT NOT NULL,
  "writeAcknowledgementDigest" TEXT NOT NULL,
  "writeAcknowledgedAt" TIMESTAMP(3) NOT NULL,
  "readbackContentDigest" TEXT NOT NULL,
  "independentReadbackDigest" TEXT NOT NULL,
  "readbackObservedAt" TIMESTAMP(3) NOT NULL,
  "durabilityProvenanceDigest" TEXT NOT NULL,
  "retentionPolicyDigest" TEXT NOT NULL,
  "durableEscrowProven" BOOLEAN NOT NULL DEFAULT TRUE,
  "requestDigest" TEXT NOT NULL,
  "idempotencyKey" TEXT NOT NULL,
  "auditEventId" UUID NOT NULL,
  "verifiedAt" TIMESTAMP(3) NOT NULL,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "ExternalDurableEscrowAdmission_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "ExternalDurableEscrowAdmission_digest_check" CHECK (
    "terminalProofDigest" ~ '^[0-9a-f]{64}$'
    AND "candidateContentDigest" ~ '^[0-9a-f]{64}$'
    AND "baselineCommit" ~ '^([0-9a-f]{40}|[0-9a-f]{64})$'
    AND "acceptedEscrowDigest" ~ '^[0-9a-f]{64}$'
    AND "acceptedDiffSha256" ~ '^[0-9a-f]{64}$'
    AND "changedPathsDigest" ~ '^[0-9a-f]{64}$'
    AND "providerAuthorityDigest" ~ '^[0-9a-f]{64}$'
    AND "objectIdentityDigest" ~ '^[0-9a-f]{64}$'
    AND "objectContentDigest" ~ '^[0-9a-f]{64}$'
    AND "objectContentDigest" = "readbackContentDigest"
    AND "writeAcknowledgementDigest" ~ '^[0-9a-f]{64}$'
    AND "readbackContentDigest" ~ '^[0-9a-f]{64}$'
    AND "independentReadbackDigest" ~ '^[0-9a-f]{64}$'
    AND "durabilityProvenanceDigest" ~ '^[0-9a-f]{64}$'
    AND "retentionPolicyDigest" ~ '^[0-9a-f]{64}$'
    AND "requestDigest" ~ '^[0-9a-f]{64}$'
    AND "writerEpoch" > 0
    AND "writerFencingToken" > 0
    AND "custodyRevision" > 0
    AND "objectByteLength" >= 0
    AND length("providerKind") BETWEEN 1 AND 128
    AND "providerKind" ~ '^[A-Za-z0-9][A-Za-z0-9._:/-]{0,127}$'
    AND length("objectVersion") BETWEEN 1 AND 256
    AND "objectVersion" = btrim("objectVersion")
    AND length("idempotencyKey") BETWEEN 1 AND 256
    AND "writeAcknowledgedAt" <= "readbackObservedAt"
    AND "readbackObservedAt" <= "verifiedAt"
  ),
  CONSTRAINT "ExternalDurableEscrowAdmission_durable_check" CHECK ("durableEscrowProven" = TRUE),
  CONSTRAINT "ExternalDurableEscrowAdmission_scope_key" UNIQUE ("id", "organizationId", "workspaceId"),
  CONSTRAINT "ExternalDurableEscrowAdmission_authority_key" UNIQUE ("acceptedCandidateEscrowAuthorityId"),
  CONSTRAINT "ExternalDurableEscrowAdmission_authority_scope_key" UNIQUE ("acceptedCandidateEscrowAuthorityId", "organizationId", "workspaceId"),
  CONSTRAINT "ExternalDurableEscrowAdmission_job_run_key" UNIQUE ("jobId", "executionRunId"),
  CONSTRAINT "ExternalDurableEscrowAdmission_idempotency_key" UNIQUE ("jobId", "idempotencyKey"),
  CONSTRAINT "ExternalDurableEscrowAdmission_audit_event_key" UNIQUE ("auditEventId"),
  CONSTRAINT "ExternalDurableEscrowAdmission_authority_scope_fk" FOREIGN KEY ("acceptedCandidateEscrowAuthorityId", "organizationId", "workspaceId")
    REFERENCES "AcceptedCandidateEscrowAuthority"("id", "organizationId", "workspaceId") ON DELETE RESTRICT ON UPDATE RESTRICT,
  CONSTRAINT "ExternalDurableEscrowAdmission_authority_job_run_fk" FOREIGN KEY ("jobId", "executionRunId")
    REFERENCES "AcceptedCandidateEscrowAuthority"("jobId", "executionRunId") ON DELETE RESTRICT ON UPDATE RESTRICT,
  CONSTRAINT "ExternalDurableEscrowAdmission_audit_event_fk" FOREIGN KEY ("auditEventId")
    REFERENCES "AuditEvent"("id") ON DELETE RESTRICT ON UPDATE RESTRICT
);

CREATE INDEX "ExternalDurableEscrowAdmission_goal_time_idx"
  ON "ExternalDurableEscrowAdmission"("goalId", "goalVersionId", "createdAt");

CREATE FUNCTION "reject_external_durable_escrow_admission_mutation"()
RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
  RAISE EXCEPTION 'ExternalDurableEscrowAdmission rows are immutable' USING ERRCODE = '55000';
END;
$$;

CREATE TRIGGER "ExternalDurableEscrowAdmission_immutable_guard"
BEFORE UPDATE OR DELETE ON "ExternalDurableEscrowAdmission"
FOR EACH ROW EXECUTE FUNCTION "reject_external_durable_escrow_admission_mutation"();

CREATE TRIGGER "ExternalDurableEscrowAdmission_no_truncate_guard"
BEFORE TRUNCATE ON "ExternalDurableEscrowAdmission"
FOR EACH STATEMENT EXECUTE FUNCTION "reject_external_durable_escrow_admission_mutation"();
