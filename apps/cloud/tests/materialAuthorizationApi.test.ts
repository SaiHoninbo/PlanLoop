import { describe, expect, it } from "vitest";
import { buildCloudApp } from "../src/app.js";
import { InMemoryDeviceStore } from "../src/deviceService.js";
import { InMemoryProviderCandidateStore } from "../src/providerBinding.js";
import { issueMaterialAuthorization } from "../src/materialAuthorizationService.js";

const organizationId = "11111111-1111-4111-8111-111111111111";
const workspaceId = "22222222-2222-4222-8222-222222222222";
const sessionId = "33333333-3333-4333-8333-333333333333";
const deviceId = "44444444-4444-4444-8444-444444444444";
const repositoryId = "55555555-5555-4555-8555-555555555555";
const goalId = "66666666-6666-4666-8666-666666666666";
const actorUserId = "77777777-7777-4777-8777-777777777777";
const operation = "TRUSTED_OPERATOR_RUNTIME_PROVISIONING";
const digests = { scopeDigest: "a".repeat(64), targetDigest: "b".repeat(64), planDigest: "c".repeat(64) };

function materialLedger() {
  const rows: any[] = [];
  const prisma: any = {
    auditEvent: {
      findMany: async ({ where }: any = {}) => rows.filter(row => (!where.organizationId || row.organizationId === where.organizationId) && (!where.resourceId || row.resourceId === where.resourceId)).sort((a, b) => a.createdAt.getTime() - b.createdAt.getTime()),
      create: async ({ data }: any) => { const row = { id: `${rows.length + 1}`, ...data, createdAt: new Date(`2026-09-20T00:0${rows.length}:00.000Z`) }; rows.push(row); return row; },
    },
    $transaction: async (callback: (tx: any) => unknown) => callback(prisma),
  };
  return prisma;
}

