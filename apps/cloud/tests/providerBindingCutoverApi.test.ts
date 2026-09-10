import { createHash, createSecretKey } from "node:crypto";
import { SignJWT } from "jose";
import { describe, expect, it, vi } from "vitest";
import { buildCloudApp } from "../src/app.js";
import { InMemoryDeviceStore } from "../src/deviceService.js";
import { InMemoryProviderCandidateStore, type ProviderCandidate } from "../src/providerBinding.js";
import type { ProviderBindingCutoverRuntime } from "../src/providerBindingCutoverService.js";

const organizationId = "00000000-0000-4000-8000-000000000201";
const betaProviderId = "00000000-0000-4000-8000-000000000202";
const productionProviderId = "00000000-0000-4000-8000-000000000203";
const operationId = "00000000-0000-4000-8000-000000000204";
const operatorKey = "provider-cutover-api-operator-key";
const secret = createSecretKey(Buffer.from("provider-cutover-api-test-secret-32-bytes"));
const provider: ProviderCandidate = {
  id: betaProviderId,
  organizationId,
  normalizedIssuer: "https://operator-idp.example",
  canonicalAudience: "planloop-cloud",
  resolutionMode: "ISSUER_AUDIENCE_UNIQUE",
  tenantClaimName: null,
  canonicalTenantClaimValue: null,
  jwksUri: "https://operator-idp.example/.well-known/jwks.json",
  allowedAlgorithms: ["HS256"],
  enabled: true,
  verificationKey: secret,
};

function runtime(): ProviderBindingCutoverRuntime {
  return {
    config: {
      enabled: true,
      operationId,
      operatorKeySha256: createHash("sha256").update(operatorKey).digest("hex"),
      organizationId,
      organizationSlug: "planloop",
      expectedBetaProviderBindingId: betaProviderId,
      production: {
        id: productionProviderId,
        normalizedIssuer: "https://planloop-prod.cloudflareaccess.com/cdn-cgi/access/sso/oidc/production-client",
        canonicalAudience: "planloop-production",
        jwksUri: "https://planloop-prod.cloudflareaccess.com/cdn-cgi/access/sso/oidc/production-client/jwks",
        authorizationEndpoint: "https://planloop-prod.cloudflareaccess.com/cdn-cgi/access/sso/oidc/production-client/authorize",
        tokenEndpoint: "https://planloop-prod.cloudflareaccess.com/cdn-cgi/access/sso/oidc/production-client/token",
        oauthClientId: "production-client",
        oauthScopes: ["openid"],
        redirectUri: "com.planloop.desktop://oauth/callback",
      },
    },
    persistence: {
      cutoverProviderBinding: vi.fn().mockResolvedValue({
        organizationId,
        organizationSlug: "planloop",
        previousProviderBindingId: betaProviderId,
        previousProviderDisposition: "DISABLED",
        activeProductionProviderBindingId: productionProviderId,
        productionProviderDisposition: "ENABLED",
        compatibleProviderCount: 1,
        operationId,
        auditEventId: "00000000-0000-4000-8000-000000000205",
        idempotentReplay: false,
      }),
    },
  };
}

async function token(): Promise<string> {
  return new SignJWT({ sub: "operator-subject" })
    .setProtectedHeader({ alg: "HS256" })
    .setIssuer(provider.normalizedIssuer)
    .setAudience(provider.canonicalAudience)
    .setIssuedAt()
    .setExpirationTime("10m")
    .sign(secret);
}

function app(cutover: ProviderBindingCutoverRuntime) {
  return buildCloudApp({
    providerStore: new InMemoryProviderCandidateStore([provider]),
    deviceStore: new InMemoryDeviceStore(),
    providerBindingCutover: cutover,
    resolveMembership: async () => ({ membershipActive: true, role: "workspace_owner" }),
  });
}

describe("provider binding cutover HTTP boundary", () => {
  it("requires a human bearer before invoking the operator action", async () => {
    const cutover = runtime();
    const server = app(cutover);
    const response = await server.inject({
      method: "POST",
      url: "/v1/operator/provider-binding-cutover",
      headers: { "x-planloop-operator-key": operatorKey },
      payload: { operationId },
    });

    expect(response.statusCode).toBe(401);
    expect(response.json()).toEqual({ error: "MISSING_BEARER_TOKEN" });
    expect(cutover.persistence.cutoverProviderBinding).not.toHaveBeenCalled();
    await server.close();
  });

  it("accepts only the configured operation id and never caller-supplied provider metadata", async () => {
    const cutover = runtime();
    const server = app(cutover);
    const headers = { authorization: `Bearer ${await token()}`, "x-planloop-operator-key": operatorKey };

    const rejected = await server.inject({
      method: "POST",
      url: "/v1/operator/provider-binding-cutover",
      headers,
      payload: { operationId, productionIssuer: "https://attacker.example" },
    });
    expect(rejected.statusCode).toBe(400);
    expect(rejected.json()).toEqual({ error: "INVALID_REQUEST" });

    const accepted = await server.inject({ method: "POST", url: "/v1/operator/provider-binding-cutover", headers, payload: { operationId } });
    expect(accepted.statusCode).toBe(200);
    expect(accepted.json()).toMatchObject({ operationId, activeProductionProviderBindingId: productionProviderId, compatibleProviderCount: 1 });
    expect(cutover.persistence.cutoverProviderBinding).toHaveBeenCalledWith(expect.objectContaining({
      config: cutover.config,
      actorUserId: null,
      actorAttribution: expect.objectContaining({
        organizationId,
        providerBindingId: betaProviderId,
        actorIdentityDigest: expect.stringMatching(/^[a-f0-9]{64}$/u),
      }),
    }));
    expect(JSON.stringify(accepted.json())).not.toContain("operator-subject");
    expect(JSON.stringify(accepted.json())).not.toContain(operatorKey);
    await server.close();
  });
});
