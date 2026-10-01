import { createNativeApiTestRuntime, issueNativeApiTestBearer } from "./helpers/nativeApiAuthFixture.js";
import { createSecretKey } from "node:crypto";
import { describe, expect, it, vi } from "vitest";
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

      const denied = await app.inject({ method: "GET", url: "/v1/admin/workspaces" });
      expect(denied.statusCode).toBeGreaterThanOrEqual(400);
      expect(denied.json()).toHaveProperty("error");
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
