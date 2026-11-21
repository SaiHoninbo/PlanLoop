CREATE OR REPLACE FUNCTION "planloop_enforce_engineering_execution_job_invariants"()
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
  IF OLD."writerLeaseId" IS NOT NULL AND NEW."writerLeaseId" IS DISTINCT FROM OLD."writerLeaseId" THEN
    -- V8 retains the original first-replacement contract. A V9 replacement
    -- requires the fenced V8 predecessor and its own consumed authorization.
    -- All Job, Run, position, and baseline identities remain pinned.
    IF OLD."status" <> 'RUNNING' OR NEW."status" <> 'RUNNING'
      OR OLD."terminalResult" IS NOT NULL OR NEW."terminalResult" IS NOT NULL
      OR NEW."startedAt" IS DISTINCT FROM OLD."startedAt"
      OR NEW."repositoryObservationHead" IS DISTINCT FROM OLD."repositoryObservationHead"
      OR NEW."repositoryObservationBranch" IS DISTINCT FROM OLD."repositoryObservationBranch"
      OR NEW."repositoryObservationId" IS NOT DISTINCT FROM OLD."repositoryObservationId"
      OR NOT EXISTS (
        SELECT 1 FROM "AuditEvent" issued
        JOIN "AuditEvent" fence ON fence."organizationId" = issued."organizationId"
          AND fence."resourceType" = 'WRITER_LEASE' AND fence."resourceId" = issued."resourceId"
          AND fence."action" = 'WRITER_LEASE_FENCED'
          AND fence.metadata->'lease'->>'leaseId' = issued.metadata->'replacement'->>'predecessorLeaseId'
          AND fence.metadata->'recovery'->>'recoveryId' = issued.metadata->'replacement'->>'fenceRecoveryId'
        JOIN "AuditEvent" predecessor ON predecessor."organizationId" = issued."organizationId"
          AND predecessor."resourceType" = 'WRITER_LEASE' AND predecessor."resourceId" = issued."resourceId"
          AND predecessor."action" = 'WRITER_LEASE_ISSUED'
          AND predecessor.metadata->'lease' = fence.metadata->'lease'
        WHERE issued."organizationId" = OLD."organizationId" AND issued."resourceId" = OLD."repositoryBindingId"::text
          AND issued."resourceType" = 'WRITER_LEASE' AND issued."action" = 'WRITER_LEASE_ISSUED'
          AND (
            (issued.metadata->>'schemaVersion' = '8' AND predecessor.metadata->>'schemaVersion' = '3')
            OR (
              issued.metadata->>'schemaVersion' = '9'
              AND issued.metadata->'replacement'->>'recoveryStage' = '2'
              AND predecessor.metadata->>'schemaVersion' = '8'
              AND predecessor.metadata->'replacement'->>'jobId' = OLD.id::text
              AND jsonb_array_length(issued.metadata->'lease'->'allowedRelativePaths') = 1
              AND EXISTS (
                SELECT 1 FROM "AuditEvent" approved
                WHERE approved."organizationId" = issued."organizationId"
                  AND approved."actorUserId" = issued."actorUserId"
                  AND approved."resourceType" = 'MATERIAL_AUTHORIZATION'
                  AND approved.action = 'MATERIAL_AUTHORIZATION_CONSUMED'
                  AND approved."resourceId" = issued.metadata->'replacement'->>'authorizationRef'
                  AND approved.metadata->>'approvalRef' = approved."resourceId"
                  AND approved.metadata->>'operation' = 'WRITER_RECOVERY_STAGE_2'
                  AND approved.metadata->>'goalId' = OLD."goalId"::text
                  AND approved.metadata->>'scopeDigest' = issued.metadata->'admission'->>'scopeDigest'
                  AND approved.metadata->>'replayPolicy' = 'SINGLE_USE'
                  AND approved.metadata->>'status' = 'CONSUMED'
                  AND approved.metadata->>'consumedBy' = OLD."targetDeviceId"::text
                  AND approved.metadata->>'consumptionRef' = issued.metadata->'admission'->>'requestId'
                  AND approved.metadata->>'consumedAt' = issued.metadata->'lease'->>'issuedAt'
                  AND approved.metadata->>'expiresAt' = issued.metadata->'lease'->>'expiresAt'
              )
              AND NOT EXISTS (
                SELECT 1 FROM "AuditEvent" earlier
                WHERE earlier."organizationId" = issued."organizationId"
                  AND earlier."resourceType" = 'WRITER_LEASE' AND earlier."resourceId" = issued."resourceId"
                  AND earlier.metadata->'lease'->>'executionRunId' = OLD."executionRunId"::text
                  AND (earlier.action IN ('WRITER_LEASE_RENEWED', 'WRITER_LEASE_TERMINAL_RECORDED', 'WRITER_LEASE_RELEASED')
                    OR (earlier.action = 'WRITER_LEASE_ISSUED' AND earlier.metadata->>'schemaVersion' = '9' AND earlier.id <> issued.id))
              )
            )
          )
          AND issued.metadata->>'workspaceId' = OLD."workspaceId"::text
          AND issued.metadata->'replacement'->>'jobId' = OLD.id::text
          AND issued.metadata->'replacement'->>'predecessorLeaseId' = OLD."writerLeaseId"
          AND issued.metadata->'lease'->>'leaseId' = NEW."writerLeaseId"
          AND issued.metadata->'lease'->>'executionRunId' = OLD."executionRunId"::text
          AND issued.metadata->'lease'->>'ownerId' = OLD."targetDeviceId"::text
          AND issued.metadata->'lease'->>'expectedHead' = OLD."repositoryObservationHead"
          AND issued.metadata->'admission'->>'requestId' = NEW."repositoryObservationId"
          AND issued.metadata->'admission'->>'requestDigest' = NEW."repositoryObservationDigest"
          AND predecessor.metadata->'admission'->>'requestId' = OLD."repositoryObservationId"
          AND predecessor.metadata->'admission'->>'requestDigest' = OLD."repositoryObservationDigest"
          AND predecessor.metadata->'admission'->>'scopeApprovalId' = issued.metadata->'admission'->>'scopeApprovalId'
          AND predecessor.metadata->'admission'->>'sessionId' = issued.metadata->'admission'->>'sessionId'
          AND predecessor.metadata->'lease'->>'scopeDigest' = issued.metadata->'lease'->>'scopeDigest'
          AND predecessor.metadata->'lease'->'allowedRelativePaths' = issued.metadata->'lease'->'allowedRelativePaths'
          AND predecessor.metadata->'lease'->>'executionRunId' = OLD."executionRunId"::text
          AND predecessor.metadata->'lease'->>'ownerId' = OLD."targetDeviceId"::text
          AND predecessor.metadata->'lease'->>'expectedHead' = OLD."repositoryObservationHead"
          AND fence.metadata->'recovery'->>'reason' = 'LEASE_EXPIRED_AND_FENCED'
          AND fence.metadata->'recovery'->>'canonicalHead' = OLD."repositoryObservationHead"
          AND fence.metadata->'recovery'->'overlappingPaths' = '[]'::jsonb
          AND fence.metadata->'recovery'->'fencedWorktreeDigests' = '[]'::jsonb
          AND (issued.metadata->'lease'->>'epoch')::bigint > (fence.metadata->>'currentEpoch')::bigint
          AND (issued.metadata->'lease'->>'fencingToken')::bigint > (fence.metadata->>'currentFencingToken')::bigint
          AND predecessor."createdAt" < fence."createdAt" AND fence."createdAt" < issued."createdAt"
      )
    THEN
      RAISE EXCEPTION 'engineering execution writer lease cannot be rebound without a fenced predecessor and exact recovery receipt';
    END IF;
  ELSIF OLD."repositoryObservationId" IS NOT NULL AND ROW(NEW."repositoryObservationId", NEW."repositoryObservationDigest", NEW."repositoryObservationHead", NEW."repositoryObservationBranch")
     IS DISTINCT FROM ROW(OLD."repositoryObservationId", OLD."repositoryObservationDigest", OLD."repositoryObservationHead", OLD."repositoryObservationBranch") THEN
    RAISE EXCEPTION 'engineering execution repository observation cannot be rebound';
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
