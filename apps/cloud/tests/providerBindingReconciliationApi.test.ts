import { createHash, createSecretKey } from "node:crypto";
import { SignJWT } from "jose";
import { describe, expect, it } from "vitest";
import { buildCloudApp } from "../src/app.js";
import { InMemoryDeviceStore } from "../src/deviceService.js";
import { InMemoryProviderCandidateStore, validateCloudAccessToken, type ProviderCandidate } from "../src/providerBinding.js";
import {
  providerReconciliationIdentityFromValidated,
  type ProviderBindingReconciliationRuntime,
  type ProviderBindingReconciliationReadback,
} from "../src/providerBindingReconciliationService.js";

const organizationId = "00000000-0000-4000-8000-000000000001";
const operationId = "00000000-0000-4000-8000-000000000003";
const operatorKey = "provider-reconciliation-api-key";
const secret = createSecretKey(Buffer.from("provider-reconciliation-api-secret-32-bytes", "utf8"));

const actorProvider: ProviderCandidate = {
  id: "00000000-0000-4000-8000-000000000004",
  organizationId,
  normalizedIssuer: "https://operator.cloudflareaccess.com/cdn-cgi/access/sso/oidc/operator",
  canonicalAudience: "planloop-operator",
  resolutionMode: "ISSUER_AUDIENCE_UNIQUE",
  tenantClaimName: null,
  canonicalTenantClaimValue: null,
  jwksUri: "https://operator.cloudflareaccess.com/cdn-cgi/access/sso/oidc/operator/keys",
  allowedAlgorithms: ["HS256"],
  enabled: true,
  verificationKey: secret,
};

const runtime: ProviderBindingReconciliationRuntime = {
  config: {
    enabled: true,
    operationId,
    operatorKeySha256: createHash("sha256").update(operatorKey).digest("hex"),
    organizationId,
    organizationSlug: "foodiebro",
    production: {
      id: "00000000-0000-4000-8000-000000000005",
      normalizedIssuer: "https://tenant.cloudflareaccess.com/cdn-cgi/access/sso/oidc/client",
      canonicalAudience: "planloop-desktop",
      jwksUri: "https://tenant.cloudflareaccess.com/cdn-cgi/access/sso/oidc/client/keys",
      authorizationEndpoint: "https://tenant.cloudflareaccess.com/cdn-cgi/access/sso/oidc/client/authorize",
      tokenEndpoint: "https://tenant.cloudflareaccess.com/cdn-cgi/access/sso/oidc/client/token",
      oauthClientId: "client",
      oauthScopes: ["openid"],
    },
  },
  persistence: {
    reconcileProviderBinding: async () => ({
      organizationId,
      organizationSlug: "foodiebro",
      providerBindingId: "00000000-0000-4000-8000-000000000005",
      disposition: "CREATED",
      compatibleProviderCount: 1,
      operationId,
      auditEventId: "00000000-0000-4000-8000-000000000006",
      actorOrganizationId: organizationId,
      actorProviderBindingId: actorProvider.id,
      actorAuthoritySource: "PERSISTED_PROVIDER",
      actorIdentityDigest: "a".repeat(64),
      idempotentReplay: false,
    } satisfies ProviderBindingReconciliationReadback),
  },
};

async function token(): Promise<string> {
  return new SignJWT({ sub: "operator-user" })
    .setProtectedHeader({ alg: "HS256" })
    .setIssuer(actorProvider.normalizedIssuer)
    .setAudience(actorProvider.canonicalAudience)
    .setIssuedAt()
    .setExpirationTime("10m")
    .sign(secret);
}

function app() {
  const providerStore = new InMemoryProviderCandidateStore([actorProvider]);
  return buildCloudApp({
    providerStore,
    providerBindingReconciliationOperator: async request => providerReconciliationIdentityFromValidated(await validateCloudAccessToken(String(request.headers.authorization).slice(7), providerStore)),
    deviceStore: new InMemoryDeviceStore(),
    providerBindingReconciliation: runtime,
    resolveMembership: async () => ({ membershipActive: false, role: "" }),
  });
}

describe("provider binding reconciliation HTTP boundary", () => {
  it("uses a dedicated operator verifier plus operator key and exposes no arbitrary target fields", async () => {
    const server = app();
    const response = await server.inject({
      method: "POST",
      url: "/v1/operator/provider-binding-reconcile",
      headers: { authorization: `Bearer ${await token()}`, "x-planloop-operator-key": operatorKey },
      payload: { operationId },
    });
    expect(response.statusCode).toBe(201);
    expect(response.json()).toMatchObject({ disposition: "CREATED", organizationSlug: "foodiebro" });

    const rejected = await server.inject({
      method: "POST",
      url: "/v1/operator/provider-binding-reconcile",
      headers: { authorization: `Bearer ${await token()}`, "x-planloop-operator-key": operatorKey },
      payload: { operationId, organizationSlug: "other" },
    });
    expect(rejected.statusCode).toBe(400);
    expect(rejected.json()).toEqual({ error: "INVALID_REQUEST" });
    await server.close();
  });

  it("allows the first provider reconciliation through the bootstrap operator path with zero persisted providers", async () => {
    const firstProviderRuntime: ProviderBindingReconciliationRuntime = {
      ...runtime,
      persistence: {
        reconcileProviderBinding: async (input) => ({
          organizationId,
          organizationSlug: "foodiebro",
          providerBindingId: "00000000-0000-4000-8000-000000000005",
          disposition: "CREATED" as const,
          compatibleProviderCount: 1 as const,
          operationId,
          auditEventId: "00000000-0000-4000-8000-000000000006",
          actorOrganizationId: input.actorAttribution.organizationId,
          actorProviderBindingId: input.actorAttribution.providerBindingId,
          actorAuthoritySource: input.actorAttribution.authoritySource,
          actorIdentityDigest: input.actorAttribution.actorIdentityDigest,
          idempotentReplay: false,
        }),
      },
    };
    const server = buildCloudApp({
      providerStore: new InMemoryProviderCandidateStore([]),
      deviceStore: new InMemoryDeviceStore(),
      providerBindingReconciliation: firstProviderRuntime,
      providerBindingReconciliationOperator: async () => ({
        subject: "bootstrap-operator",
        normalizedIssuer: "https://bootstrap.cloudflareaccess.com/cdn-cgi/access/sso/oidc/operator",
        organizationId,
        providerBindingId: null,
        authoritySource: "PLATFORM_BOOTSTRAP" as const,
      }),
      resolveMembership: async () => ({ membershipActive: false, role: "" }),
    });

    const response = await server.inject({
      method: "POST",
      url: "/v1/operator/provider-binding-reconcile",
      headers: { authorization: "Bearer bootstrap-token", "x-planloop-operator-key": operatorKey },
      payload: { operationId },
    });
    expect(response.statusCode).toBe(201);
    expect(response.json()).toMatchObject({
      disposition: "CREATED",
      actorProviderBindingId: null,
      actorAuthoritySource: "PLATFORM_BOOTSTRAP",
    });
    await server.close();
  });
});
