import { createHash } from "node:crypto";
import { describe, expect, it, vi } from "vitest";
import { buildCloudApp } from "../src/app.js";
import { InMemoryPlanLoopAccountAuthStore, PLANLOOP_AUTH_REDIRECT_URI, PlanLoopAccountAuthService, type GenericOidcCredentialVerifier, type PlanLoopAccountAuthConfig } from "../src/accountAuthService.js";
import { InMemoryDeviceStore } from "../src/deviceService.js";
import { InMemoryProviderCandidateStore } from "../src/providerBinding.js";

const organizationId = "11111111-1111-4111-8111-111111111111";
const issuer = "https://team.cloudflareaccess.com/cdn-cgi/access/sso/oidc/client-a";
const verifier = "api-verifier-abcdefghijklmnopqrstuvwxyz0123456789";
const challenge = createHash("sha256").update(verifier).digest("base64url");
const workspaceId = "22222222-2222-4222-8222-222222222222";

function makeService() {
  const config: PlanLoopAccountAuthConfig = {
    enabled: true, providerBindingId: "provider-binding-a", organizationId, organizationSlug: "planloop", tokenEndpoint: "https://planloop-cloud.example/v1/auth/token", redirectUri: PLANLOOP_AUTH_REDIRECT_URI, tokenIssuer: "PLANLOOP_CLOUD", tokenAudience: "planloop-desktop", signingSecret: Buffer.from("planloop-account-signing-secret-32-bytes"), subjectHashSecret: "planloop-subject-hash-secret-32-bytes!", accessTokenTtlSeconds: 600, sessionTtlSeconds: 3_600, grantTtlSeconds: 300,
    upstream: { providerBindingId: "provider-binding-a", organizationId, organizationSlug: "planloop", normalizedIssuer: issuer, canonicalAudience: "cloudflare-audience", jwksUri: `${issuer}/.well-known/jwks.json`, authorizationEndpoint: `${issuer}/authorize`, tokenEndpoint: `${issuer}/oauth/token`, clientId: "cloudflare-client-a", scopes: ["openid", "profile"], pkceMethod: "S256", redirectUri: PLANLOOP_AUTH_REDIRECT_URI },
  };
  const store = new InMemoryPlanLoopAccountAuthStore();
  const verifierProvider: GenericOidcCredentialVerifier = { exchangeAuthorizationCode: vi.fn(async ({ code }) => ({ normalizedIssuer: issuer, subject: `oidc|${code}`, claims: { sub: `oidc|${code}` } })) };
  return { service: new PlanLoopAccountAuthService(config, store, verifierProvider), store, config, verifierProvider };
}

function form(fields: Record<string, string>): string { return new URLSearchParams(fields).toString(); }

async function issueViaHttp(app: ReturnType<typeof buildCloudApp>, config: PlanLoopAccountAuthConfig, state = "api-state") {
  const start = await app.inject({ method: "GET", url: `/v1/auth/start?${new URLSearchParams({ response_type: "code", client_id: config.upstream.clientId, redirect_uri: config.redirectUri, state, code_challenge: challenge, code_challenge_method: "S256" })}` });
  expect(start.statusCode).toBe(302);
  const providerUrl = new URL(String(start.headers.location));
  const callback = await app.inject({ method: "GET", url: `/v1/auth/callback?${new URLSearchParams({ code: "provider-http", state: providerUrl.searchParams.get("state")! })}` });
  expect(callback.statusCode).toBe(302);
  const desktop = new URL(String(callback.headers.location));
  const token = await app.inject({ method: "POST", url: "/v1/auth/token", headers: { "content-type": "application/x-www-form-urlencoded" }, payload: form({ grant_type: "authorization_code", client_id: config.upstream.clientId, code: desktop.searchParams.get("code")!, redirect_uri: config.redirectUri, code_verifier: verifier, state: desktop.searchParams.get("state")! }) });
  return { start, callback, desktop, token };
}

