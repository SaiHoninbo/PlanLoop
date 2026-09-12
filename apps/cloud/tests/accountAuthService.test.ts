import { createHash, generateKeyPairSync } from "node:crypto";
import { decodeJwt, SignJWT } from "jose";
import { describe, expect, it, vi } from "vitest";
import {
  GenericOidcCredentialProvider,
  InMemoryPlanLoopAccountAuthStore,
  PLANLOOP_AUTH_REDIRECT_URI,
  PlanLoopAccountAuthService,
  planloopAuthCallbackEndpoint,
  resolvePlanLoopAccountAuthConfig,
  type GenericOidcCredentialVerifier,
  type PlanLoopAccountAuthConfig,
} from "../src/accountAuthService.js";
import type { JwksResolver } from "../src/jwksResolver.js";

const organizationId = "11111111-1111-4111-8111-111111111111";
const issuer = "https://team.cloudflareaccess.com/cdn-cgi/access/sso/oidc/client-a";
const verifier = "verifier-a-abcdefghijklmnopqrstuvwxyz0123456789";
const challenge = createHash("sha256").update(verifier).digest("base64url");

function config(overrides: Partial<PlanLoopAccountAuthConfig> = {}): PlanLoopAccountAuthConfig {
  return {
    enabled: true, providerBindingId: "provider-binding-a", organizationId, organizationSlug: "planloop",
    tokenEndpoint: "https://planloop-cloud.example/v1/auth/token", redirectUri: PLANLOOP_AUTH_REDIRECT_URI,
    tokenIssuer: "PLANLOOP_CLOUD", tokenAudience: "planloop-desktop", signingSecret: Buffer.from("planloop-account-signing-secret-32-bytes"), subjectHashSecret: "planloop-subject-hash-secret-32-bytes!", accessTokenTtlSeconds: 600, sessionTtlSeconds: 3_600, grantTtlSeconds: 300,
    upstream: {
      providerBindingId: "provider-binding-a", organizationId, organizationSlug: "planloop", normalizedIssuer: issuer,
      canonicalAudience: "cloudflare-audience", jwksUri: `${issuer}/jwks`, authorizationEndpoint: `${issuer}/authorization`,
      tokenEndpoint: `${issuer}/token`, clientId: "cloudflare-client-a", scopes: ["openid", "profile"], pkceMethod: "S256", redirectUri: PLANLOOP_AUTH_REDIRECT_URI,
    },
    ...overrides,
  };
}

function serviceFor(subject = "oidc|user-a", clock = 1_700_000_000_000) {
  const store = new InMemoryPlanLoopAccountAuthStore();
  const provider: GenericOidcCredentialVerifier = { exchangeAuthorizationCode: vi.fn(async () => ({ normalizedIssuer: issuer, subject, claims: { sub: subject } })) };
  return { service: new PlanLoopAccountAuthService(config(), store, provider, () => clock), store, provider };
}

async function authorize(service: PlanLoopAccountAuthService, state = "state-a", clientId = "cloudflare-client-a", redirectUri = PLANLOOP_AUTH_REDIRECT_URI, codeVerifier = verifier) {
  const started = await service.startAuthorization({ clientId, redirectUri, state, codeChallenge: createHash("sha256").update(codeVerifier).digest("base64url"), codeChallengeMethod: "S256" });
  const providerState = new URL(started.authorizationUrl).searchParams.get("state")!;
  const callback = await service.completeAuthorizationCallback({ code: "provider-code", state: providerState });
  const desktopCallback = new URL(callback.redirectUri);
  const tokens = await service.exchangeAuthorizationCode({ code: desktopCallback.searchParams.get("code")!, codeVerifier, clientId, redirectUri, state: desktopCallback.searchParams.get("state")! });
  return { started, callback, desktopCallback, tokens };
}

