import { createSecretKey } from "node:crypto";
import { SignJWT } from "jose";
import { describe, expect, it, vi } from "vitest";
import { buildCloudApp } from "../src/app.js";
import type { FreshSessionWorkspaceResolution } from "../src/freshSessionWorkContextDiscoveryService.js";
import { InMemoryDeviceStore } from "../src/deviceService.js";
import { InMemoryProviderCandidateStore, type ProviderCandidate } from "../src/providerBinding.js";
import {
  createNativeApiTestRuntime,
  issueNativeApiTestBearer,
  NATIVE_API_TEST_MEMBERSHIP_ID,
  NATIVE_API_TEST_USER_ID,
} from "./helpers/nativeApiAuthFixture.js";

const organizationId = "00000000-0000-4000-8000-000000000911";
const workspaceId = "00000000-0000-4000-8000-000000000912";
const pmBootstrapUrl = `/v1/pm/bootstrap?intentId=intent-1&workspaceId=${workspaceId}`;
const signingKey = createSecretKey(Buffer.from("retired-provider-fixture-secret-32-bytes!"));
const provider: ProviderCandidate = {
  id: "retired-provider",
  organizationId,
  normalizedIssuer: "https://retired-idp.example.test",
  canonicalAudience: "planloop-cloud",
  resolutionMode: "ISSUER_AUDIENCE_UNIQUE",
  tenantClaimName: null,
  canonicalTenantClaimValue: null,
  jwksUri: "https://retired-idp.example.test/keys",
  allowedAlgorithms: ["HS256"],
  enabled: true,
  verificationKey: signingKey,
};

async function retiredBearer(kind: "upstream" | "first-party" | "access"): Promise<string> {
  return new SignJWT({ sub: "old-subject", ...(kind === "access" ? { type: "app" } : {}), ...(kind === "first-party" ? { typ: "planloop-human-bearer" } : {}) })
    .setProtectedHeader({ alg: "HS256" })
    .setIssuer(provider.normalizedIssuer)
    .setAudience(provider.canonicalAudience)
    .setIssuedAt().setExpirationTime("10m").sign(signingKey);
}

function fixture(originalMcpCloudflareAudience: string | null = provider.canonicalAudience) {
  const providerStore = new InMemoryProviderCandidateStore([provider]);
  const providerLookup = vi.spyOn(providerStore, "findCandidates");
  const resolveMembership = vi.fn(async () => ({ membershipActive: true, role: "workspace_owner", membershipId: NATIVE_API_TEST_MEMBERSHIP_ID, userId: NATIVE_API_TEST_USER_ID }));
  const resolveFreshSessionWorkspaces = vi.fn(async (): Promise<FreshSessionWorkspaceResolution> => ({
    userId: NATIVE_API_TEST_USER_ID,
    identityResolution: "NEW_ONLY" as const,
    truncated: false,
    workspaces: [{ organizationId, workspaceId, membershipId: NATIVE_API_TEST_MEMBERSHIP_ID, displayName: "Main", role: "workspace_owner", status: "ACTIVE" }],
  }));
  const app = buildCloudApp({
    nativeHumanAuth: createNativeApiTestRuntime(organizationId),
    providerStore,
    originalMcpCloudflareAudience,
    deviceStore: new InMemoryDeviceStore(),
    resolveMembership,
    resolveFreshSessionWorkspaces,
    originalMcpCloudflareAudience: "cloudflare-access-aud-test",
    cloudAdministrationPrisma: { user: { findUnique: async () => ({ id: NATIVE_API_TEST_USER_ID, emailNormalized: "native-api-fixture@example.test", active: true }) } } as any,
    engineeringIntentPrisma: {} as any,
  });
  return { app, providerLookup, resolveMembership, resolveFreshSessionWorkspaces };
}

