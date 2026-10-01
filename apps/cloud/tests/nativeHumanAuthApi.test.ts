import { createHash } from "node:crypto";
import { describe, expect, it } from "vitest";
import { buildCloudApp } from "../src/app.js";
import { InMemoryDeviceStore } from "../src/deviceService.js";
import { InMemoryProviderCandidateStore } from "../src/providerBinding.js";
import {
  InMemoryNativeHumanAuthIdentityStore,
  InMemoryNativeHumanAuthStore,
  type NativeHumanAuthRuntime,
} from "../src/nativeHumanAuthService.js";
import { InMemoryPasswordCredentialLifecycleStore, verifyPlanLoopPassword } from "../src/passwordAuthService.js";

const issuer = "https://planloop.foodiebro.tech";
const email = "operator@example.test";
const subjectHashSecret = "native-api-subject-hash-secret-with-at-least-256-bits";
const userId = "00000000-0000-4000-8000-000000000301";
const membershipId = "00000000-0000-4000-8000-000000000302";

function runtime(nowRef: { value: number } = { value: 1_700_000_000_000 }): NativeHumanAuthRuntime {
  return {
    config: {
      enabled: true,
      issuer,
      audience: "planloop-desktop",
      organizationId: "org-native-api-1",
      signingSecret: "native-api-signing-secret-with-at-least-256-bits",
      subjectHashSecret,
      challengeTtlSeconds: 600,
      authorizationCodeTtlSeconds: 300,
      bearerTtlSeconds: 900,
      maxAttempts: 3,
      rateLimitWindowSeconds: 900,
      maxChallengesPerSubject: 3,
      maxChallengesPerSource: 20,
    },
    store: new InMemoryNativeHumanAuthStore(),
    identityStore: new InMemoryNativeHumanAuthIdentityStore([{ userId, membershipId, organizationId: "org-native-api-1", emailNormalized: email }]),
    delivery: { sendVerificationCode: async () => undefined },
    now: () => nowRef.value,
    generateVerificationCode: () => "123456",
  };
}

