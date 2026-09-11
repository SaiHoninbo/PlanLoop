import { createSecretKey } from "node:crypto";
import { SignJWT } from "jose";
import { describe, expect, it } from "vitest";
import { buildCloudApp } from "../src/app.js";
import { InMemoryDeviceStore } from "../src/deviceService.js";
import { InMemoryProviderCandidateStore, type ProviderCandidate } from "../src/providerBinding.js";
import { assignRepositoryToMembership } from "../src/membershipRepositoryAssignmentService.js";

const organizationId = "11111111-1111-4111-8111-111111111111";
const workspaceId = "22222222-2222-4222-8222-222222222222";
const ownerMembershipId = "33333333-3333-4333-8333-333333333333";
const targetMembershipId = "44444444-4444-4444-8444-444444444444";
const repositoryId = "55555555-5555-4555-8555-555555555555";
const ownerUserId = "66666666-6666-4666-8666-666666666666";
const memberUserId = "77777777-7777-4777-8777-777777777777";
const secret = createSecretKey(Buffer.from("membership-assignment-test-secret-32-bytes"));
const provider: ProviderCandidate = {
  id: "provider-membership-assignment",
  organizationId,
  normalizedIssuer: "https://idp.example",
  canonicalAudience: "planloop-cloud",
  resolutionMode: "ISSUER_AUDIENCE_UNIQUE",
  tenantClaimName: null,
  canonicalTenantClaimValue: null,
  jwksUri: "https://idp.example/.well-known/jwks.json",
  allowedAlgorithms: ["HS256"],
  enabled: true,
  verificationKey: secret,
};

async function token(subject: string): Promise<string> {
  return new SignJWT({ sub: subject }).setProtectedHeader({ alg: "HS256" }).setIssuer(provider.normalizedIssuer).setAudience(provider.canonicalAudience).setIssuedAt().setExpirationTime("10m").sign(secret);
}

function buildFakePrisma(options: { actorRole?: string; targetStatus?: string; repositoryStatus?: string } = {}) {
  const assignments = new Map<string, any>();
  const audits: any[] = [];
  const actorRole = options.actorRole ?? "workspace_owner";
  const targetStatus = options.targetStatus ?? "ACTIVE";
  const repositoryStatus = options.repositoryStatus ?? "ACTIVE";
  const tx = {
    $queryRaw: async () => [],
    organization: { findUnique: async () => ({ id: organizationId, active: true }) },
    workspace: { findUnique: async () => ({ id: workspaceId, organizationId, active: true, organization: { active: true } }) },
    membership: {
      findFirst: async () => ({ id: ownerMembershipId, userId: ownerUserId, workspaceId, role: actorRole, status: "ACTIVE" }),
      findUnique: async () => ({ id: targetMembershipId, workspaceId, status: targetStatus, userId: memberUserId }),
    },
    logicalRepository: { findUnique: async () => ({ id: repositoryId, organizationId, workspaceId, status: repositoryStatus }) },
    membershipRepositoryAssignment: {
      findUnique: async () => assignments.get(`${targetMembershipId}:${repositoryId}`) ?? null,
      create: async ({ data }: any) => {
        const now = new Date();
        const row = { ...data, createdAt: now, updatedAt: now };
        assignments.set(`${targetMembershipId}:${repositoryId}`, row);
        return row;
      },
    },
    auditEvent: { create: async ({ data }: any) => { audits.push(data); return data; } },
  };
  return {
    assignments,
    audits,
    $transaction: async (callback: (transaction: typeof tx) => Promise<unknown>) => callback(tx),
  } as any;
}

function appFor(prisma: any, role: string) {
  return buildCloudApp({
    providerStore: new InMemoryProviderCandidateStore([provider]),
    deviceStore: new InMemoryDeviceStore(),
    membershipRepositoryAssignmentPrisma: prisma,
    resolveMembership: async () => ({ membershipActive: true, role, membershipId: ownerMembershipId, userId: role === "workspace_member" ? memberUserId : ownerUserId }),
  });
}

