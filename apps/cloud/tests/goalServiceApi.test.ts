import { createNativeApiTestRuntime, issueNativeApiTestBearer } from "./helpers/nativeApiAuthFixture.js";
import { createHash, createSecretKey } from "node:crypto";
import { describe, expect, it } from "vitest";
import { canonicalGoalVersionBytes, type GoalContractPayload } from "@planloop/shared-contracts";
import { buildCloudApp } from "../src/app.js";
import { InMemoryDeviceStore } from "../src/deviceService.js";
import { InMemoryProviderCandidateStore, type ProviderCandidate } from "../src/providerBinding.js";
import { readGoalLifecycleByProviderIdentity } from "../src/goalService.js";

const goalId = "33333333-3333-4333-8333-333333333333";
const workspaceId = "22222222-2222-4222-8222-222222222222";
const organizationId = "11111111-1111-4111-8111-111111111111";
const membershipId = "88888888-8888-4888-8888-888888888888";
const actorUserId = "55555555-5555-4555-8555-555555555555";
const sessionId = "66666666-6666-4666-8666-666666666666";
const deviceId = "77777777-7777-4777-8777-777777777777";
const repositoryId = "44444444-4444-4444-8444-444444444444";
const bindingId = "99999999-9999-4999-8999-999999999999";
const providerGoalId = "provider-goal";
const providerThreadId = "provider-thread";
const recoverySecret = createSecretKey(Buffer.from("planloop-orphaned-goal-recovery-secret-32"));
const recoveryProvider: ProviderCandidate = {
  id: "recovery-provider-binding",
  organizationId,
  normalizedIssuer: "https://idp.example",
  canonicalAudience: "planloop-cloud",
  resolutionMode: "ISSUER_AUDIENCE_UNIQUE",
  tenantClaimName: null,
  canonicalTenantClaimValue: null,
  jwksUri: "https://idp.example/.well-known/jwks.json",
  allowedAlgorithms: ["HS256"],
  enabled: true,
  verificationKey: recoverySecret,
};

async function recoveryToken(): Promise<string> {
  return issueNativeApiTestBearer(recoveryProvider.organizationId, actorUserId);
}

