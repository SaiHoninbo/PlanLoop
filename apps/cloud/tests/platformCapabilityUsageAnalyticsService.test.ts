import { describe, expect, it } from "vitest";
import { Prisma, type PrismaClient } from "@prisma/client";
import { PlatformCapabilityUsageAnalyticsService } from "../src/platformCapabilityUsageAnalyticsService.js";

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

function createFakePrisma(groupResults: unknown[] = []) {
  const events: Array<Record<string, any>> = [];
  const prisma: any = {
    platformCapabilityUsageEvent: {
      create: async ({ data }: any) => {
        if (events.some(event => event.sourceEventKey === data.sourceEventKey)) throw knownRequestError("P2002");
        events.push(data);
        return data;
      },
      findUnique: async ({ where }: any) => events.find(event => event.sourceEventKey === where.sourceEventKey) ?? null,
      groupBy: async () => groupResults,
    },
  };
  return { prisma: prisma as PrismaClient, events };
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
    const { prisma, events } = createFakePrisma([
      { capabilityId: "LOCAL_REPO_READONLY", eventType: "USED", result: "SUCCEEDED", _count: { _all: 4 } },
      { capabilityId: "LOCAL_REPO_READONLY", eventType: "UNMET_DEMAND", result: "DENIED", _count: { _all: 2 } },
      { capabilityId: "LOCAL_REPO_READONLY", eventType: "RECOMMENDED", result: "SHOWN", _count: { _all: 1 } },
    ]);
    (prisma as any).platformCapabilityUsageEvent.groupBy = async (query: any) => query.by.includes("eventType")
      ? [
        { capabilityId: "LOCAL_REPO_READONLY", eventType: "USED", result: "SUCCEEDED", _count: { _all: 4 } },
        { capabilityId: "LOCAL_REPO_READONLY", eventType: "UNMET_DEMAND", result: "DENIED", _count: { _all: 2 } },
        { capabilityId: "LOCAL_REPO_READONLY", eventType: "RECOMMENDED", result: "SHOWN", _count: { _all: 1 } },
      ]
      : [
        { capabilityId: "LOCAL_REPO_READONLY", _count: { _all: 2 }, _max: { occurredAt: new Date(NOW - 60_000) } },
        { capabilityId: "CLOUD_SYNC", _count: { _all: 3 }, _max: { occurredAt: new Date(NOW - 30_000) } },
      ];
    const service = new PlatformCapabilityUsageAnalyticsService(prisma, async id => id === "LOCAL_REPO_READONLY");

    const analytics = await service.readWorkspaceAnalytics({ organizationId: ORGANIZATION_ID, workspaceId: WORKSPACE_ID, windowDays: 7, now: NOW });
    expect(analytics.totals).toEqual({ used: 4, succeeded: 4, failed: 0, unmetDemand: 2, recommended: 1 });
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
    expect(recommendationEvents.map(event => event.requestId)).toEqual([
      "recommendation-request-1",
      "recommendation-request-2",
    ]);
  });
});
