BEGIN;

CREATE TABLE "PlatformCapabilityUsageEvent" (
  "id" UUID NOT NULL,
  "organizationId" UUID NOT NULL,
  "workspaceId" UUID NOT NULL,
  "capabilityId" TEXT NOT NULL,
  "runtimeId" TEXT NOT NULL,
  "operationId" TEXT NOT NULL,
  "eventType" TEXT NOT NULL,
  "result" TEXT NOT NULL,
  "source" TEXT NOT NULL,
  "actorUserId" UUID,
  "sessionId" UUID,
  "repositoryId" UUID,
  "goalRef" TEXT,
  "requestId" TEXT,
  "sourceEventKey" TEXT NOT NULL,
  "eventDigest" TEXT NOT NULL,
  "occurredAt" TIMESTAMP(3) NOT NULL,
  "expiresAt" TIMESTAMP(3) NOT NULL,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "PlatformCapabilityUsageEvent_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "PlatformCapabilityUsageEvent_source_key" UNIQUE ("sourceEventKey"),
  CONSTRAINT "PlatformCapabilityUsageEvent_digest_key" UNIQUE ("eventDigest"),
  CONSTRAINT "PlatformCapabilityUsageEvent_shape_check" CHECK (
    length("capabilityId") BETWEEN 2 AND 128
    AND "runtimeId" ~ '^[A-Za-z][A-Za-z0-9._:-]{1,127}$'
    AND "operationId" ~ '^[A-Za-z][A-Za-z0-9._:-]{2,159}$'
    AND "sourceEventKey" ~ '^[a-f0-9]{64}$'
    AND "eventDigest" ~ '^[a-f0-9]{64}$'
    AND "expiresAt" > "occurredAt"
    AND "expiresAt" <= "occurredAt" + INTERVAL '366 days'
    AND (
      ("source" = 'PLANLOOP_MCP_RUNTIME' AND "eventType" = 'USED' AND "result" IN ('SUCCEEDED', 'FAILED') AND "sessionId" IS NOT NULL AND "requestId" IS NOT NULL)
      OR ("source" = 'PLANLOOP_MCP_RUNTIME' AND "eventType" = 'UNMET_DEMAND' AND "result" = 'DENIED' AND "sessionId" IS NOT NULL AND "requestId" IS NOT NULL)
      OR ("source" = 'PLANLOOP_DESKTOP_COMPANION_BRIDGE' AND "runtimeId" = 'codex-companion' AND "operationId" = 'runtime.source_mutation' AND "eventType" = 'USED' AND "result" IN ('SUCCEEDED', 'FAILED') AND "sessionId" IS NOT NULL AND "requestId" IS NOT NULL)
      OR ("source" = 'PLANLOOP_DESKTOP_COMPANION_BRIDGE' AND "runtimeId" = 'codex-companion' AND "operationId" = 'runtime.source_mutation' AND "eventType" = 'UNMET_DEMAND' AND "result" = 'DENIED' AND "sessionId" IS NOT NULL AND "requestId" IS NOT NULL)
      OR ("source" = 'PLANLOOP_CLOUD_VERIFIED_COMPANION' AND "runtimeId" = 'codex-companion' AND "operationId" = 'runtime.source_mutation' AND "eventType" = 'USED' AND "result" IN ('SUCCEEDED', 'FAILED') AND "actorUserId" IS NOT NULL AND "sessionId" IS NOT NULL AND "repositoryId" IS NOT NULL AND "goalRef" IS NOT NULL AND "requestId" IS NOT NULL)
      OR ("source" = 'PLANLOOP_CLOUD_VERIFIED_COMPANION' AND "runtimeId" = 'codex-companion' AND "operationId" = 'runtime.source_mutation' AND "eventType" = 'UNMET_DEMAND' AND "result" = 'DENIED' AND "actorUserId" IS NOT NULL AND "sessionId" IS NOT NULL AND "repositoryId" IS NOT NULL AND "goalRef" IS NOT NULL AND "requestId" IS NOT NULL)
      OR ("source" = 'CLOUD_CAPABILITY_RECOMMENDATION' AND "eventType" = 'RECOMMENDED' AND "result" = 'SHOWN' AND "sessionId" IS NULL AND "requestId" IS NULL)
      OR ("source" = 'PLANLOOP_CLOUD_RUNTIME' AND "runtimeId" = 'planloop-cloud' AND "eventType" = 'USED' AND "result" IN ('SUCCEEDED', 'FAILED') AND "actorUserId" IS NOT NULL AND "sessionId" IS NULL AND "requestId" IS NOT NULL)
      OR ("source" = 'PLANLOOP_CLOUD_RUNTIME' AND "runtimeId" = 'planloop-cloud' AND "eventType" = 'UNMET_DEMAND' AND "result" = 'DENIED' AND "actorUserId" IS NOT NULL AND "sessionId" IS NULL AND "requestId" IS NOT NULL)
    )
  ),
  CONSTRAINT "PlatformCapabilityUsageEvent_organization_fk"
    FOREIGN KEY ("organizationId") REFERENCES "Organization"("id") ON DELETE RESTRICT ON UPDATE RESTRICT,
  CONSTRAINT "PlatformCapabilityUsageEvent_workspace_scope_fk"
    FOREIGN KEY ("workspaceId", "organizationId") REFERENCES "Workspace"("id", "organizationId") ON DELETE RESTRICT ON UPDATE RESTRICT
);

