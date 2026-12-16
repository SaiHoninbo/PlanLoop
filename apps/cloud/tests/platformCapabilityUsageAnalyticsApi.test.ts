import { afterEach, describe, expect, it } from "vitest";
import { buildCloudApp } from "../src/app.js";
import { InMemoryDeviceStore } from "../src/deviceService.js";
import { InMemoryProviderCandidateStore } from "../src/providerBinding.js";
import {
  createNativeApiTestRuntime,
  issueNativeApiTestBearer,
  NATIVE_API_TEST_MEMBERSHIP_ID,
  NATIVE_API_TEST_USER_ID,
} from "./helpers/nativeApiAuthFixture.js";

const ORGANIZATION_ID = "11111111-1111-4111-8111-111111111111";
const WORKSPACE_ID = "22222222-2222-4222-8222-222222222222";
const SESSION_ID = "33333333-3333-4333-8333-333333333333";
const DEVICE_ID = "44444444-4444-4444-8444-444444444444";
const REPOSITORY_ID = "55555555-5555-4555-8555-555555555555";
const GOAL_REF = "goal-analytics-test";
const CAPABILITY_TOKEN = "test_capability_token_1234567890";
const REQUEST_ID = "66666666-6666-4666-8666-666666666666";
const ISSUED_AT = new Date(Date.now() - 60 * 1000).toISOString();
const EXPIRES_AT = new Date(Date.now() + 60 * 60 * 1000).toISOString();

function authoritySnapshot() {
  return {
    snapshotVersion: "1.1",
    sessionId: SESSION_ID,
    workspaceId: WORKSPACE_ID,
    deviceId: DEVICE_ID,
    repositoryId: REPOSITORY_ID,
    canonicalAlias: "repo",
    canonicalRepoPathHash: "a".repeat(64),
    locationRevision: 1,
    registryRevision: 1,
    activeGoalRef: GOAL_REF,
    authorityRevision: 3,
    scope: ["readonly_filesystem"],
    expiresAt: EXPIRES_AT,
  } as any;
}

function authorityPolicy(
  effect: "ALLOW" | "DENY",
  capabilityId = "LOCAL_REPO_READONLY",
  additionalCapabilities: Record<string, "ALLOW" | "DENY"> = {},
) {
  return {
    snapshotVersion: 2,
    sessionId: SESSION_ID,
    workspaceId: WORKSPACE_ID,
    deviceId: DEVICE_ID,
    repositoryId: REPOSITORY_ID,
    canonicalAlias: "repo",
    canonicalRepoPathHash: "a".repeat(64),
    locationRevision: 1,
    registryRevision: 1,
    activeGoalRef: GOAL_REF,
    authorityRevision: 3,
    defaultEffect: "DENY",
    capabilities: Object.entries({ [capabilityId]: effect, ...additionalCapabilities }).map(([requiredCapabilityId, capabilityEffect]) => ({
      capabilityId: requiredCapabilityId,
      effect: capabilityEffect,
      binding: { workspaceId: WORKSPACE_ID, sessionId: SESSION_ID, deviceId: DEVICE_ID, repositoryId: REPOSITORY_ID, goalRef: GOAL_REF },
      authorityRevision: 3,
      issuedAt: ISSUED_AT,
      expiresAt: EXPIRES_AT,
    })),
    issuedAt: ISSUED_AT,
    expiresAt: EXPIRES_AT,
  } as any;
}

