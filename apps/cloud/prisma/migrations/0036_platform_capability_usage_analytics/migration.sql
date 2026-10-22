CREATE TABLE "PlatformCapabilityUsageEvent" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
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
    "occurredAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "PlatformCapabilityUsageEvent_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "PlatformCapabilityUsageEvent_source_key" UNIQUE ("sourceEventKey"),
    CONSTRAINT "PlatformCapabilityUsageEvent_digest_key" UNIQUE ("eventDigest"),
    CONSTRAINT "PlatformCapabilityUsageEvent_capability_id_check" CHECK (length("capabilityId") BETWEEN 2 AND 128),
    CONSTRAINT "PlatformCapabilityUsageEvent_runtime_id_check" CHECK (length("runtimeId") BETWEEN 2 AND 128),
    CONSTRAINT "PlatformCapabilityUsageEvent_operation_id_check" CHECK (length("operationId") BETWEEN 3 AND 160),
    CONSTRAINT "PlatformCapabilityUsageEvent_type_result_source_check" CHECK (
      ("source" = 'PLANLOOP_MCP_RUNTIME' AND "eventType" = 'USED' AND "result" IN ('SUCCEEDED', 'FAILED') AND "sessionId" IS NOT NULL AND "requestId" IS NOT NULL)
      OR ("source" = 'PLANLOOP_MCP_RUNTIME' AND "eventType" = 'UNMET_DEMAND' AND "result" = 'DENIED' AND "sessionId" IS NOT NULL AND "requestId" IS NOT NULL)
      OR ("source" = 'PLANLOOP_DESKTOP_COMPANION_BRIDGE' AND "runtimeId" = 'codex-companion' AND "operationId" = 'runtime.source_mutation' AND "eventType" = 'USED' AND "result" IN ('SUCCEEDED', 'FAILED') AND "sessionId" IS NOT NULL AND "requestId" IS NOT NULL)
      OR ("source" = 'PLANLOOP_DESKTOP_COMPANION_BRIDGE' AND "runtimeId" = 'codex-companion' AND "operationId" = 'runtime.source_mutation' AND "eventType" = 'UNMET_DEMAND' AND "result" = 'DENIED' AND "sessionId" IS NOT NULL AND "requestId" IS NOT NULL)
      OR ("source" = 'CLOUD_CAPABILITY_RECOMMENDATION' AND "eventType" = 'RECOMMENDED' AND "result" = 'SHOWN' AND "sessionId" IS NULL AND "requestId" IS NULL)
    ),
    CONSTRAINT "PlatformCapabilityUsageEvent_source_key_digest_check" CHECK ("sourceEventKey" ~ '^[a-f0-9]{64}$'),
    CONSTRAINT "PlatformCapabilityUsageEvent_event_digest_check" CHECK ("eventDigest" ~ '^[a-f0-9]{64}$')
);

CREATE INDEX "PlatformCapabilityUsageEvent_workspace_time_idx"
ON "PlatformCapabilityUsageEvent"("organizationId", "workspaceId", "occurredAt");

CREATE INDEX "PlatformCapabilityUsageEvent_capability_type_time_idx"
ON "PlatformCapabilityUsageEvent"("organizationId", "workspaceId", "capabilityId", "eventType", "occurredAt");

CREATE FUNCTION reject_platform_capability_usage_event_mutation() RETURNS trigger AS $$
BEGIN
  RAISE EXCEPTION 'platform capability usage events are append-only';
END;
$$ LANGUAGE plpgsql;

CREATE TRIGGER "PlatformCapabilityUsageEvent_immutable"
BEFORE UPDATE OR DELETE ON "PlatformCapabilityUsageEvent"
FOR EACH ROW EXECUTE FUNCTION reject_platform_capability_usage_event_mutation();

CREATE TRIGGER "PlatformCapabilityUsageEvent_no_truncate"
BEFORE TRUNCATE ON "PlatformCapabilityUsageEvent"
FOR EACH STATEMENT EXECUTE FUNCTION reject_platform_capability_usage_event_mutation();
