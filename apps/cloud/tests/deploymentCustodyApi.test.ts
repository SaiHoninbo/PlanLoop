import { createSecretKey } from "node:crypto";
import { SignJWT } from "jose";
import { afterEach, describe, expect, it } from "vitest";
import { buildCloudApp } from "../src/app.js";
import { InMemoryDeploymentCustodyStore } from "../src/deploymentCustodyService.js";
import { InMemoryDeviceStore } from "../src/deviceService.js";
import { InMemoryProviderCandidateStore, type ProviderCandidate } from "../src/providerBinding.js";

const organizationId = "11111111-1111-4111-8111-111111111111";
const secret = createSecretKey(Buffer.from("deployment-custody-api-test-secret-32"));
const provider: ProviderCandidate = {
  id: "deployment-custody-provider",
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
  return new SignJWT({ sub: "55555555-5555-4555-8555-555555555555" })
    .setProtectedHeader({ alg: "HS256" })
    .setIssuer("https://idp.example")
    .setAudience("planloop-cloud")
    .setIssuedAt()
    .setExpirationTime("10m")
    .sign(secret);
}

function app(store: InMemoryDeploymentCustodyStore) {
  return buildCloudApp({
    providerStore: new InMemoryProviderCandidateStore([provider]),
    deviceStore: new InMemoryDeviceStore(),
    deploymentCustody: store,
    resolveMembership: async () => ({ membershipActive: true, role: "workspace_admin", membershipId: null, userId: null }),
  });
}

afterEach(() => undefined);

describe("deployment custody read-only HTTP boundary", () => {
  it("returns the durable partial projection and never exposes a write route", async () => {
    const store = new InMemoryDeploymentCustodyStore();
    await store.record({
      organizationId,
      idempotencyKey: "api-read-1",
      deploymentId: "6ab2e0931402ed954d3fe55c",
      environment: "production",
      service: "planloop-cloud",
      sourceCommit: "a".repeat(40),
      sourceTree: null,
      sourceDiffDigest: null,
      buildContextDigest: null,
      imageDigest: null,
      runtimeManifestDigest: null,
      recordedAt: "2026-09-23T00:00:00.000Z",
    });
    const server = app(store);
    const response = await server.inject({ method: "GET", url: "/v1/runtime/deployment-custody?deploymentId=6ab2e0931402ed954d3fe55c", headers: { authorization: `Bearer ${await token()}` } });
    expect(response.statusCode).toBe(200);
    expect(response.headers["cache-control"]).toBe("no-store");
    expect(response.json()).toMatchObject({ deploymentId: "6ab2e0931402ed954d3fe55c", classification: "NOT_PROVEN", sourceCommit: null, sourceTree: null, imageDigest: null });
    const mutation = await server.inject({ method: "POST", url: "/v1/runtime/deployment-custody", headers: { authorization: `Bearer ${await token()}` }, payload: {} });
    expect(mutation.statusCode).toBe(404);
    await server.close();
  });

  it("fails closed for missing custody, missing auth, and malformed query", async () => {
    const server = app(new InMemoryDeploymentCustodyStore());
    const missingAuth = await server.inject({ method: "GET", url: "/v1/runtime/deployment-custody" });
    expect(missingAuth.statusCode).toBe(401);
    const malformed = await server.inject({ method: "GET", url: "/v1/runtime/deployment-custody?sourceCommit=not-a-commit", headers: { authorization: `Bearer ${await token()}` } });
    expect(malformed.statusCode).toBe(400);
    const absent = await server.inject({ method: "GET", url: "/v1/runtime/deployment-custody?deploymentId=missing", headers: { authorization: `Bearer ${await token()}` } });
    expect(absent.statusCode).toBe(404);
    await server.close();
  });
});
