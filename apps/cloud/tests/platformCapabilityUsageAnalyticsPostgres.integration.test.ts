import { Prisma, PrismaClient } from "@prisma/client";
import { createHash, randomUUID } from "node:crypto";
import { afterAll, describe, expect, it } from "vitest";
import { PlatformCapabilityUsageAnalyticsService } from "../src/platformCapabilityUsageAnalyticsService.js";

const enabled = process.env.PLANLOOP_TEST_POSTGRES === "1";
if (enabled && !process.env.DATABASE_URL) {
  throw new Error("DATABASE_URL is required when PLANLOOP_TEST_POSTGRES=1");
}

const integrationDescribe = enabled ? describe : describe.skip;
const prisma = new PrismaClient();

type UsageEvent = {
  runtimeId: string;
  operationId: string;
  eventType: string;
  result: string;
  source: string;
  actorUserId: string | null;
  sessionId: string | null;
  requestId: string | null;
};

function digestFor(name: string): string {
  return createHash("sha256").update(name).digest("hex");
}

async function insertUsageEvent(
  tx: Prisma.TransactionClient,
  input: {
    organizationId: string;
    workspaceId: string;
    actorUserId: string | null;
    capabilityId: string;
    name: string;
    event: UsageEvent;
  },
): Promise<number> {
  return tx.$executeRaw(Prisma.sql`
    INSERT INTO "PlatformCapabilityUsageEvent" (
      "organizationId", "workspaceId", "capabilityId", "runtimeId", "operationId",
      "eventType", "result", "source", "actorUserId", "sessionId", "requestId",
      "sourceEventKey", "eventDigest"
    ) VALUES (
      ${input.organizationId}::uuid,
      ${input.workspaceId}::uuid,
      ${input.capabilityId},
      ${input.event.runtimeId},
      ${input.event.operationId},
      ${input.event.eventType},
      ${input.event.result},
      ${input.event.source},
      ${input.event.actorUserId}::uuid,
      ${input.event.sessionId}::uuid,
      ${input.event.requestId},
      ${digestFor(`${input.name}:source`)},
      ${digestFor(`${input.name}:event`)}
    )
  `);
}

async function expectCheckViolation(
  tx: Prisma.TransactionClient,
  savepoint: string,
  input: Parameters<typeof insertUsageEvent>[1],
): Promise<void> {
  await tx.$executeRawUnsafe(`SAVEPOINT ${savepoint}`);
  await expect(insertUsageEvent(tx, input)).rejects.toMatchObject({
    code: "P2010",
    meta: expect.objectContaining({ code: "23514" }),
  });
  await tx.$executeRawUnsafe(`ROLLBACK TO SAVEPOINT ${savepoint}`);
  await tx.$executeRawUnsafe(`RELEASE SAVEPOINT ${savepoint}`);
}

