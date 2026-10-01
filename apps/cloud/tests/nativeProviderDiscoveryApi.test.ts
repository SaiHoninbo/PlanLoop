import { createHash } from "node:crypto";
import type { PrismaClient } from "@prisma/client";
import { describe, expect, it, vi } from "vitest";
import { buildCloudApp } from "../src/app.js";
import { InMemoryDeviceStore } from "../src/deviceService.js";
import { JwksResolver } from "../src/jwksResolver.js";
import { PrismaProviderCandidateStore } from "../src/stores/prismaProviderCandidateStore.js";
import { hashPlanLoopPassword, InMemoryPasswordCredentialStore } from "../src/passwordAuthService.js";
import type { PublicProviderDiscovery } from "../src/providerBinding.js";
import {
  createNativeApiTestRuntime,
  NATIVE_API_TEST_ISSUER,
  NATIVE_API_TEST_MEMBERSHIP_ID,
  NATIVE_API_TEST_USER_ID,
} from "./helpers/nativeApiAuthFixture.js";

const organizationId = "00000000-0000-4000-8000-000000000911";
const workspaceId = "00000000-0000-4000-8000-000000000912";
const repositoryId = "00000000-0000-4000-8000-000000000913";
const email = "owner@example.test";
const organizationSlug = "native-owner";

function fixture(options: { organizationId?: string; absent?: boolean; nativeEnabled?: boolean; providers?: unknown[] } = {}) {
  const findFirst = vi.fn(async () => options.absent ? null : ({
    id: options.organizationId ?? organizationId,
    slug: organizationSlug,
    providerBindings: options.providers ?? [],
  }));
  const resolveJwks = vi.fn();
  const providerStore = new PrismaProviderCandidateStore(
    { organization: { findFirst } } as unknown as PrismaClient,
    { resolve: resolveJwks } as unknown as JwksResolver,
  );
  const native = createNativeApiTestRuntime(organizationId, { email });
  const createChallenge = vi.spyOn(native.store, "createChallengeWithRateLimit");
  const authorizePassword = vi.spyOn(native.store, "authorizeWithPassword");
  const app = buildCloudApp({
    providerStore,
    deviceStore: new InMemoryDeviceStore(),
    ...(options.nativeEnabled === false ? {} : { nativeHumanAuth: native }),
    cloudAdministrationPrisma: { user: { findUnique: async () => ({ id: NATIVE_API_TEST_USER_ID, emailNormalized: email, active: true }) } } as any,
    engineeringIntentPrisma: { engineeringIntent: { findMany: async () => [] } } as any,
    resolveFreshSessionWorkspaces: async identity => {
      expect(identity.providerBindingId).toBe("planloop-native-human");
      return { userId: NATIVE_API_TEST_USER_ID, identityResolution: "NEW_ONLY", truncated: false, workspaces: [{ organizationId, workspaceId, membershipId: NATIVE_API_TEST_MEMBERSHIP_ID, displayName: "Native workspace", role: "workspace_owner", status: "ACTIVE" }] };
    },
    resolveFreshSessionRepositories: async (identity, requestedWorkspace) => {
      expect(identity.organizationId).toBe(organizationId);
      expect(requestedWorkspace).toBe(workspaceId);
      return { truncated: false, repositories: [{ organizationId, workspaceId, repositoryId, canonicalAlias: "planloop", displayName: "PlanLoop", status: "ACTIVE" }] };
    },
    resolveMembership: async () => ({ membershipActive: true, role: "workspace_owner", userId: NATIVE_API_TEST_USER_ID, membershipId: NATIVE_API_TEST_MEMBERSHIP_ID }),
  });
  return { app, native, findFirst, resolveJwks, createChallenge, authorizePassword };
}