CREATE INDEX "PlatformCapabilityUsageEvent_workspace_time_idx"
  ON "PlatformCapabilityUsageEvent"("organizationId", "workspaceId", "occurredAt");
CREATE INDEX "PlatformCapabilityUsageEvent_capability_type_time_idx"
  ON "PlatformCapabilityUsageEvent"("organizationId", "workspaceId", "capabilityId", "eventType", "occurredAt");
CREATE INDEX "PlatformCapabilityUsageEvent_expiry_idx"
  ON "PlatformCapabilityUsageEvent"("expiresAt", "id");
CREATE INDEX "PlatformCapabilityUsageEvent_session_quota_idx"
  ON "PlatformCapabilityUsageEvent"("organizationId", "workspaceId", "sessionId", "occurredAt")
  WHERE "sessionId" IS NOT NULL;

CREATE TABLE "PlatformCapabilityUsageAggregate" (
  "id" UUID NOT NULL,
  "organizationId" UUID NOT NULL,
  "workspaceId" UUID NOT NULL,
  "capabilityId" TEXT NOT NULL,
  "bucketStart" TIMESTAMP(3) NOT NULL,
  "source" TEXT NOT NULL,
  "eventType" TEXT NOT NULL,
  "result" TEXT NOT NULL,
  "eventCount" INTEGER NOT NULL,
  "expiresAt" TIMESTAMP(3) NOT NULL,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL,
  CONSTRAINT "PlatformCapabilityUsageAggregate_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "PlatformCapabilityUsageAggregate_scope_key" UNIQUE ("organizationId", "workspaceId", "capabilityId", "bucketStart", "source", "eventType", "result"),
  CONSTRAINT "PlatformCapabilityUsageAggregate_shape_check" CHECK (
    length("capabilityId") BETWEEN 2 AND 128
    AND date_trunc('day', "bucketStart") = "bucketStart"
    AND "eventCount" > 0
    AND "expiresAt" > "bucketStart"
    AND "expiresAt" <= "bucketStart" + INTERVAL '366 days'
    AND (
      ("source" IN ('PLANLOOP_MCP_RUNTIME', 'PLANLOOP_DESKTOP_COMPANION_BRIDGE', 'PLANLOOP_CLOUD_VERIFIED_COMPANION') AND "eventType" = 'USED' AND "result" IN ('SUCCEEDED', 'FAILED'))
      OR ("source" IN ('PLANLOOP_MCP_RUNTIME', 'PLANLOOP_DESKTOP_COMPANION_BRIDGE', 'PLANLOOP_CLOUD_RUNTIME', 'PLANLOOP_CLOUD_VERIFIED_COMPANION') AND "eventType" = 'UNMET_DEMAND' AND "result" = 'DENIED')
      OR ("source" IN ('PLANLOOP_CLOUD_RUNTIME', 'CLOUD_CAPABILITY_RECOMMENDATION') AND "eventType" = 'USED' AND "result" IN ('SUCCEEDED', 'FAILED'))
      OR ("source" = 'CLOUD_CAPABILITY_RECOMMENDATION' AND "eventType" = 'RECOMMENDED' AND "result" = 'SHOWN')
    )
  ),
  CONSTRAINT "PlatformCapabilityUsageAggregate_organization_fk"
    FOREIGN KEY ("organizationId") REFERENCES "Organization"("id") ON DELETE RESTRICT ON UPDATE RESTRICT,
  CONSTRAINT "PlatformCapabilityUsageAggregate_workspace_scope_fk"
    FOREIGN KEY ("workspaceId", "organizationId") REFERENCES "Workspace"("id", "organizationId") ON DELETE RESTRICT ON UPDATE RESTRICT
);

