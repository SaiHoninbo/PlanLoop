BEGIN;

ALTER TABLE "EngineeringExecutionJob"
  ADD COLUMN "orphanDisposition" JSONB;

ALTER TABLE "EngineeringExecutionJob"
  ADD CONSTRAINT "EngineeringExecutionJob_orphanDisposition_identity_check"
  CHECK (
    "orphanDisposition" IS NULL OR (
      jsonb_typeof("orphanDisposition") = 'object'
      AND "executionRunId" IS NOT NULL
      AND "writerLeaseId" IS NOT NULL
      AND "orphanDisposition"->>'contractVersion' = '1'
      AND "orphanDisposition"->>'source' = 'PLANLOOP_ORPHAN_DISPOSITION_APPLIED'
      AND "orphanDisposition"->>'jobId' = "id"::text
      AND "orphanDisposition"->>'organizationId' = "organizationId"::text
      AND "orphanDisposition"->>'workspaceId' = "workspaceId"::text
      AND "orphanDisposition"->>'intentId' = "intentId"
      AND "orphanDisposition"->>'intentRevisionId' = "intentRevisionId"
      AND "orphanDisposition"->>'goalId' = "goalId"::text
      AND "orphanDisposition"->>'goalVersionId' = "goalVersionId"::text
      AND "orphanDisposition"->>'repositoryBindingId' = "repositoryBindingId"::text
      AND "orphanDisposition"->>'repositoryId' = "repositoryId"::text
      AND "orphanDisposition"->>'deviceId' = "targetDeviceId"::text
      AND "orphanDisposition"->>'executionRunId' = "executionRunId"::text
      AND "orphanDisposition"->>'writerLeaseId' = "writerLeaseId"
      AND "orphanDisposition"->>'dispositionDigest' ~ '^[a-f0-9]{64}$'
      AND "orphanDisposition"->>'fenceEventDigest' ~ '^[a-f0-9]{64}$'
      AND length("orphanDisposition"->>'fenceRecoveryId') > 0
      AND length("orphanDisposition"->>'dispositionId') > 0
      AND "orphanDisposition"->>'appliedAt' ~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9]{2}:[0-9]{2}:[0-9]{2}[.][0-9]{3}Z$'
    ) IS TRUE
  );

CREATE FUNCTION "planloop_enforce_engineering_execution_job_orphan_disposition_immutable"()
RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
  IF OLD."orphanDisposition" IS NULL AND NEW."orphanDisposition" IS NOT NULL
    AND (OLD."status" <> 'RUNNING' OR NEW."status" <> 'RUNNING'
      OR OLD."terminalResult" IS NOT NULL OR NEW."terminalResult" IS NOT NULL
      OR OLD."terminalAt" IS NOT NULL OR NEW."terminalAt" IS NOT NULL
      OR OLD."executionRunId" IS NULL OR OLD."writerLeaseId" IS NULL
      OR ROW(NEW."id", NEW."organizationId", NEW."workspaceId", NEW."intentId", NEW."intentRevisionId", NEW."goalId", NEW."goalVersionId", NEW."repositoryBindingId", NEW."repositoryId", NEW."targetDeviceId", NEW."executionRunId", NEW."writerLeaseId")
        IS DISTINCT FROM ROW(OLD."id", OLD."organizationId", OLD."workspaceId", OLD."intentId", OLD."intentRevisionId", OLD."goalId", OLD."goalVersionId", OLD."repositoryBindingId", OLD."repositoryId", OLD."targetDeviceId", OLD."executionRunId", OLD."writerLeaseId")) THEN
    RAISE EXCEPTION 'orphan disposition can only be attached to an unresolved running Job';
  END IF;
  IF OLD."orphanDisposition" IS NOT NULL AND NEW."orphanDisposition" IS DISTINCT FROM OLD."orphanDisposition" THEN
    RAISE EXCEPTION 'engineering execution orphan disposition is immutable';
  END IF;
  RETURN NEW;
END;
$$;

CREATE TRIGGER "EngineeringExecutionJob_orphan_disposition_immutable_trg"
  BEFORE UPDATE OF "orphanDisposition" ON "EngineeringExecutionJob"
  FOR EACH ROW EXECUTE FUNCTION "planloop_enforce_engineering_execution_job_orphan_disposition_immutable"();

COMMIT;
