import { describe, expect, it } from "vitest";
import { buildCloudApp } from "../src/app.js";
import { InMemoryDeviceStore } from "../src/deviceService.js";
import { InMemoryProviderCandidateStore } from "../src/providerBinding.js";

const goalId = "33333333-3333-4333-8333-333333333333";
const workspaceId = "22222222-2222-4222-8222-222222222222";

function app(withPersistence = false) {
  return buildCloudApp({
    providerStore: new InMemoryProviderCandidateStore([]),
    deviceStore: new InMemoryDeviceStore(),
    ...(withPersistence ? { goalBindingPrisma: {} as any } : {}),
    resolveMembership: async () => ({ membershipActive: true, role: "workspace_admin", userId: "55555555-5555-4555-8555-555555555555" }),
  });
}

describe("Goal lifecycle HTTP boundary", () => {
  it("fails closed when lifecycle persistence is unavailable", async () => {
    const server = app();
    const response = await server.inject({ method: "GET", url: `/v1/goals/${goalId}/lifecycle`, headers: { authorization: "Bearer missing" } });
    expect(response.statusCode).toBe(503);
    expect(response.json()).toEqual({ error: "RUNTIME_NOT_READY" });
    await server.close();
  });

  it("rejects unknown request fields before any lifecycle mutation", async () => {
    const server = app(true);
    const response = await server.inject({ method: "POST", url: `/v1/goals/${goalId}/terminal-blocked`, payload: { workspaceId, sessionId: "66666666-6666-4666-8666-666666666666", deviceId: "77777777-7777-4777-8777-777777777777", membershipId: "88888888-8888-4888-8888-888888888888", repositoryId: "44444444-4444-4444-8444-444444444444", expectedAuthorityRevision: 1, expectedHead: "head", providerGoalId: "provider-goal", providerThreadId: "provider-thread", providerState: "BLOCKED", reason: "blocked", idempotencyKey: "once", activeGoalRef: "legacy" } });
    expect(response.statusCode).toBe(400);
    expect(response.json()).toEqual({ error: "INVALID_REQUEST" });
    await server.close();
  });

  it("requires an explicit workspace scope before authenticating or reading lifecycle state", async () => {
    const server = app(true);
    const response = await server.inject({ method: "GET", url: `/v1/goals/${goalId}/lifecycle`, headers: { authorization: "Bearer missing" } });
    expect(response.statusCode).toBe(400);
    expect(response.json()).toEqual({ error: "INVALID_REQUEST" });
    await server.close();
  });
});
