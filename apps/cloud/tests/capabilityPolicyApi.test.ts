import { createSecretKey } from "node:crypto";
import { SignJWT } from "jose";
import { describe, expect, it } from "vitest";
import { buildCloudApp } from "../src/app.js";
import { InMemoryControlPlaneStore } from "../src/controlPlaneService.js";
import { InMemoryDeviceStore } from "../src/deviceService.js";
import { InMemoryProviderCandidateStore, type ProviderCandidate } from "../src/providerBinding.js";

const organizationId = "00000000-0000-4000-8000-000000000001";
const workspaceId = "00000000-0000-4000-8000-000000000002";
const userId = "00000000-0000-4000-8000-000000000003";
const signingKey = createSecretKey(Buffer.from("capability-policy-api-test-secret-32"));
const provider: ProviderCandidate = {
  id: "00000000-0000-4000-8000-000000000010",
  organizationId,
  normalizedIssuer: "https://idp.example",
  canonicalAudience: "planloop-cloud",
  resolutionMode: "ISSUER_AUDIENCE_UNIQUE",
  tenantClaimName: null,
  canonicalTenantClaimValue: null,
  jwksUri: "https://idp.example/.well-known/jwks.json",
  allowedAlgorithms: ["HS256"],
  enabled: true,
  verificationKey: signingKey,
};

async function bearer(): Promise<string> {
  return `Bearer ${await new SignJWT({ sub: "capability-policy-user" })
    .setProtectedHeader({ alg: "HS256" })
    .setIssuer(provider.normalizedIssuer)
    .setAudience(provider.canonicalAudience)
    .setIssuedAt()
    .setExpirationTime("10m")
    .sign(signingKey)}`;
}

describe("Cloud capability policy authoring API", () => {
  it("uses workspace-owner auth, registered IDs, CAS revision, and audit-backed replacement", async () => {
    const store = new InMemoryControlPlaneStore();
    const app = buildCloudApp({
      providerStore: new InMemoryProviderCandidateStore([provider]),
      deviceStore: new InMemoryDeviceStore(),
      controlPlaneStore: store,
      resolveMembership: async () => ({ membershipActive: true, role: "workspace_owner", userId }),
    });
    const authorization = await bearer();
    try {
      const initial = await app.inject({ method: "GET", url: `/v1/workspaces/${workspaceId}/capability-policy?organizationId=${organizationId}`, headers: { authorization } });
      expect(initial.statusCode).toBe(200);
      expect(initial.json()).toEqual({ organizationId, workspaceId, revision: 0, overrides: [] });

      const updated = await app.inject({
        method: "PUT",
        url: `/v1/workspaces/${workspaceId}/capability-policy`,
        headers: { authorization },
        payload: { organizationId, expectedRevision: 0, overrides: [{ capabilityId: "LOCAL_REPO_READONLY", effect: "ALLOW" }, { capabilityId: "CLOUD_SYNC", effect: "RESTRICT" }] },
      });
      expect(updated.statusCode).toBe(200);
      expect(updated.json()).toMatchObject({ revision: 1, overrides: [{ capabilityId: "LOCAL_REPO_READONLY", effect: "ALLOW" }, { capabilityId: "CLOUD_SYNC", effect: "RESTRICT" }] });

      const stale = await app.inject({ method: "PUT", url: `/v1/workspaces/${workspaceId}/capability-policy`, headers: { authorization }, payload: { organizationId, expectedRevision: 0, overrides: [] } });
      expect(stale.statusCode).toBe(409);
      expect(stale.json()).toEqual({ error: "CAPABILITY_POLICY_REVISION_CONFLICT" });

      const invalid = await app.inject({ method: "PUT", url: `/v1/workspaces/${workspaceId}/capability-policy`, headers: { authorization }, payload: { organizationId, expectedRevision: 1, overrides: [{ capabilityId: "NOT_REGISTERED", effect: "ALLOW" }] } });
      expect(invalid.statusCode).toBe(400);
      expect(invalid.json()).toEqual({ error: "CAPABILITY_POLICY_INVALID" });
      expect(store.getAuditEvents()).toContainEqual(expect.objectContaining({ action: "WORKSPACE_CAPABILITY_POLICY_UPDATED", actorUserId: userId }));
    } finally {
      await app.close();
    }
  });
});