describe("material authorization capability readback", () => {
  it("returns only the exact Cloud grant bound to the active capability", async () => {
    const materialAuthorizationPrisma = materialLedger();
    await issueMaterialAuthorization(materialAuthorizationPrisma, { organizationId, approvalRef: "approval-api", goalId, operation, ...digests, authorityRevision: 8, approvedAt: new Date(Date.now() - 1_000), expiresAt: new Date(Date.now() + 60_000), actorUserId });
    const session = { id: sessionId, organizationId, workspaceId, deviceId, membershipId: null, projectRef: null, repositoryId, activeGoalRef: "provider-goal", authorityRevision: 8, status: "ACTIVE", createdByUserId: actorUserId, closedAt: null };
    const controlPlaneStore: any = {
      introspectCapability: async () => ({ snapshotVersion: 1, sessionId, workspaceId, deviceId, repositoryId, canonicalAlias: "planloop", canonicalRepoPathHash: "a".repeat(64), locationRevision: 1, registryRevision: 1, activeGoalRef: "provider-goal", authorityRevision: 8, scope: ["readonly_filesystem"], expiresAt: "2099-09-20T00:00:00.000Z" }),
      getSession: async () => session,
    };
    const app = buildCloudApp({
      providerStore: new InMemoryProviderCandidateStore([]),
      deviceStore: new InMemoryDeviceStore(),
      controlPlaneStore,
      materialAuthorizationPrisma,
      goalBindingPrisma: { goal: { findUnique: async () => ({ id: goalId, codexGoalId: "provider-goal", status: "ACTIVE" }) } } as any,
      resolveMembership: async () => ({ membershipActive: true, role: "workspace_owner", userId: actorUserId }),
    });
    const query = new URLSearchParams({ workspaceId, sessionId, deviceId, goalId, operation, ...digests, authorityRevision: "8" });
    const response = await app.inject({ method: "GET", url: `/v1/control-capabilities/material-authorizations/approval-api?${query}`, headers: { authorization: `Bearer ${"capability-token-123456"}` } });
    expect(response.statusCode).toBe(200);
    expect(response.json()).toMatchObject({ approvalRef: "approval-api", goalId, status: "ACTIVE", operation });
    await app.close();
  });

  it("rejects scope drift without mutating the ledger", async () => {
    const app = buildCloudApp({ providerStore: new InMemoryProviderCandidateStore([]), deviceStore: new InMemoryDeviceStore(), materialAuthorizationPrisma: {} as any, controlPlaneStore: {} as any, goalBindingPrisma: {} as any, resolveMembership: async () => ({ membershipActive: true, role: "workspace_owner", userId: actorUserId }) });
    const response = await app.inject({ method: "GET", url: "/v1/control-capabilities/material-authorizations/approval-api", headers: { authorization: "Bearer too-short" } });
    expect(response.statusCode).toBe(400);
    expect(response.json()).toEqual({ error: "INVALID_REQUEST" });
    await app.close();
  });

  it("consumes only the exact active Cloud grant through the scoped session route", async () => {
    const materialAuthorizationPrisma = materialLedger();
    await issueMaterialAuthorization(materialAuthorizationPrisma, { organizationId, approvalRef: "approval-consume-api", goalId, operation, ...digests, authorityRevision: 8, approvedAt: new Date(Date.now() - 1_000), expiresAt: new Date(Date.now() + 60_000), actorUserId });
    const session = { id: sessionId, organizationId, workspaceId, deviceId, membershipId: "88888888-8888-4888-8888-888888888888", projectRef: null, repositoryId, activeGoalRef: "provider-goal", authorityRevision: 8, status: "ACTIVE", createdByUserId: actorUserId, closedAt: null };
    const controlPlaneStore: any = {
      introspectCapability: async () => ({ snapshotVersion: 1, sessionId, workspaceId, deviceId, repositoryId, canonicalAlias: "planloop", canonicalRepoPathHash: "a".repeat(64), locationRevision: 1, registryRevision: 1, activeGoalRef: "provider-goal", authorityRevision: 8, scope: ["readonly_filesystem"], expiresAt: "2099-09-20T00:00:00.000Z" }),
      getSession: async () => session,
      isDeviceActive: async () => true,
      isRepositoryAssignedToMembership: async () => true,
      isRepositoryDeclaredForDevice: async () => true,
    };
    const app = buildCloudApp({
      providerStore: new InMemoryProviderCandidateStore([]),
      deviceStore: new InMemoryDeviceStore(),
      controlPlaneStore,
      materialAuthorizationPrisma,
      goalBindingPrisma: { goal: { findUnique: async () => ({ id: goalId, codexGoalId: "provider-goal", status: "ACTIVE" }) } } as any,
      resolveMembership: async () => ({ membershipActive: true, role: "workspace_owner", membershipId: session.membershipId, userId: actorUserId }),
    });
    const body = { workspaceId, sessionId, deviceId, goalId, operation, ...digests, authorityRevision: 8, consumedBy: "device-consumer-1", consumptionRef: "consume-api-1" };
    const response = await app.inject({ method: "POST", url: "/v1/control-capabilities/material-authorizations/approval-consume-api/consume", headers: { authorization: "Bearer capability-token-123456", "content-type": "application/json" }, payload: body });
    expect(response.statusCode).toBe(200);
    expect(response.json()).toMatchObject({ approvalRef: "approval-consume-api", status: "CONSUMED", goalId, operation, consumedBy: "device-consumer-1", consumptionRef: "consume-api-1" });
    const replay = await app.inject({ method: "POST", url: "/v1/control-capabilities/material-authorizations/approval-consume-api/consume", headers: { authorization: "Bearer capability-token-123456", "content-type": "application/json" }, payload: body });
    expect(replay.statusCode).toBe(200);
    const stale = await app.inject({ method: "POST", url: "/v1/control-capabilities/material-authorizations/approval-consume-api/consume", headers: { authorization: "Bearer capability-token-123456", "content-type": "application/json" }, payload: { ...body, authorityRevision: 9, consumptionRef: "consume-api-stale" } });
    expect(stale.statusCode).toBe(401);
    await app.close();
  });
});
