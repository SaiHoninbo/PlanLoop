import { createHash } from "node:crypto";
import { describe, expect, it } from "vitest";
import { buildCloudApp } from "../src/app.js";
import { InMemoryDeviceStore } from "../src/deviceService.js";
import { InMemoryProviderCandidateStore } from "../src/providerBinding.js";
import type { PlatformBootstrapRuntime } from "../src/platformBootstrapService.js";

const operationId = "00000000-0000-4000-8000-000000000015";
const operatorKey = "platform-bootstrap-api-test-key";

function runtime(): PlatformBootstrapRuntime {
  return {
    config: {
      enabled: true,
      operationId,
      operatorKeySha256: createHash("sha256").update(operatorKey).digest("hex"),
      trustRoot: {
        normalizedIssuer: "https://bootstrap-idp.example",
        canonicalAudience: "planloop-bootstrap",
        resolutionMode: "ISSUER_AUDIENCE_UNIQUE",
        tenantClaimName: null,
        canonicalTenantClaimValue: null,
        jwksUri: "https://bootstrap-idp.example/.well-known/jwks.json",
        allowedAlgorithms: ["RS256"],
        authorizationEndpoint: "https://bootstrap-idp.example/authorize",
        tokenEndpoint: "https://bootstrap-idp.example/token",
        oauthClientId: "planloop-bootstrap",
        oauthScopes: ["openid"],
        pkceMethod: "S256",
        redirectUri: "https://planloop.example/bootstrap/callback",
      },
    },
    prisma: {} as PlatformBootstrapRuntime["prisma"],
    jwks: {} as PlatformBootstrapRuntime["jwks"],
    subjectHashSecret: "platform-bootstrap-subject-hash-secret-32-bytes",
  };
}

function app() {
  return buildCloudApp({
    providerStore: new InMemoryProviderCandidateStore([]),
    deviceStore: new InMemoryDeviceStore(),
    platformBootstrap: runtime(),
    resolveMembership: async () => ({ membershipActive: false, role: "" }),
  });
}

const payload = {
  operationId,
  organizationSlug: "planloop",
  organizationDisplayName: "PlanLoop",
  workspaceSlug: "main",
  workspaceDisplayName: "Main",
};

describe("platform authority bootstrap HTTP boundary", () => {
  it("fails closed before service access when the provider bearer is missing", async () => {
    const server = app();
    const response = await server.inject({ method: "POST", url: "/v1/operator/platform-authority-bootstrap", headers: { "x-planloop-operator-key": operatorKey }, payload });
    expect(response.statusCode).toBe(401);
    expect(response.json()).toEqual({ error: "MISSING_BEARER_TOKEN" });
    await server.close();
  });

  it("rejects an invalid operator key without touching persistence", async () => {
    const server = app();
    const response = await server.inject({
      method: "POST",
      url: "/v1/operator/platform-authority-bootstrap",
      headers: { authorization: "Bearer not-a-jwt", "x-planloop-operator-key": "wrong" },
      payload,
    });
    expect(response.statusCode).toBe(403);
    expect(response.json()).toEqual({ error: "OPERATOR_KEY_INVALID" });
    await server.close();
  });

  it("rejects unknown request fields at the HTTP boundary", async () => {
    const server = app();
    const response = await server.inject({
      method: "POST",
      url: "/v1/operator/platform-authority-bootstrap",
      headers: { authorization: "Bearer not-a-jwt", "x-planloop-operator-key": operatorKey },
      payload: { ...payload, unexpected: true },
    });
    expect(response.statusCode).toBe(400);
    expect(response.json()).toEqual({ error: "INVALID_REQUEST" });
    await server.close();
  });
});
