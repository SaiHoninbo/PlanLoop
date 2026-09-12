import { createHash, createSecretKey } from "node:crypto";
import { SignJWT } from "jose";
import { describe, expect, it, vi } from "vitest";
import { buildCloudApp } from "../src/app.js";
import { CloudDomainError } from "../src/errors.js";
import {
  executeProspectiveProviderIdentityPreflight,
  type ProspectiveProviderIdentityPreflightConfig,
  type ProspectiveProviderIdentityPreflightRuntime,
} from "../src/prospectiveProviderIdentityPreflightService.js";
import { InMemoryDeviceStore } from "../src/deviceService.js";
import { InMemoryProviderCandidateStore, validateCloudHumanAccessToken, type ProviderCandidate } from "../src/providerBinding.js";

const organizationId = "00000000-0000-4000-8000-000000000601";
const targetUserId = "00000000-0000-4000-8000-000000000602";
const targetWorkspaceId = "00000000-0000-4000-8000-000000000603";
const productionProviderId = "00000000-0000-4000-8000-000000000604";
const operationId = "00000000-0000-4000-8000-000000000605";
const operatorKey = "prospective-identity-preflight-operator";
const issuer = "https://planloop-prod.cloudflareaccess.com/cdn-cgi/access/sso/oidc/production-client";
const audience = "planloop-production";
const secret = createSecretKey(Buffer.from("prospective-identity-preflight-test-secret-32"));

const production = {
  id: productionProviderId,
  normalizedIssuer: issuer,
  canonicalAudience: audience,
  jwksUri: `${issuer}/jwks`,
  authorizationEndpoint: `${issuer}/authorize`,
  tokenEndpoint: `${issuer}/token`,
  oauthClientId: "production-client",
  oauthScopes: ["openid", "profile"],
  redirectUri: "com.planloop.desktop://oauth/callback" as const,
};

function config(overrides: Partial<ProspectiveProviderIdentityPreflightConfig> = {}): ProspectiveProviderIdentityPreflightConfig {
  return {
    enabled: true,
    operationId,
    operatorKeySha256: createHash("sha256").update(operatorKey).digest("hex"),
    organizationId,
    organizationSlug: "planloop",
    targetUserId,
    targetWorkspaceId,
    production,
    ...overrides,
  };
}

async function token(overrides: { issuer?: string; audience?: string; subject?: string } = {}): Promise<string> {
  return new SignJWT({ sub: overrides.subject ?? "production-subject" })
    .setProtectedHeader({ alg: "HS256" })
    .setIssuer(overrides.issuer ?? issuer)
    .setAudience(overrides.audience ?? audience)
    .setIssuedAt()
    .setExpirationTime("10m")
    .sign(secret);
}

function fetchFixture(userInfo: Record<string, unknown> = { sub: "production-subject" }, discoveryOverrides: Record<string, unknown> = {}) {
  return vi.fn(async (input: RequestInfo | URL) => {
    const url = String(input);
    if (url.endsWith("/.well-known/openid-configuration")) {
      return new Response(JSON.stringify({ issuer, userinfo_endpoint: `${issuer}/userinfo`, ...discoveryOverrides }), { status: 200, headers: { "content-type": "application/json" } });
    }
    return new Response(JSON.stringify(userInfo), { status: 200, headers: { "content-type": "application/json" } });
  });
}

function runtime(readback: {
  currentIdentityMatchesStoredSubjectHash: boolean;
  currentIdentityHashAssignedToDifferentUser: boolean;
} | Error): ProspectiveProviderIdentityPreflightRuntime {
  return {
    config: config(),
    humanAccessTokenValidation: { fetchImpl: fetchFixture() },
    ownerSubjectReadback: {
      readOwnerSubjectRebindTarget: vi.fn(async () => {
        if (readback instanceof Error) throw readback;
        return {
          targetUserId,
          currentSubjectHashDigest: "b".repeat(64),
          ...readback,
        };
      }),
    },
  };
}