describe("Native-only Desktop provider discovery", () => {
  it("discovers the configured Native contract with no external ProviderBinding rows or writes", async () => {
    const { app, native, findFirst, resolveJwks, createChallenge, authorizePassword } = fixture();
    try {
      const response = await app.inject({ method: "POST", url: "/v1/identity/providers/discovery", payload: { organizationSlug: ` ${organizationSlug.toUpperCase()} ` } });
      expect(response.statusCode).toBe(200);
      expect(response.headers["cache-control"]).toBe("no-store");
      expect(response.json()).toEqual({
        organizationId, organizationSlug,
        providers: [{
          providerBindingId: "planloop-native-human",
          authorizationIssuer: NATIVE_API_TEST_ISSUER,
          canonicalAudience: "planloop-desktop",
          authorizationEndpoint: `${NATIVE_API_TEST_ISSUER}/v1/auth/human/authorize`,
          tokenEndpoint: `${NATIVE_API_TEST_ISSUER}/v1/auth/human/token`,
          clientId: "planloop-desktop", scopes: ["openid"], pkceMethod: "S256",
          redirectUri: "com.planloop.desktop://oauth/callback",
        }],
      });
      expect(findFirst).toHaveBeenCalledOnce();
      expect(findFirst.mock.calls[0]).toEqual([{ where: { slug: organizationSlug, active: true }, include: { providerBindings: { where: { enabled: true }, orderBy: { id: "asc" } } } }]);
      expect(resolveJwks).not.toHaveBeenCalled();
      expect(createChallenge).not.toHaveBeenCalled();
      expect(authorizePassword).not.toHaveBeenCalled();
      expect(response.body).not.toContain(native.config.signingSecret);
      expect(response.body).not.toContain(native.config.subjectHashSecret);
      expect(response.body).not.toContain(email);
    } finally { await app.close(); }
  });

  it.each([{ absent: true }, { organizationId: "00000000-0000-4000-8000-000000000999" }])("rejects an absent/inactive or differently scoped organization: %j", async options => {
    const { app, createChallenge, authorizePassword } = fixture(options);
    try {
      const response = await app.inject({ method: "POST", url: "/v1/identity/providers/discovery", payload: { organizationSlug } });
      expect(response.statusCode).toBe(404);
      expect(response.json()).toEqual({ error: "ORGANIZATION_NOT_FOUND" });
      expect(createChallenge).not.toHaveBeenCalled();
      expect(authorizePassword).not.toHaveBeenCalled();
    } finally { await app.close(); }
  });

  it("never advertises retired external providers, even when their rows remain", async () => {
    const { app } = fixture({ providers: [{ id: "retired-provider", normalizedIssuer: "https://retired.example.test", canonicalAudience: "old-audience", authorizationEndpoint: "https://retired.example.test/authorize", tokenEndpoint: "https://retired.example.test/token", oauthClientId: "old-client", oauthScopes: ["openid"], redirectUri: "com.planloop.desktop://oauth/callback" }] });
    try {
      const response = await app.inject({ method: "POST", url: "/v1/identity/providers/discovery", payload: { organizationSlug } });
      expect(response.statusCode).toBe(200);
      expect(response.json().providers).toHaveLength(1);
      expect(response.json().providers[0].providerBindingId).toBe("planloop-native-human");
      expect(response.body).not.toContain("retired.example.test");
    } finally { await app.close(); }
  });

  it("fails closed without a Native runtime instead of advertising a legacy login", async () => {
    const { app, findFirst } = fixture({ nativeEnabled: false });
    try {
      const response = await app.inject({ method: "POST", url: "/v1/identity/providers/discovery", payload: { organizationSlug } });
      expect(response.statusCode).toBe(503);
      expect(response.json()).toEqual({ error: "HUMAN_AUTH_NATIVE_REQUIRED" });
      expect(findFirst).not.toHaveBeenCalled();
    } finally { await app.close(); }
  });

  it("uses only discovered metadata to complete Desktop password/PKCE login and discover the same owner/workspace/repository", async () => {
    const { app, native } = fixture();
    const password = "local Native discovery fixture password";
    native.passwordAuth = { config: { enabled: true }, store: new InMemoryPasswordCredentialStore({
      [NATIVE_API_TEST_USER_ID]: { userId: NATIVE_API_TEST_USER_ID, passwordHash: await hashPlanLoopPassword(password), active: true, failedAttempts: 0, lockedUntil: null, mustChangePassword: false, passwordChangedAt: null },
    }) };
    try {
      const discovery = await app.inject({ method: "POST", url: "/v1/identity/providers/discovery", payload: { organizationSlug } });
      expect(discovery.statusCode).toBe(200);
      const metadata = (discovery.json() as PublicProviderDiscovery).providers[0]!;
      const verifier = "D".repeat(43);
      const authorizationUrl = new URL(metadata.authorizationEndpoint);
      authorizationUrl.search = new URLSearchParams({ response_type: "code", client_id: metadata.clientId, redirect_uri: metadata.redirectUri, scope: metadata.scopes.join(" "), audience: metadata.canonicalAudience, state: "discovered-native-state", code_challenge: createHash("sha256").update(verifier).digest("base64url"), code_challenge_method: metadata.pkceMethod }).toString();
      const authorize = await app.inject({ method: "GET", url: authorizationUrl.pathname + authorizationUrl.search });
      expect(authorize.statusCode).toBe(302);
      const verificationUrl = new URL(authorize.headers.location!);
      const login = await app.inject({ method: "POST", url: "/v1/auth/human/password", headers: { accept: "application/json" }, payload: { transaction_id: verificationUrl.searchParams.get("transaction_id"), state: verificationUrl.searchParams.get("state"), email, password } });
      expect(login.statusCode).toBe(200);
      const authorization = login.json();
      const token = await app.inject({ method: "POST", url: new URL(metadata.tokenEndpoint).pathname, headers: { "content-type": "application/x-www-form-urlencoded" }, payload: new URLSearchParams({ grant_type: "authorization_code", client_id: metadata.clientId, code: authorization.code, redirect_uri: metadata.redirectUri, code_verifier: verifier, state: authorization.state }).toString() });
      expect(token.statusCode).toBe(200);
      const headers = { authorization: `Bearer ${token.json().access_token}` };
      const account = await app.inject({ method: "GET", url: "/v1/account", headers });
      expect(account.statusCode).toBe(200);
      expect(account.json()).toMatchObject({ account: { userId: NATIVE_API_TEST_USER_ID, membershipId: NATIVE_API_TEST_MEMBERSHIP_ID, organizationId, email } });
      const context = await app.inject({ method: "GET", url: "/v1/fresh-session-work-context", headers });
      expect(context.statusCode).toBe(200);
      expect(context.json()).toMatchObject({ selectedWorkspaceId: workspaceId, selectedRepositoryId: repositoryId, workspaceResolution: "AUTO_BOUND_SINGLE_WORKSPACE", repositoryResolution: "AUTO_BOUND_SINGLE_REPOSITORY", executionAuthorized: false });
      expect(context.json().workspaceCandidates).toEqual([expect.objectContaining({ membershipId: NATIVE_API_TEST_MEMBERSHIP_ID, role: "workspace_owner" })]);
      expect(context.json().repositoryCandidates).toEqual([expect.objectContaining({ repositoryId, canonicalAlias: "planloop" })]);
    } finally { await app.close(); }
  });
});
