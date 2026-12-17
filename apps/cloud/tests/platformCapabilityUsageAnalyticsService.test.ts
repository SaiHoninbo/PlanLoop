import { describe, expect, it } from "vitest";
import { Prisma, type PrismaClient } from "@prisma/client";
import {
  MAX_CLOUD_OBSERVED_EVENTS_PER_WORKSPACE_UTC_DAY,
  MAX_RUNTIME_REPORTED_EVENTS_PER_SESSION,
  PlatformCapabilityUsageAnalyticsService,
} from "../src/platformCapabilityUsageAnalyticsService.js";

const ORGANIZATION_ID = "11111111-1111-4111-8111-111111111111";
const WORKSPACE_ID = "22222222-2222-4222-8222-222222222222";
const SESSION_ID = "33333333-3333-4333-8333-333333333333";
const REPOSITORY_ID = "44444444-4444-4444-8444-444444444444";
const ACTOR_ID = "55555555-5555-4555-8555-555555555555";
const REQUEST_ID = "66666666-6666-4666-8666-666666666666";
const NOW = Date.parse("2026-10-21T12:00:00.000Z");

function knownRequestError(code: string): Error {
  return new Prisma.PrismaClientKnownRequestError("unique conflict", { code, clientVersion: "6.19.3" });
}

function createFakePrisma(groupResults: unknown[] = [], workspaceEventCountOffset = 0) {
  const events: Array<Record<string, any>> = [];
  const groupByQueries: Array<Record<string, any>> = [];
  const transactionOptions: Array<Record<string, unknown>> = [];
  const advisoryLockTails = new Map<string, Promise<void>>();
  const prisma: any = {
    $transaction: async (operation: (tx: any) => Promise<unknown>, options?: Record<string, unknown>) => {
      if (options) transactionOptions.push(options);
      const lockReleases: Array<() => void> = [];
      const tx = {
        ...prisma,
        $executeRaw: async (_strings: TemplateStringsArray, ...values: unknown[]) => {
          const key = String(values[0]);
          let releaseLock: () => void = () => {};
          const currentLock = new Promise<void>(resolve => { releaseLock = resolve; });
          const previousLock = advisoryLockTails.get(key) ?? Promise.resolve();
          advisoryLockTails.set(key, currentLock);
          await previousLock;
          lockReleases.push(() => {
            releaseLock();
            if (advisoryLockTails.get(key) === currentLock) advisoryLockTails.delete(key);
          });
        },
      };
      try {
        return await operation(tx);
      } finally {
        for (const release of lockReleases.reverse()) release();
      }
    },
    controlSession: {
      findUnique: async () => ({ createdAt: new Date(NOW - 60 * 60 * 1_000) }),
    },
    platformCapabilityUsageEvent: {
      create: async ({ data }: any) => {
        if (events.some(event => event.sourceEventKey === data.sourceEventKey)) throw knownRequestError("P2002");
        events.push(data);
        return data;
      },
      findUnique: async ({ where, select }: any) => {
        const event = events.find(candidate => candidate.sourceEventKey === where.sourceEventKey);
        if (!event || !select) return event ?? null;
        return Object.fromEntries(Object.keys(select).filter(key => select[key]).map(key => [key, event[key]]));
      },
      count: async ({ where }: any) => {
        const matchingEvents = events.filter(event => event.organizationId === where.organizationId
          && event.workspaceId === where.workspaceId
          && (where.sessionId === undefined || event.sessionId === where.sessionId)
          && (where.source?.in === undefined || where.source.in.includes(event.source))
          && event.occurredAt >= where.occurredAt.gte
          && (where.occurredAt.lt === undefined || event.occurredAt < where.occurredAt.lt));
        return matchingEvents.length + (where.sessionId === undefined ? workspaceEventCountOffset : 0);
      },
      groupBy: async (query: Record<string, any>) => {
        groupByQueries.push(query);
        return whereSourceFilter(query.where, groupResults);
      },
    },
    platformCapabilityUsageAggregate: {
      groupBy: async () => [],
    },
  };
  return { prisma: prisma as PrismaClient, events, groupByQueries, transactionOptions };
}

