import { createNativeApiTestRuntime, issueNativeApiTestBearer } from "./helpers/nativeApiAuthFixture.js";
import { createHash, createSecretKey } from "node:crypto";
import { describe, expect, it, vi } from "vitest";
import { canonicalGoalVersionBytes, type GoalContractPayload } from "@planloop/shared-contracts";
import { buildCloudApp } from "../src/app.js";
import { InMemoryDeviceStore } from "../src/deviceService.js";
import { InMemoryProviderCandidateStore, type ProviderCandidate } from "../src/providerBinding.js";

const organizationId = "11111111-1111-4111-8111-111111111111";
const workspaceId = "22222222-2222-4222-8222-222222222222";
const actorUserId = "33333333-3333-4333-8333-333333333333";
const actorMembershipId = "44444444-4444-4444-8444-444444444444";
const targetMembershipId = "55555555-5555-4555-8555-555555555555";
const secret = createSecretKey(Buffer.from("cloud-administration-api-test-secret-32"));

const provider: ProviderCandidate = {
  id: "cloud-administration-cloudflare",
  organizationId,
  normalizedIssuer: "https://tenant.cloudflareaccess.com/cdn-cgi/access/sso/oidc/cloud-client",
  canonicalAudience: "planloop-cloud",
  resolutionMode: "ISSUER_AUDIENCE_UNIQUE",
  tenantClaimName: null,
  canonicalTenantClaimValue: null,
  jwksUri: "https://tenant.cloudflareaccess.com/cdn-cgi/access/certs",
  allowedAlgorithms: ["HS256"],
  enabled: true,
  verificationKey: secret,
};

async function nativeBearer(): Promise<string> {
  return issueNativeApiTestBearer(organizationId, actorUserId, { membershipId: actorMembershipId, email: "owner@example.test" });
}

function persistence() {
  return {
    user: { findUnique: vi.fn(async () => ({ id: actorUserId, emailNormalized: "owner@example.test", active: true })) },
    workspace: { findFirst: vi.fn(async () => ({ id: workspaceId, organizationId, slug: "main", displayName: "Main", organization: { slug: "planloop", displayName: "PlanLoop" } })) },
    membership: {
      findFirst: vi.fn(async () => ({ id: actorMembershipId, role: "workspace_owner", status: "ACTIVE", user: { id: actorUserId, emailNormalized: "owner@example.test", active: true } })),
      findMany: vi.fn(async () => []),
    },
    logicalRepository: { findMany: vi.fn(async () => []) },
    device: { findMany: vi.fn(async () => []) },
    controlSession: { findMany: vi.fn(async () => []) },
  } as any;
}

