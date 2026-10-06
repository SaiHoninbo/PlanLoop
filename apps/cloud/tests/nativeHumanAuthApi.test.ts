import { createHash } from "node:crypto";
import { describe, expect, it, vi } from "vitest";
import { buildCloudApp } from "../src/app.js";
import { InMemoryDeviceStore } from "../src/deviceService.js";
import { InMemoryProviderCandidateStore } from "../src/providerBinding.js";
import {
  InMemoryNativeHumanAuthIdentityStore,
  InMemoryNativeHumanAuthStore,
  requestNativeHumanVerificationCode,
  startNativeHumanAuthorization,
  type NativeHumanAuthRuntime,
  verifyNativeHumanChallenge,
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
  it("exposes standard OAuth authorization-server metadata and enforces MCP resource on the authorization endpoint", async () => {
    const native = runtime();
    const resource = "https://planloop-staging.up.railway.app/mcp";
    const clientId = "chatgpt-staging-test-client";
    const redirectUri = "https://chatgpt.com/connector/oauth/test-callback-id";
    native.config = { ...native.config, chatgptMcpClient: { clientId, redirectUri, resource } };
    const app = buildCloudApp({
      providerStore: new InMemoryProviderCandidateStore([]),
      deviceStore: new InMemoryDeviceStore(),
      projectsMcpPublicOrigin: "https://planloop-staging.up.railway.app",
      nativeHumanAuth: native,
      resolveMembership: async () => ({ membershipActive: true, role: "workspace_owner", userId }),
    });
    expect(() => buildCloudApp({
      providerStore: new InMemoryProviderCandidateStore([]),
      deviceStore: new InMemoryDeviceStore(),
      projectsMcpPublicOrigin: "https://planloop-staging.up.railway.app",
      nativeHumanAuth: { ...native, config: { ...native.config, chatgptMcpClient: { ...native.config.chatgptMcpClient!, resource: "https://wrong-resource.example/mcp" } } },
      resolveMembership: async () => ({ membershipActive: true, role: "workspace_owner", userId }),
    })).toThrowError("ChatGPT MCP OAuth resource must equal the published MCP resource URI");
    try {
      const discovery = await app.inject({ method: "GET", url: "/.well-known/oauth-authorization-server" });
      expect(discovery.statusCode).toBe(200);
      expect(discovery.json()).toEqual({
        issuer,
        authorization_endpoint: `${issuer}/v1/auth/human/authorize`,
        token_endpoint: `${issuer}/v1/auth/human/token`,
        response_types_supported: ["code"],
        grant_types_supported: ["authorization_code"],
        token_endpoint_auth_methods_supported: ["none"],
        code_challenge_methods_supported: ["S256"],
        scopes_supported: ["openid", "profile"],
      });

      const params = new URLSearchParams({
        response_type: "code",
        client_id: clientId,
        redirect_uri: redirectUri,
        scope: "openid profile",
        resource,
        state: "staging-state",
        code_challenge: createHash("sha256").update("A".repeat(43), "ascii").digest("base64url"),
        code_challenge_method: "S256",
      });
      const authorized = await app.inject({ method: "GET", url: `/v1/auth/human/authorize?${params.toString()}` });
      expect(authorized.statusCode).toBe(302);
      expect(authorized.headers.location).toContain("/v1/auth/human/verify?");

      params.set("resource", "https://production.example/mcp");
      const wrongResource = await app.inject({ method: "GET", url: `/v1/auth/human/authorize?${params.toString()}` });
      expect(wrongResource.statusCode).toBe(400);
      expect(wrongResource.json()).toEqual({ error: "HUMAN_AUTH_REQUEST_INVALID" });

      const codeVerifier = "C".repeat(43);
      const authorization = await startNativeHumanAuthorization(native, {
        responseType: "code",
        clientId,
        redirectUri,
        scope: "openid profile",
        resource,
        state: "token-exchange-state",
        codeChallenge: createHash("sha256").update(codeVerifier, "ascii").digest("base64url"),
        codeChallengeMethod: "S256",
      });
      await requestNativeHumanVerificationCode(native, { transactionId: authorization.transactionId, state: authorization.state, email });
      const verified = await verifyNativeHumanChallenge(native, {
        transactionId: authorization.transactionId,
        state: authorization.state,
        email,
        code: "123456",
      });
      const tokenResponse = await app.inject({
        method: "POST",
        url: "/v1/auth/human/token",
        headers: { "content-type": "application/x-www-form-urlencoded" },
        payload: new URLSearchParams({
          grant_type: "authorization_code",
          client_id: clientId,
          code: verified.code,
          redirect_uri: redirectUri,
          code_verifier: codeVerifier,
          resource,
        }).toString(),
      });
      expect(tokenResponse.statusCode).toBe(200);
      expect(tokenResponse.json()).toMatchObject({ token_type: "Bearer", expires_in: expect.any(Number) });
      expect(tokenResponse.json().access_token).toEqual(expect.any(String));
    } finally {
      await app.close();
    }
  });

  it("writes only bounded password-auth rejection diagnostics", async () => {
    const native = runtime();
    native.passwordAuth = { config: { enabled: true }, store: new InMemoryPasswordCredentialLifecycleStore() };
    const app = buildCloudApp({
      providerStore: new InMemoryProviderCandidateStore([]),
      deviceStore: new InMemoryDeviceStore(),
      nativeHumanAuth: native,
      resolveMembership: async () => ({ membershipActive: true, role: "workspace_owner", userId }),
    });
    const diagnostic = vi.spyOn(console, "warn").mockImplementation(() => undefined);

    try {
      const response = await app.inject({
        method: "POST",
        url: "/v1/auth/human/password",
        headers: { "content-type": "application/x-www-form-urlencoded" },
        payload: new URLSearchParams({
          transaction_id: "private-transaction-value",
          state: "private-state-value",
          email: "private-user@example.test",
          password: "private-password-value",
        }).toString(),
      });

      expect(response.statusCode).toBe(401);
      expect(response.body).toContain("Verification could not be completed");
      expect(diagnostic).toHaveBeenCalledTimes(1);
      const serialized = diagnostic.mock.calls[0]?.[0];
      expect(typeof serialized).toBe("string");
      expect(JSON.parse(serialized as string)).toEqual({
        event: "native_human_password_auth_rejected",
        route: "/v1/auth/human/password",
        httpStatus: 401,
        errorCode: "HUMAN_AUTH_TRANSACTION_INVALID",
      });
      expect(serialized).not.toContain("private-transaction-value");
      expect(serialized).not.toContain("private-state-value");
      expect(serialized).not.toContain("private-user@example.test");
      expect(serialized).not.toContain("private-password-value");
    } finally {
      diagnostic.mockRestore();
      await app.close();
    }
  });

  it("sets a native password through recovery and signs in to the Cloud administration callback", async () => {
    const native = runtime();
    let workspaceRole = "workspace_owner";
    const runtimeBuildIdentity: Record<string, unknown> = {
      schema: "planloop.runtime-build-identity",
      version: 1,
      status: "PROVEN",
      commitSha: "e90ca3d320ba25e851a30f370f54d99f7cb803b3",
      branch: "main",
    };
    const credentials = new InMemoryPasswordCredentialLifecycleStore();
    native.passwordAuth = { config: { enabled: true }, store: credentials };
    native.passwordCredentialLifecycle = { config: { enabled: true }, store: credentials };
    const administrationPrisma = { user: { findUnique: async () => ({ id: userId, emailNormalized: email, active: true }) } } as any;
    const app = buildCloudApp({
      providerStore: new InMemoryProviderCandidateStore([]),
      deviceStore: new InMemoryDeviceStore(),
      nativeHumanAuth: native,
      cloudAdministrationPrisma: administrationPrisma,
      runtimeBuildIdentity,
      resolveFreshSessionWorkspaces: async () => ({
        userId, identityResolution: "NEW_ONLY", truncated: false,
        workspaces: [{ organizationId: "org-native-api-1", workspaceId: "00000000-0000-4000-8000-000000000401", membershipId, displayName: "Main", role: workspaceRole, status: "ACTIVE" }],
      }),
      resolveMembership: async () => ({ membershipActive: true, role: workspaceRole, membershipId, userId }),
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

      const readback = await app.inject({ method: "GET", url: "/v1/admin/runtime/readback", headers: { authorization: `Bearer ${token.json().access_token}` } });
      expect(readback.statusCode).toBe(200);
      expect(readback.headers["cache-control"]).toBe("no-store");
      expect(readback.json()).toEqual({
        service: "planloop-cloud",
        commitSha: "e90ca3d320ba25e851a30f370f54d99f7cb803b3",
        branch: "main",
        buildIdentityStatus: "PROVEN",
      });

      const publicHealth = await app.inject({ method: "GET", url: "/healthz" });
      expect(publicHealth.json()).toEqual({ status: "ok", service: "planloop-cloud", contractVersion: "1.1" });
      expect(JSON.stringify(publicHealth.json())).not.toContain("e90ca3d320ba25e851a30f370f54d99f7cb803b3");

      const unauthenticatedReadback = await app.inject({ method: "GET", url: "/v1/admin/runtime/readback" });
      expect(unauthenticatedReadback.statusCode).toBe(401);

      const unboundedReadback = await app.inject({ method: "GET", url: "/v1/admin/runtime/readback?extra=ignored", headers: { authorization: `Bearer ${token.json().access_token}` } });
      expect(unboundedReadback.statusCode).toBe(400);

      runtimeBuildIdentity.schema = "wrong";
      runtimeBuildIdentity.commitSha = "forged";
      const malformedIdentityReadback = await app.inject({ method: "GET", url: "/v1/admin/runtime/readback", headers: { authorization: `Bearer ${token.json().access_token}` } });
      expect(malformedIdentityReadback.statusCode).toBe(200);
      expect(malformedIdentityReadback.json()).toEqual({ service: "planloop-cloud", commitSha: null, branch: null, buildIdentityStatus: "UNPROVEN" });

      workspaceRole = "workspace_member";
      const nonAdminReadback = await app.inject({ method: "GET", url: "/v1/admin/runtime/readback", headers: { authorization: `Bearer ${token.json().access_token}` } });
      expect(nonAdminReadback.statusCode).toBe(403);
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

  it("retires both first-party claim-preflight routes", async () => {
    const app = buildCloudApp({
      providerStore: new InMemoryProviderCandidateStore([]),
      deviceStore: new InMemoryDeviceStore(),
      nativeHumanAuth: runtime(),
      resolveMembership: async () => ({ membershipActive: false, role: "none" }),
    });
    try {
      for (const [method, url] of [
        ["GET", "/v1/auth/human/claim-preflight/authorize"],
        ["POST", "/v1/auth/human/claim-preflight"],
      ] as const) {
        expect((await app.inject({ method, url })).statusCode).toBe(404);
      }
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
