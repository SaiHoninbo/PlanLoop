import { createSecretKey } from "node:crypto";
import { SignJWT } from "jose";
import { describe, expect, it } from "vitest";
import { buildCloudApp } from "../src/app.js";
import { InMemoryDeviceStore } from "../src/deviceService.js";
import { InMemoryProviderCandidateStore, type ProviderCandidate } from "../src/providerBinding.js";
import type { SubjectHashMatchStatus } from "../src/subjectIdentity.js";

const organizationId = "11111111-1111-4111-8111-111111111111";
const userId = "22222222-2222-4222-8222-222222222222";
const secret = createSecretKey(Buffer.from("fresh-session-api-test-secret-32-bytes"));
const provider: ProviderCandidate = {
  id: "provider-fresh-session",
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

async function token(): Promise<string> {
  return new SignJWT({ sub: "external-user" }).setProtectedHeader({ alg: "HS256" }).setIssuer(provider.normalizedIssuer).setAudience(provider.canonicalAudience).setIssuedAt().setExpirationTime("10m").sign(secret);
}

function appFor(prisma: any, identity: { status: SubjectHashMatchStatus; userId: string | null } = { status: "NEW_ONLY", userId }) {
  return buildCloudApp({
    providerStore: new InMemoryProviderCandidateStore([provider]),
    deviceStore: new InMemoryDeviceStore(),
    engineeringIntentPrisma: prisma,
    resolveMembership: async () => ({ membershipActive: true, role: "workspace_member", userId }),
    resolveFreshSessionIdentity: async () => identity,
  });
}

describe("fresh-session work-context API", () => {
  it("returns a structured zero-Workspace projection without creating data", async () => {
    let workspaceReads = 0;
    const app = appFor({ workspace: { findMany: async () => { workspaceReads += 1; return []; } }, engineeringIntent: { findMany: async () => [] } });
    const response = await app.inject({ method: "GET", url: "/v1/engineering-work-context/fresh-session", headers: { authorization: `Bearer ${await token()}` } });
    expect(response.statusCode).toBe(200);
    expect(response.json()).toMatchObject({ resolution: "FIRST_USE_ZERO_WORKSPACE", workspaceScope: { completeness: "COMPLETE", returnedCount: 0, truncated: false }, workspaces: [], executionAuthorized: false });
    expect(workspaceReads).toBe(1);
    await app.close();
  });

  it("preserves identity conflict and does not turn it into first use", async () => {
    const app = appFor({ workspace: { findMany: async () => { throw new Error("must not query on conflict"); } }, engineeringIntent: { findMany: async () => [] } }, { status: "SAME_USER_DUAL_MATCH", userId });
    const response = await app.inject({ method: "GET", url: "/v1/engineering-work-context/fresh-session", headers: { authorization: `Bearer ${await token()}` } });
    expect(response.statusCode).toBe(200);
    expect(response.json()).toMatchObject({ resolution: "CONFLICT", identityClassification: "SAME_USER_DUAL_MATCH", executionAuthorized: false });
    await app.close();
  });

  it("rejects malformed query fields and unauthenticated requests", async () => {
    const app = appFor({ workspace: { findMany: async () => [] }, engineeringIntent: { findMany: async () => [] } });
    const missingAuth = await app.inject({ method: "GET", url: "/v1/engineering-work-context/fresh-session" });
    expect(missingAuth.statusCode).toBe(401);
    const malformed = await app.inject({ method: "GET", url: "/v1/engineering-work-context/fresh-session?projectRef=bad%20value", headers: { authorization: `Bearer ${await token()}` } });
    expect(malformed.statusCode).toBe(400);
    const unboundRepository = await app.inject({ method: "GET", url: "/v1/engineering-work-context/fresh-session?repositoryId=33333333-3333-4333-8333-333333333333", headers: { authorization: `Bearer ${await token()}` } });
    expect(unboundRepository.statusCode).toBe(409);
    expect(unboundRepository.json()).toMatchObject({ error: "REPOSITORY_BINDING_UNRESOLVED" });
    await app.close();
  });

  it("uses an exact active session projectRef and rejects a closed session", async () => {
    const workspaceId = "33333333-3333-4333-8333-333333333333";
    const sessionId = "44444444-4444-4444-8444-444444444444";
    const app = buildCloudApp({
      providerStore: new InMemoryProviderCandidateStore([provider]),
      deviceStore: new InMemoryDeviceStore(),
      engineeringIntentPrisma: {
        workspace: { findMany: async () => [{ id: workspaceId, displayName: "Workspace" }] },
        engineeringIntent: { findMany: async () => [{ id: "intent-a", currentRevision: 1, currentState: "INTENT_READY", goalId: null, updatedAt: new Date() }, { id: "intent-b", currentRevision: 1, currentState: "INTENT_DRAFT", goalId: null, updatedAt: new Date() }] },
      } as any,
      controlPlaneStore: { getSession: async () => ({ id: sessionId, organizationId, workspaceId, deviceId: "55555555-5555-4555-8555-555555555555", membershipId: null, projectRef: "intent-b", repositoryId: null, activeGoalRef: null, authorityRevision: 1, status: "ACTIVE", createdByUserId: userId, closedAt: null }) } as any,
      resolveMembership: async () => ({ membershipActive: true, role: "workspace_member", userId }),
      resolveFreshSessionIdentity: async () => ({ status: "NEW_ONLY", userId }),
    });
    const response = await app.inject({ method: "GET", url: `/v1/engineering-work-context/fresh-session?sessionId=${sessionId}`, headers: { authorization: `Bearer ${await token()}` } });
    expect(response.statusCode).toBe(200);
    expect(response.json()).toMatchObject({ resolution: "AUTO_BOUND", projectRef: "intent-b", selectedIntentId: "intent-b" });
    await app.close();

    const closedApp = buildCloudApp({
      providerStore: new InMemoryProviderCandidateStore([provider]),
      deviceStore: new InMemoryDeviceStore(),
      engineeringIntentPrisma: { workspace: { findMany: async () => [] }, engineeringIntent: { findMany: async () => [] } } as any,
      controlPlaneStore: { getSession: async () => ({ id: sessionId, organizationId, workspaceId, deviceId: "55555555-5555-4555-8555-555555555555", membershipId: null, projectRef: null, repositoryId: null, activeGoalRef: null, authorityRevision: 1, status: "CLOSED", createdByUserId: userId, closedAt: new Date() }) } as any,
      resolveMembership: async () => ({ membershipActive: true, role: "workspace_member", userId }),
      resolveFreshSessionIdentity: async () => ({ status: "NEW_ONLY", userId }),
    });
    const closedResponse = await closedApp.inject({ method: "GET", url: `/v1/engineering-work-context/fresh-session?sessionId=${sessionId}`, headers: { authorization: `Bearer ${await token()}` } });
    expect(closedResponse.statusCode).toBe(409);
    expect(closedResponse.json()).toMatchObject({ error: "SESSION_NOT_ACTIVE" });
    await closedApp.close();

    const unauthorizedApp = buildCloudApp({
      providerStore: new InMemoryProviderCandidateStore([provider]),
      deviceStore: new InMemoryDeviceStore(),
      engineeringIntentPrisma: { workspace: { findMany: async () => [] }, engineeringIntent: { findMany: async () => [] } } as any,
      controlPlaneStore: { getSession: async () => ({ id: sessionId, organizationId, workspaceId, deviceId: "55555555-5555-4555-8555-555555555555", membershipId: null, projectRef: null, repositoryId: null, activeGoalRef: null, authorityRevision: 1, status: "ACTIVE", createdByUserId: userId, closedAt: null }) } as any,
      resolveMembership: async () => ({ membershipActive: false, role: "", userId: null }),
      resolveFreshSessionIdentity: async () => ({ status: "NEW_ONLY", userId }),
    });
    const unauthorizedResponse = await unauthorizedApp.inject({ method: "GET", url: `/v1/engineering-work-context/fresh-session?sessionId=${sessionId}`, headers: { authorization: `Bearer ${await token()}` } });
    expect(unauthorizedResponse.statusCode).toBe(409);
    expect(unauthorizedResponse.json()).toMatchObject({ error: "SESSION_BINDING_MISMATCH" });
    await unauthorizedApp.close();
  });
});