describe("PlanLoop Cloud-owned account authentication", () => {
  it("resolves upstream OIDC metadata from the existing provider binding store", async () => {
    const runtimeConfig = {
      enabled: true as const,
      organizationSlug: "planloop",
      providerBindingId: "provider-binding-a",
      tokenEndpoint: "https://planloop-cloud.example/v1/auth/token",
      redirectUri: PLANLOOP_AUTH_REDIRECT_URI,
      tokenIssuer: "PLANLOOP_CLOUD",
      tokenAudience: "planloop-desktop",
      signingSecret: Buffer.from("planloop-account-signing-secret-32-bytes"),
      subjectHashSecret: "planloop-subject-hash-secret-32-bytes!",
      accessTokenTtlSeconds: 600,
      sessionTtlSeconds: 3_600,
      grantTtlSeconds: 300,
    };
    const providerStore = {
      findAccountAuthProvider: vi.fn(async () => config().upstream),
    };
    const resolved = await resolvePlanLoopAccountAuthConfig(runtimeConfig, providerStore);
    expect(providerStore.findAccountAuthProvider).toHaveBeenCalledWith({ organizationSlug: "planloop", providerBindingId: "provider-binding-a" });
    expect(resolved.upstream.normalizedIssuer).toBe(issuer);
    await expect(resolvePlanLoopAccountAuthConfig(runtimeConfig, { findAccountAuthProvider: vi.fn(async () => null) })).rejects.toMatchObject({ code: "AUTH_PROVIDER_METADATA_UNAVAILABLE" });
  });

  it("fails closed when the selected provider token endpoint recurses into PlanLoop Account Auth", async () => {
    const runtimeConfig = {
      enabled: true as const,
      organizationSlug: "planloop",
      providerBindingId: "provider-binding-a",
      tokenEndpoint: "https://planloop-cloud.example/v1/auth/token",
      redirectUri: PLANLOOP_AUTH_REDIRECT_URI,
      tokenIssuer: "PLANLOOP_CLOUD",
      tokenAudience: "planloop-desktop",
      signingSecret: Buffer.from("planloop-account-signing-secret-32-bytes"),
      subjectHashSecret: "planloop-subject-hash-secret-32-bytes!",
      accessTokenTtlSeconds: 600,
      sessionTtlSeconds: 3_600,
      grantTtlSeconds: 300,
    };
    const recursive = { ...config().upstream, tokenEndpoint: runtimeConfig.tokenEndpoint };
    await expect(resolvePlanLoopAccountAuthConfig(runtimeConfig, { findAccountAuthProvider: vi.fn(async () => recursive) }))
      .rejects.toMatchObject({ code: "AUTH_PROVIDER_METADATA_UNAVAILABLE" });
  });

  it("fails closed when the selected provider issuer is the PlanLoop Account Auth origin", async () => {
    const runtimeConfig = {
      enabled: true as const,
      organizationSlug: "planloop",
      providerBindingId: "provider-binding-a",
      tokenEndpoint: "https://planloop-cloud.example/v1/auth/token",
      redirectUri: PLANLOOP_AUTH_REDIRECT_URI,
      tokenIssuer: "PLANLOOP_CLOUD",
      tokenAudience: "planloop-desktop",
      signingSecret: Buffer.from("planloop-account-signing-secret-32-bytes"),
      subjectHashSecret: "planloop-subject-hash-secret-32-bytes!",
      accessTokenTtlSeconds: 600,
      sessionTtlSeconds: 3_600,
      grantTtlSeconds: 300,
    };
    const recursive = {
      ...config().upstream,
      normalizedIssuer: "https://planloop-cloud.example",
      authorizationEndpoint: "https://planloop-cloud.example/oidc/authorize",
      tokenEndpoint: "https://planloop-cloud.example/oidc/token",
      jwksUri: "https://planloop-cloud.example/oidc/jwks",
    };
    await expect(resolvePlanLoopAccountAuthConfig(runtimeConfig, { findAccountAuthProvider: vi.fn(async () => recursive) }))
      .rejects.toMatchObject({ code: "AUTH_PROVIDER_METADATA_UNAVAILABLE" });
  });

  it("fails closed when a provider authorization endpoint points at the local Account Auth start", async () => {
    const runtimeConfig = {
      enabled: true as const,
      organizationSlug: "planloop",
      providerBindingId: "provider-binding-a",
      tokenEndpoint: "https://planloop-cloud.example/v1/auth/token",
      redirectUri: PLANLOOP_AUTH_REDIRECT_URI,
      tokenIssuer: "PLANLOOP_CLOUD",
      tokenAudience: "planloop-desktop",
      signingSecret: Buffer.from("planloop-account-signing-secret-32-bytes"),
      subjectHashSecret: "planloop-subject-hash-secret-32-bytes!",
      accessTokenTtlSeconds: 600,
      sessionTtlSeconds: 3_600,
      grantTtlSeconds: 300,
    };
    const recursive = {
      ...config().upstream,
      authorizationEndpoint: "https://planloop-cloud.example/v1/auth/start",
      tokenEndpoint: "https://other-oidc.example/token",
      normalizedIssuer: "https://other-oidc.example",
      jwksUri: "https://other-oidc.example/jwks",
    };
    await expect(resolvePlanLoopAccountAuthConfig(runtimeConfig, { findAccountAuthProvider: vi.fn(async () => recursive) }))
      .rejects.toMatchObject({ code: "AUTH_PROVIDER_METADATA_UNAVAILABLE" });
  });

  it("starts at PlanLoop Cloud and keeps the upstream OIDC provider behind the callback", async () => {
    const { service } = serviceFor();
    expect(service.publicProviderDiscovery().providers[0].authorizationEndpoint).toBe("https://planloop-cloud.example/v1/auth/start");
    const started = await service.startAuthorization({ clientId: "cloudflare-client-a", redirectUri: PLANLOOP_AUTH_REDIRECT_URI, state: "state", codeChallenge: challenge, codeChallengeMethod: "S256" });
    const oidcUrl = new URL(started.authorizationUrl);
    expect(oidcUrl.origin).toBe("https://team.cloudflareaccess.com");
    expect(oidcUrl.pathname).toBe("/cdn-cgi/access/sso/oidc/client-a/authorization");
    expect(oidcUrl.searchParams.get("redirect_uri")).toBe(planloopAuthCallbackEndpoint(config()));
  });

  it("issues a PlanLoop-only callback code and atomically consumes its grant", async () => {
    const { service, store, provider } = serviceFor();
    const result = await authorize(service);
    const planloopCode = result.desktopCallback.searchParams.get("code")!;
    expect(result.callback.redirectUri).toContain("com.planloop.desktop://oauth/callback");
    expect(result.callback.redirectUri).not.toContain("provider-code");
    expect([...store.grants.values()][0]).toMatchObject({ status: "CONSUMED", consumedAt: expect.any(Date), codeChallenge: challenge });
    expect(JSON.stringify(store.grants)).not.toContain(planloopCode);
    expect(provider.exchangeAuthorizationCode).toHaveBeenCalledOnce();
    expect(decodeJwt(result.tokens.accessToken)).toMatchObject({ iss: "PLANLOOP_CLOUD", aud: "planloop-desktop", organization_id: organizationId });
  });

  it("never accepts a provider code directly at the PlanLoop token endpoint", async () => {
    const { service, provider } = serviceFor();
    await expect(service.exchangeAuthorizationCode({ code: "provider-code", codeVerifier: verifier, clientId: "cloudflare-client-a", redirectUri: PLANLOOP_AUTH_REDIRECT_URI, state: "state-a" })).rejects.toMatchObject({ code: "AUTHORIZATION_CODE_INVALID" });
    expect(provider.exchangeAuthorizationCode).not.toHaveBeenCalled();
  });

  it("consumes one PlanLoop grant only once under concurrent exchanges", async () => {
    const { service, store } = serviceFor();
    const started = await service.startAuthorization({ clientId: "cloudflare-client-a", redirectUri: PLANLOOP_AUTH_REDIRECT_URI, state: "concurrent", codeChallenge: challenge, codeChallengeMethod: "S256" });
    const callback = await service.completeAuthorizationCallback({ code: "provider-concurrent", state: new URL(started.authorizationUrl).searchParams.get("state")! });
    const code = new URL(callback.redirectUri).searchParams.get("code")!;
    const outcomes = await Promise.allSettled([
      service.exchangeAuthorizationCode({ code, codeVerifier: verifier, clientId: "cloudflare-client-a", redirectUri: PLANLOOP_AUTH_REDIRECT_URI, state: "concurrent" }),
      service.exchangeAuthorizationCode({ code, codeVerifier: verifier, clientId: "cloudflare-client-a", redirectUri: PLANLOOP_AUTH_REDIRECT_URI, state: "concurrent" }),
    ]);
    expect(outcomes.filter((outcome) => outcome.status === "fulfilled")).toHaveLength(1);
    expect(outcomes.filter((outcome) => outcome.status === "rejected")).toHaveLength(1);
    expect([...store.grants.values()][0]?.status).toBe("CONSUMED");
    expect(store.sessions.size).toBe(1);
  });

  it("fails closed for replay, state, client, redirect, and PKCE mismatch", async () => {
    const { service } = serviceFor();
    const result = await authorize(service);
    const code = result.desktopCallback.searchParams.get("code")!;
    await expect(service.exchangeAuthorizationCode({ code, codeVerifier: verifier, clientId: "cloudflare-client-a", redirectUri: PLANLOOP_AUTH_REDIRECT_URI, state: "state-a" })).rejects.toMatchObject({ code: "AUTHORIZATION_CODE_REPLAYED" });
    const second = await service.startAuthorization({ clientId: "cloudflare-client-a", redirectUri: PLANLOOP_AUTH_REDIRECT_URI, state: "state-b", codeChallenge: challenge, codeChallengeMethod: "S256" });
    const callback = await service.completeAuthorizationCallback({ code: "provider-code-2", state: new URL(second.authorizationUrl).searchParams.get("state")! });
    const code2 = new URL(callback.redirectUri).searchParams.get("code")!;
    await expect(service.exchangeAuthorizationCode({ code: code2, codeVerifier: verifier, clientId: "cloudflare-client-a", redirectUri: PLANLOOP_AUTH_REDIRECT_URI, state: "wrong" })).rejects.toMatchObject({ code: "AUTH_CLIENT_BINDING_INVALID" });
    await expect(service.exchangeAuthorizationCode({ code: code2, codeVerifier: `${verifier}x`, clientId: "cloudflare-client-a", redirectUri: PLANLOOP_AUTH_REDIRECT_URI, state: "state-b" })).rejects.toMatchObject({ code: "AUTH_PKCE_INVALID" });
    await expect(service.exchangeAuthorizationCode({ code: code2, codeVerifier: verifier, clientId: "other", redirectUri: PLANLOOP_AUTH_REDIRECT_URI, state: "state-b" })).rejects.toMatchObject({ code: "AUTH_CLIENT_BINDING_INVALID" });
  });

  it("expires an unconsumed grant and rotates refresh tokens with replay revocation", async () => {
    let now = 1_700_000_000_000;
    const store = new InMemoryPlanLoopAccountAuthStore();
    const provider: GenericOidcCredentialVerifier = { exchangeAuthorizationCode: vi.fn(async () => ({ normalizedIssuer: issuer, subject: "oidc|clock", claims: { sub: "oidc|clock" } })) };
    const service = new PlanLoopAccountAuthService(config({ grantTtlSeconds: 1 }), store, provider, () => now);
    const started = await service.startAuthorization({ clientId: "cloudflare-client-a", redirectUri: PLANLOOP_AUTH_REDIRECT_URI, state: "expiring", codeChallenge: challenge, codeChallengeMethod: "S256" });
    const callback = await service.completeAuthorizationCallback({ code: "provider-code", state: new URL(started.authorizationUrl).searchParams.get("state")! });
    now += 2_000;
    const desktop = new URL(callback.redirectUri);
    await expect(service.exchangeAuthorizationCode({ code: desktop.searchParams.get("code")!, codeVerifier: verifier, clientId: "cloudflare-client-a", redirectUri: PLANLOOP_AUTH_REDIRECT_URI, state: "expiring" })).rejects.toMatchObject({ code: "AUTHORIZATION_CODE_EXPIRED" });
    now = 1_700_000_000_000;
    const session = await authorize(service, "refresh");
    const rotated = await service.refresh(session.tokens.refreshToken);
    await expect(service.refresh(session.tokens.refreshToken)).rejects.toMatchObject({ code: "AUTH_REFRESH_REPLAYED" });
    expect(store.audits).toEqual([expect.objectContaining({ action: "PLANLOOP_AUTH_REFRESH_REPLAYED" })]);
    await expect(service.validateAccessToken(rotated.accessToken)).rejects.toMatchObject({ code: "AUTH_SESSION_INVALID" });
  });

  it("does not silently merge identities that only share email presentation metadata", async () => {
    const store = new InMemoryPlanLoopAccountAuthStore();
    let subject = "oidc|first";
    const provider: GenericOidcCredentialVerifier = { exchangeAuthorizationCode: vi.fn(async () => ({ normalizedIssuer: issuer, subject, claims: { sub: subject, email: "same@example.com" } })) };
    const service = new PlanLoopAccountAuthService(config(), store, provider);
    const first = await authorize(service, "first");
    subject = "oidc|second";
    const second = await authorize(service, "second");
    expect(store.accounts.size).toBe(2);
    expect(decodeJwt(first.tokens.accessToken).account_id).not.toBe(decodeJwt(second.tokens.accessToken).account_id);
  });

  it("verifies Cloudflare-shaped RS256 id_tokens without sending a client secret", async () => {
    const authConfig = config();
    const { privateKey, publicKey } = generateKeyPairSync("rsa", { modulusLength: 2048 });
    const idToken = await new SignJWT({ sub: "oidc|verified" }).setProtectedHeader({ alg: "RS256", kid: "oidc-test-key", typ: "JWT" }).setIssuer(authConfig.upstream.normalizedIssuer).setAudience(authConfig.upstream.canonicalAudience).setIssuedAt().setExpirationTime("10m").sign(privateKey);
    let receivedBody = "";
    const fetchImpl: typeof fetch = vi.fn(async (_input, init) => { receivedBody = String(init?.body ?? ""); return new Response(JSON.stringify({ id_token: idToken, access_token: "ignored" }), { status: 200 }); });
    const jwks = { resolve: vi.fn(async () => [publicKey.export({ format: "jwk" })]) } as unknown as JwksResolver;
    const provider = new GenericOidcCredentialProvider(authConfig, jwks, fetchImpl);
    await expect(provider.exchangeAuthorizationCode({ code: "auth-code", codeVerifier: "auth-verifier", clientId: authConfig.upstream.clientId, redirectUri: planloopAuthCallbackEndpoint(authConfig) })).resolves.toMatchObject({ subject: "oidc|verified" });
    expect(receivedBody).toContain("code_verifier=auth-verifier");
    expect(receivedBody).not.toContain("client_secret");
  });
});