function recoveryPrisma(options: { goalIds?: string[]; reusable?: boolean; terminalDisposition?: string | null; terminalAt?: Date | null; goalStatus?: string; runtimeDisposition?: string | null } = {}) {
  const goalIds = options.goalIds ?? [goalId];
  const goal = { id: goalId, organizationId, workspaceId, codexGoalId: providerGoalId, planloopGoalRef: null, status: options.goalStatus ?? "ACTIVE", createdByUserId: actorUserId, runtimeDisposition: options.runtimeDisposition ?? null, createdAt: new Date(), updatedAt: new Date() };
  const binding = { id: bindingId, organizationId, workspaceId, sessionId, goalId, goalVersionId: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa", goalVersion: 1, legacyActiveGoalRef: providerGoalId, repositoryId, canonicalRemoteIdentity: "https://github.com/SaiHoninbo/PlanLoop.git", branch: "main", inheritedHead: "89bdfe05ce105a5711c707ab605d84777018feb1", inheritedStatusDigest: "e3b0c44298fc1c149baf4c8996fb92427ae41e4649b934ca495991b7852b855", authorityRevision: 7, boundAt: new Date() };
  const session = { id: sessionId, organizationId, workspaceId, deviceId, membershipId, repositoryId, activeGoalRef: providerGoalId, currentGoalRepoBindingId: bindingId, currentGoalRepoBindingOrganizationId: organizationId, currentGoalRepoBindingWorkspaceId: workspaceId, authorityRevision: 7, status: "ACTIVE" };
  const tx = {
    providerThreadBinding: { findMany: async () => goalIds.map((id) => ({ id: "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb", goalId: id, providerGoalId, providerThreadId, reusable: options.reusable ?? true, terminalDisposition: options.terminalDisposition ?? null, terminalAt: options.terminalAt ?? null })) },
    goalLifecycleDisposition: { findMany: async () => [], findUnique: async () => null },
    providerGoalBindingAttestation: { findMany: async () => [] },
    goal: { findUnique: async () => goal },
    goalRepoBinding: { findMany: async () => [binding] },
    controlSession: { findUnique: async () => session },
    device: { findUnique: async () => ({ id: deviceId, organizationId, workspaceId, membershipId, status: "ACTIVE", desktopLeaseExpiresAt: new Date(Date.now() + 60_000) }) },
    membership: { findUnique: async () => ({ id: membershipId, workspaceId, userId: actorUserId, status: "ACTIVE", role: "workspace_admin", workspace: { organizationId, active: true, organization: { active: true } } }) },
    logicalRepository: { findUnique: async () => ({ id: repositoryId, organizationId, workspaceId, status: "ACTIVE" }) },
    goalSuccession: { findUnique: async () => null },
  };
  return { $transaction: async (callback: (value: typeof tx) => unknown) => callback(tx) };
}

function app(withPersistence = false) {
  return buildCloudApp({
    providerStore: new InMemoryProviderCandidateStore([]),
    deviceStore: new InMemoryDeviceStore(),
    ...(withPersistence ? { goalBindingPrisma: {} as any } : {}),
    resolveMembership: async () => ({ membershipActive: true, role: "workspace_admin", userId: "55555555-5555-4555-8555-555555555555" }),
  });
}

function preBindingTerminalizationPrisma() {
  const state: any = {
    goal: { id: goalId, organizationId, workspaceId, codexGoalId: providerGoalId, status: "ACTIVE", runtimeDisposition: null },
    session: { id: sessionId, organizationId, workspaceId, deviceId, membershipId, repositoryId, activeGoalRef: null, currentGoalRepoBindingId: null, currentGoalRepoBindingOrganizationId: null, currentGoalRepoBindingWorkspaceId: null, authorityRevision: 1, status: "ACTIVE" },
    disposition: null,
    threads: new Map<string, any>(),
  };
  const tx: any = {
    $queryRaw: async () => [],
    organization: { findUnique: async () => ({ id: organizationId, active: true }) },
    workspace: { findUnique: async () => ({ id: workspaceId, organizationId, active: true }) },
    membership: { findUnique: async () => ({ id: membershipId, userId: actorUserId, workspaceId, status: "ACTIVE", role: "workspace_admin" }), findFirst: async () => ({ id: membershipId, userId: actorUserId, workspaceId, status: "ACTIVE", role: "workspace_admin" }) },
    device: { findUnique: async () => ({ id: deviceId, membershipId, status: "ACTIVE", desktopLeaseExpiresAt: new Date(Date.now() + 60_000) }) },
    controlSession: { findUnique: async () => state.session },
    logicalRepository: { findUnique: async () => ({ id: repositoryId, organizationId, workspaceId, status: "ACTIVE" }) },
    membershipRepositoryAssignment: { findUnique: async () => ({ organizationId, workspaceId, membershipId, repositoryId }) },
    goalRepoBinding: { findFirst: async () => null },
    goal: { findUnique: async () => state.goal, update: async ({ data }: any) => Object.assign(state.goal, data) },
    goalLifecycleDisposition: { findUnique: async () => state.disposition, create: async ({ data }: any) => { state.disposition = data; return data; } },
    providerThreadBinding: { findUnique: async ({ where }: any) => state.threads.get(where.providerThreadId) ?? null, create: async ({ data }: any) => { state.threads.set(data.providerThreadId, data); return data; }, update: async ({ where, data }: any) => Object.assign(state.threads.get(where.providerThreadId), data) },
    goalSuccession: { findUnique: async () => null },
    auditEvent: { create: async () => ({}) },
  };
  return { state, $transaction: async (callback: (value: any) => unknown) => callback(tx) };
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

  it("allows an authenticated administrator to use explicit pre-binding recovery", async () => {
    const persistence = preBindingTerminalizationPrisma();
    const server = buildCloudApp({
      nativeHumanAuth: createNativeApiTestRuntime(recoveryProvider.organizationId),
      providerStore: new InMemoryProviderCandidateStore([recoveryProvider]),
      deviceStore: new InMemoryDeviceStore(),
      goalBindingPrisma: persistence as any,
      resolveMembership: async () => ({ membershipActive: true, role: "workspace_admin", membershipId, userId: actorUserId }),
    });
    const response = await server.inject({
      method: "POST",
      url: `/v1/goals/${goalId}/terminal-blocked`,
      headers: { authorization: `Bearer ${await recoveryToken()}` },
      payload: { workspaceId, sessionId, deviceId, membershipId, repositoryId, expectedAuthorityRevision: 1, expectedHead: "unverified-head", providerGoalId, providerThreadId: "provider-thread-pre-binding", providerState: "BLOCKED", terminalizationMode: "ADMINISTRATIVE_PRE_BINDING_RECOVERY", reason: "blocked before binding", idempotencyKey: "pre-binding-api-once" },
    });
    expect(response.statusCode).toBe(201);
    expect(response.json()).toMatchObject({ goalId, planloopDisposition: "BLOCKED_MATERIAL", providerState: "BLOCKED", providerThreadReusable: false });
    expect(persistence.state.goal.runtimeDisposition).toBe("BLOCKED_MATERIAL");
    await server.close();
  });

  it("rejects unknown closeout attestation fields before authentication", async () => {
    const server = app(true);
    const response = await server.inject({ method: "POST", url: `/v1/goals/${goalId}/lifecycle/closeout`, payload: { goalId, workspaceId, unexpected: true } });
    expect(response.statusCode).toBe(400);
    expect(response.json()).toEqual({ error: "GOAL_CLOSEOUT_REQUEST_INVALID" });
    await server.close();
  });

  it("requires an explicit workspace scope before authenticating or reading lifecycle state", async () => {
    const server = app(true);
    const response = await server.inject({ method: "GET", url: `/v1/goals/${goalId}/lifecycle`, headers: { authorization: "Bearer missing" } });
    expect(response.statusCode).toBe(400);
    expect(response.json()).toEqual({ error: "INVALID_REQUEST" });
    await server.close();
  });

  it("returns the current canonical Goal status through the authenticated no-store lifecycle route", async () => {
    const prisma = recoveryPrisma({ goalStatus: "ACTIVE" });
    const server = buildCloudApp({
      nativeHumanAuth: createNativeApiTestRuntime(recoveryProvider.organizationId),
      providerStore: new InMemoryProviderCandidateStore([recoveryProvider]),
      deviceStore: new InMemoryDeviceStore(),
      goalBindingPrisma: prisma as any,
      resolveMembership: async () => ({ membershipActive: true, role: "workspace_member", membershipId, userId: actorUserId }),
    });
    const response = await server.inject({
      method: "GET",
      url: `/v1/goals/${goalId}/lifecycle?workspaceId=${workspaceId}`,
      headers: { authorization: `Bearer ${await recoveryToken()}` },
    });
    expect(response.statusCode).toBe(200);
    expect(response.headers["cache-control"]).toBe("no-store");
    expect(response.json()).toMatchObject({
      goalId,
      workspaceId,
      organizationId,
      codexGoalId: providerGoalId,
      goalStatus: "ACTIVE",
      planloopDisposition: null,
      providerState: null,
    });
    expect(response.json()).not.toHaveProperty("createdByUserId");
    await server.close();

    const wrongWorkspaceServer = buildCloudApp({
      nativeHumanAuth: createNativeApiTestRuntime(recoveryProvider.organizationId),
      providerStore: new InMemoryProviderCandidateStore([recoveryProvider]),
      deviceStore: new InMemoryDeviceStore(),
      goalBindingPrisma: recoveryPrisma() as any,
      resolveMembership: async () => ({ membershipActive: true, role: "workspace_member", membershipId, userId: actorUserId }),
    });
    const wrongWorkspace = await wrongWorkspaceServer.inject({
      method: "GET",
      url: `/v1/goals/${goalId}/lifecycle?workspaceId=aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa`,
      headers: { authorization: `Bearer ${await recoveryToken()}` },
    });
    expect(wrongWorkspace.statusCode).toBe(404);
    expect(wrongWorkspace.headers["cache-control"]).toBe("no-store");
    await wrongWorkspaceServer.close();
  });

  it("fails closed for the authoritative binding bridge when persistence is unavailable", async () => {
    const server = app();
    const response = await server.inject({ method: "GET", url: `/v1/control-capabilities/goal-repo-bindings/current/${sessionId}`, headers: { authorization: "Bearer missing" } });
    expect(response.statusCode).toBe(503);
    expect(response.headers["cache-control"]).toBe("no-store");
    expect(response.json()).toEqual({ error: "RUNTIME_NOT_READY" });
    await server.close();
  });

  it("marks human GoalRepoBinding readback as non-cacheable", async () => {
    const server = app();
    const response = await server.inject({ method: "GET", url: `/v1/goal-repo-bindings/current/${sessionId}` });
    expect(response.statusCode).toBe(503);
    expect(response.headers["cache-control"]).toBe("no-store");
    await server.close();
  });

  it("accepts only a UUID predecessorBindingId at the explicit GoalRepoBinding request boundary", async () => {
    const server = app(true);
    const body = {
      workspaceId,
      sessionId,
      goalId,
      goalVersionId: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
      expectedAuthorityRevision: 5,
      repositoryId,
      canonicalRemoteIdentity: "https://github.com/SaiHoninbo/PlanLoop.git",
      branch: "main",
      inheritedHead: "89bdfe05ce105a5711c707ab605d84777018feb1",
      inheritedStatusDigest: "e3b0c44298fc1c149baf4c8996fb92427ae41e4649b934ca495991b7852b855",
      predecessorBindingId: bindingId,
    };
    const valid = await server.inject({ method: "POST", url: "/v1/goal-repo-bindings", payload: body });
    expect(valid.statusCode).toBe(401);
    const invalid = await server.inject({ method: "POST", url: "/v1/goal-repo-bindings", payload: { ...body, predecessorBindingId: "not-a-uuid" } });
    expect(invalid.statusCode).toBe(400);
    expect(invalid.json()).toEqual({ error: "INVALID_REQUEST" });
    await server.close();
  });

  it("rejects a capability scoped to a different session before reading authority", async () => {
    const server = buildCloudApp({ providerStore: new InMemoryProviderCandidateStore([]), deviceStore: new InMemoryDeviceStore(), controlPlaneStore: { introspectCapability: async () => ({ sessionId: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa", workspaceId, deviceId, repositoryId, activeGoalRef: providerGoalId, authorityRevision: 1, scope: ["readonly_filesystem"], expiresAt: "2099-07-19T00:05:00.000Z" }) } as any, goalBindingPrisma: {} as any, resolveMembership: async () => ({ membershipActive: true, role: "workspace_admin", userId: actorUserId }) });
    const response = await server.inject({ method: "GET", url: `/v1/control-capabilities/goal-repo-bindings/current/${sessionId}`, headers: { authorization: "Bearer capability-token-1234567890" } });
    expect(response.statusCode).toBe(401);
    expect(response.json()).toEqual({ error: "CAPABILITY_STALE" });
    await server.close();
  });

  it("returns a redacted authoritative projection for a matching readonly capability", async () => {
    const goalVersionId = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
    const contractPayload: GoalContractPayload = { objective: "read authoritative binding", acceptanceCriteria: [], constraints: [], nonGoals: [], stopConditions: [], verificationPolicy: {} };
    const contractDigest = createHash("sha256").update(canonicalGoalVersionBytes(contractPayload, 1)).digest("hex");
    const binding = { id: bindingId, organizationId, workspaceId, sessionId, goalId, goalVersionId, goalVersion: 1, legacyActiveGoalRef: providerGoalId, repositoryId, canonicalRemoteIdentity: "https://github.com/SaiHoninbo/PlanLoop.git", branch: "main", inheritedHead: "89bdfe05ce105a5711c707ab605d84777018feb1", inheritedStatusDigest: "e3b0c44298fc1c149baf4c8996fb92427ae41e4649b934ca495991b7852b855", authorityRevision: 7, boundAt: new Date("2026-09-03T08:00:00.000Z") };
    const session = { id: sessionId, organizationId, workspaceId, deviceId, membershipId, repositoryId, activeGoalRef: providerGoalId, currentGoalRepoBindingId: bindingId, currentGoalRepoBindingOrganizationId: organizationId, currentGoalRepoBindingWorkspaceId: workspaceId, authorityRevision: 7, status: "ACTIVE", currentGoalRepoBinding: binding };
    const tx = { controlSession: { findUnique: async () => session }, organization: { findUnique: async () => ({ id: organizationId, active: true }) }, workspace: { findUnique: async () => ({ id: workspaceId, organizationId, active: true }) }, logicalRepository: { findUnique: async () => ({ id: repositoryId, organizationId, workspaceId, status: "ACTIVE", normalizedRemoteIdentity: binding.canonicalRemoteIdentity, defaultBranch: "main" }) }, goal: { findUnique: async () => ({ id: goalId, organizationId, workspaceId, codexGoalId: providerGoalId, status: "ACTIVE", runtimeDisposition: null }) }, goalVersion: { findUnique: async () => ({ id: goalVersionId, goalId, organizationId, workspaceId, version: 1, status: "ACTIVE", contractPayload, contractDigest, contractSchemaVersion: 1 }) }, goalLifecycleDisposition: { findUnique: async () => null }, membership: { findUnique: async () => ({ id: membershipId, workspaceId, status: "ACTIVE", role: "workspace_admin" }) }, device: { findUnique: async () => ({ id: deviceId, organizationId, workspaceId, membershipId, status: "ACTIVE" }) } };
    let capabilityScope: readonly ["readonly_filesystem"] | readonly ["metadata_read"] = ["readonly_filesystem"];
    let capabilityWorkspaceId = workspaceId;
    let capabilityRepositoryId = repositoryId;
    let capabilityAuthorityRevision = 7;
    let capabilityActiveGoalRef = providerGoalId;
    const controlPlaneStore = { introspectCapability: async () => ({ snapshotVersion: 1 as const, sessionId, workspaceId: capabilityWorkspaceId, deviceId, repositoryId: capabilityRepositoryId, canonicalAlias: "planloop", canonicalRepoPathHash: "a".repeat(64), locationRevision: 1, registryRevision: 1, activeGoalRef: capabilityActiveGoalRef, authorityRevision: capabilityAuthorityRevision, scope: capabilityScope, expiresAt: "2099-07-19T00:05:00.000Z" }), getSession: async () => ({ deviceId }) };
    const server = buildCloudApp({ providerStore: new InMemoryProviderCandidateStore([]), deviceStore: new InMemoryDeviceStore(), controlPlaneStore: controlPlaneStore as any, goalBindingPrisma: { $transaction: async (callback: (value: typeof tx) => unknown) => callback(tx) } as any, resolveMembership: async () => ({ membershipActive: true, role: "workspace_admin", userId: actorUserId }) });
    const response = await server.inject({ method: "GET", url: `/v1/control-capabilities/goal-repo-bindings/current/${sessionId}?codexGoalId=${providerGoalId}`, headers: { authorization: "Bearer capability-token-1234567890" } });
    expect(response.statusCode).toBe(200);
    expect(response.headers["cache-control"]).toBe("no-store");
    expect(response.json()).toMatchObject({ authority: "CLOUD_AUTHORITATIVE", source: "cloud_control_plane", goal: { goalId, codexGoalId: providerGoalId }, goalVersion: { goalVersionId, contractDigest }, binding: { bindingId, authorityRevision: 7 } });
    expect(response.json().goal).not.toHaveProperty("status");
    expect(response.json().binding).not.toHaveProperty("boundByUserId");
    const v2Response = await server.inject({ method: "GET", url: `/v1/control-capabilities/goal-repo-bindings/current/${sessionId}?codexGoalId=${providerGoalId}&readbackVersion=2`, headers: { authorization: "Bearer capability-token-1234567890" } });
    expect(v2Response.statusCode).toBe(200);
    expect(v2Response.json().goal.status).toBe("ACTIVE");
    const goalMismatch = await server.inject({ method: "GET", url: `/v1/control-capabilities/goal-repo-bindings/current/${sessionId}?codexGoalId=wrong-goal`, headers: { authorization: "Bearer capability-token-1234567890" } });
    expect(goalMismatch.statusCode).toBe(409);
    expect(goalMismatch.json()).toEqual({ error: "CAPABILITY_STALE" });
    for (const mutate of [
      () => { capabilityWorkspaceId = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa"; },
      () => { capabilityRepositoryId = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa"; },
      () => { capabilityAuthorityRevision = 6; },
      () => { capabilityActiveGoalRef = "other-goal"; },
    ]) {
      capabilityWorkspaceId = workspaceId; capabilityRepositoryId = repositoryId; capabilityAuthorityRevision = 7; capabilityActiveGoalRef = providerGoalId; mutate();
      const mismatch = await server.inject({ method: "GET", url: `/v1/control-capabilities/goal-repo-bindings/current/${sessionId}`, headers: { authorization: "Bearer capability-token-1234567890" } });
      expect(mismatch.statusCode).toBe(401);
      expect(mismatch.json()).toEqual({ error: "CAPABILITY_STALE" });
    }
    capabilityWorkspaceId = workspaceId; capabilityRepositoryId = repositoryId; capabilityAuthorityRevision = 7; capabilityActiveGoalRef = providerGoalId;
    capabilityScope = ["metadata_read"];
    const denied = await server.inject({ method: "GET", url: `/v1/control-capabilities/goal-repo-bindings/current/${sessionId}`, headers: { authorization: "Bearer capability-token-1234567890" } });
    expect(denied.statusCode).toBe(403);
    expect(denied.json()).toEqual({ error: "CAPABILITY_SCOPE_INVALID" });
    await server.close();
  });
});

describe("Orphaned Goal provider-identity recovery", () => {
  it("registers the static recovery route before the dynamic Goal lifecycle route", async () => {
    const server = app();
    const response = await server.inject({ method: "GET", url: `/v1/goals/recovery/lifecycle?workspaceId=${workspaceId}&providerGoalId=${providerGoalId}&providerThreadId=${providerThreadId}` });
    expect(response.statusCode).toBe(503);
    expect(response.headers["cache-control"]).toBe("no-store");
    expect(response.json()).toEqual({ error: "RUNTIME_NOT_READY" });
    await server.close();
  });

  it("rejects unknown query fields before authentication", async () => {
    const server = app(true);
    const response = await server.inject({ method: "GET", url: `/v1/goals/recovery/lifecycle?workspaceId=${workspaceId}&providerGoalId=${providerGoalId}&providerThreadId=${providerThreadId}&extra=forbidden`, headers: { authorization: "Bearer missing" } });
    expect(response.statusCode).toBe(400);
    expect(response.headers["cache-control"]).toBe("no-store");
    expect(response.json()).toEqual({ error: "INVALID_REQUEST" });
    await server.close();
  });

  it("rejects unauthenticated recovery requests", async () => {
    const server = app(true);
    const response = await server.inject({ method: "GET", url: `/v1/goals/recovery/lifecycle?workspaceId=${workspaceId}&providerGoalId=${providerGoalId}&providerThreadId=${providerThreadId}` });
    expect(response.statusCode).toBe(401);
    expect(response.headers["cache-control"]).toBe("no-store");
    expect(response.json()).toEqual({ error: "MISSING_BEARER_TOKEN" });
    await server.close();
  });

  it("returns the exact redacted authority readback for an authenticated administrator", async () => {
    const server = buildCloudApp({
      nativeHumanAuth: createNativeApiTestRuntime(recoveryProvider.organizationId),
      providerStore: new InMemoryProviderCandidateStore([recoveryProvider]),
      deviceStore: new InMemoryDeviceStore(),
      goalBindingPrisma: recoveryPrisma() as any,
      resolveMembership: async () => ({ membershipActive: true, role: "workspace_admin", membershipId, userId: actorUserId }),
    });
    const response = await server.inject({ method: "GET", url: `/v1/goals/recovery/lifecycle?workspaceId=${workspaceId}&providerGoalId=${providerGoalId}&providerThreadId=${providerThreadId}`, headers: { authorization: `Bearer ${await recoveryToken()}` } });
    expect(response.statusCode).toBe(200);
    const body = response.json();
    expect(body).toMatchObject({ resolutionStatus: "RESOLVED", providerIdentity: { providerGoalId, providerThreadId }, lifecycle: { goalId, codexGoalId: providerGoalId }, authority: { sessionId, membershipId, repositoryId, authorityRevision: 7 } });
    expect(body.lifecycle).not.toHaveProperty("terminalActorUserId");
    expect(body.lifecycle).not.toHaveProperty("terminalIdempotencyKey");
    expect(body.lifecycle).not.toHaveProperty("terminalReason");
    expect(body.lifecycle).not.toHaveProperty("successorGoalId");
    expect(response.headers["cache-control"]).toBe("no-store");
    await server.close();
  });

  it("requires active owner/admin membership", async () => {
    const server = buildCloudApp({
      nativeHumanAuth: createNativeApiTestRuntime(recoveryProvider.organizationId),
      providerStore: new InMemoryProviderCandidateStore([recoveryProvider]),
      deviceStore: new InMemoryDeviceStore(),
      goalBindingPrisma: recoveryPrisma() as any,
      resolveMembership: async () => ({ membershipActive: false, role: "", membershipId: null, userId: actorUserId }),
    });
    const response = await server.inject({ method: "GET", url: `/v1/goals/recovery/lifecycle?workspaceId=${workspaceId}&providerGoalId=${providerGoalId}&providerThreadId=${providerThreadId}`, headers: { authorization: `Bearer ${await recoveryToken()}` } });
    expect(response.statusCode).toBe(403);
    expect(response.json()).toEqual({ error: "MEMBERSHIP_NOT_AUTHORIZED" });
    await server.close();
  });

  it("resolves exact pair evidence and the complete active authority chain without writes", async () => {
    const result = await readGoalLifecycleByProviderIdentity(recoveryPrisma() as any, { organizationId, workspaceId, membershipId, actorUserId, providerGoalId, providerThreadId });
    expect(result.providerThreadBinding).toMatchObject({ providerGoalId, providerThreadId, reusable: true });
    expect(result.authority).toMatchObject({ sessionId, deviceId, membershipId, repositoryId, authorityRevision: 7 });
  });

  it("fails closed on ambiguous Goal matches", async () => {
    await expect(readGoalLifecycleByProviderIdentity(recoveryPrisma({ goalIds: [goalId, "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa"] }) as any, { organizationId, workspaceId, membershipId, actorUserId, providerGoalId, providerThreadId })).rejects.toMatchObject({ code: "GOAL_RECOVERY_AMBIGUOUS", httpStatus: 409 });
  });

  it("fails closed on a terminal or reused provider thread", async () => {
    await expect(readGoalLifecycleByProviderIdentity(recoveryPrisma({ reusable: false, terminalDisposition: "BLOCKED_MATERIAL", terminalAt: new Date() }) as any, { organizationId, workspaceId, membershipId, actorUserId, providerGoalId, providerThreadId })).rejects.toMatchObject({ code: "GOAL_RECOVERY_PROVIDER_THREAD_TERMINAL", httpStatus: 409 });
  });

  it("fails closed on an already-terminal persisted Goal", async () => {
    await expect(readGoalLifecycleByProviderIdentity(recoveryPrisma({ goalStatus: "BLOCKED", runtimeDisposition: "BLOCKED_MATERIAL" }) as any, { organizationId, workspaceId, membershipId, actorUserId, providerGoalId, providerThreadId })).rejects.toMatchObject({ code: "GOAL_RECOVERY_GOAL_TERMINAL", httpStatus: 409 });
  });
});
