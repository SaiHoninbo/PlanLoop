-- Forward-only repair: allow the mapped Companion test/build operation to
-- append one unverified runtime usage event per execution request.
ALTER TABLE "PlatformCapabilityUsageEvent"
  DROP CONSTRAINT "PlatformCapabilityUsageEvent_type_result_source_check";

ALTER TABLE "PlatformCapabilityUsageEvent"
  ADD CONSTRAINT "PlatformCapabilityUsageEvent_type_result_source_check" CHECK (
    ("source" = 'PLANLOOP_MCP_RUNTIME' AND "eventType" = 'USED' AND "result" IN ('SUCCEEDED', 'FAILED') AND "sessionId" IS NOT NULL AND "requestId" IS NOT NULL)
    OR ("source" = 'PLANLOOP_MCP_RUNTIME' AND "eventType" = 'UNMET_DEMAND' AND "result" = 'DENIED' AND "sessionId" IS NOT NULL AND "requestId" IS NOT NULL)
    OR ("source" = 'PLANLOOP_DESKTOP_COMPANION_BRIDGE' AND "runtimeId" = 'codex-companion' AND "operationId" = 'runtime.source_mutation' AND "eventType" = 'USED' AND "result" IN ('SUCCEEDED', 'FAILED') AND "sessionId" IS NOT NULL AND "requestId" IS NOT NULL)
    OR ("source" = 'PLANLOOP_DESKTOP_COMPANION_BRIDGE' AND "runtimeId" = 'codex-companion' AND "operationId" = 'runtime.source_mutation' AND "eventType" = 'UNMET_DEMAND' AND "result" = 'DENIED' AND "sessionId" IS NOT NULL AND "requestId" IS NOT NULL)
    OR ("source" = 'PLANLOOP_DESKTOP_COMPANION_BRIDGE' AND "capabilityId" = 'TEST_BUILD' AND "runtimeId" = 'codex-companion' AND "operationId" = 'runtime.test_build' AND "eventType" = 'USED' AND "result" IN ('SUCCEEDED', 'FAILED') AND "sessionId" IS NOT NULL AND "requestId" IS NOT NULL)
    OR ("source" = 'CLOUD_CAPABILITY_RECOMMENDATION' AND "eventType" = 'RECOMMENDED' AND "result" = 'SHOWN' AND "sessionId" IS NULL AND "requestId" IS NULL)
    OR ("source" = 'PLANLOOP_CLOUD_RUNTIME' AND "runtimeId" = 'planloop-cloud' AND "eventType" = 'USED' AND "result" IN ('SUCCEEDED', 'FAILED') AND "actorUserId" IS NOT NULL AND "sessionId" IS NULL AND "requestId" IS NOT NULL)
    OR ("source" = 'PLANLOOP_CLOUD_RUNTIME' AND "runtimeId" = 'planloop-cloud' AND "eventType" = 'UNMET_DEMAND' AND "result" = 'DENIED' AND "actorUserId" IS NOT NULL AND "sessionId" IS NULL AND "requestId" IS NOT NULL)
  );