describe("Cloud administration API", () => {
  it("serves a no-store, nonce-protected console without exposing data before auth", async () => {
    const app = buildCloudApp({
      nativeHumanAuth: createNativeApiTestRuntime(provider.organizationId, { userId: actorUserId, membershipId: actorMembershipId, email: "owner@example.test" }),
      providerStore: new InMemoryProviderCandidateStore([provider]),
      deviceStore: new InMemoryDeviceStore(),
      resolveMembership: vi.fn(async () => ({ membershipActive: false, role: "workspace_member", userId: null })),
    });
    try {
      const page = await app.inject({ method: "GET", url: "/admin" });
      expect(page.statusCode).toBe(200);
      expect(page.headers["cache-control"]).toBe("no-store");
      expect(page.headers["content-security-policy"]).toContain("script-src 'nonce-");
      expect(page.headers["x-frame-options"]).toBe("DENY");
      expect(page.body).toContain("Identity &amp; access");
      expect(page.body).toContain("Invitations");
      expect(page.body).toContain("Inviting someone does not create a membership");
      expect(page.body).toContain("Read Goal / Repo");
      expect(page.body).toContain("goal-authority-readback");
      expect(page.body).toContain("STORED_CURRENT_BINDING_PROJECTION");
      expect(page.body).not.toContain("/v1/goal-repo-bindings/current/");
      expect(page.body).toContain("/versions/");
      expect(page.body).toContain("Saved GoalVersion contract · execution authority NOT_PROVEN");
      expect(page.body).toContain("Stored GoalRepoBinding projection · NOT_PROVEN");

      const invitationPage = await app.inject({ method: "GET", url: "/invitation" });
      expect(invitationPage.statusCode).toBe(200);
      expect(invitationPage.headers["cache-control"]).toBe("no-store");
      expect(invitationPage.headers["referrer-policy"]).toBe("no-referrer");
      expect(invitationPage.headers["content-security-policy"]).toContain("connect-src 'self'");
      expect(invitationPage.body).toContain("Your membership is created only after you accept.");

      const denied = await app.inject({ method: "GET", url: "/v1/admin/workspaces" });
      expect(denied.statusCode).toBeGreaterThanOrEqual(400);
      expect(denied.json()).toHaveProperty("error");
      const deniedGoalReadback = await app.inject({
        method: "GET",
        url: `/v1/admin/sessions/${"66666666-6666-4666-8666-666666666666"}/goal-authority-readback?workspaceId=${workspaceId}`,
      });
      expect(deniedGoalReadback.statusCode).toBeGreaterThanOrEqual(400);
      expect(deniedGoalReadback.json()).toHaveProperty("error");
    } finally {
      await app.close();
    }
  });

  it("uses the existing Cloud identity boundary for account, workspace, role, and authority readback", async () => {
    const cloudAdministrationPrisma = persistence();
    const resolveMembership = vi.fn(async () => ({ membershipActive: true, role: "workspace_owner", membershipId: actorMembershipId, userId: actorUserId }));
    const resolveFreshSessionWorkspaces = vi.fn(async () => ({
      userId: actorUserId,
      identityResolution: "EXACT_BOUND_PRINCIPAL",
      truncated: false,
      workspaces: [{ organizationId, workspaceId, membershipId: actorMembershipId, displayName: "Main", role: "workspace_owner", status: "ACTIVE" }],
    }));
    const app = buildCloudApp({
      nativeHumanAuth: createNativeApiTestRuntime(provider.organizationId, { userId: actorUserId, membershipId: actorMembershipId, email: "owner@example.test" }),
      providerStore: new InMemoryProviderCandidateStore([provider]),
      deviceStore: new InMemoryDeviceStore(),
      cloudAdministrationPrisma,
      resolveMembership,
      resolveFreshSessionWorkspaces,
    } as any);
    const headers = { authorization: `Bearer ${await nativeBearer()}` };
    try {
      const workspaces = await app.inject({ method: "GET", url: "/v1/admin/workspaces", headers });
      expect(workspaces.statusCode).toBe(200);
      expect(workspaces.json()).toMatchObject({ account: { userId: actorUserId, email: "owner@example.test" }, workspaces: [{ workspaceId, role: "workspace_owner", status: "ACTIVE" }] });

      const overview = await app.inject({ method: "GET", url: `/v1/admin/workspaces/${workspaceId}`, headers });
      expect(overview.statusCode).toBe(200);
      expect(overview.json()).toMatchObject({
        account: { userId: actorUserId, email: "owner@example.test" },
        workspace: { id: workspaceId, name: "Main" },
        actor: { membershipId: actorMembershipId, role: "workspace_owner", status: "ACTIVE" },
        members: [], repositories: [], devices: [], sessions: [],
      });
      expect(resolveFreshSessionWorkspaces).toHaveBeenCalledTimes(1);
      expect(resolveMembership).toHaveBeenCalledTimes(1);
    } finally {
      await app.close();
    }
  });

  it("returns a coherent GoalVersion contract to an active workspace owner without issuing execution authority", async () => {
    const sessionId = "66666666-6666-4666-8666-666666666666";
    const goalId = "33333333-3333-4333-8333-333333333333";
    const goalVersionId = "44444444-4444-4444-8444-444444444444";
    const bindingId = "55555555-5555-4555-8555-555555555555";
    const repositoryId = "77777777-7777-4777-8777-777777777777";
    const deviceId = "99999999-9999-4999-8999-999999999999";
    const payload: GoalContractPayload = { objective: "read back the bound GoalVersion", acceptanceCriteria: [], constraints: [], nonGoals: [], stopConditions: [], verificationPolicy: {} };
    const contractDigest = createHash("sha256").update(canonicalGoalVersionBytes(payload, 1)).digest("hex");
    const binding = { id: bindingId, organizationId, workspaceId, sessionId, goalId, goalVersionId, goalVersion: 1, legacyActiveGoalRef: "provider-goal", repositoryId, canonicalRemoteIdentity: "https://github.com/saihoninbo/planloop.git", branch: "main", inheritedHead: "f".repeat(40), inheritedStatusDigest: "a".repeat(64), authorityRevision: 5, boundAt: new Date("2026-12-01T00:00:00.000Z") };
    const session = { id: sessionId, organizationId, workspaceId, deviceId, membershipId: actorMembershipId, repositoryId, activeGoalRef: "provider-goal", currentGoalRepoBindingId: bindingId, currentGoalRepoBindingOrganizationId: organizationId, currentGoalRepoBindingWorkspaceId: workspaceId, authorityRevision: 5, status: "ACTIVE", currentGoalRepoBinding: binding };
    const goalVersion = { id: goalVersionId, organizationId, workspaceId, goalId, version: 1, status: "ACTIVE", contractPayload: payload, contractDigest, contractSchemaVersion: 1 };
    const tx = {
      controlSession: {
        findUnique: vi.fn(async () => session),
        findFirst: vi.fn(async ({ select }: any) => select?.currentGoalRepoBinding ? session : { id: sessionId }),
      },
      organization: { findUnique: vi.fn(async () => ({ id: organizationId, active: true })) },
      workspace: { findUnique: vi.fn(async () => ({ id: workspaceId, organizationId, active: true })) },
      logicalRepository: { findUnique: vi.fn(async () => ({ id: repositoryId, organizationId, workspaceId, status: "ACTIVE", normalizedRemoteIdentity: binding.canonicalRemoteIdentity, defaultBranch: "main" })) },
      goal: { findUnique: vi.fn(async () => ({ id: goalId, organizationId, workspaceId, codexGoalId: "provider-goal", status: "ACTIVE", runtimeDisposition: null })) },
      goalVersion: { findUnique: vi.fn(async () => goalVersion) },
      goalLifecycleDisposition: { findUnique: vi.fn(async () => null) },
      membership: { findUnique: vi.fn(async () => ({ id: actorMembershipId, workspaceId, status: "ACTIVE", role: "workspace_owner" })) },
      device: { findUnique: vi.fn(async () => ({ id: deviceId, organizationId, workspaceId, membershipId: actorMembershipId, status: "ACTIVE" })) },
    };
    const goalBindingPrisma = {
      controlSession: {
        findFirst: vi.fn(async ({ where }: any) => where.id === sessionId
          && where.organizationId === organizationId && where.workspaceId === workspaceId ? { id: sessionId } : null),
      },
      $transaction: vi.fn(async (callback: (value: typeof tx) => unknown) => callback(tx)),
    };
    let requesterRole = "workspace_owner";
    const app = buildCloudApp({
      nativeHumanAuth: createNativeApiTestRuntime(organizationId, { userId: actorUserId, membershipId: actorMembershipId, email: "owner@example.test" }),
      providerStore: new InMemoryProviderCandidateStore([provider]),
      deviceStore: new InMemoryDeviceStore(),
      goalBindingPrisma,
      resolveMembership: vi.fn(async () => ({ membershipActive: true, role: requesterRole, membershipId: actorMembershipId, userId: actorUserId })),
    } as any);
    const ownerBearer = await nativeBearer();
    try {
      const response = await app.inject({
        method: "GET",
        url: `/v1/admin/sessions/${sessionId}/goal-authority-readback?workspaceId=${workspaceId}`,
        headers: { authorization: `Bearer ${ownerBearer}` },
      });
      expect(response.statusCode).toBe(200);
      expect(response.json()).toMatchObject({
        readback: {
          authority: "CLOUD_AUTHORITATIVE",
          goal: { goalId, codexGoalId: "provider-goal" },
          goalVersion: { goalVersionId, goalVersion: 1, contractDigest, contractSchemaVersion: 1, contractPayload: payload },
          binding: { bindingId, sessionId, repositoryId, authorityRevision: 5 },
        },
      });
      expect(goalBindingPrisma.$transaction).toHaveBeenCalledWith(expect.any(Function), { isolationLevel: "Serializable" });
      binding.authorityRevision = 4;
      const staleReadback = await app.inject({
        method: "GET",
        url: `/v1/admin/sessions/${sessionId}/goal-authority-readback?workspaceId=${workspaceId}`,
        headers: { authorization: `Bearer ${ownerBearer}` },
      });
      expect(staleReadback.statusCode).toBe(200);
      expect(staleReadback.json()).toMatchObject({
        readback: {
          authority: "NOT_PROVEN",
          scope: "STORED_CURRENT_BINDING_PROJECTION",
          reason: "STALE_AUTHORITY_REVISION",
          executionAuthority: false,
          bindingAuthority: "NOT_EVALUATED",
          session: { sessionId, authorityRevision: 5 },
          binding: { bindingId, goalId, goalVersionId, authorityRevision: 4 },
        },
      });
      requesterRole = "workspace_member";
      const deniedMember = await app.inject({
        method: "GET",
        url: `/v1/admin/sessions/${sessionId}/goal-authority-readback?workspaceId=${workspaceId}`,
        headers: { authorization: `Bearer ${ownerBearer}` },
      });
      expect(deniedMember.statusCode).toBe(403);
      expect(goalBindingPrisma.$transaction).toHaveBeenCalledTimes(2);
    } finally {
      await app.close();
    }
  });

  it("serves only a workspace-scoped saved contract to owners and admins, without consulting execution state", async () => {
    const goalId = "33333333-3333-4333-8333-333333333333";
    const goalVersionId = "44444444-4444-4444-8444-444444444444";
    const payload: GoalContractPayload = { objective: "review the saved M2-C contract", acceptanceCriteria: [], constraints: [], nonGoals: [], stopConditions: [], verificationPolicy: {} };
    const contractDigest = createHash("sha256").update(canonicalGoalVersionBytes(payload, 1)).digest("hex");
    let requesterRole = "workspace_owner";
    let exposeGoalInScope = true;
    const goalFindUnique = vi.fn(async ({ where }: any) => where.id_organizationId_workspaceId?.id === goalId && exposeGoalInScope
      ? { id: goalId, organizationId, workspaceId, planloopGoalRef: "dbe0ab87-b457-4f95-969a-e4c271cf9f36", codexGoalId: "provider-goal", status: "ACTIVE" }
      : null);
    const goalVersionFindUnique = vi.fn(async ({ where }: any) => where.id_organizationId_workspaceId?.id === goalVersionId && exposeGoalInScope
      ? { id: goalVersionId, organizationId, workspaceId, goalId, version: 1, status: "ACTIVE", contractPayload: payload, contractDigest, contractSchemaVersion: 1 }
      : null);
    const tx = {
      workspace: { findFirst: vi.fn(async ({ where }: any) => where.id === workspaceId && where.organizationId === organizationId
        ? { id: workspaceId, organizationId }
        : null) },
      goal: { findUnique: goalFindUnique },
      goalVersion: { findUnique: goalVersionFindUnique },
    };
    const goalBindingPrisma = { $transaction: vi.fn(async (callback: (value: typeof tx) => unknown) => callback(tx)) };
    const app = buildCloudApp({
      nativeHumanAuth: createNativeApiTestRuntime(organizationId, { userId: actorUserId, membershipId: actorMembershipId, email: "owner@example.test" }),
      providerStore: new InMemoryProviderCandidateStore([provider]),
      deviceStore: new InMemoryDeviceStore(),
      goalBindingPrisma,
      resolveMembership: vi.fn(async () => ({ membershipActive: true, role: requesterRole, membershipId: actorMembershipId, userId: actorUserId })),
    } as any);
    const bearer = await nativeBearer();
    const url = `/v1/admin/workspaces/${workspaceId}/goals/${goalId}/versions/${goalVersionId}/contract`;
    const headers = { authorization: `Bearer ${bearer}` };
    try {
      const ownerReadback = await app.inject({ method: "GET", url, headers });
      expect(ownerReadback.statusCode).toBe(200);
      expect(ownerReadback.headers["cache-control"]).toBe("no-store");
      expect(ownerReadback.json()).toMatchObject({
        readback: {
          authority: "CLOUD_AUTHORITATIVE",
          scope: "SAVED_GOALVERSION_CONTRACT",
          executionAuthority: false,
          bindingAuthority: "NOT_EVALUATED",
          organizationId,
          workspaceId,
          goal: { goalId, planloopGoalRef: "dbe0ab87-b457-4f95-969a-e4c271cf9f36" },
          goalVersion: { goalVersionId, goalVersion: 1, contractDigest, contractPayload: payload },
        },
      });
      expect(goalFindUnique).toHaveBeenCalledWith({ where: { id_organizationId_workspaceId: { id: goalId, organizationId, workspaceId } } });
      expect(goalVersionFindUnique).toHaveBeenCalledWith({ where: { id_organizationId_workspaceId: { id: goalVersionId, organizationId, workspaceId } } });
      // The contract route has no Session, Binding, Writer, or Recovery dependency.
      expect(Object.keys(tx).sort()).toEqual(["goal", "goalVersion", "workspace"]);

      requesterRole = "workspace_admin";
      const adminReadback = await app.inject({ method: "GET", url, headers });
      expect(adminReadback.statusCode).toBe(200);
      expect(adminReadback.json().readback).toMatchObject({ scope: "SAVED_GOALVERSION_CONTRACT", executionAuthority: false, bindingAuthority: "NOT_EVALUATED" });
      expect(goalBindingPrisma.$transaction).toHaveBeenCalledTimes(2);

      const goalQueriesBeforeForeignWorkspace = goalFindUnique.mock.calls.length;
      const foreignWorkspace = await app.inject({
        method: "GET",
        url: url.replace(workspaceId, "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa"),
        headers,
      });
      expect(foreignWorkspace.statusCode).toBe(404);
      expect(foreignWorkspace.json()).toEqual({ error: "GOAL_VERSION_NOT_FOUND" });
      expect(goalFindUnique).toHaveBeenCalledTimes(goalQueriesBeforeForeignWorkspace);

      exposeGoalInScope = false;
      const foreignGoal = await app.inject({ method: "GET", url, headers });
      expect(foreignGoal.statusCode).toBe(404);
      expect(foreignGoal.json()).toEqual({ error: "GOAL_VERSION_NOT_FOUND" });
      expect(goalVersionFindUnique).toHaveBeenCalledTimes(2);

      requesterRole = "workspace_member";
      const beforeMemberRequest = goalBindingPrisma.$transaction.mock.calls.length;
      const deniedMember = await app.inject({ method: "GET", url, headers });
      expect(deniedMember.statusCode).toBe(403);
      expect(deniedMember.json()).toEqual({ error: "MEMBERSHIP_NOT_AUTHORIZED" });
      expect(goalBindingPrisma.$transaction).toHaveBeenCalledTimes(beforeMemberRequest);
    } finally {
      await app.close();
    }
  });

  it("fails closed on cross-origin Native-authenticated authority changes", async () => {
    const cloudAdministrationPrisma = persistence();
    const app = buildCloudApp({
      nativeHumanAuth: createNativeApiTestRuntime(provider.organizationId, { userId: actorUserId, membershipId: actorMembershipId, email: "owner@example.test" }),
      providerStore: new InMemoryProviderCandidateStore([provider]),
      deviceStore: new InMemoryDeviceStore(),
      cloudAdministrationPrisma,
      resolveMembership: vi.fn(async () => ({ membershipActive: true, role: "workspace_owner", membershipId: actorMembershipId, userId: actorUserId })),
    } as any);
    try {
      const response = await app.inject({
        method: "PATCH",
        url: `/v1/admin/workspaces/${workspaceId}/members/${actorMembershipId}`,
        headers: {
          authorization: `Bearer ${await nativeBearer()}`,
          origin: "https://attacker.example",
          host: "planloop.example",
          "x-forwarded-proto": "https",
        },
        payload: { role: "workspace_admin", status: "ACTIVE" },
      });
      expect(response.statusCode).toBe(403);
      expect(response.json()).toEqual({ error: "ADMIN_SAME_ORIGIN_REQUIRED" });
      expect(cloudAdministrationPrisma.membership.update).toBeUndefined();
    } finally {
      await app.close();
    }
  });

  it("does not let a workspace admin grant owner authority through the product route", async () => {
    const target = { id: targetMembershipId, userId: "66666666-6666-4666-8666-666666666666", role: "workspace_member", status: "ACTIVE", user: { active: true } };
    const tx: any = {
      workspace: { findFirst: vi.fn(async () => ({ id: workspaceId })) },
      membership: {
        findFirst: vi.fn(async ({ where }: any) => where.id === actorMembershipId ? { id: actorMembershipId, role: "workspace_admin" } : target),
        count: vi.fn(async () => 1),
        update: vi.fn(async () => target),
      },
      auditEvent: { create: vi.fn(async () => undefined) },
    };
    const cloudAdministrationPrisma: any = { $transaction: vi.fn(async (callback: (value: any) => unknown) => callback(tx)) };
    const app = buildCloudApp({
      nativeHumanAuth: createNativeApiTestRuntime(provider.organizationId, { userId: actorUserId, membershipId: actorMembershipId, email: "owner@example.test" }),
      providerStore: new InMemoryProviderCandidateStore([provider]),
      deviceStore: new InMemoryDeviceStore(),
      cloudAdministrationPrisma,
      resolveMembership: vi.fn(async () => ({ membershipActive: true, role: "workspace_admin", membershipId: actorMembershipId, userId: actorUserId })),
    } as any);
    try {
      const response = await app.inject({
        method: "PATCH",
        url: `/v1/admin/workspaces/${workspaceId}/members/${targetMembershipId}`,
        headers: {
          authorization: `Bearer ${await nativeBearer()}`,
          origin: "https://planloop.example",
          host: "planloop.example",
          "x-forwarded-proto": "https",
        },
        payload: { role: "workspace_owner", status: "ACTIVE" },
      });
      expect(response.statusCode).toBe(403);
      expect(response.json()).toEqual({ error: "OWNER_ROLE_REQUIRES_OWNER" });
      expect(tx.membership.update).not.toHaveBeenCalled();
    } finally {
      await app.close();
    }
  });
});