describe("membership repository assignment ingress", () => {
  it("creates an assignment through Cloud authority and makes retries idempotent", async () => {
    const prisma = buildFakePrisma();
    const app = appFor(prisma, "workspace_owner");
    const url = `/v1/workspaces/${workspaceId}/memberships/${targetMembershipId}/repository-assignments/${repositoryId}`;
    const headers = { authorization: `Bearer ${await token("owner")}` };

    const first = await app.inject({ method: "PUT", url, headers });
    expect(first.statusCode).toBe(201);
    expect(first.json()).toMatchObject({ organizationId, workspaceId, membershipId: targetMembershipId, repositoryId, created: true });
    const firstAssignmentId = first.json().assignmentId;
    expect(prisma.audits).toHaveLength(1);
    expect(prisma.audits[0]).toMatchObject({ action: "MEMBERSHIP_REPOSITORY_ASSIGNMENT_GRANTED", resourceType: "MEMBERSHIP_REPOSITORY_ASSIGNMENT", resourceId: firstAssignmentId });

    const retry = await app.inject({ method: "PUT", url, headers });
    expect(retry.statusCode).toBe(200);
    expect(retry.json()).toMatchObject({ assignmentId: firstAssignmentId, created: false });
    expect(prisma.audits).toHaveLength(1);
    await app.close();
  });

  it("rejects an ordinary member before persistence or authority mutation", async () => {
    const prisma = buildFakePrisma({ actorRole: "workspace_member" });
    const app = appFor(prisma, "workspace_member");
    const response = await app.inject({
      method: "PUT",
      url: `/v1/workspaces/${workspaceId}/memberships/${targetMembershipId}/repository-assignments/${repositoryId}`,
      headers: { authorization: `Bearer ${await token("member")}` },
    });
    expect(response.statusCode).toBe(403);
    expect(response.json()).toMatchObject({ error: "MEMBERSHIP_NOT_AUTHORIZED" });
    expect(prisma.assignments.size).toBe(0);
    expect(prisma.audits).toHaveLength(0);
    await app.close();
  });

  it("allows an active workspace admin to grant the same bounded assignment", async () => {
    const prisma = buildFakePrisma({ actorRole: "workspace_admin" });
    const app = appFor(prisma, "workspace_admin");
    const response = await app.inject({
      method: "PUT",
      url: `/v1/workspaces/${workspaceId}/memberships/${targetMembershipId}/repository-assignments/${repositoryId}`,
      headers: { authorization: `Bearer ${await token("admin")}` },
    });
    expect(response.statusCode).toBe(201);
    expect(response.json()).toMatchObject({ created: true, membershipId: targetMembershipId, repositoryId });
    await app.close();
  });

  it("fails closed for an inactive target membership or repository", async () => {
    await expect(assignRepositoryToMembership(buildFakePrisma({ targetStatus: "REVOKED" }), { organizationId, workspaceId, membershipId: targetMembershipId, repositoryId, actorUserId: ownerUserId })).rejects.toMatchObject({ code: "MEMBERSHIP_AUTHORITY_INVALID" });
    await expect(assignRepositoryToMembership(buildFakePrisma({ repositoryStatus: "INACTIVE" }), { organizationId, workspaceId, membershipId: targetMembershipId, repositoryId, actorUserId: ownerUserId })).rejects.toMatchObject({ code: "REPOSITORY_AUTHORITY_INVALID" });
  });

  it("rejects a cross-workspace authority request before assignment", async () => {
    const otherWorkspaceId = "88888888-8888-4888-8888-888888888888";
    await expect(assignRepositoryToMembership(buildFakePrisma(), { organizationId, workspaceId: otherWorkspaceId, membershipId: targetMembershipId, repositoryId, actorUserId: ownerUserId })).rejects.toMatchObject({ code: "WORKSPACE_AUTHORITY_INVALID" });
  });
});
