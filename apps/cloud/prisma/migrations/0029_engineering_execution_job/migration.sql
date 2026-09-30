-- One device-addressable Engineering Intent job and its single authoritative
-- execution result. This migration depends on the candidate's 0028 composite
-- GoalRepoBinding identity key; it adds no run, result, or event-store tables.

CREATE TYPE "EngineeringExecutionJobStatus" AS ENUM (
  'PENDING', 'CLAIMED', 'RUNNING', 'COMPLETED', 'FAILED', 'INTERRUPTED', 'CANCELLED'
);

CREATE UNIQUE INDEX "EngineeringIntentRevision_execution_job_identity_key" ON "EngineeringIntentRevision"("id", "intentId", "organizationId", "workspaceId");
CREATE UNIQUE INDEX "GoalRepoBinding_execution_job_identity_key" ON "GoalRepoBinding"("id", "organizationId", "workspaceId", "goalId", "goalVersionId", "repositoryId");

CREATE TABLE "EngineeringExecutionJob" (
  "id" UUID NOT NULL,
  "organizationId" UUID NOT NULL,
  "workspaceId" UUID NOT NULL,
  "intentId" TEXT NOT NULL,
  "intentRevisionId" TEXT NOT NULL,
  "goalId" UUID NOT NULL,
  "goalVersionId" UUID NOT NULL,
  "repositoryBindingId" UUID NOT NULL,
  "repositoryId" UUID NOT NULL,
  "targetDeviceId" UUID NOT NULL,
  "executionRunId" UUID,
  "status" "EngineeringExecutionJobStatus" NOT NULL DEFAULT 'PENDING',
  "repositoryObservationId" TEXT,
  "repositoryObservationDigest" TEXT,
  "repositoryObservationHead" TEXT,
  "repositoryObservationBranch" TEXT,
  "writerLeaseId" TEXT,
  "terminalResult" JSONB,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "claimedAt" TIMESTAMP(3),
  "startedAt" TIMESTAMP(3),
  "terminalAt" TIMESTAMP(3),
  "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "EngineeringExecutionJob_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "EngineeringExecutionJob_run_observation_check" CHECK (
    ("executionRunId" IS NULL AND "repositoryObservationId" IS NULL AND "repositoryObservationDigest" IS NULL AND "repositoryObservationHead" IS NULL AND "repositoryObservationBranch" IS NULL AND "writerLeaseId" IS NULL)
    OR
    ("executionRunId" IS NOT NULL AND "repositoryObservationId" IS NOT NULL AND "repositoryObservationDigest" IS NOT NULL AND "repositoryObservationDigest" ~ '^[0-9a-f]{64}$' AND "repositoryObservationHead" IS NOT NULL AND "repositoryObservationHead" ~ '^(?:[0-9a-f]{40}|[0-9a-f]{64})$' AND "repositoryObservationBranch" IS NOT NULL AND "writerLeaseId" IS NOT NULL)
  ),
  CONSTRAINT "EngineeringExecutionJob_status_timestamps_check" CHECK (
    ("status" = 'PENDING' AND "claimedAt" IS NULL AND "startedAt" IS NULL AND "terminalAt" IS NULL AND "terminalResult" IS NULL)
    OR ("status" = 'CLAIMED' AND "claimedAt" IS NOT NULL AND "startedAt" IS NULL AND "terminalAt" IS NULL AND "terminalResult" IS NULL)
    OR ("status" = 'RUNNING' AND "claimedAt" IS NOT NULL AND "startedAt" IS NOT NULL AND "terminalAt" IS NULL AND "terminalResult" IS NULL AND "executionRunId" IS NOT NULL)
    OR ("status" IN ('COMPLETED', 'FAILED', 'INTERRUPTED', 'CANCELLED') AND "claimedAt" IS NOT NULL AND "startedAt" IS NOT NULL AND "terminalAt" IS NOT NULL AND "executionRunId" IS NOT NULL AND jsonb_typeof("terminalResult") = 'object')
  ),
  CONSTRAINT "EngineeringExecutionJob_terminal_result_check" CHECK (
    "terminalResult" IS NULL OR (
      "terminalResult" ?& ARRAY['jobId', 'executionRunId', 'deviceId', 'repositoryId', 'repositoryBindingId', 'status', 'finalHead', 'changedPaths', 'changedPathsDigest', 'testSummary', 'buildSummary', 'failureReason', 'terminalProofDigest', 'evidenceReference', 'terminalAt']
      AND "terminalResult"->>'status' = "status"::text
      AND "terminalResult"->>'jobId' = "id"::text
      AND "terminalResult"->>'executionRunId' = "executionRunId"::text
      AND "terminalResult"->>'deviceId' = "targetDeviceId"::text
      AND "terminalResult"->>'repositoryId' = "repositoryId"::text
      AND "terminalResult"->>'repositoryBindingId' = "repositoryBindingId"::text
      AND "terminalResult"->>'finalHead' ~* '^(?:[0-9a-f]{40}|[0-9a-f]{64})$'
      AND "terminalResult"->>'changedPathsDigest' ~ '^[0-9a-f]{64}$'
      AND "terminalResult"->>'terminalProofDigest' ~ '^[0-9a-f]{64}$'
      AND ("terminalResult"->>'evidenceReference') = ('writer-lease-release:' || "writerLeaseId" || ':' || ("terminalResult"->>'terminalProofDigest'))
      AND "terminalResult"->>'terminalAt' = to_char("terminalAt", 'YYYY-MM-DD"T"HH24:MI:SS.MS') || 'Z'
      AND jsonb_typeof("terminalResult"->'jobId') = 'string'
      AND jsonb_typeof("terminalResult"->'executionRunId') = 'string'
      AND jsonb_typeof("terminalResult"->'deviceId') = 'string'
      AND jsonb_typeof("terminalResult"->'repositoryId') = 'string'
      AND jsonb_typeof("terminalResult"->'repositoryBindingId') = 'string'
      AND jsonb_typeof("terminalResult"->'status') = 'string'
      AND jsonb_typeof("terminalResult"->'finalHead') = 'string'
      AND jsonb_typeof("terminalResult"->'changedPaths') IN ('array', 'null')
      AND jsonb_typeof("terminalResult"->'changedPathsDigest') = 'string'
      AND jsonb_typeof("terminalResult"->'testSummary') IN ('string', 'null')
      AND jsonb_typeof("terminalResult"->'buildSummary') IN ('string', 'null')
      AND jsonb_typeof("terminalResult"->'failureReason') IN ('string', 'null')
      AND jsonb_typeof("terminalResult"->'terminalProofDigest') = 'string'
      AND jsonb_typeof("terminalResult"->'evidenceReference') = 'string'
      AND jsonb_typeof("terminalResult"->'terminalAt') = 'string'
    )
  ),
  CONSTRAINT "EngineeringExecutionJob_organization_fk" FOREIGN KEY ("organizationId") REFERENCES "Organization"("id") ON DELETE RESTRICT ON UPDATE RESTRICT,
  CONSTRAINT "EngineeringExecutionJob_workspace_scope_fk" FOREIGN KEY ("workspaceId", "organizationId") REFERENCES "Workspace"("id", "organizationId") ON DELETE RESTRICT ON UPDATE RESTRICT,
  CONSTRAINT "EngineeringExecutionJob_intent_scope_fk" FOREIGN KEY ("intentId", "organizationId", "workspaceId") REFERENCES "EngineeringIntent"("id", "organizationId", "workspaceId") ON DELETE RESTRICT ON UPDATE RESTRICT,
  CONSTRAINT "EngineeringExecutionJob_intent_revision_scope_fk" FOREIGN KEY ("intentRevisionId", "intentId", "organizationId", "workspaceId") REFERENCES "EngineeringIntentRevision"("id", "intentId", "organizationId", "workspaceId") ON DELETE RESTRICT ON UPDATE RESTRICT,
  CONSTRAINT "EngineeringExecutionJob_device_scope_fk" FOREIGN KEY ("targetDeviceId", "organizationId", "workspaceId") REFERENCES "Device"("id", "organizationId", "workspaceId") ON DELETE RESTRICT ON UPDATE RESTRICT,
  CONSTRAINT "EngineeringExecutionJob_repository_binding_scope_fk" FOREIGN KEY ("repositoryBindingId", "organizationId", "workspaceId", "goalId", "goalVersionId", "repositoryId") REFERENCES "GoalRepoBinding"("id", "organizationId", "workspaceId", "goalId", "goalVersionId", "repositoryId") ON DELETE RESTRICT ON UPDATE RESTRICT
);