function whereSourceFilter(where: Record<string, any>, groups: unknown[]): unknown[] {
  const sourceFilter = typeof where.source === "string"
    ? (source: string) => source === where.source
    : Array.isArray(where.source?.in)
      ? (source: string) => where.source.in.includes(source)
      : null;
  if (!sourceFilter) return groups;
  return groups.filter(group => {
    const source = (group as Record<string, unknown>).source;
    return typeof source !== "string" || sourceFilter(source);
  });
}

describe("PlatformCapabilityUsageAnalyticsService", () => {
  it("records a mapped runtime result once with server scope and immutable identity", async () => {
    const { prisma, events } = createFakePrisma();
    const service = new PlatformCapabilityUsageAnalyticsService(prisma);
    const input = {
      organizationId: ORGANIZATION_ID,
      workspaceId: WORKSPACE_ID,
      capabilityId: "LOCAL_REPO_READONLY",
      runtimeId: "planloop-mcp",
      operationId: "mcp.read_file",
      eventType: "USED" as const,
      result: "SUCCEEDED" as const,
      sessionId: SESSION_ID,
      repositoryId: REPOSITORY_ID,
      goalRef: "goal-123",
      requestId: REQUEST_ID,
      now: NOW,
    };

    const first = await service.recordRuntimeEvent(input);
    const retry = await service.recordRuntimeEvent(input);

    expect(first.idempotent).toBe(false);
    expect(retry).toMatchObject({ eventId: first.eventId, eventDigest: first.eventDigest, idempotent: true });
    expect(events).toHaveLength(1);
    expect(events[0]).toMatchObject({
      organizationId: ORGANIZATION_ID,
      workspaceId: WORKSPACE_ID,
      capabilityId: "LOCAL_REPO_READONLY",
      runtimeId: "planloop-mcp",
      operationId: "mcp.read_file",
      eventType: "USED",
      result: "SUCCEEDED",
      source: "PLANLOOP_MCP_RUNTIME",
      sessionId: SESSION_ID,
      requestId: REQUEST_ID,
    });
  });

  it("rejects unmapped operations and mismatched result kinds", async () => {
    const { prisma } = createFakePrisma();
    const service = new PlatformCapabilityUsageAnalyticsService(prisma);
    const base = {
      organizationId: ORGANIZATION_ID,
      workspaceId: WORKSPACE_ID,
      capabilityId: "LOCAL_REPO_READONLY",
      runtimeId: "planloop-mcp",
      operationId: "mcp.not_a_real_operation",
      eventType: "USED" as const,
      result: "SUCCEEDED" as const,
      sessionId: SESSION_ID,
      repositoryId: REPOSITORY_ID,
      goalRef: "goal-123",
      requestId: REQUEST_ID,
      now: NOW,
    };
    await expect(service.recordRuntimeEvent(base)).rejects.toMatchObject({ code: "CAPABILITY_OPERATION_UNMAPPED" });
    await expect(service.recordRuntimeEvent({ ...base, operationId: "mcp.read_file", result: "DENIED" as never }))
      .rejects.toMatchObject({ code: "CAPABILITY_USAGE_RESULT_INVALID" });
    await expect(service.recordRuntimeEvent({ ...base, capabilityId: "CLOUD_SYNC", operationId: "projects.project_create", runtimeId: "planloop-mcp" }))
      .rejects.toMatchObject({ code: "CAPABILITY_RUNTIME_OPERATION_UNMAPPED" });
  });

  it("records a Companion source mutation under the Desktop bridge source category", async () => {
    const { prisma, events } = createFakePrisma();
    const service = new PlatformCapabilityUsageAnalyticsService(prisma);
    const event = await service.recordRuntimeEvent({
      organizationId: ORGANIZATION_ID,
      workspaceId: WORKSPACE_ID,
      capabilityId: "LOCAL_SOURCE_WRITE",
      runtimeId: "codex-companion",
      operationId: "runtime.source_mutation",
      eventType: "USED",
      result: "SUCCEEDED",
      sessionId: SESSION_ID,
      repositoryId: REPOSITORY_ID,
      goalRef: "goal-123",
      requestId: REQUEST_ID,
      now: NOW,
    });

    expect(event.idempotent).toBe(false);
    expect(events[0]).toMatchObject({
      runtimeId: "codex-companion",
      operationId: "runtime.source_mutation",
      capabilityId: "LOCAL_SOURCE_WRITE",
      source: "PLANLOOP_DESKTOP_COMPANION_BRIDGE",
      eventType: "USED",
      result: "SUCCEEDED",
    });
  });

  it("atomically bounds runtime-reported rows per session while preserving idempotent retries at the limit", async () => {
    const { prisma, events } = createFakePrisma();
    const service = new PlatformCapabilityUsageAnalyticsService(prisma);
    const base = {
      organizationId: ORGANIZATION_ID,
      workspaceId: WORKSPACE_ID,
      capabilityId: "LOCAL_REPO_READONLY",
      runtimeId: "planloop-mcp",
      operationId: "mcp.read_file",
      eventType: "USED" as const,
      result: "SUCCEEDED" as const,
      sessionId: SESSION_ID,
      repositoryId: REPOSITORY_ID,
      goalRef: "goal-quota-test",
      now: NOW,
    };
    const firstInput = { ...base, requestId: "70000000-0000-4000-8000-000000000000" };
    const first = await service.recordRuntimeEvent(firstInput);

    const sequentialFillCount = MAX_RUNTIME_REPORTED_EVENTS_PER_SESSION - 10;
    for (let index = 1; index < sequentialFillCount; index += 1) {
      await service.recordRuntimeEvent({
        ...base,
        requestId: `70000000-0000-4000-8000-${index.toString(16).padStart(12, "0")}`,
      });
    }

    const concurrentWrites = await Promise.allSettled(Array.from({ length: 20 }, (_, index) => service.recordRuntimeEvent({
      ...base,
      requestId: `70000000-0000-4000-8000-${(1_000 + index).toString(16).padStart(12, "0")}`,
    })));
    expect(concurrentWrites.filter(result => result.status === "fulfilled")).toHaveLength(10);
    expect(concurrentWrites.filter(result => result.status === "rejected")).toHaveLength(10);
    expect(concurrentWrites.filter(result => result.status === "rejected").every(result =>
      result.status === "rejected" && (result.reason as { code?: string }).code === "CAPABILITY_USAGE_SESSION_QUOTA_EXCEEDED",
    )).toBe(true);

    const retryAtLimit = await service.recordRuntimeEvent(firstInput);
    expect(retryAtLimit).toMatchObject({ eventId: first.eventId, idempotent: true });
    await expect(service.recordRuntimeEvent({
      ...base,
      requestId: "70000000-0000-4000-8000-000000000fff",
    })).rejects.toMatchObject({ code: "CAPABILITY_USAGE_SESSION_QUOTA_EXCEEDED", httpStatus: 429 });
    expect(events).toHaveLength(MAX_RUNTIME_REPORTED_EVENTS_PER_SESSION);
  });

  it("rejects runtime sources outside the authenticated runtime event lane", async () => {
    const { prisma, events } = createFakePrisma();
    const service = new PlatformCapabilityUsageAnalyticsService(prisma);
    await expect(service.recordRuntimeEvent({
      organizationId: ORGANIZATION_ID,
      workspaceId: WORKSPACE_ID,
      capabilityId: "CLOUD_SYNC",
      runtimeId: "planloop-cloud",
      operationId: "runtime.cloud_sync",
      eventType: "USED",
      result: "SUCCEEDED",
      sessionId: SESSION_ID,
      repositoryId: REPOSITORY_ID,
      goalRef: "goal-123",
      requestId: REQUEST_ID,
      now: NOW,
    })).rejects.toMatchObject({ code: "CAPABILITY_RUNTIME_REPORTER_UNSUPPORTED" });
    expect(events).toEqual([]);
  });

  it("records Cloud project outcomes from the mapped server runtime", async () => {
    const { prisma, events } = createFakePrisma();
    const service = new PlatformCapabilityUsageAnalyticsService(prisma);
    const input = {
      organizationId: ORGANIZATION_ID,
      workspaceId: WORKSPACE_ID,
      capabilityId: "CLOUD_SYNC",
      operationId: "projects.project_create",
      eventType: "USED" as const,
      result: "SUCCEEDED" as const,
      actorUserId: ACTOR_ID,
      requestId: "cloud-request-1",
      now: NOW,
    };

    const first = await service.recordCloudRuntimeEvent(input);
    const retry = await service.recordCloudRuntimeEvent(input);

    expect(first.idempotent).toBe(false);
    expect(retry).toMatchObject({ eventId: first.eventId, eventDigest: first.eventDigest, idempotent: true });
    expect(events).toHaveLength(1);
    expect(events[0]).toMatchObject({
      capabilityId: "CLOUD_SYNC",
      runtimeId: "planloop-cloud",
      operationId: "projects.project_create",
      eventType: "USED",
      result: "SUCCEEDED",
      source: "PLANLOOP_CLOUD_RUNTIME",
      actorUserId: ACTOR_ID,
      sessionId: null,
      repositoryId: null,
      goalRef: null,
      requestId: "cloud-request-1",
    });
    const pmOutcome = await service.recordCloudRuntimeEvent({
      ...input,
      operationId: "pm.planloop_engineering_intent_create",
      requestId: "cloud-pm-create-1",
    });
    expect(pmOutcome.idempotent).toBe(false);
    expect(events).toHaveLength(2);
    expect(events[1]).toMatchObject({
      capabilityId: "CLOUD_SYNC",
      runtimeId: "planloop-cloud",
      operationId: "pm.planloop_engineering_intent_create",
      eventType: "USED",
      result: "SUCCEEDED",
      source: "PLANLOOP_CLOUD_RUNTIME",
      actorUserId: ACTOR_ID,
      requestId: "cloud-pm-create-1",
    });
    await expect(service.recordCloudRuntimeEvent({ ...input, capabilityId: "LOCAL_REPO_READONLY", operationId: "mcp.read_file" }))
      .rejects.toMatchObject({ code: "CAPABILITY_RUNTIME_OPERATION_UNMAPPED" });
  });

  it("reports counts from persisted events and only recommends selectable capabilities with unmet demand", async () => {
    const { prisma, events, groupByQueries, transactionOptions } = createFakePrisma([
      { source: "PLANLOOP_CLOUD_RUNTIME", capabilityId: "LOCAL_REPO_READONLY", eventType: "USED", result: "SUCCEEDED", _count: { _all: 4 } },
      { source: "PLANLOOP_CLOUD_RUNTIME", capabilityId: "LOCAL_REPO_READONLY", eventType: "UNMET_DEMAND", result: "DENIED", _count: { _all: 2 } },
      { source: "CLOUD_CAPABILITY_RECOMMENDATION", capabilityId: "LOCAL_REPO_READONLY", eventType: "RECOMMENDED", result: "SHOWN", _count: { _all: 1 } },
      { source: "PLANLOOP_MCP_RUNTIME", capabilityId: "LOCAL_REPO_READONLY", eventType: "USED", result: "SUCCEEDED", _count: { _all: 99 } },
      { source: "PLANLOOP_DESKTOP_COMPANION_BRIDGE", capabilityId: "CLOUD_SYNC", eventType: "UNMET_DEMAND", result: "DENIED", _count: { _all: 88 } },
    ]);
    (prisma as any).platformCapabilityUsageEvent.groupBy = async (query: any) => {
      groupByQueries.push(query);
      return query.by.includes("eventType")
      ? whereSourceFilter(query.where, [
        { source: "PLANLOOP_CLOUD_RUNTIME", capabilityId: "LOCAL_REPO_READONLY", eventType: "USED", result: "SUCCEEDED", _count: { _all: 4 } },
        { source: "PLANLOOP_CLOUD_RUNTIME", capabilityId: "LOCAL_REPO_READONLY", eventType: "UNMET_DEMAND", result: "DENIED", _count: { _all: 2 } },
        { source: "CLOUD_CAPABILITY_RECOMMENDATION", capabilityId: "LOCAL_REPO_READONLY", eventType: "RECOMMENDED", result: "SHOWN", _count: { _all: 1 } },
        { source: "PLANLOOP_MCP_RUNTIME", capabilityId: "LOCAL_REPO_READONLY", eventType: "USED", result: "SUCCEEDED", _count: { _all: 99 } },
        { source: "PLANLOOP_DESKTOP_COMPANION_BRIDGE", capabilityId: "CLOUD_SYNC", eventType: "UNMET_DEMAND", result: "DENIED", _count: { _all: 88 } },
      ])
      : whereSourceFilter(query.where, [
        { capabilityId: "LOCAL_REPO_READONLY", _count: { _all: 2 }, _max: { occurredAt: new Date(NOW - 60_000) } },
        { capabilityId: "CLOUD_SYNC", _count: { _all: 3 }, _max: { occurredAt: new Date(NOW - 30_000) } },
      ]);
    };
    const service = new PlatformCapabilityUsageAnalyticsService(prisma, async id => id === "LOCAL_REPO_READONLY");

    const analytics = await service.readWorkspaceAnalytics({ organizationId: ORGANIZATION_ID, workspaceId: WORKSPACE_ID, windowDays: 7, now: NOW });
    expect(transactionOptions).toContainEqual({ isolationLevel: Prisma.TransactionIsolationLevel.RepeatableRead });
    expect(analytics.totalsTrust).toBe("CLOUD_OBSERVED");
    expect(analytics.totals).toEqual({ used: 4, succeeded: 4, failed: 0, unmetDemand: 2, recommended: 1 });
    expect(analytics.runtimeReportedUnverified).toEqual({
      trust: "UNVERIFIED_RUNTIME_REPORTS",
      totals: { used: 99, succeeded: 99, failed: 0, unmetDemand: 88 },
      capabilities: [
        { capabilityId: "LOCAL_REPO_READONLY", used: 99, succeeded: 99, failed: 0, unmetDemand: 0 },
        { capabilityId: "CLOUD_SYNC", used: 0, succeeded: 0, failed: 0, unmetDemand: 88 },
      ],
    });
    const recommendations = await service.recommendWorkspaceCapabilities({
      organizationId: ORGANIZATION_ID,
      workspaceId: WORKSPACE_ID,
      actorUserId: ACTOR_ID,
      requestId: "recommendation-request-1",
      enabledCapabilityIds: [],
      now: NOW,
    });
    expect(recommendations.recommendations).toEqual([{
      capabilityId: "LOCAL_REPO_READONLY",
      unmetDemandCount: 2,
      lastUnmetAt: new Date(NOW - 60_000).toISOString(),
    }]);
    expect(groupByQueries.some(query => query.where.source?.in?.includes("PLANLOOP_CLOUD_VERIFIED_COMPANION"))).toBe(true);
    const retry = await service.recommendWorkspaceCapabilities({
      organizationId: ORGANIZATION_ID,
      workspaceId: WORKSPACE_ID,
      actorUserId: ACTOR_ID,
      requestId: "recommendation-request-1",
      enabledCapabilityIds: [],
      now: NOW + 10_000,
    });
    const nextShownResponse = await service.recommendWorkspaceCapabilities({
      organizationId: ORGANIZATION_ID,
      workspaceId: WORKSPACE_ID,
      actorUserId: ACTOR_ID,
      requestId: "recommendation-request-2",
      enabledCapabilityIds: [],
      now: NOW + 20_000,
    });
    expect(retry.recommendations).toEqual(recommendations.recommendations);
    expect(nextShownResponse.recommendations).toEqual(recommendations.recommendations);
    const recommendationEvents = events.filter(event => event.eventType === "RECOMMENDED");
    expect(recommendationEvents).toHaveLength(2);
    expect(recommendationEvents.map(event => event.requestId)).toEqual([null, null]);
    expect(new Set(recommendationEvents.map(event => event.sourceEventKey)).size).toBe(2);
  });

  it("atomically bounds Cloud-observed events per workspace and UTC day while allowing retries at the limit", async () => {
    const { prisma, events } = createFakePrisma([], MAX_CLOUD_OBSERVED_EVENTS_PER_WORKSPACE_UTC_DAY - 2);
    const service = new PlatformCapabilityUsageAnalyticsService(prisma);
    const firstInput = {
      organizationId: ORGANIZATION_ID,
      workspaceId: WORKSPACE_ID,
      capabilityId: "CLOUD_SYNC",
      operationId: "projects.project_create",
      eventType: "USED" as const,
      result: "SUCCEEDED" as const,
      actorUserId: ACTOR_ID,
      requestId: "cloud-quota-first-request",
      now: NOW,
    };
    const first = await service.recordCloudRuntimeEvent(firstInput);
    const writes = await Promise.allSettled(Array.from({ length: 20 }, (_, index) => service.recordCloudRuntimeEvent({
      ...firstInput,
      requestId: `cloud-quota-request-${index}`,
    })));

    expect(writes.filter(result => result.status === "fulfilled")).toHaveLength(1);
    expect(writes.filter(result => result.status === "rejected")).toHaveLength(19);
    expect(writes.filter(result => result.status === "rejected").every(result =>
      result.status === "rejected" && (result.reason as { code?: string }).code === "CAPABILITY_USAGE_WORKSPACE_DAILY_QUOTA_EXCEEDED",
    )).toBe(true);
    await expect(service.recordCloudRuntimeEvent(firstInput)).resolves.toMatchObject({ eventId: first.eventId, idempotent: true });
    await expect(service.recordCloudRuntimeEvent({ ...firstInput, requestId: "cloud-quota-over-limit" }))
      .rejects.toMatchObject({ code: "CAPABILITY_USAGE_WORKSPACE_DAILY_QUOTA_EXCEEDED", httpStatus: 429 });
    expect(events).toHaveLength(2);
  });

  it("returns recommendations when the workspace daily analytics ledger is full", async () => {
    const { prisma, events } = createFakePrisma([{
      source: "PLANLOOP_CLOUD_VERIFIED_COMPANION",
      capabilityId: "LOCAL_REPO_READONLY",
      _count: { _all: 2 },
      _max: { occurredAt: new Date(NOW - 60_000) },
    }], MAX_CLOUD_OBSERVED_EVENTS_PER_WORKSPACE_UTC_DAY);
    const service = new PlatformCapabilityUsageAnalyticsService(prisma, async () => true);

    const result = await service.recommendWorkspaceCapabilities({
      organizationId: ORGANIZATION_ID,
      workspaceId: WORKSPACE_ID,
      actorUserId: ACTOR_ID,
      requestId: "recommendation-ledger-full",
      enabledCapabilityIds: [],
      now: NOW,
    });

    expect(result.recommendations).toEqual([{
      capabilityId: "LOCAL_REPO_READONLY",
      unmetDemandCount: 2,
      lastUnmetAt: new Date(NOW - 60_000).toISOString(),
    }]);
    expect(events).toEqual([]);
  });

  it("records Cloud-verified Companion use and demand receipts with idempotent retention", async () => {
    const { prisma, events } = createFakePrisma();
    const service = new PlatformCapabilityUsageAnalyticsService(prisma);
    const usedInput = {
      organizationId: ORGANIZATION_ID,
      workspaceId: WORKSPACE_ID,
      actorUserId: ACTOR_ID,
      sessionId: SESSION_ID,
      repositoryId: REPOSITORY_ID,
      goalRef: "77777777-7777-4777-8777-777777777777",
      requestId: "88888888-8888-4888-8888-888888888888",
      receiptDigest: "a".repeat(64),
      eventType: "USED" as const,
      result: "SUCCEEDED" as const,
      now: NOW,
    };
    const first = await service.recordVerifiedCompanionCapabilityEvent(usedInput);
    const retry = await service.recordVerifiedCompanionCapabilityEvent(usedInput);
    const unmet = await service.recordVerifiedCompanionCapabilityEvent({
      ...usedInput,
      requestId: "99999999-9999-4999-8999-999999999999",
      receiptDigest: "b".repeat(64),
      eventType: "UNMET_DEMAND",
      result: "DENIED",
    });

    expect(first.idempotent).toBe(false);
    expect(retry).toMatchObject({ eventId: first.eventId, idempotent: true });
    expect(unmet.idempotent).toBe(false);
    expect(events).toHaveLength(2);
    expect(events[0]).toMatchObject({
      source: "PLANLOOP_CLOUD_VERIFIED_COMPANION",
      runtimeId: "codex-companion",
      capabilityId: "LOCAL_SOURCE_WRITE",
      operationId: "runtime.source_mutation",
      eventType: "USED",
      result: "SUCCEEDED",
      sessionId: SESSION_ID,
      repositoryId: REPOSITORY_ID,
      goalRef: "77777777-7777-4777-8777-777777777777",
    });
    expect(events[0]!.expiresAt.getTime()).toBe(NOW + 90 * 24 * 60 * 60 * 1_000);
    expect(events[1]).toMatchObject({ eventType: "UNMET_DEMAND", result: "DENIED", runtimeId: "codex-companion" });
    expect(events[1]!.expiresAt.getTime()).toBe(NOW + 180 * 24 * 60 * 60 * 1_000);
    expect(events.some(event => (event as any).receiptDigest)).toBe(false);
  });

  it("applies the Cloud workspace/day cap to session-bound Companion receipts as well", async () => {
    const { prisma, events } = createFakePrisma([], MAX_CLOUD_OBSERVED_EVENTS_PER_WORKSPACE_UTC_DAY);
    const service = new PlatformCapabilityUsageAnalyticsService(prisma);
    await expect(service.recordVerifiedCompanionCapabilityEvent({
      organizationId: ORGANIZATION_ID,
      workspaceId: WORKSPACE_ID,
      actorUserId: ACTOR_ID,
      sessionId: SESSION_ID,
      repositoryId: REPOSITORY_ID,
      goalRef: "77777777-7777-4777-8777-777777777777",
      requestId: "88888888-8888-4888-8888-888888888888",
      receiptDigest: "c".repeat(64),
      eventType: "USED",
      result: "SUCCEEDED",
      now: NOW,
    })).rejects.toMatchObject({ code: "CAPABILITY_USAGE_WORKSPACE_DAILY_QUOTA_EXCEEDED", httpStatus: 429 });
    expect(events).toEqual([]);
  });

  it("retains the per-session bound for Cloud-verified Companion receipts", async () => {
    const { prisma, events } = createFakePrisma();
    for (let index = 0; index < MAX_RUNTIME_REPORTED_EVENTS_PER_SESSION; index += 1) {
      events.push({
        organizationId: ORGANIZATION_ID,
        workspaceId: WORKSPACE_ID,
        sessionId: SESSION_ID,
        source: "PLANLOOP_CLOUD_VERIFIED_COMPANION",
        occurredAt: new Date(NOW - 10_000),
      });
    }
    const service = new PlatformCapabilityUsageAnalyticsService(prisma);
    await expect(service.recordVerifiedCompanionCapabilityEvent({
      organizationId: ORGANIZATION_ID,
      workspaceId: WORKSPACE_ID,
      actorUserId: ACTOR_ID,
      sessionId: SESSION_ID,
      repositoryId: REPOSITORY_ID,
      goalRef: "77777777-7777-4777-8777-777777777777",
      requestId: "88888888-8888-4888-8888-888888888888",
      receiptDigest: "d".repeat(64),
      eventType: "USED",
      result: "SUCCEEDED",
      now: NOW,
    })).rejects.toMatchObject({ code: "CAPABILITY_USAGE_SESSION_QUOTA_EXCEEDED", httpStatus: 429 });
    expect(events).toHaveLength(MAX_RUNTIME_REPORTED_EVENTS_PER_SESSION);
  });
});
