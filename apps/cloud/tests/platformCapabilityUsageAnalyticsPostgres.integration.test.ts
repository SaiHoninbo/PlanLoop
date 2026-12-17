import { createHash, randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { PrismaClient } from "@prisma/client";
import { PlatformCapabilityUsageAnalyticsService } from "../src/platformCapabilityUsageAnalyticsService.js";
import { freshPrismaTestDatabase } from "./helpers/freshPrismaTestDatabase.js";

const databaseUrl = process.env.TEST_DATABASE_URL;
const DAY_MS = 24 * 60 * 60 * 1_000;
const sha256 = (value: string) => createHash("sha256").update(value).digest("hex");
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

  it("enforces lifecycle, event, audit, aggregate, and approved deployment identity constraints in PostgreSQL", async () => {
    const capabilityId = `PG_TEST_${randomUUID().replaceAll("-", "").slice(0, 16)}`;
    const now = new Date();
    const capability = await prisma!.platformCapability.create({
      data: {
        id: randomUUID(),
        capabilityId,
        categoryId: "repository",
        displayName: "PostgreSQL integration capability",
        summary: "Disposable integration fixture for database constraints.",
        updatedAt: now,
      },
    });
    await expect(prisma!.platformCapability.update({
      where: { id: capability.id },
      data: { status: "PUBLISHED", revision: 2 },
    })).rejects.toThrow();
    await expect(prisma!.platformCapability.create({
      data: {
        id: randomUUID(),
        capabilityId: `PG_MISSING_PUBLICATION_REVISION_${randomUUID().replaceAll("-", "").slice(0, 8)}`,
        categoryId: "repository",
        displayName: "Malformed publication fixture",
        summary: "Must fail closed when a publication JSON key is omitted.",
        status: "PUBLISHED",
        revision: 2,
        publicationRevision: 1,
        publication: {
          sourceRevision: 1,
          publishedAt: now.toISOString(),
          publishedByPlatformOwnerId: randomUUID(),
          evidenceDigest: sha256(randomUUID()),
        },
        updatedAt: now,
      },
    })).rejects.toThrow();

    const evidenceId = randomUUID();
    await expect(prisma!.platformCapabilityRuntimeEvidence.create({
      data: {
        id: randomUUID(),
        capabilityId,
        runtimeId: "codex-cloud",
        recordDigest: sha256(randomUUID()),
        readAt: now,
        validUntil: new Date(now.getTime() + DAY_MS),
        readback: {
          source: "CLOUD_AUTHORITATIVE",
          capabilityId,
          runtimeId: "codex-cloud",
        },
      },
    })).rejects.toThrow();
    await prisma!.platformCapabilityRuntimeEvidence.create({
      data: {
        id: evidenceId,
        capabilityId,
        runtimeId: "codex-cloud",
        recordDigest: sha256(randomUUID()),
        readAt: now,
        validUntil: new Date(now.getTime() + DAY_MS),
        readback: {
          source: "CLOUD_AUTHORITATIVE",
          executionAuthority: "false",
          capabilityId,
          runtimeId: "codex-cloud",
        },
      },
    });
    await expect(prisma!.platformCapabilityRuntimeEvidence.update({
      where: { id: evidenceId },
      data: { validUntil: new Date(now.getTime() + 2 * DAY_MS) },
    })).rejects.toThrow();

    const userId = randomUUID();
    const auditEventId = randomUUID();
    await prisma!.user.create({ data: { id: userId, subjectHash: sha256(randomUUID()) } });
    await prisma!.platformCapabilityAuditEvent.create({
      data: {
        id: randomUUID(),
        actorUserId: userId,
        capabilityId,
        action: "CAPABILITY_CANDIDATE_CREATED",
        revision: 1,
        eventDigest: sha256(randomUUID()),
        metadata: { source: "postgres-integration" },
      },
    });
    const capabilityAudit = await prisma!.platformCapabilityAuditEvent.findFirstOrThrow({ where: { capabilityId } });
    await expect(prisma!.platformCapabilityAuditEvent.delete({ where: { id: capabilityAudit.id } })).rejects.toThrow();

    const rawEventId = randomUUID();
    const usedNow = new Date();
    await expect(prisma!.platformCapabilityUsageEvent.create({
      data: {
        id: randomUUID(),
        organizationId,
        workspaceId,
        capabilityId: "LOCAL_SOURCE_WRITE",
        runtimeId: "codex-companion",
        operationId: "runtime.source_mutation",
        eventType: "USED",
        result: "SUCCEEDED",
        source: "PLANLOOP_CLOUD_VERIFIED_COMPANION",
        actorUserId: null,
        sessionId,
        repositoryId,
        goalRef,
        requestId: `missing-actor-${randomUUID()}`,
        sourceEventKey: sha256(randomUUID()),
        eventDigest: sha256(randomUUID()),
        occurredAt: usedNow,
        expiresAt: new Date(usedNow.getTime() + 90 * DAY_MS),
      },
    })).rejects.toThrow();
    await prisma!.platformCapabilityUsageEvent.create({
      data: {
        id: rawEventId,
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
        requestId: `constraint-${randomUUID()}`,
        sourceEventKey: sha256(randomUUID()),
        eventDigest: sha256(randomUUID()),
        occurredAt: usedNow,
        expiresAt: new Date(usedNow.getTime() + 90 * DAY_MS),
      },
    });
    await expect(prisma!.platformCapabilityUsageEvent.update({
      where: { id: rawEventId },
      data: { requestId: `changed-${randomUUID()}` },
    })).rejects.toThrow();
    await expect(prisma!.platformCapabilityUsageEvent.delete({ where: { id: rawEventId } })).rejects.toThrow();

    await expect(prisma!.platformCapabilityUsageEvent.create({
      data: {
        id: randomUUID(),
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
        requestId: `overlong-retention-${randomUUID()}`,
        sourceEventKey: sha256(randomUUID()),
        eventDigest: sha256(randomUUID()),
        occurredAt: usedNow,
        expiresAt: new Date(usedNow.getTime() + 366 * DAY_MS),
      },
    })).rejects.toThrow();

    const bucketStart = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate()));
    const aggregateId = randomUUID();
    await expect(prisma!.platformCapabilityUsageAggregate.create({
      data: {
        id: randomUUID(),
        organizationId,
        workspaceId,
        capabilityId: "LOCAL_SOURCE_WRITE",
        bucketStart,
        source: "CLOUD_CAPABILITY_RECOMMENDATION",
        eventType: "USED",
        result: "SUCCEEDED",
        eventCount: 1,
        expiresAt: new Date(bucketStart.getTime() + 365 * DAY_MS),
        updatedAt: now,
      },
    })).rejects.toThrow();
    await expect(prisma!.platformCapabilityUsageAggregate.create({
      data: {
        id: randomUUID(),
        organizationId,
        workspaceId,
        capabilityId: "LOCAL_SOURCE_WRITE",
        bucketStart,
        source: "PLANLOOP_CLOUD_VERIFIED_COMPANION",
        eventType: "USED",
        result: "SUCCEEDED",
        eventCount: 1,
        expiresAt: new Date(bucketStart.getTime() + 366 * DAY_MS),
        updatedAt: now,
      },
    })).rejects.toThrow();
    await prisma!.platformCapabilityUsageAggregate.create({
      data: {
        id: aggregateId,
        organizationId,
        workspaceId,
        capabilityId,
        bucketStart,
        source: "CLOUD_CAPABILITY_RECOMMENDATION",
        eventType: "RECOMMENDED",
        result: "SHOWN",
        eventCount: 1,
        expiresAt: new Date(bucketStart.getTime() + 365 * DAY_MS),
        updatedAt: now,
      },
    });
    await expect(prisma!.platformCapabilityUsageAggregate.update({
      where: { id: aggregateId },
      data: { eventCount: { increment: 1 }, updatedAt: new Date() },
    })).resolves.toMatchObject({ eventCount: 2 });
    await expect(prisma!.platformCapabilityUsageAggregate.update({
      where: { id: aggregateId },
      data: { capabilityId: `OTHER_${randomUUID().replaceAll("-", "").slice(0, 12)}` },
    })).rejects.toThrow();
    await expect(prisma!.platformCapabilityUsageAggregate.delete({ where: { id: aggregateId } })).rejects.toThrow();

    const approvedIdentityId = randomUUID();
    await prisma!.auditEvent.create({
      data: {
        id: auditEventId,
        organizationId,
        actorUserId: userId,
        action: "DEPLOYMENT_CUSTODY_RECORDED",
        resourceType: "DEPLOYMENT_CUSTODY",
        resourceId: `deployment-${randomUUID()}`,
        metadata: { source: "postgres-integration" },
      },
    });
    await prisma!.approvedDeploymentIdentity.create({
      data: {
        id: approvedIdentityId,
        organizationId,
        workspaceId,
        approvedByUserId: userId,
        target: "CLOUD",
        providerId: "RAILWAY",
        projectId: randomUUID(),
        projectName: "PlanLoop Production",
        environmentId: randomUUID(),
        environmentName: "production",
        serviceId: randomUUID(),
        serviceName: "planloop-cloud",
        repository: "saihoninbo/planloop",
        branch: "main",
        deploymentId: randomUUID(),
        commitSha: "a".repeat(40),
        sourceTree: "b".repeat(40),
        identityDigest: sha256(randomUUID()),
        sourceCustodyRecordDigest: sha256(randomUUID()),
        recordDigest: sha256(randomUUID()),
        auditEventId,
        approvedAt: new Date(),
      },
    });
    await expect(prisma!.approvedDeploymentIdentity.update({
      where: { id: approvedIdentityId },
      data: { serviceName: "other-service" },
    })).rejects.toThrow();
  });
});