describe("Native-only product authentication after legacy retirement", () => {
  it.each(["upstream", "first-party", "access"] as const)("rejects %s credentials before product authority lookup", async kind => {
    const { app, providerLookup, resolveMembership, resolveFreshSessionWorkspaces } = fixture();
    const token = await retiredBearer(kind);
    const headers = kind === "access" ? { "cf-access-jwt-assertion": token } : { authorization: `Bearer ${token}` };
    try {
      for (const url of ["/v1/account", "/v1/admin/workspaces", `/v1/admin/workspaces/${workspaceId}`, pmBootstrapUrl]) {
        const response = await app.inject({ method: "GET", url, headers });
        expect(response.statusCode, url).toBe(401);
        const error = kind !== "access" ? "ACCESS_TOKEN_NOT_AUTHORIZED"
          : url === pmBootstrapUrl ? "ACCESS_ASSERTION_ISSUER_INVALID"
          : "MISSING_BEARER_TOKEN";
        expect(response.json()).toEqual({ error });
      }
      // Only the explicit PM Access adapter checks a provider. The retired
      // issuer must never proceed to workspace or product authority lookup.
      expect(providerLookup).toHaveBeenCalledTimes(kind === "access" ? 1 : 0);
      expect(resolveMembership).not.toHaveBeenCalled();
      expect(resolveFreshSessionWorkspaces).not.toHaveBeenCalled();
    } finally { await app.close(); }
  });

  it("keeps the original PM Access adapter closed when its audience is unconfigured", async () => {
    const { app, providerLookup, resolveMembership } = fixture(null);
    try {
      const response = await app.inject({
        method: "GET",
        url: pmBootstrapUrl,
        headers: { "cf-access-jwt-assertion": await retiredBearer("access") },
      });
      expect(response.statusCode).toBe(503);
      expect(response.json()).toEqual({ error: "ORIGINAL_MCP_ACCESS_AUDIENCE_NOT_CONFIGURED" });
      expect(providerLookup).not.toHaveBeenCalled();
      expect(resolveMembership).not.toHaveBeenCalled();
    } finally { await app.close(); }
  });

  it("preserves the Native principal across account and owner workspace readback", async () => {
    const { app, providerLookup } = fixture();
    const headers = { authorization: `Bearer ${await issueNativeApiTestBearer(organizationId)}` };
    try {
      const account = await app.inject({ method: "GET", url: "/v1/account", headers });
      const administration = await app.inject({ method: "GET", url: "/v1/admin/workspaces", headers });
      expect(account.statusCode).toBe(200);
      expect(administration.statusCode).toBe(200);
      expect(account.json()).toMatchObject({ account: { userId: NATIVE_API_TEST_USER_ID, membershipId: NATIVE_API_TEST_MEMBERSHIP_ID, organizationId } });
      expect(administration.json()).toMatchObject({ account: { userId: NATIVE_API_TEST_USER_ID }, workspaces: [{ workspaceId, role: "workspace_owner", status: "ACTIVE" }] });
      expect(providerLookup).not.toHaveBeenCalled();
    } finally { await app.close(); }
  });

  it("cannot revive the retired login broker by injecting stale runtime properties", async () => {
    const startAuthorization = vi.fn();
    const exchangeToken = vi.fn();
    const app = buildCloudApp({
      providerStore: new InMemoryProviderCandidateStore([provider]),
      deviceStore: new InMemoryDeviceStore(),
      resolveMembership: async () => ({ membershipActive: false, role: "" }),
      humanAuthMode: "LEGACY_COMPAT",
      firstPartyHumanAuth: { startAuthorization, exchangeToken },
    } as any);
    try {
      const authorize = await app.inject({ method: "GET", url: "/v1/auth/human/authorize" });
      const token = await app.inject({ method: "POST", url: "/v1/auth/human/token", headers: { "content-type": "application/x-www-form-urlencoded" }, payload: "grant_type=authorization_code" });
      for (const result of [authorize, token]) {
        expect(result.statusCode).toBe(503);
        expect(result.json()).toEqual({ error: "HUMAN_AUTH_NATIVE_REQUIRED" });
      }
      for (const method of ["GET", "POST"] as const) {
        const path = method === "GET" ? "/v1/auth/human/claim-preflight/authorize" : "/v1/auth/human/claim-preflight";
        expect((await app.inject({ method, url: path })).statusCode).toBe(404);
      }
      expect(startAuthorization).not.toHaveBeenCalled();
      expect(exchangeToken).not.toHaveBeenCalled();
    } finally { await app.close(); }
  });
});
