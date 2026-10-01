import { createNativeApiTestRuntime, issueNativeApiTestBearer } from "./helpers/nativeApiAuthFixture.js";
import { createSecretKey } from "node:crypto";
import { describe, expect, it } from "vitest";
import { buildCloudApp } from "../src/app.js";
import { InMemoryDeviceStore } from "../src/deviceService.js";
import { InMemoryProviderCandidateStore, type ProviderCandidate } from "../src/providerBinding.js";

const organizationId = "11111111-1111-4111-8111-111111111111";
const workspaceId = "22222222-2222-4222-8222-222222222222";
const repositoryId = "33333333-3333-4333-8333-333333333333";
const secret = createSecretKey(Buffer.from("fresh-session-discovery-test-secret-32"));
const provider: ProviderCandidate = { id: "provider-fresh-session", organizationId, normalizedIssuer: "https://fresh-session.idp.example", canonicalAudience: "planloop-cloud", resolutionMode: "ISSUER_AUDIENCE_UNIQUE", tenantClaimName: null, canonicalTenantClaimValue: null, jwksUri: "https://fresh-session.idp.example/.well-known/jwks.json", allowedAlgorithms: ["HS256"], enabled: true, verificationKey: secret };

async function bearer(): Promise<string> {
  return issueNativeApiTestBearer(provider.organizationId, "fresh-session-user");
}

describe("fresh-session discovery Cloud ingress", () => {
  it("works before ControlSession creation and remains read-only", async () => {
    const app = buildCloudApp({
      nativeHumanAuth: createNativeApiTestRuntime(provider.organizationId),
      providerStore: new InMemoryProviderCandidateStore([provider]),
      deviceStore: new InMemoryDeviceStore(),
      engineeringIntentPrisma: { engineeringIntent: { findMany: async () => [{ id: "intent-1", currentRevision: 1, currentState: "INTENT_READY", goalId: null, updatedAt: new Date("2026-09-20T00:00:00.000Z") }] } } as any,
      resolveFreshSessionWorkspaces: async () => ({ identityResolution: "NEW_ONLY", userId: "user-1", truncated: false, workspaces: [{ organizationId, workspaceId, membershipId: "44444444-4444-4444-8444-444444444444", role: "workspace_member", status: "ACTIVE", displayName: "PlanLoop" }] }),
      resolveFreshSessionRepositories: async () => ({ truncated: false, repositories: [{ organizationId, workspaceId, repositoryId, canonicalAlias: "planloop", displayName: "PlanLoop", status: "ACTIVE" }] }),
      resolveMembership: async () => ({ membershipActive: true, role: "workspace_member" }),
    });
    const response = await app.inject({ method: "GET", url: "/v1/fresh-session-work-context", headers: { authorization: `Bearer ${await bearer()}` } });
    expect(response.statusCode).toBe(200);
    expect(response.json()).toMatchObject({ kind: "planloop.fresh-session-work-context-discovery", identityResolution: "NEW_ONLY", workspaceResolution: "AUTO_BOUND_SINGLE_WORKSPACE", repositoryResolution: "AUTO_BOUND_SINGLE_REPOSITORY", intentResolution: "AUTO_BOUND_SINGLE_INTENT", executionAuthorized: false });
    await app.close();
  });

  it("does not guess when the authenticated user has several workspaces", async () => {
    let intentQueries = 0;
    const app = buildCloudApp({
      nativeHumanAuth: createNativeApiTestRuntime(provider.organizationId),
      providerStore: new InMemoryProviderCandidateStore([provider]),
      deviceStore: new InMemoryDeviceStore(),
      engineeringIntentPrisma: { engineeringIntent: { findMany: async () => { intentQueries += 1; return []; } } } as any,
      resolveFreshSessionWorkspaces: async () => ({ identityResolution: "NEW_ONLY", userId: "user-1", truncated: false, workspaces: [
        { organizationId, workspaceId, membershipId: "44444444-4444-4444-8444-444444444444", role: "workspace_member", status: "ACTIVE", displayName: "One" },
        { organizationId, workspaceId: "55555555-5555-4555-8555-555555555555", membershipId: "66666666-6666-4666-8666-666666666666", role: "workspace_member", status: "ACTIVE", displayName: "Two" },
      ] }),
      resolveFreshSessionRepositories: async () => ({ truncated: false, repositories: [] }),
      resolveMembership: async () => ({ membershipActive: true, role: "workspace_member" }),
    });
    const response = await app.inject({ method: "GET", url: "/v1/fresh-session-work-context", headers: { authorization: `Bearer ${await bearer()}` } });
    expect(response.statusCode).toBe(200);
    expect(response.json()).toMatchObject({ workspaceResolution: "AMBIGUOUS_WORKSPACES", selectedWorkspaceId: null, executionAuthorized: false });
    expect(intentQueries).toBe(0);
    await app.close();
  });
});
