import { describe, expect, it } from "vitest";
import { buildCloudApp } from "../src/app.js";
import { InMemoryDeviceStore } from "../src/deviceService.js";
import { InMemoryProviderCandidateStore } from "../src/providerBinding.js";

const organizationId = "11111111-1111-4111-8111-111111111111";
const workspaceId = "22222222-2222-4222-8222-222222222222";
const sessionId = "33333333-3333-4333-8333-333333333333";
const deviceId = "44444444-4444-4444-8444-444444444444";
const repositoryId = "55555555-5555-4555-8555-555555555555";
const actorUserId = "66666666-6666-4666-8666-666666666666";

describe("fresh-session work-context capability readback", () => {
  it("projects the existing Cloud Intent scope without authorizing execution", async () => {
    const session = { id: sessionId, organizationId, workspaceId, deviceId, membershipId: null, projectRef: "intent-1", repositoryId, activeGoalRef: "provider-goal", authorityRevision: 4, status: "ACTIVE", createdByUserId: actorUserId, closedAt: null };
    const controlPlaneStore: any = {
      introspectCapability: async () => ({ snapshotVersion: 1, sessionId, workspaceId, deviceId, repositoryId, canonicalAlias: "planloop", canonicalRepoPathHash: "a".repeat(64), locationRevision: 1, registryRevision: 1, activeGoalRef: "provider-goal", authorityRevision: 4, scope: ["readonly_filesystem"], expiresAt: "2099-09-20T00:00:00.000Z" }),
      getSession: async () => session,
    };
    const engineeringIntentPrisma: any = {
      workspace: { findUnique: async () => ({ id: workspaceId, organizationId, displayName: "PlanLoop", active: true }) },
      engineeringIntent: { findMany: async () => [{ id: "intent-1", currentRevision: 1, currentState: "INTENT_READY", goalId: null, updatedAt: new Date("2026-09-20T00:00:00.000Z") }] },
    };
    const app = buildCloudApp({ providerStore: new InMemoryProviderCandidateStore([]), deviceStore: new InMemoryDeviceStore(), controlPlaneStore, engineeringIntentPrisma, resolveMembership: async () => ({ membershipActive: true, role: "workspace_owner", userId: actorUserId }) });
    const query = new URLSearchParams({ workspaceId, sessionId, deviceId });
    const response = await app.inject({ method: "GET", url: `/v1/control-capabilities/fresh-session-work-context?${query}`, headers: { authorization: "Bearer capability-token-123456" } });
    expect(response.statusCode).toBe(200);
    expect(response.json()).toMatchObject({ resolution: "AUTO_BOUND", selected: { workspaceId, intentId: "intent-1" }, executionAuthorized: false });
    await app.close();
  });
});