describe("native human auth HTTP seam", () => {
  it("sets a native password through recovery and signs in to the Cloud administration callback", async () => {
    const native = runtime();
    const credentials = new InMemoryPasswordCredentialLifecycleStore();
    native.passwordAuth = { config: { enabled: true }, store: credentials };
    native.passwordCredentialLifecycle = { config: { enabled: true }, store: credentials };
    const administrationPrisma = { user: { findUnique: async () => ({ id: userId, emailNormalized: email, active: true }) } } as any;
    const app = buildCloudApp({
      providerStore: new InMemoryProviderCandidateStore([]),
      deviceStore: new InMemoryDeviceStore(),
      nativeHumanAuth: native,
      humanAuthMode: "NATIVE_ONLY",
      cloudAdministrationPrisma: administrationPrisma,
      resolveFreshSessionWorkspaces: async () => ({
        userId, identityResolution: "EXACT_BOUND_PRINCIPAL", truncated: false,
        workspaces: [{ organizationId: "org-native-api-1", workspaceId: "00000000-0000-4000-8000-000000000401", membershipId, displayName: "Main", role: "workspace_owner", status: "ACTIVE" }],
      }),
      resolveMembership: async () => ({ membershipActive: true, role: "workspace_owner", membershipId, userId }),
    } as any);

    try {
      const recovery = await app.inject({ method: "POST", url: "/v1/account/password/recovery/start", payload: { email } });
      expect(recovery.statusCode).toBe(200);
      const recoveryRequest = recovery.json() as { transactionId: string; state: string; status: string };
      expect(recoveryRequest.status).toBe("CODE_SENT");
      expect(recoveryRequest).not.toHaveProperty("code");

      const completed = await app.inject({
        method: "POST", url: "/v1/account/password/recovery/complete",
        payload: { transaction_id: recoveryRequest.transactionId, state: recoveryRequest.state, email, code: "123456", new_password: "new-account-password-2026" },
      });
      expect(completed.statusCode).toBe(200);
      expect(completed.json()).toEqual({ status: "PASSWORD_READY" });
      const credential = await credentials.findByUserId(userId);
      expect(credential?.passwordHash).not.toContain("new-account-password-2026");
      expect(await verifyPlanLoopPassword("new-account-password-2026", credential!.passwordHash)).toBe(true);

      const verifier = "C".repeat(43);
      const challenge = createHash("sha256").update(verifier, "ascii").digest("base64url");
      const redirectUri = `${issuer}/admin/callback`;
      const authorize = await app.inject({
        method: "GET",
        url: `/v1/auth/human/authorize?response_type=code&client_id=planloop-cloud-admin&redirect_uri=${encodeURIComponent(redirectUri)}&scope=openid&state=admin-state&code_challenge=${challenge}&code_challenge_method=S256`,
      });
      expect(authorize.statusCode).toBe(302);
      const verificationUrl = new URL(authorize.headers.location!);
      const transactionId = verificationUrl.searchParams.get("transaction_id")!;
      const state = verificationUrl.searchParams.get("state")!;
      const passwordLogin = await app.inject({
        method: "POST", url: "/v1/auth/human/password", headers: { accept: "application/json" },
        payload: { transaction_id: transactionId, state, email, password: "new-account-password-2026" },
      });
      expect(passwordLogin.statusCode).toBe(200);
      const authorization = passwordLogin.json() as { code: string; state: string; redirectUri: string };
      expect(authorization.redirectUri).toBe(redirectUri);

      const token = await app.inject({
        method: "POST", url: "/v1/auth/human/token", headers: { "content-type": "application/x-www-form-urlencoded" },
        payload: new URLSearchParams({ grant_type: "authorization_code", client_id: "planloop-cloud-admin", code: authorization.code, redirect_uri: redirectUri, code_verifier: verifier, state: authorization.state }).toString(),
      });
      expect(token.statusCode).toBe(200);
      const workspaces = await app.inject({ method: "GET", url: "/v1/admin/workspaces", headers: { authorization: `Bearer ${token.json().access_token}` } });
      expect(workspaces.statusCode).toBe(200);
      expect(workspaces.json()).toMatchObject({ account: { userId, email }, workspaces: [{ role: "workspace_owner", status: "ACTIVE" }] });
    } finally {
      await app.close();
    }
  });

  it("routes the Desktop PKCE contract through PlanLoop verification and native bearer validation", async () => {
    const native = runtime();
    const app = buildCloudApp({
      providerStore: new InMemoryProviderCandidateStore([]),
      deviceStore: new InMemoryDeviceStore(),
      nativeHumanAuth: native,
      humanAuthMode: "NATIVE_ONLY",
      resolveMembership: async () => ({ membershipActive: true, role: "workspace_owner", userId }),
    });
    const verifier = "A".repeat(43);
    const codeChallenge = createHash("sha256").update(verifier, "ascii").digest("base64url");

    try {
      const authorize = await app.inject({
        method: "GET",
        url: `/v1/auth/human/authorize?response_type=code&client_id=planloop-desktop&redirect_uri=${encodeURIComponent("com.planloop.desktop://oauth/callback")}&scope=openid&state=api-state&code_challenge=${codeChallenge}&code_challenge_method=S256`,
      });
      expect(authorize.statusCode).toBe(302);
      const verificationUrl = new URL(authorize.headers.location!);
      expect(verificationUrl.origin).toBe(issuer);
      expect(verificationUrl.pathname).toBe("/v1/auth/human/verify");
      const transactionId = verificationUrl.searchParams.get("transaction_id")!;
      const state = verificationUrl.searchParams.get("state")!;

      const page = await app.inject({ method: "GET", headers: { accept: "application/json" }, url: `/v1/auth/human/verify?transaction_id=${transactionId}&state=${encodeURIComponent(state)}` });
      expect(page.statusCode).toBe(200);
      expect(page.json()).toEqual({ transactionId, state, status: "EMAIL_REQUIRED" });

      const sent = await app.inject({ method: "POST", headers: { accept: "application/json" }, url: "/v1/auth/human/verify", payload: { transaction_id: transactionId, state, email } });
      expect(sent.statusCode).toBe(200);
      expect(sent.json()).toMatchObject({ transactionId, status: "CODE_SENT" });

      const complete = await app.inject({ method: "POST", headers: { accept: "application/json" }, url: "/v1/auth/human/verify/complete", payload: { transaction_id: transactionId, state, email, code: "123456" } });
      expect(complete.statusCode).toBe(200);
      const authorizationCode = complete.json() as { code: string; state: string; redirectUri: string };
      expect(authorizationCode.redirectUri).toBe("com.planloop.desktop://oauth/callback");

      const token = await app.inject({
        method: "POST",
        url: "/v1/auth/human/token",
        headers: { "content-type": "application/x-www-form-urlencoded" },
        payload: new URLSearchParams({ grant_type: "authorization_code", client_id: "planloop-desktop", code: authorizationCode.code, redirect_uri: authorizationCode.redirectUri, code_verifier: verifier, state: authorizationCode.state }).toString(),
      });
      expect(token.statusCode).toBe(200);
      expect(token.json()).toMatchObject({ token_type: "Bearer", expires_in: 900 });

      const identity = await app.inject({ method: "POST", url: "/v1/identity/validate", headers: { authorization: `Bearer ${token.json().access_token}` } });
      expect(identity.statusCode).toBe(200);
      expect(identity.json().identity).toMatchObject({ subject: `planloop-native-user:${userId}`, normalizedIssuer: issuer, providerBindingId: "planloop-native-human" });
    } finally {
      await app.close();
    }
  });

  it("keeps the native routes disabled unless a native runtime is explicitly supplied", async () => {
    const app = buildCloudApp({ providerStore: new InMemoryProviderCandidateStore([]), deviceStore: new InMemoryDeviceStore(), resolveMembership: async () => ({ membershipActive: false, role: "none" }) });
    try {
      const response = await app.inject({ method: "GET", url: "/v1/auth/human/verify?transaction_id=tx&state=state" });
      expect(response.statusCode).toBe(404);
      expect(response.headers["content-type"]).toContain("text/html");
      expect(response.body).toContain("Verification could not be completed");
    } finally {
      await app.close();
    }
  });

  it("completes the browser HTML form flow and redirects to the Desktop custom scheme", async () => {
    const native = runtime();
    const app = buildCloudApp({
      providerStore: new InMemoryProviderCandidateStore([]),
      deviceStore: new InMemoryDeviceStore(),
      nativeHumanAuth: native,
      humanAuthMode: "NATIVE_ONLY",
      resolveMembership: async () => ({ membershipActive: true, role: "workspace_owner", userId }),
    });
    const verifier = "B".repeat(43);
    const codeChallenge = createHash("sha256").update(verifier, "ascii").digest("base64url");

    try {
      const authorize = await app.inject({
        method: "GET",
        url: `/v1/auth/human/authorize?response_type=code&client_id=planloop-desktop&redirect_uri=${encodeURIComponent("com.planloop.desktop://oauth/callback")}&scope=openid&state=browser-state&code_challenge=${codeChallenge}&code_challenge_method=S256`,
      });
      expect(authorize.statusCode).toBe(302);
      const verificationUrl = new URL(authorize.headers.location!);
      const transactionId = verificationUrl.searchParams.get("transaction_id")!;
      const state = verificationUrl.searchParams.get("state")!;

      const page = await app.inject({ method: "GET", url: verificationUrl.pathname + verificationUrl.search });
      expect(page.statusCode).toBe(200);
      expect(page.headers["content-type"]).toContain("text/html");
      expect(page.headers["cache-control"]).toBe("no-store");
      expect(page.body).toContain('action="/v1/auth/human/password"');
      expect(page.body).toContain(`Use email verification`);
      expect(page.body).toContain(`/v1/auth/human/verify?transaction_id=${transactionId}&state=${state}`);
      expect(page.body).toContain(`value="${transactionId}"`);
      expect(page.body).toContain(`value="${state}"`);

      const sent = await app.inject({
        method: "POST",
        headers: { "content-type": "application/x-www-form-urlencoded" },
        url: "/v1/auth/human/verify",
        payload: new URLSearchParams({ transaction_id: transactionId, state, email }).toString(),
      });
      expect(sent.statusCode).toBe(200);
      expect(sent.headers["content-type"]).toContain("text/html");
      expect(sent.body).toContain("We sent a code to your email address.");
      expect(sent.body).not.toContain("123456");

      const complete = await app.inject({
        method: "POST",
        headers: { "content-type": "application/x-www-form-urlencoded" },
        url: "/v1/auth/human/verify/complete",
        payload: new URLSearchParams({ transaction_id: transactionId, state, email, code: "123456" }).toString(),
      });
      expect(complete.statusCode).toBe(302);
      expect(complete.headers.location).toMatch(/^com\.planloop\.desktop:\/\/oauth\/callback\?/u);
      const callback = new URL(complete.headers.location!);
      expect(callback.searchParams.get("code")).toBeTruthy();
      expect(callback.searchParams.get("state")).toBe(state);

      const replay = await app.inject({
        method: "POST",
        headers: { "content-type": "application/x-www-form-urlencoded" },
        url: "/v1/auth/human/verify/complete",
        payload: new URLSearchParams({ transaction_id: transactionId, state, email, code: "123456" }).toString(),
      });
      expect([401, 409]).toContain(replay.statusCode);
      expect(replay.headers.location).toBeUndefined();
      expect(replay.body).toContain("Verification could not be completed");
    } finally {
      await app.close();
    }
  });

  it("fails closed in native-only mode when the runtime is missing or an upstream bearer is presented", async () => {
    const missingRuntime = buildCloudApp({
      providerStore: new InMemoryProviderCandidateStore([]),
      deviceStore: new InMemoryDeviceStore(),
      humanAuthMode: "NATIVE_ONLY",
      resolveMembership: async () => ({ membershipActive: false, role: "none" }),
    });
    try {
      const authorize = await missingRuntime.inject({ method: "GET", url: "/v1/auth/human/authorize" });
      expect(authorize.statusCode).toBe(503);
      expect(authorize.json()).toEqual({ error: "HUMAN_AUTH_NATIVE_REQUIRED" });
      const token = await missingRuntime.inject({
        method: "POST",
        headers: { "content-type": "application/x-www-form-urlencoded" },
        url: "/v1/auth/human/token",
        payload: "grant_type=authorization_code&client_id=planloop-desktop",
      });
      expect(token.statusCode).toBe(503);
      expect(token.json()).toEqual({ error: "HUMAN_AUTH_NATIVE_REQUIRED" });
    } finally {
      await missingRuntime.close();
    }

    const native = runtime();
    const nativeOnly = buildCloudApp({
      providerStore: new InMemoryProviderCandidateStore([]),
      deviceStore: new InMemoryDeviceStore(),
      nativeHumanAuth: native,
      humanAuthMode: "NATIVE_ONLY",
      resolveMembership: async () => ({ membershipActive: false, role: "none" }),
    });
    try {
      const upstream = await nativeOnly.inject({ method: "POST", url: "/v1/identity/validate", headers: { authorization: "Bearer upstream-provider-token" } });
      expect(upstream.statusCode).toBe(401);
      expect(upstream.json()).toEqual({ error: "ACCESS_TOKEN_NOT_AUTHORIZED" });
    } finally {
      await nativeOnly.close();
    }
  });

  it("keeps upstream compatibility only when LEGACY_COMPAT is explicitly selected", async () => {
    const app = buildCloudApp({
      providerStore: new InMemoryProviderCandidateStore([]),
      deviceStore: new InMemoryDeviceStore(),
      humanAuthMode: "LEGACY_COMPAT",
      firstPartyHumanAuth: {
        config: {
          enabled: true,
          issuer: "https://planloop-legacy.example",
          audience: "planloop-desktop",
          organizationId: "org-legacy-1",
          organizationSlug: "foodiebro",
          signingSecret: "legacy-signing-secret-with-at-least-256-bits",
          ttlSeconds: 900,
          upstream: {
            id: "provider-legacy-1",
            normalizedIssuer: "https://upstream.example",
            canonicalAudience: "planloop-desktop",
            jwksUri: "https://upstream.example/.well-known/jwks.json",
            authorizationEndpoint: "https://upstream.example/authorize",
            tokenEndpoint: "https://upstream.example/token",
            oauthClientId: "upstream-client",
            oauthScopes: ["openid"],
          },
        },
        upstreamStore: new InMemoryProviderCandidateStore([]),
      },
      resolveMembership: async () => ({ membershipActive: false, role: "none" }),
    });
    try {
      const verifier = "E".repeat(43);
      const challenge = createHash("sha256").update(verifier, "ascii").digest("base64url");
      const response = await app.inject({ method: "GET", url: `/v1/auth/human/authorize?response_type=code&client_id=planloop-desktop&redirect_uri=${encodeURIComponent("com.planloop.desktop://oauth/callback")}&scope=openid&state=legacy-state&code_challenge=${challenge}&code_challenge_method=S256` });
      expect(response.statusCode).toBe(302);
      expect(new URL(response.headers.location!).origin).toBe("https://upstream.example");
    } finally {
      await app.close();
    }
  });

  it("exposes a scoped first-party claim-preflight entrypoint without changing native authorize", async () => {
    const native = runtime();
    const app = buildCloudApp({
      providerStore: new InMemoryProviderCandidateStore([]),
      deviceStore: new InMemoryDeviceStore(),
      nativeHumanAuth: native,
      firstPartyHumanAuth: {
        config: {
          enabled: true,
          issuer: "https://planloop-legacy.example",
          audience: "planloop-desktop",
          organizationId: "org-legacy-1",
          organizationSlug: "foodiebro",
          signingSecret: "legacy-signing-secret-with-at-least-256-bits",
          ttlSeconds: 900,
          upstream: {
            id: "provider-legacy-1",
            normalizedIssuer: "https://upstream.example",
            canonicalAudience: "planloop-desktop",
            jwksUri: "https://upstream.example/.well-known/jwks.json",
            authorizationEndpoint: "https://upstream.example/authorize",
            tokenEndpoint: "https://upstream.example/token",
            oauthClientId: "upstream-client",
            oauthScopes: ["openid"],
          },
        },
        upstreamStore: new InMemoryProviderCandidateStore([]),
      },
      humanAuthMode: "NATIVE_ONLY",
      resolveMembership: async () => ({ membershipActive: false, role: "none" }),
    });
    const verifier = "F".repeat(43);
    const codeChallenge = createHash("sha256").update(verifier, "ascii").digest("base64url");
    const query = `response_type=code&client_id=planloop-desktop&redirect_uri=${encodeURIComponent("com.planloop.desktop://oauth/callback")}&scope=openid&state=claim-preflight-state&code_challenge=${codeChallenge}&code_challenge_method=S256`;

    try {
      const firstParty = await app.inject({ method: "GET", url: `/v1/auth/human/claim-preflight/authorize?${query}` });
      expect(firstParty.statusCode).toBe(302);
      expect(new URL(firstParty.headers.location!).origin).toBe("https://upstream.example");
      expect(new URL(firstParty.headers.location!).pathname).toBe("/authorize");

      const nativeAuthorize = await app.inject({ method: "GET", url: `/v1/auth/human/authorize?${query}` });
      expect(nativeAuthorize.statusCode).toBe(302);
      expect(new URL(nativeAuthorize.headers.location!).origin).toBe(issuer);
      expect(new URL(nativeAuthorize.headers.location!).pathname).toBe("/v1/auth/human/verify");
    } finally {
      await app.close();
    }
  });

  it("does not redirect for a wrong or expired browser OTP", async () => {
    const nowRef = { value: 1_700_000_000_000 };
    const native = runtime(nowRef);
    const app = buildCloudApp({
      providerStore: new InMemoryProviderCandidateStore([]),
      deviceStore: new InMemoryDeviceStore(),
      nativeHumanAuth: native,
      resolveMembership: async () => ({ membershipActive: true, role: "workspace_owner", userId }),
    });
    try {
      const verifier = "C".repeat(43);
      const codeChallenge = createHash("sha256").update(verifier, "ascii").digest("base64url");
      const authorize = await app.inject({ method: "GET", url: `/v1/auth/human/authorize?response_type=code&client_id=planloop-desktop&redirect_uri=${encodeURIComponent("com.planloop.desktop://oauth/callback")}&scope=openid&state=negative-state&code_challenge=${codeChallenge}&code_challenge_method=S256` });
      const verificationUrl = new URL(authorize.headers.location!);
      const transactionId = verificationUrl.searchParams.get("transaction_id")!;
      const state = verificationUrl.searchParams.get("state")!;
      await app.inject({ method: "POST", headers: { "content-type": "application/x-www-form-urlencoded" }, url: "/v1/auth/human/verify", payload: new URLSearchParams({ transaction_id: transactionId, state, email }).toString() });

      const wrong = await app.inject({ method: "POST", headers: { "content-type": "application/x-www-form-urlencoded" }, url: "/v1/auth/human/verify/complete", payload: new URLSearchParams({ transaction_id: transactionId, state, email, code: "000000" }).toString() });
      expect(wrong.statusCode).toBe(401);
      expect(wrong.headers.location).toBeUndefined();

      nowRef.value += 601_000;
      const expired = await app.inject({ method: "POST", headers: { "content-type": "application/x-www-form-urlencoded" }, url: "/v1/auth/human/verify/complete", payload: new URLSearchParams({ transaction_id: transactionId, state, email, code: "123456" }).toString() });
      expect(expired.statusCode).toBe(401);
      expect(expired.headers.location).toBeUndefined();
    } finally {
      await app.close();
    }
  });
});