CREATE UNIQUE INDEX "EngineeringExecutionJob_intent_key" ON "EngineeringExecutionJob"("intentId");
CREATE UNIQUE INDEX "EngineeringExecutionJob_executionRunId_key" ON "EngineeringExecutionJob"("executionRunId");
CREATE UNIQUE INDEX "EngineeringExecutionJob_id_scope_key" ON "EngineeringExecutionJob"("id", "organizationId", "workspaceId");
CREATE INDEX "EngineeringExecutionJob_device_status_idx" ON "EngineeringExecutionJob"("targetDeviceId", "status", "createdAt");
CREATE INDEX "EngineeringExecutionJob_repo_status_idx" ON "EngineeringExecutionJob"("organizationId", "workspaceId", "repositoryBindingId", "status");

CREATE FUNCTION "planloop_enforce_engineering_execution_job_invariants"()
RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'engineering execution jobs cannot be deleted';
  END IF;

  IF ROW(NEW."id", NEW."organizationId", NEW."workspaceId", NEW."intentId", NEW."intentRevisionId", NEW."goalId", NEW."goalVersionId", NEW."repositoryBindingId", NEW."repositoryId", NEW."targetDeviceId", NEW."createdAt")
     IS DISTINCT FROM
     ROW(OLD."id", OLD."organizationId", OLD."workspaceId", OLD."intentId", OLD."intentRevisionId", OLD."goalId", OLD."goalVersionId", OLD."repositoryBindingId", OLD."repositoryId", OLD."targetDeviceId", OLD."createdAt") THEN
    RAISE EXCEPTION 'engineering execution job identity is immutable';
  END IF;

  IF OLD."executionRunId" IS NOT NULL AND NEW."executionRunId" IS DISTINCT FROM OLD."executionRunId" THEN
    RAISE EXCEPTION 'engineering execution job run identity cannot be rebound';
  END IF;
  IF OLD."executionRunId" IS NULL AND NEW."executionRunId" IS NOT NULL AND OLD."status" <> 'CLAIMED' THEN
    RAISE EXCEPTION 'engineering execution run identity may only be issued to a claimed job';
  END IF;
  IF OLD."repositoryObservationId" IS NOT NULL AND ROW(NEW."repositoryObservationId", NEW."repositoryObservationDigest", NEW."repositoryObservationHead", NEW."repositoryObservationBranch")
     IS DISTINCT FROM ROW(OLD."repositoryObservationId", OLD."repositoryObservationDigest", OLD."repositoryObservationHead", OLD."repositoryObservationBranch") THEN
    RAISE EXCEPTION 'engineering execution repository observation cannot be rebound';
  END IF;
  IF OLD."writerLeaseId" IS NOT NULL AND NEW."writerLeaseId" IS DISTINCT FROM OLD."writerLeaseId" THEN
    RAISE EXCEPTION 'engineering execution writer lease cannot be rebound';
  END IF;
  IF OLD."terminalResult" IS NOT NULL AND NEW."terminalResult" IS DISTINCT FROM OLD."terminalResult" THEN
    RAISE EXCEPTION 'engineering execution terminal result is immutable';
  END IF;
  IF OLD."status" IN ('COMPLETED', 'FAILED', 'INTERRUPTED', 'CANCELLED') AND NEW."status" IS DISTINCT FROM OLD."status" THEN
    RAISE EXCEPTION 'terminal engineering execution job state is immutable';
  END IF;
  IF NEW."status" IS DISTINCT FROM OLD."status" AND NOT (
    (OLD."status" = 'PENDING' AND NEW."status" = 'CLAIMED') OR
    (OLD."status" = 'CLAIMED' AND NEW."status" = 'RUNNING') OR
    (OLD."status" = 'RUNNING' AND NEW."status" IN ('COMPLETED', 'FAILED', 'INTERRUPTED', 'CANCELLED'))
  ) THEN
    RAISE EXCEPTION 'invalid engineering execution job lifecycle transition';
  END IF;
  RETURN NEW;
END;
$$;

CREATE TRIGGER "EngineeringExecutionJob_invariant_trigger"
  BEFORE UPDATE OR DELETE ON "EngineeringExecutionJob"
  FOR EACH ROW EXECUTE FUNCTION "planloop_enforce_engineering_execution_job_invariants"();