describe("prospective provider identity continuity preflight", () => {
  it("validates an enabled-independent Production token and reports SAFE_NO_REBIND without persistence writes", async () => {
    const current = runtime({ currentIdentityMatchesStoredSubjectHash: true, currentIdentityHashAssignedToDifferentUser: false });
    const result = await executeProspectiveProviderIdentityPreflight(current, {
      operationId,
      operatorKey,
      productionBearer: await token(),
    });
    expect(result).toEqual({
      productionProviderBindingId: productionProviderId,
      organizationMatch: true,
      targetOwnerPreconditionValid: true,
      currentIdentityMatchesStoredSubjectHash: true,
      currentIdentityHashAssignedToDifferentUser: false,
      rebindRequired: false,
      cutoverIdentityContinuityDisposition: "SAFE_NO_REBIND",
    });
    expect(current.ownerSubjectReadback.readOwnerSubjectRebindTarget).toHaveBeenCalledWith(expect.objectContaining({ targetUserId, targetWorkspaceId }));
  });

  it.each([
    [{ currentIdentityMatchesStoredSubjectHash: false, currentIdentityHashAssignedToDifferentUser: false }, "SAFE_REBIND_REQUIRED", true],
    [{ currentIdentityMatchesStoredSubjectHash: false, currentIdentityHashAssignedToDifferentUser: true }, "COLLISION_BLOCKED", false],
  ] as const)("classifies continuity as %s", async (readback, disposition, rebindRequired) => {
    const result = await executeProspectiveProviderIdentityPreflight(runtime(readback), { operationId, operatorKey, productionBearer: await token() });
    expect(result.cutoverIdentityContinuityDisposition).toBe(disposition);
    expect(result.rebindRequired).toBe(rebindRequired);
  });

  it.each([
    ["wrong issuer", { issuer: "https://other.cloudflareaccess.com/cdn-cgi/access/sso/oidc/production-client" }],
    ["wrong audience", { audience: "other-audience" }],
  ])("rejects a token with %s", async (_label, overrides) => {
    await expect(executeProspectiveProviderIdentityPreflight(runtime({ currentIdentityMatchesStoredSubjectHash: true, currentIdentityHashAssignedToDifferentUser: false }), {
      operationId,
      operatorKey,
      productionBearer: await token(overrides),
    })).rejects.toMatchObject({ code: "PROSPECTIVE_IDENTITY_TOKEN_NOT_AUTHORIZED", httpStatus: 401 });
  });

  const genericContractFailures: ReadonlyArray<readonly [
    string,
    { subject?: string },
    { issuer?: string; userinfo_endpoint?: string },
  ]> = [
    ["wrong discovery issuer", {}, { issuer: "https://other.cloudflareaccess.com/cdn-cgi/access/sso/oidc/production-client" }],
    ["untrusted UserInfo endpoint", {}, { userinfo_endpoint: "https://other.example.test/userinfo" }],
    ["malformed UserInfo subject", { subject: "   " }, {}],
  ];

  it.each(genericContractFailures)("rejects %s through the Generic OIDC UserInfo contract", async (_label, tokenOverrides, discoveryOverrides) => {
    const current = runtime({ currentIdentityMatchesStoredSubjectHash: true, currentIdentityHashAssignedToDifferentUser: false });
    current.humanAccessTokenValidation = { fetchImpl: fetchFixture(
      tokenOverrides.subject === undefined ? { sub: "production-subject" } : { sub: tokenOverrides.subject },
      discoveryOverrides,
    ) };
    await expect(executeProspectiveProviderIdentityPreflight(current, {
      operationId,
      operatorKey,
      productionBearer: await token(tokenOverrides),
    })).rejects.toMatchObject({ code: "PROSPECTIVE_IDENTITY_TOKEN_NOT_AUTHORIZED", httpStatus: 401 });
  });

  it("rejects a Production metadata/application mismatch instead of falling through to JWT validation", async () => {
    const current = runtime({ currentIdentityMatchesStoredSubjectHash: true, currentIdentityHashAssignedToDifferentUser: false });
    current.config = config({ production: { ...production, oauthClientId: "different-production-client" } });
    await expect(executeProspectiveProviderIdentityPreflight(current, {
      operationId,
      operatorKey,
      productionBearer: await token(),
    })).rejects.toMatchObject({ code: "PROSPECTIVE_IDENTITY_TOKEN_NOT_AUTHORIZED", httpStatus: 401 });
  });

  it("returns PRECONDITION_FAILED without mutating state when the target owner readback cannot establish scope", async () => {
    const current = runtime(new CloudDomainError("OWNER_READBACK_PRECONDITION", "inactive target", 409));
    const result = await executeProspectiveProviderIdentityPreflight(current, { operationId, operatorKey, productionBearer: await token() });
    expect(result.cutoverIdentityContinuityDisposition).toBe("PRECONDITION_FAILED");
    expect(result.targetOwnerPreconditionValid).toBe(false);
  });

  it("returns PRECONDITION_FAILED when the target owner belongs to another organization", async () => {
    const current = runtime(new CloudDomainError("OWNER_READBACK_ORGANIZATION_MISMATCH", "wrong organization", 403));
    const result = await executeProspectiveProviderIdentityPreflight(current, { operationId, operatorKey, productionBearer: await token() });
    expect(result.organizationMatch).toBe(false);
    expect(result.cutoverIdentityContinuityDisposition).toBe("PRECONDITION_FAILED");
  });

  it("keeps the same token rejected by normal validation while the Production binding is disabled", async () => {
    const disabledProvider: ProviderCandidate = {
      id: productionProviderId,
      organizationId,
      normalizedIssuer: issuer,
      canonicalAudience: audience,
      resolutionMode: "ISSUER_AUDIENCE_UNIQUE",
      tenantClaimName: null,
      canonicalTenantClaimValue: null,
      jwksUri: production.jwksUri,
      allowedAlgorithms: ["HS256"],
      enabled: false,
      verificationKey: secret,
    };
    const store = new InMemoryProviderCandidateStore([disabledProvider]);
    await expect(validateCloudHumanAccessToken(await token(), store, Date.now(), { fetchImpl: vi.fn() })).rejects.toMatchObject({ code: "ACCESS_TOKEN_NOT_AUTHORIZED" });
    expect(disabledProvider.enabled).toBe(false);
  });

  it("exposes only the preflight result at the operator API boundary", async () => {
    const preflight = runtime({ currentIdentityMatchesStoredSubjectHash: false, currentIdentityHashAssignedToDifferentUser: false });
    const app = buildCloudApp({
      providerStore: new InMemoryProviderCandidateStore([]),
      deviceStore: new InMemoryDeviceStore(),
      prospectiveProviderIdentityPreflight: preflight,
      resolveMembership: async () => ({ membershipActive: false, role: "" }),
    });
    const response = await app.inject({
      method: "POST",
      url: "/v1/operator/prospective-provider-identity-preflight",
      headers: { authorization: `Bearer ${await token()}`, "x-planloop-operator-key": operatorKey },
      payload: { operationId },
    });
    expect(response.statusCode).toBe(200);
    expect(response.json()).toEqual(expect.objectContaining({
      productionProviderBindingId: productionProviderId,
      cutoverIdentityContinuityDisposition: "SAFE_REBIND_REQUIRED",
    }));
    expect(JSON.stringify(response.json())).not.toContain("production-subject");
    await app.close();
  });
});
