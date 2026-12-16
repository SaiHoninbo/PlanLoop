import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { PrismaClient } from "@prisma/client";
import { PlatformCapabilityUsageAnalyticsService } from "../src/platformCapabilityUsageAnalyticsService.js";
import { freshPrismaTestDatabase } from "./helpers/freshPrismaTestDatabase.js";

const databaseUrl = process.env.TEST_DATABASE_URL;
const DAY_MS = 24 * 60 * 60 * 1_000;
let prisma: PrismaClient | null = null;
let service: PlatformCapabilityUsageAnalyticsService;
let organizationId: string;
let workspaceId: string;
let actorUserId: string;
let sessionId: string;
let repositoryId: string;
let goalRef: string;

describe.skipIf(!databaseUrl)("PostgreSQL Companion capability analytics retention", () => {
  beforeAll(async () => {
    prisma = await freshPrismaTestDatabase(databaseUrl!);
    service = new PlatformCapabilityUsageAnalyticsService(prisma);
    organizationId = randomUUID();
    workspaceId = randomUUID();
    actorUserId = randomUUID();
    sessionId = randomUUID();
    repositoryId = randomUUID();
    goalRef = randomUUID();

    await prisma.organization.create({
      data: { id: organizationId, slug: `usage-${organizationId}`, displayName: "Capability analytics integration" },
    });
    await prisma.workspace.create({
      data: { id: workspaceId, organizationId, slug: `usage-${workspaceId}`, displayName: "Capability analytics integration" },
    });
    const deviceId = randomUUID();
    await prisma.device.create({
      data: {
        id: deviceId,
        organizationId,
        workspaceId,
        publicKeyPem: "disposable integration device key",
        publicKeyHash: randomUUID().replaceAll("-", "").padEnd(64, "a"),
      },
    });
    await prisma.controlSession.create({
      data: {
        id: sessionId,
        organizationId,
        workspaceId,
        deviceId,
        createdAt: new Date(Date.now() - 300 * DAY_MS),
      },
    });
  }, 25_000);

  afterAll(async () => { await prisma?.$disconnect(); });

  it("stores one idempotent Cloud-verified Companion USED event with 90-day raw retention", async () => {
    const now = Date.now();
    const input = {
      organizationId,
      workspaceId,
      actorUserId,
      sessionId,
      repositoryId,
      goalRef,
      requestId: `used-${randomUUID()}`,
      receiptDigest: "a".repeat(64),
      eventType: "USED" as const,
      result: "SUCCEEDED" as const,
      now,
    };
    const first = await service.recordVerifiedCompanionCapabilityEvent(input);
    const retry = await service.recordVerifiedCompanionCapabilityEvent(input);

    expect(first.idempotent).toBe(false);
    expect(retry).toMatchObject({ idempotent: true, eventId: first.eventId, eventDigest: first.eventDigest });
    const stored = await prisma!.platformCapabilityUsageEvent.findUniqueOrThrow({ where: { id: first.eventId } });
    expect(stored).toMatchObject({
      organizationId,
      workspaceId,
      capabilityId: "LOCAL_SOURCE_WRITE",
      runtimeId: "codex-companion",
      operationId: "runtime.source_mutation",
      eventType: "USED",
      result: "SUCCEEDED",
      source: "PLANLOOP_CLOUD_VERIFIED_COMPANION",
      actorUserId,
      sessionId,
      repositoryId,
      goalRef,
      requestId: input.requestId,
    });
    expect(stored.expiresAt.getTime()).toBe(now + 90 * DAY_MS);
    expect(stored).not.toHaveProperty("receiptDigest");

    const projection = await service.readWorkspaceAnalytics({ organizationId, workspaceId, windowDays: 7, now });
    expect(projection.totals).toMatchObject({ used: 1, succeeded: 1 });
    expect(projection.capabilities).toContainEqual(expect.objectContaining({ capabilityId: "LOCAL_SOURCE_WRITE", used: 1, succeeded: 1 }));
  });

  it("rolls an expired 180-day unmet event into an identifier-free 365-day aggregate before deletion", async () => {
    const expiredNow = Date.now() - 182 * DAY_MS;
    const input = {
      organizationId,
      workspaceId,
      actorUserId,
      sessionId,
      repositoryId,
      goalRef,
      requestId: `unmet-${randomUUID()}`,
      receiptDigest: "b".repeat(64),
      eventType: "UNMET_DEMAND" as const,
      result: "DENIED" as const,
      now: expiredNow,
    };
    const event = await service.recordVerifiedCompanionCapabilityEvent(input);
    const expiredRaw = await prisma!.platformCapabilityUsageEvent.findUniqueOrThrow({ where: { id: event.eventId } });
    expect(expiredRaw.expiresAt.getTime()).toBe(expiredNow + 180 * DAY_MS);
    expect(expiredRaw.expiresAt.getTime()).toBeLessThan(Date.now());

    const purge = await service.purgeExpiredAnalytics({ now: Date.now(), batchSize: 10, maxBatches: 10 });
    expect(purge).toMatchObject({ aggregatedEventCount: 1, deletedEventCount: 1, deletedAggregateCount: 0, hasMoreExpired: false });
    await expect(prisma!.platformCapabilityUsageEvent.findUnique({ where: { id: event.eventId } })).resolves.toBeNull();

    const aggregate = await prisma!.platformCapabilityUsageAggregate.findFirstOrThrow({
      where: { organizationId, workspaceId, source: "PLANLOOP_CLOUD_VERIFIED_COMPANION", eventType: "UNMET_DEMAND", result: "DENIED" },
    });
    expect(aggregate.eventCount).toBe(1);
    expect(aggregate.expiresAt.getTime()).toBe(aggregate.bucketStart.getTime() + 365 * DAY_MS);
    for (const identifier of ["actorUserId", "sessionId", "repositoryId", "goalRef", "requestId"]) {
      expect(aggregate).not.toHaveProperty(identifier);
    }

    const projection = await service.readWorkspaceAnalytics({ organizationId, workspaceId, windowDays: 365 });
    expect(projection.totals.unmetDemand).toBe(1);
    expect(projection.capabilities).toContainEqual(expect.objectContaining({ capabilityId: "LOCAL_SOURCE_WRITE", unmetDemand: 1 }));
  });
});