describe("platform capability runtime usage analytics API", () => {
  const apps: Array<Awaited<ReturnType<typeof buildCloudApp>>> = [];
  afterEach(async () => {
    await Promise.all(apps.splice(0).map(app => app.close(() => undefined)));
  });

  async function createApp(
    effect: "ALLOW" | "DENY" = "ALLOW",
    policyCapabilityId = "LOCAL_REPO_READONLY",
    policyScope: { organizationId?: string; workspaceId?: string } = {},
    additionalPolicyCapabilities: Record<string, "ALLOW" | "DENY"> = {},
  ) {
    const humanToken = await issueNativeApiTestBearer(ORGANIZATION_ID);
    const runtimeEvents: unknown[] = [];
    const recommendationCalls: unknown[] = [];
    const controlPlaneStore = {
      introspectCapability: async () => authoritySnapshot(),
      getSession: async () => ({
        id: SESSION_ID,
        organizationId: ORGANIZATION_ID,
        workspaceId: WORKSPACE_ID,
        deviceId: DEVICE_ID,
        membershipId: NATIVE_API_TEST_MEMBERSHIP_ID,
        repositoryId: REPOSITORY_ID,
        activeGoalRef: GOAL_REF,
        authorityRevision: 3,
        status: "ACTIVE",
        closedAt: null,
      }),
      readCapabilityPolicyV2ForSession: async () => authorityPolicy(effect, policyCapabilityId, additionalPolicyCapabilities),
      readWorkspaceCapabilityPolicy: async () => ({
        organizationId: policyScope.organizationId ?? ORGANIZATION_ID,
        workspaceId: policyScope.workspaceId ?? WORKSPACE_ID,
        revision: 1,
        overrides: [],
      }),
    };
    const platformCapabilityUsageAnalytics = {
      recordRuntimeEvent: async (input: unknown) => {
        runtimeEvents.push(input);
        return { eventId: "event-1", eventDigest: "a".repeat(64), occurredAt: ISSUED_AT, idempotent: false };
      },
      readWorkspaceAnalytics: async (input: unknown) => ({ contractVersion: 1, source: "CLOUD_APPEND_ONLY_USAGE_EVENTS", ...(input as Record<string, unknown>) }),
      recommendWorkspaceCapabilities: async (input: unknown) => {
        recommendationCalls.push(input);
        return { contractVersion: 1, source: "CLOUD_UNMET_DEMAND", windowDays: 30, recommendations: [] };
      },
    };
    const app = buildCloudApp({
      providerStore: new InMemoryProviderCandidateStore([]),
      deviceStore: new InMemoryDeviceStore(),
      nativeHumanAuth: createNativeApiTestRuntime(ORGANIZATION_ID),
      controlPlaneStore: controlPlaneStore as any,
      platformCapabilityUsageAnalytics: platformCapabilityUsageAnalytics as any,
      resolveMembership: async () => ({ membershipActive: true, role: "workspace_admin", membershipId: NATIVE_API_TEST_MEMBERSHIP_ID, userId: NATIVE_API_TEST_USER_ID }),
    });
    apps.push(app);
    return { app, humanToken, runtimeEvents, recommendationCalls };
  }

  it("accepts a mapped operation result only under a live, exact capability authority", async () => {
    const { app, runtimeEvents } = await createApp("ALLOW");
    const response = await app.inject({
      method: "POST",
      url: "/v1/control-capabilities/usage-events",
      headers: { authorization: `Bearer ${CAPABILITY_TOKEN}` },
      payload: {
        requestId: REQUEST_ID,
        capabilityId: "LOCAL_REPO_READONLY",
        runtimeId: "planloop-mcp",
        operationId: "mcp.read_file",
        eventType: "USED",
        result: "SUCCEEDED",
      },
    });

    expect(response.statusCode).toBe(201);
    expect(runtimeEvents).toEqual([{
      organizationId: ORGANIZATION_ID,
      workspaceId: WORKSPACE_ID,
      capabilityId: "LOCAL_REPO_READONLY",
      runtimeId: "planloop-mcp",
      operationId: "mcp.read_file",
      eventType: "USED",
      result: "SUCCEEDED",
      sessionId: SESSION_ID,
      repositoryId: REPOSITORY_ID,
      goalRef: GOAL_REF,
      requestId: REQUEST_ID,
    }]);
  });

  it("accepts an explicitly mapped Companion event through the authenticated Desktop bridge", async () => {
    const { app, runtimeEvents } = await createApp("ALLOW", "LOCAL_SOURCE_WRITE");
    const response = await app.inject({
      method: "POST",
      url: "/v1/control-capabilities/usage-events",
      headers: { authorization: `Bearer ${CAPABILITY_TOKEN}` },
      payload: {
        requestId: REQUEST_ID,
        capabilityId: "LOCAL_SOURCE_WRITE",
        operationId: "runtime.source_mutation",
        runtimeId: "codex-companion",
        eventType: "USED",
        result: "SUCCEEDED",
      },
    });

    expect(response.statusCode).toBe(201);
    expect(runtimeEvents).toEqual([expect.objectContaining({
      capabilityId: "LOCAL_SOURCE_WRITE",
      runtimeId: "codex-companion",
      operationId: "runtime.source_mutation",
      eventType: "USED",
      result: "SUCCEEDED",
      requestId: REQUEST_ID,
    })]);
  });

  it("accepts Companion unmet demand only when the current workspace policy denies the capability", async () => {
    const { app, runtimeEvents } = await createApp("DENY", "LOCAL_SOURCE_WRITE");
    const response = await app.inject({
      method: "POST",
      url: "/v1/control-capabilities/usage-events",
      headers: { authorization: `Bearer ${CAPABILITY_TOKEN}` },
      payload: {
        requestId: REQUEST_ID,
        capabilityId: "LOCAL_SOURCE_WRITE",
        operationId: "runtime.source_mutation",
        runtimeId: "codex-companion",
        eventType: "UNMET_DEMAND",
        result: "DENIED",
      },
    });

    expect(response.statusCode).toBe(201);
    expect(runtimeEvents).toEqual([expect.objectContaining({
      capabilityId: "LOCAL_SOURCE_WRITE",
      runtimeId: "codex-companion",
      operationId: "runtime.source_mutation",
      eventType: "UNMET_DEMAND",
      result: "DENIED",
    })]);
  });

  it("rejects a Companion runtime claim for an operation it does not implement", async () => {
    const { app, runtimeEvents } = await createApp("ALLOW");
    const response = await app.inject({
      method: "POST",
      url: "/v1/control-capabilities/usage-events",
      headers: { authorization: `Bearer ${CAPABILITY_TOKEN}` },
      payload: {
        requestId: REQUEST_ID,
        capabilityId: "LOCAL_REPO_READONLY",
        operationId: "mcp.read_file",
        runtimeId: "codex-companion",
        eventType: "USED",
        result: "SUCCEEDED",
      },
    });

    expect(response.statusCode).toBe(409);
    expect(response.json()).toMatchObject({ error: "CAPABILITY_RUNTIME_OPERATION_UNMAPPED" });
    expect(runtimeEvents).toEqual([]);
  });

  it("accepts an unmet-demand event only when the current workspace policy denies it", async () => {
    const { app, runtimeEvents } = await createApp("DENY");
    const response = await app.inject({
      method: "POST",
      url: "/v1/control-capabilities/usage-events",
      headers: { authorization: `Bearer ${CAPABILITY_TOKEN}` },
      payload: {
        requestId: REQUEST_ID,
        capabilityId: "LOCAL_REPO_READONLY",
        runtimeId: "planloop-mcp",
        operationId: "mcp.read_file",
        eventType: "UNMET_DEMAND",
        result: "DENIED",
      },
    });

    expect(response.statusCode).toBe(201);
    expect(runtimeEvents[0]).toMatchObject({ eventType: "UNMET_DEMAND", result: "DENIED" });
  });

  it("rejects a used event when the current workspace policy denies the capability", async () => {
    const { app, runtimeEvents } = await createApp("DENY");
    const response = await app.inject({
      method: "POST",
      url: "/v1/control-capabilities/usage-events",
      headers: { authorization: `Bearer ${CAPABILITY_TOKEN}` },
      payload: {
        requestId: REQUEST_ID,
        capabilityId: "LOCAL_REPO_READONLY",
        runtimeId: "planloop-mcp",
        operationId: "mcp.read_file",
        eventType: "USED",
        result: "SUCCEEDED",
      },
    });

    expect(response.statusCode).toBe(409);
    expect(response.json()).toEqual({ error: "CAPABILITY_USAGE_NOT_AUTHORIZED" });
    expect(runtimeEvents).toEqual([]);
  });

  it("rejects forged operation mappings and mismatched unmet-demand claims", async () => {
    const { app } = await createApp("ALLOW");
    const forgedOperation = await app.inject({
      method: "POST",
      url: "/v1/control-capabilities/usage-events",
      headers: { authorization: `Bearer ${CAPABILITY_TOKEN}` },
      payload: { requestId: REQUEST_ID, capabilityId: "LOCAL_REPO_READONLY", runtimeId: "planloop-mcp", operationId: "mcp.unknown", eventType: "USED", result: "SUCCEEDED" },
    });
    const falseDemand = await app.inject({
      method: "POST",
      url: "/v1/control-capabilities/usage-events",
      headers: { authorization: `Bearer ${CAPABILITY_TOKEN}` },
      payload: { requestId: "77777777-7777-4777-8777-777777777777", capabilityId: "LOCAL_REPO_READONLY", runtimeId: "planloop-mcp", operationId: "mcp.read_file", eventType: "UNMET_DEMAND", result: "DENIED" },
    });

    expect(forgedOperation.statusCode).toBe(409);
    expect(falseDemand.statusCode).toBe(409);
  });

  it("rejects a successful composite runtime claim unless every required capability is allowed", async () => {
    const { app, runtimeEvents } = await createApp("ALLOW", "AUTO_REPAIR", {}, {
      LOCAL_SOURCE_WRITE: "DENY",
      TEST_BUILD: "ALLOW",
    });
    const response = await app.inject({
      method: "POST",
      url: "/v1/control-capabilities/usage-events",
      headers: { authorization: `Bearer ${CAPABILITY_TOKEN}` },
      payload: {
        requestId: REQUEST_ID,
        capabilityId: "AUTO_REPAIR",
        operationId: "runtime.auto_repair",
        runtimeId: "codex-companion",
        eventType: "USED",
        result: "SUCCEEDED",
      },
    });

    expect(response.statusCode).toBe(409);
    expect(response.json()).toEqual({ error: "CAPABILITY_USAGE_NOT_AUTHORIZED" });
    expect(runtimeEvents).toEqual([]);
  });

  it("serves analytics and records recommendations only through workspace administration", async () => {
    const { app, humanToken, recommendationCalls } = await createApp();
    const analytics = await app.inject({ method: "GET", url: "/v1/workspaces/" + WORKSPACE_ID + "/capabilities/analytics?windowDays=7", headers: { authorization: `Bearer ${humanToken}` } });
    const recommendations = await app.inject({
      method: "POST",
      url: "/v1/workspaces/" + WORKSPACE_ID + "/capabilities/recommendations",
      headers: { authorization: `Bearer ${humanToken}`, "request-id": "caller-controlled-request-id" },
      payload: {},
    });
    const repeatedRecommendations = await app.inject({
      method: "POST",
      url: "/v1/workspaces/" + WORKSPACE_ID + "/capabilities/recommendations",
      headers: { authorization: `Bearer ${humanToken}`, "request-id": "caller-controlled-request-id" },
      payload: {},
    });
    const secondApp = await createApp();
    const independentInstanceRecommendation = await secondApp.app.inject({
      method: "POST",
      url: "/v1/workspaces/" + WORKSPACE_ID + "/capabilities/recommendations",
      headers: { authorization: `Bearer ${secondApp.humanToken}`, "request-id": "caller-controlled-request-id" },
      payload: {},
    });

    expect(analytics.statusCode).toBe(200);
    expect(analytics.json()).toMatchObject({ source: "CLOUD_APPEND_ONLY_USAGE_EVENTS", windowDays: 7 });
    expect(recommendations.statusCode).toBe(200);
    expect(repeatedRecommendations.statusCode).toBe(200);
    expect(independentInstanceRecommendation.statusCode).toBe(200);
    expect(recommendationCalls).toHaveLength(2);
    expect(secondApp.recommendationCalls).toHaveLength(1);
    expect(recommendationCalls[0]).toMatchObject({
      organizationId: ORGANIZATION_ID,
      workspaceId: WORKSPACE_ID,
      actorUserId: NATIVE_API_TEST_USER_ID,
      enabledCapabilityIds: [],
      requestId: expect.any(String),
    });
    expect(recommendationCalls[1]).toMatchObject({
      organizationId: ORGANIZATION_ID,
      workspaceId: WORKSPACE_ID,
      actorUserId: NATIVE_API_TEST_USER_ID,
      enabledCapabilityIds: [],
      requestId: expect.any(String),
    });
    expect((recommendationCalls[0] as Record<string, unknown>).requestId)
      .not.toBe((recommendationCalls[1] as Record<string, unknown>).requestId);
    expect((recommendationCalls[0] as Record<string, unknown>).requestId).not.toBe("caller-controlled-request-id");
    expect((recommendationCalls[0] as Record<string, unknown>).requestId).toEqual(expect.any(String));
    expect((recommendationCalls[0] as Record<string, unknown>).requestId).not.toHaveLength(0);
    expect((secondApp.recommendationCalls[0] as Record<string, unknown>).requestId)
      .not.toBe((recommendationCalls[0] as Record<string, unknown>).requestId);
  });

  it("rejects recommendations when the authoritative policy belongs to a different workspace", async () => {
    const { app, humanToken, recommendationCalls } = await createApp("ALLOW", "LOCAL_REPO_READONLY", {
      workspaceId: "33333333-3333-4333-8333-333333333333",
    });
    const response = await app.inject({
      method: "POST",
      url: `/v1/workspaces/${WORKSPACE_ID}/capabilities/recommendations`,
      headers: { authorization: `Bearer ${humanToken}` },
      payload: {},
    });

    expect(response.statusCode).toBe(409);
    expect(response.json()).toEqual({ error: "CAPABILITY_POLICY_SCOPE_MISMATCH" });
    expect(recommendationCalls).toHaveLength(0);
  });
});
