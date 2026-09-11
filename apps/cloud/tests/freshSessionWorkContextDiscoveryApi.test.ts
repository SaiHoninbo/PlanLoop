import { createSecretKey } from "node:crypto";
import { SignJWT } from "jose";
import { describe, expect, it } from "vitest";
import { buildCloudApp } from "../src/app.js";
import { InMemoryDeviceStore } from "../src/deviceService.js";
import { InMemoryProviderCandidateStore, type ProviderCandidate } from "../src/providerBinding.js";

const organizationId = "11111111-1111-4111-8111-111111111111";
const workspaceA = "22222222-2222-4222-8222-222222222222";
const workspaceB = "33333333-3333-4333-8333-333333333333";
const repositoryA = "44444444-4444-4444-8444-444444444444";
const repositoryB = "55555555-5555-4555-8555-555555555555";
const secret = createSecretKey(Buffer.from("fresh-session-discovery-test-secret-32"));
const provider: ProviderCandidate = {
  id: "provider-fresh-session-discovery",
  organizationId,
  normalizedIssuer: "https://fresh-session.idp.example",
  canonicalAudience: "planloop-cloud",
  resolutionMode: "ISSUER_AUDIENCE_UNIQUE",
  tenantClaimName: null,
  canonicalTenantClaimValue: null,
  jwksUri: "https://fresh-session.idp.example/.well-known/jwks.json",
  allowedAlgorithms: ["HS256"],
  enabled: true,
  verificationKey: secret,
};

async function token(): Promise<string> {
  return new SignJWT({ sub: "fresh-session-user" })
    .setProtectedHeader({ alg: "HS256" })
    .setIssuer(provider.normalizedIssuer)
    .setAudience(provider.canonicalAudience)
    .setIssuedAt()
    .setExpirationTime("10m")
    .sign(secret);
}

function prisma(rows: unknown[]) {
  const calls: unknown[] = [];
  return { calls, engineeringIntent: { findMany: async (args: unknown) => { calls.push(args); return rows; } } } as any;
}

function candidate(workspaceId: string) {
  return { organizationId, workspaceId, membershipId: null, role: "workspace_member", status: "ACTIVE" as const };
}

function repositoryCandidate(workspaceId: string) {
  return { organizationId, workspaceId, repositoryId: repositoryA, canonicalAlias: "planloop", displayName: "PlanLoop", status: "ACTIVE" as const };
}

function repositoryCandidateB(workspaceId: string) {
  return { organizationId, workspaceId, repositoryId: repositoryB, canonicalAlias: "other", displayName: "Other", status: "ACTIVE" as const };
}

describe("fresh-session discovery Cloud ingress", () => {
  it("resolves a bearer without a ControlSession or manually supplied Intent", async () => {
    const persistence = prisma([{ id: "intent-1", currentRevision: 1, currentState: "INTENT_READY", goalId: null, updatedAt: new Date("2026-09-11T01:00:00.000Z") }]);
    const app = buildCloudApp({
      providerStore: new InMemoryProviderCandidateStore([provider]),
      deviceStore: new InMemoryDeviceStore(),
      engineeringIntentPrisma: persistence,
      resolveFreshSessionWorkspaces: async () => ({ identityResolution: "NEW_ONLY", userId: "user-1", workspaces: [candidate(workspaceA)], truncated: false }),
      resolveFreshSessionRepositories: async () => ({ repositories: [repositoryCandidate(workspaceA)], truncated: false }),
      resolveMembership: async () => ({ membershipActive: false, role: "" }),
    });
    const response = await app.inject({ method: "GET", url: "/v1/fresh-session-work-context", headers: { authorization: `Bearer ${await token()}` } });
    expect(response.statusCode).toBe(200);
    expect(response.json()).toMatchObject({
      authority: "CLOUD_AUTHORITATIVE",
      identityResolution: "NEW_ONLY",
      workspaceResolution: "AUTO_BOUND_SINGLE_WORKSPACE",
      selectedWorkspaceId: workspaceA,
      repositoryResolution: "AUTO_BOUND_SINGLE_REPOSITORY",
      selectedRepositoryId: repositoryA,
      repositoryId: repositoryA,
      intentResolution: "AUTO_BOUND_SINGLE_INTENT",
      selectedIntentId: "intent-1",
      executionAuthorized: false,
    });
    expect(persistence.calls).toHaveLength(1);
    await app.close();
  });

  it("does not query Intent scope when workspace selection is ambiguous", async () => {
    const persistence = prisma([{ id: "should-not-be-used", currentRevision: 1, currentState: "INTENT_DRAFT", goalId: null, updatedAt: new Date() }]);
    const app = buildCloudApp({
      providerStore: new InMemoryProviderCandidateStore([provider]),
      deviceStore: new InMemoryDeviceStore(),
      engineeringIntentPrisma: persistence,
      resolveFreshSessionWorkspaces: async () => ({ identityResolution: "NEW_ONLY", userId: "user-1", workspaces: [candidate(workspaceA), candidate(workspaceB)], truncated: false }),
      resolveFreshSessionRepositories: async () => ({ repositories: [], truncated: false }),
      resolveMembership: async () => ({ membershipActive: false, role: "" }),
    });
    const response = await app.inject({ method: "GET", url: "/v1/fresh-session-work-context", headers: { authorization: `Bearer ${await token()}` } });
    expect(response.statusCode).toBe(200);
    expect(response.json()).toMatchObject({ workspaceResolution: "AMBIGUOUS_WORKSPACES", selectedWorkspaceId: null, intentScopeCompleteness: "NOT_PROVEN", executionAuthorized: false });
    expect(persistence.calls).toHaveLength(0);
    await app.close();
  });

  it("fails closed without human authentication or discovery wiring", async () => {
    const app = buildCloudApp({ providerStore: new InMemoryProviderCandidateStore([provider]), deviceStore: new InMemoryDeviceStore(), resolveMembership: async () => ({ membershipActive: false, role: "" }) });
    expect((await app.inject({ method: "GET", url: "/v1/fresh-session-work-context" })).statusCode).toBe(503);
    await app.close();
  });

  it("returns repository ambiguity without guessing a selection", async () => {
    const persistence = prisma([]);
    const app = buildCloudApp({
      providerStore: new InMemoryProviderCandidateStore([provider]),
      deviceStore: new InMemoryDeviceStore(),
      engineeringIntentPrisma: persistence,
      resolveFreshSessionWorkspaces: async () => ({ identityResolution: "NEW_ONLY", userId: "user-1", workspaces: [candidate(workspaceA)], truncated: false }),
      resolveFreshSessionRepositories: async () => ({ repositories: [repositoryCandidate(workspaceA), repositoryCandidateB(workspaceA)], truncated: false }),
      resolveMembership: async () => ({ membershipActive: false, role: "" }),
    });
    const response = await app.inject({ method: "GET", url: "/v1/fresh-session-work-context", headers: { authorization: `Bearer ${await token()}` } });
    expect(response.statusCode).toBe(200);
    expect(response.json()).toMatchObject({ repositoryResolution: "AMBIGUOUS_REPOSITORIES", selectedRepositoryId: null, repositoryScopeCompleteness: "COMPLETE", executionAuthorized: false });
    await app.close();
  });
});