CREATE INDEX "PlatformCapabilityUsageAggregate_workspace_time_idx"
  ON "PlatformCapabilityUsageAggregate"("organizationId", "workspaceId", "bucketStart", "expiresAt");
CREATE INDEX "PlatformCapabilityUsageAggregate_expiry_idx"
  ON "PlatformCapabilityUsageAggregate"("expiresAt", "id");

CREATE FUNCTION "protect_platform_capability_usage_event_retention"()
RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
  IF TG_OP = 'UPDATE' THEN
    RAISE EXCEPTION 'platform capability usage events are immutable' USING ERRCODE = '55000';
  END IF;
  IF TG_OP = 'DELETE' THEN
    IF OLD."expiresAt" > CURRENT_TIMESTAMP THEN
      RAISE EXCEPTION 'platform capability usage event retention has not expired' USING ERRCODE = '55000';
    END IF;
    RETURN OLD;
  END IF;
  RAISE EXCEPTION 'platform capability usage events cannot be truncated' USING ERRCODE = '55000';
END;
$$;

CREATE TRIGGER "PlatformCapabilityUsageEvent_immutable_or_expiry_guard"
BEFORE UPDATE OR DELETE ON "PlatformCapabilityUsageEvent"
FOR EACH ROW EXECUTE FUNCTION "protect_platform_capability_usage_event_retention"();
CREATE TRIGGER "PlatformCapabilityUsageEvent_no_truncate_guard"
BEFORE TRUNCATE ON "PlatformCapabilityUsageEvent"
FOR EACH STATEMENT EXECUTE FUNCTION "protect_platform_capability_usage_event_retention"();

CREATE FUNCTION "protect_platform_capability_usage_aggregate_retention"()
RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
  IF TG_OP = 'UPDATE' THEN
    IF ROW(NEW."organizationId", NEW."workspaceId", NEW."capabilityId", NEW."bucketStart", NEW."source", NEW."eventType", NEW."result")
       IS DISTINCT FROM
       ROW(OLD."organizationId", OLD."workspaceId", OLD."capabilityId", OLD."bucketStart", OLD."source", OLD."eventType", OLD."result")
       OR NEW."eventCount" <= OLD."eventCount"
       OR NEW."expiresAt" < OLD."expiresAt" THEN
      RAISE EXCEPTION 'capability usage aggregates only allow monotonic count updates' USING ERRCODE = '55000';
    END IF;
    RETURN NEW;
  END IF;
  IF TG_OP = 'DELETE' THEN
    IF OLD."expiresAt" > CURRENT_TIMESTAMP THEN
      RAISE EXCEPTION 'capability usage aggregate retention has not expired' USING ERRCODE = '55000';
    END IF;
    RETURN OLD;
  END IF;
  RAISE EXCEPTION 'capability usage aggregates cannot be truncated' USING ERRCODE = '55000';
END;
$$;

CREATE TRIGGER "PlatformCapabilityUsageAggregate_monotonic_or_expiry_guard"
BEFORE UPDATE OR DELETE ON "PlatformCapabilityUsageAggregate"
FOR EACH ROW EXECUTE FUNCTION "protect_platform_capability_usage_aggregate_retention"();
CREATE TRIGGER "PlatformCapabilityUsageAggregate_no_truncate_guard"
BEFORE TRUNCATE ON "PlatformCapabilityUsageAggregate"
FOR EACH STATEMENT EXECUTE FUNCTION "protect_platform_capability_usage_aggregate_retention"();

COMMIT;