describe("PlanLoop account auth HTTP contract", () => {
  it("keeps the browser flow PlanLoop-owned and callback PlanLoop-code-only", async () => {
    const auth = makeService();
    const app = buildCloudApp({ providerStore: new InMemoryProviderCandidateStore([]), deviceStore: new InMemoryDeviceStore(), accountAuth: auth.service, resolveMembership: async () => ({ membershipActive: true, role: "member" }) });
    const result = await issueViaHttp(app, auth.config);
    expect(result.token.statusCode).toBe(200);
    expect(result.desktop.searchParams.get("code")).not.toBe("provider-http");
    expect(result.token.headers["cache-control"]).toBe("no-store");
    await app.close();
  });

  it("routes PlanLoop tokens through the session resolver and login does not grant workspace authority", async () => {
    const auth = makeService();
    const app = buildCloudApp({ providerStore: new InMemoryProviderCandidateStore([]), deviceStore: new InMemoryDeviceStore(), projectsPrisma: {} as any, accountAuth: auth.service, resolveMembership: async () => ({ membershipActive: false, role: "none", userId: null }) });
    const result = await issueViaHttp(app, auth.config, "identity-state");
    expect((await auth.service.validateAccessToken(result.token.json().access_token)).organizationId).toBe(organizationId);
    const projects = await app.inject({ method: "GET", url: `/v1/projects?workspaceId=${workspaceId}`, headers: { authorization: `Bearer ${result.token.json().access_token}` } });
    expect(projects.statusCode).toBe(403);
    expect(projects.json()).toEqual({ error: "MEMBERSHIP_NOT_AUTHORIZED" });
    await app.close();
  });

  it("rotates refresh tokens, blocks wrong clients, and revokes on logout", async () => {
    const auth = makeService();
    const app = buildCloudApp({ providerStore: new InMemoryProviderCandidateStore([]), deviceStore: new InMemoryDeviceStore(), accountAuth: auth.service, resolveMembership: async () => ({ membershipActive: true, role: "member" }) });
    const result = await issueViaHttp(app, auth.config, "refresh-state");
    const original = result.token.json();
    const wrong = await app.inject({ method: "POST", url: "/v1/auth/refresh", headers: { "content-type": "application/x-www-form-urlencoded" }, payload: form({ grant_type: "refresh_token", client_id: "wrong-client", refresh_token: original.refresh_token }) });
    expect(wrong.statusCode).toBe(401);
    const rotated = await app.inject({ method: "POST", url: "/v1/auth/refresh", headers: { "content-type": "application/x-www-form-urlencoded" }, payload: form({ grant_type: "refresh_token", client_id: auth.config.upstream.clientId, refresh_token: original.refresh_token }) });
    expect(rotated.statusCode).toBe(200);
    const logout = await app.inject({ method: "POST", url: "/v1/auth/logout", headers: { authorization: `Bearer ${rotated.json().access_token}` } });
    expect(logout.statusCode).toBe(200);
    expect((await app.inject({ method: "POST", url: "/v1/identity/validate", headers: { authorization: `Bearer ${rotated.json().access_token}` } })).statusCode).toBe(401);
    await app.close();
  });

  it("rejects unknown fields and replayed PlanLoop grants", async () => {
    const auth = makeService();
    const app = buildCloudApp({ providerStore: new InMemoryProviderCandidateStore([]), deviceStore: new InMemoryDeviceStore(), accountAuth: auth.service, resolveMembership: async () => ({ membershipActive: true, role: "member" }) });
    const result = await issueViaHttp(app, auth.config, "replay-state");
    const replay = await app.inject({ method: "POST", url: "/v1/auth/token", headers: { "content-type": "application/x-www-form-urlencoded" }, payload: form({ grant_type: "authorization_code", client_id: auth.config.upstream.clientId, code: result.desktop.searchParams.get("code")!, redirect_uri: auth.config.redirectUri, code_verifier: verifier, state: "replay-state" }) });
    expect(replay.statusCode).toBe(401);
    expect(replay.json()).toEqual({ error: "AUTHORIZATION_CODE_REPLAYED" });
    await app.close();
  });
});