integrationDescribe("Platform capability analytics PostgreSQL constraints", () => {
  afterAll(async () => {
    await prisma.$disconnect();
  });

  it("accepts the intended Cloud and existing source rows and rejects malformed Cloud rows", async () => {
    const organizationId = randomUUID();
    const workspaceId = randomUUID();
    const actorUserId = randomUUID();
    const sessionId = randomUUID();
    const capabilityId = `capability.postgres.${randomUUID()}`;
    const accepted: UsageEvent[] = [
      { runtimeId: "planloop-cloud", operationId: "runtime.auto_repair", eventType: "USED", result: "SUCCEEDED", source: "PLANLOOP_CLOUD_RUNTIME", actorUserId, sessionId: null, requestId: "cloud-used" },
      { runtimeId: "planloop-cloud", operationId: "runtime.auto_repair", eventType: "USED", result: "FAILED", source: "PLANLOOP_CLOUD_RUNTIME", actorUserId, sessionId: null, requestId: "cloud-failed" },
      { runtimeId: "planloop-cloud", operationId: "runtime.auto_repair", eventType: "UNMET_DEMAND", result: "DENIED", source: "PLANLOOP_CLOUD_RUNTIME", actorUserId, sessionId: null, requestId: "cloud-unmet" },
      { runtimeId: "planloop-mcp", operationId: "runtime.auto_repair", eventType: "USED", result: "SUCCEEDED", source: "PLANLOOP_MCP_RUNTIME", actorUserId, sessionId, requestId: "mcp-used" },
      { runtimeId: "planloop-mcp", operationId: "runtime.auto_repair", eventType: "UNMET_DEMAND", result: "DENIED", source: "PLANLOOP_MCP_RUNTIME", actorUserId, sessionId, requestId: "mcp-unmet" },
      { runtimeId: "codex-companion", operationId: "runtime.source_mutation", eventType: "USED", result: "FAILED", source: "PLANLOOP_DESKTOP_COMPANION_BRIDGE", actorUserId, sessionId, requestId: "desktop-used" },
      { runtimeId: "codex-companion", operationId: "runtime.source_mutation", eventType: "UNMET_DEMAND", result: "DENIED", source: "PLANLOOP_DESKTOP_COMPANION_BRIDGE", actorUserId, sessionId, requestId: "desktop-unmet" },
      { runtimeId: "cloud-capability-recommendation", operationId: "runtime.auto_repair", eventType: "RECOMMENDED", result: "SHOWN", source: "CLOUD_CAPABILITY_RECOMMENDATION", actorUserId: null, sessionId: null, requestId: null },
    ];

    const rollback = new Error("rollback PostgreSQL constraint probe");
    await expect(prisma.$transaction(async tx => {
      for (let index = 0; index < accepted.length; index += 1) {
        await expect(insertUsageEvent(tx, {
          organizationId,
          workspaceId,
          actorUserId,
          capabilityId,
          name: `accepted-${index}`,
          event: accepted[index],
        })).resolves.toBe(1);
      }

      const rejected: UsageEvent[] = [
        { ...accepted[0], sessionId, requestId: "cloud-session-rejected" },
        { ...accepted[2], actorUserId: null, requestId: "cloud-actor-rejected" },
        { ...accepted[2], result: "FAILED", requestId: "cloud-result-rejected" },
        { ...accepted[0], runtimeId: "unmapped-runtime", requestId: "cloud-runtime-rejected" },
      ];
      for (let index = 0; index < rejected.length; index += 1) {
        await expectCheckViolation(tx, `cloud_rejection_${index}`, {
          organizationId,
          workspaceId,
          actorUserId,
          capabilityId,
          name: `rejected-${index}`,
          event: rejected[index],
        });
      }

      const rows = await tx.$queryRaw<Array<{ source: string; eventType: string; count: bigint }>>(Prisma.sql`
        SELECT "source", "eventType", COUNT(*) AS count
        FROM "PlatformCapabilityUsageEvent"
        WHERE "capabilityId" = ${capabilityId}
        GROUP BY "source", "eventType"
      `);
      expect(rows.reduce((count, row) => count + Number(row.count), 0)).toBe(accepted.length);
      expect(rows).toEqual(expect.arrayContaining([
        expect.objectContaining({ source: "PLANLOOP_CLOUD_RUNTIME", eventType: "USED", count: 2n }),
        expect.objectContaining({ source: "PLANLOOP_CLOUD_RUNTIME", eventType: "UNMET_DEMAND", count: 1n }),
        expect.objectContaining({ source: "PLANLOOP_MCP_RUNTIME", eventType: "USED", count: 1n }),
        expect.objectContaining({ source: "PLANLOOP_DESKTOP_COMPANION_BRIDGE", eventType: "UNMET_DEMAND", count: 1n }),
        expect.objectContaining({ source: "CLOUD_CAPABILITY_RECOMMENDATION", eventType: "RECOMMENDED", count: 1n }),
      ]));

      throw rollback;
    })).rejects.toBe(rollback);
  });

  it("persists Cloud use, unmet demand, recommendation, and analytics through the PostgreSQL contract", async () => {
    const organizationId = randomUUID();
    const workspaceId = randomUUID();
    const actorUserId = randomUUID();
    const now = Date.now();
    const rollback = new Error("rollback PostgreSQL analytics service probe");

    await expect(prisma.$transaction(async tx => {
      const service = new PlatformCapabilityUsageAnalyticsService(
        tx as unknown as PrismaClient,
        async capabilityId => capabilityId === "CLOUD_SYNC",
      );

      await service.recordCloudRuntimeEvent({
        organizationId,
        workspaceId,
        actorUserId,
        capabilityId: "CLOUD_SYNC",
        operationId: "projects.projects_list",
        eventType: "USED",
        result: "SUCCEEDED",
        requestId: "postgres-cloud-used",
        now: now - 1_000,
      });
      await service.recordCloudRuntimeEvent({
        organizationId,
        workspaceId,
        actorUserId,
        capabilityId: "CLOUD_SYNC",
        operationId: "projects.projects_list",
        eventType: "UNMET_DEMAND",
        result: "DENIED",
        requestId: "postgres-cloud-unmet",
        now: now - 500,
      });

      const recommendations = await service.recommendWorkspaceCapabilities({
        organizationId,
        workspaceId,
        actorUserId,
        requestId: "postgres-recommendation-request",
        enabledCapabilityIds: [],
        now,
      });
      expect(recommendations.recommendations).toEqual([{
        capabilityId: "CLOUD_SYNC",
        unmetDemandCount: 1,
        lastUnmetAt: new Date(now - 500).toISOString(),
      }]);

      const analytics = await service.readWorkspaceAnalytics({
        organizationId,
        workspaceId,
        windowDays: 30,
        now: now + 1,
      });
      expect(analytics.totalsTrust).toBe("CLOUD_OBSERVED");
      expect(analytics.totals).toEqual({ used: 1, succeeded: 1, failed: 0, unmetDemand: 1, recommended: 1 });
      expect(analytics.capabilities).toEqual([{
        capabilityId: "CLOUD_SYNC",
        used: 1,
        succeeded: 1,
        failed: 0,
        unmetDemand: 1,
        recommended: 1,
      }]);
      expect(analytics.runtimeReportedUnverified.totals.used).toBe(0);

      throw rollback;
    })).rejects.toBe(rollback);
  });
});
