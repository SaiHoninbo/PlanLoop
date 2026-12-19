import { createHash } from "node:crypto";
import { describe, expect, it, vi } from "vitest";
import { buildCloudApp } from "../src/app.js";
import { InMemoryDeviceStore } from "../src/deviceService.js";
import { InMemoryProviderCandidateStore } from "../src/providerBinding.js";
import {
  InMemoryNativeHumanAuthIdentityStore,
  InMemoryNativeHumanAuthStore,
  InMemoryNativeHumanTokenRevocations,
  type NativeHumanAuthRuntime,
} from "../src/nativeHumanAuthService.js";
import { createOrReplacePlanLoopPasswordCredential, InMemoryPasswordCredentialLifecycleStore, verifyPlanLoopPassword } from "../src/passwordAuthService.js";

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
    humanTokenRevocations: new InMemoryNativeHumanTokenRevocations(),
    delivery: { sendVerificationCode: async () => undefined },
    now: () => nowRef.value,
    generateVerificationCode: () => "123456",
  };
}

async function desktopOfflineTokenPair(app: ReturnType<typeof buildCloudApp>) {
  const verifier = "B".repeat(43);
  const codeChallenge = createHash("sha256").update(verifier, "ascii").digest("base64url");
  const redirectUri = "com.planloop.desktop://oauth/callback";
  const authorize = await app.inject({
    method: "GET",
    url: `/v1/auth/human/authorize?response_type=code&client_id=planloop-desktop&redirect_uri=${encodeURIComponent(redirectUri)}&scope=${encodeURIComponent("openid offline_access")}&state=desktop-state&code_challenge=${codeChallenge}&code_challenge_method=S256`,
  });
  expect(authorize.statusCode).toBe(302);
  const verificationUrl = new URL(authorize.headers.location!);
  const transactionId = verificationUrl.searchParams.get("transaction_id")!;
  const state = verificationUrl.searchParams.get("state")!;
  const sent = await app.inject({
    method: "POST", url: "/v1/auth/human/verify", headers: { accept: "application/json" },
    payload: { transaction_id: transactionId, state, email },
  });
  expect(sent.statusCode).toBe(200);
  const complete = await app.inject({
    method: "POST", url: "/v1/auth/human/verify/complete", headers: { accept: "application/json" },
    payload: { transaction_id: transactionId, state, email, code: "123456" },
  });
  expect(complete.statusCode).toBe(200);
  const authorization = complete.json() as { code: string; state: string; redirectUri: string };
  const token = await app.inject({
    method: "POST", url: "/v1/auth/human/token", headers: { "content-type": "application/x-www-form-urlencoded" },
    payload: new URLSearchParams({
      grant_type: "authorization_code", client_id: "planloop-desktop", code: authorization.code,
      redirect_uri: authorization.redirectUri, code_verifier: verifier, state: authorization.state,
    }).toString(),
  });
  expect(token.statusCode).toBe(200);
  return token.json() as { access_token: string; refresh_token: string; expires_in: number };
}

describe("native human auth HTTP seam", () => {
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
      version: 2,
      status: "PROVEN",
      commitSha: "e90ca3d320ba25e851a30f370f54d99f7cb803b3",
      branch: "main",
      sourceRepository: "saihoninbo/planloop",
      deployment: {
        projectId: "629cd4fa-9a36-4979-b19b-fa90e9c1b488",
        environmentId: "5a6f30b7-0326-44f4-95e0-a4cc9602bc5b",
        environmentName: "production",
        serviceId: "beaa1268-13a6-429c-a988-b2e577ab7180",
      },
      rebindCompatibilityContract: "planloop.repository-rebind/v1",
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
        sourceRepository: "saihoninbo/planloop",
        deployment: {
          projectId: "629cd4fa-9a36-4979-b19b-fa90e9c1b488",
          environmentId: "5a6f30b7-0326-44f4-95e0-a4cc9602bc5b",
          environmentName: "production",
          serviceId: "beaa1268-13a6-429c-a988-b2e577ab7180",
        },
        rebindCompatibilityContract: "planloop.repository-rebind/v1",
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
      expect(malformedIdentityReadback.json()).toEqual({
        service: "planloop-cloud",
        commitSha: null,
        branch: null,
        sourceRepository: null,
        deployment: null,
        rebindCompatibilityContract: "planloop.repository-rebind/v1",
        buildIdentityStatus: "UNPROVEN",
      });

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
      expect(token.json().refresh_token).toBeUndefined();

      const identity = await app.inject({ method: "POST", url: "/v1/identity/validate", headers: { authorization: `Bearer ${token.json().access_token}` } });
      expect(identity.statusCode).toBe(200);
      expect(identity.json().identity).toMatchObject({ subject: `planloop-native-user:${userId}`, normalizedIssuer: issuer, providerBindingId: "planloop-native-human" });
    } finally {
      await app.close();
    }
  });

  it("rotates bounded Desktop refresh grants and revokes the whole family on replay", async () => {
    const clock = { value: 1_700_000_000_000 };
    const native = runtime(clock);
    const app = buildCloudApp({
      providerStore: new InMemoryProviderCandidateStore([]),
      deviceStore: new InMemoryDeviceStore(),
      nativeHumanAuth: native,
      resolveMembership: async () => ({ membershipActive: true, role: "workspace_owner", userId }),
    });
    try {
      const first = await desktopOfflineTokenPair(app);
      expect(first.refresh_token).toEqual(expect.any(String));
      expect(first.expires_in).toBe(900);
      const firstIdentity = await app.inject({ method: "POST", url: "/v1/identity/validate", headers: { authorization: `Bearer ${first.access_token}` } });
      expect(firstIdentity.statusCode).toBe(200);

      clock.value += 901_000;
      const expiredAccess = await app.inject({ method: "POST", url: "/v1/identity/validate", headers: { authorization: `Bearer ${first.access_token}` } });
      expect(expiredAccess.statusCode).toBe(401);
      const refreshRequestId = "4d5d3f3b-1158-4c80-b9ec-0c812ea71a56";
      const rotatedResponse = await app.inject({
        method: "POST", url: "/v1/auth/human/token", headers: { "content-type": "application/x-www-form-urlencoded", "idempotency-key": refreshRequestId },
        payload: new URLSearchParams({ grant_type: "refresh_token", client_id: "planloop-desktop", refresh_token: first.refresh_token }).toString(),
      });
      expect(rotatedResponse.statusCode).toBe(200);
      expect(rotatedResponse.headers["cache-control"]).toBe("no-store");
      const rotated = rotatedResponse.json() as { access_token: string; refresh_token: string; expires_in: number };
      expect(rotated.refresh_token).not.toBe(first.refresh_token);
      expect(rotated.expires_in).toBe(900);
      expect((await app.inject({ method: "POST", url: "/v1/identity/validate", headers: { authorization: `Bearer ${rotated.access_token}` } })).statusCode).toBe(200);

      // Simulate a lost response followed by sleep/wake after the original
      // access token lifetime. The same persisted request ID recovers the
      // same unused refresh child and receives a fresh access token.
      clock.value += 3_601_000;
      const recoveredResponse = await app.inject({
        method: "POST", url: "/v1/auth/human/token", headers: { "content-type": "application/x-www-form-urlencoded", "idempotency-key": refreshRequestId },
        payload: new URLSearchParams({ grant_type: "refresh_token", client_id: "planloop-desktop", refresh_token: first.refresh_token }).toString(),
      });
      expect(recoveredResponse.statusCode).toBe(200);
      const recovered = recoveredResponse.json() as { access_token: string; refresh_token: string; expires_in: number };
      expect(recovered.refresh_token).toBe(rotated.refresh_token);
      expect(recovered.access_token).not.toBe(rotated.access_token);
      expect(recovered.expires_in).toBe(900);
      expect((await app.inject({ method: "POST", url: "/v1/identity/validate", headers: { authorization: `Bearer ${recovered.access_token}` } })).statusCode).toBe(200);

      const replay = await app.inject({
        method: "POST", url: "/v1/auth/human/token", headers: { "content-type": "application/x-www-form-urlencoded", "idempotency-key": "77d54765-9419-4401-a0bc-5a8735109a49" },
        payload: new URLSearchParams({ grant_type: "refresh_token", client_id: "planloop-desktop", refresh_token: first.refresh_token }).toString(),
      });
      expect(replay.statusCode).toBe(400);
      expect(replay.json()).toEqual({ error: "invalid_grant" });
      expect((await app.inject({ method: "POST", url: "/v1/identity/validate", headers: { authorization: `Bearer ${rotated.access_token}` } })).statusCode).toBe(401);
      expect((await app.inject({ method: "POST", url: "/v1/identity/validate", headers: { authorization: `Bearer ${recovered.access_token}` } })).statusCode).toBe(401);
      const descendantRefresh = await app.inject({
        method: "POST", url: "/v1/auth/human/token", headers: { "content-type": "application/x-www-form-urlencoded" },
        payload: new URLSearchParams({ grant_type: "refresh_token", client_id: "planloop-desktop", refresh_token: rotated.refresh_token }).toString(),
      });
      expect(descendantRefresh.statusCode).toBe(400);
      expect(descendantRefresh.json()).toEqual({ error: "invalid_grant" });
    } finally {
      await app.close();
    }
  });

  it("binds Desktop refresh and access tokens to the current PlanLoop password version", async () => {
    const native = runtime();
    const credentials = new InMemoryPasswordCredentialLifecycleStore();
    native.passwordAuth = { config: { enabled: true }, store: credentials };
    native.passwordCredentialLifecycle = { config: { enabled: true }, store: credentials };
    await createOrReplacePlanLoopPasswordCredential({ config: { enabled: true }, store: credentials }, {
      userId, password: "initial-desktop-password-2026",
    });
    const app = buildCloudApp({
      providerStore: new InMemoryProviderCandidateStore([]),
      deviceStore: new InMemoryDeviceStore(),
      nativeHumanAuth: native,
      resolveMembership: async () => ({ membershipActive: true, role: "workspace_owner", userId }),
    });
    try {
      const tokens = await desktopOfflineTokenPair(app);
      expect((await app.inject({ method: "POST", url: "/v1/identity/validate", headers: { authorization: `Bearer ${tokens.access_token}` } })).statusCode).toBe(200);
      await createOrReplacePlanLoopPasswordCredential({ config: { enabled: true }, store: credentials }, {
        userId, password: "rotated-desktop-password-2026",
      });
      const oldAccess = await app.inject({ method: "POST", url: "/v1/identity/validate", headers: { authorization: `Bearer ${tokens.access_token}` } });
      expect(oldAccess.statusCode).toBe(401);
      const oldRefresh = await app.inject({
        method: "POST", url: "/v1/auth/human/token", headers: { "content-type": "application/x-www-form-urlencoded" },
        payload: new URLSearchParams({ grant_type: "refresh_token", client_id: "planloop-desktop", refresh_token: tokens.refresh_token }).toString(),
      });
      expect(oldRefresh.statusCode).toBe(400);
      expect(oldRefresh.json()).toEqual({ error: "invalid_grant" });
    } finally {
      await app.close();
    }
  });

  it("revokes Desktop access and refresh tokens through the first-party revocation endpoint", async () => {
    const native = runtime();
    const app = buildCloudApp({
      providerStore: new InMemoryProviderCandidateStore([]),
      deviceStore: new InMemoryDeviceStore(),
      nativeHumanAuth: native,
      resolveMembership: async () => ({ membershipActive: true, role: "workspace_owner", userId }),
    });
    try {
      const tokens = await desktopOfflineTokenPair(app);
      const revoked = await app.inject({
        method: "POST", url: "/v1/auth/human/revoke", headers: { "content-type": "application/x-www-form-urlencoded" },
        payload: new URLSearchParams({ client_id: "planloop-desktop", token: tokens.refresh_token, token_type_hint: "refresh_token" }).toString(),
      });
      expect(revoked.statusCode).toBe(200);
      expect(revoked.body).toBe("");
      expect((await app.inject({ method: "POST", url: "/v1/identity/validate", headers: { authorization: `Bearer ${tokens.access_token}` } })).statusCode).toBe(401);
      const refresh = await app.inject({
        method: "POST", url: "/v1/auth/human/token", headers: { "content-type": "application/x-www-form-urlencoded" },
        payload: new URLSearchParams({ grant_type: "refresh_token", client_id: "planloop-desktop", refresh_token: tokens.refresh_token }).toString(),
      });
      expect(refresh.statusCode).toBe(400);
      expect(refresh.json()).toEqual({ error: "invalid_grant" });
      const wrongClient = await app.inject({
        method: "POST", url: "/v1/auth/human/token", headers: { "content-type": "application/x-www-form-urlencoded" },
        payload: new URLSearchParams({ grant_type: "refresh_token", client_id: "planloop-cloud-admin", refresh_token: tokens.refresh_token }).toString(),
      });
      expect(wrongClient.statusCode).toBe(400);
    } finally {
      await app.close();
    }
  });

  it("rejects a Desktop refresh when the original PlanLoop membership has been removed", async () => {
    const native = runtime();
    let membershipActive = true;
    native.identityStore = {
      findNativePrincipalsByEmail: async ({ organizationId, emailNormalized }) => membershipActive && organizationId === "org-native-api-1" && emailNormalized === email
        ? [{ userId, membershipId, organizationId: "org-native-api-1", emailNormalized: email }]
        : [],
      findNativePrincipal: async ({ organizationId, userId: requestedUserId, membershipId: requestedMembershipId }) => membershipActive
        && organizationId === "org-native-api-1" && requestedUserId === userId && requestedMembershipId === membershipId
        ? { userId, membershipId, organizationId: "org-native-api-1", emailNormalized: email }
        : null,
    };
    const app = buildCloudApp({
      providerStore: new InMemoryProviderCandidateStore([]),
      deviceStore: new InMemoryDeviceStore(),
      nativeHumanAuth: native,
      resolveMembership: async () => ({ membershipActive: true, role: "workspace_owner", userId }),
    });
    try {
      const tokens = await desktopOfflineTokenPair(app);
      membershipActive = false;
      const access = await app.inject({
        method: "POST", url: "/v1/identity/validate", headers: { authorization: `Bearer ${tokens.access_token}` },
      });
      expect(access.statusCode).toBe(401);
      const refresh = await app.inject({
        method: "POST", url: "/v1/auth/human/token", headers: { "content-type": "application/x-www-form-urlencoded" },
        payload: new URLSearchParams({ grant_type: "refresh_token", client_id: "planloop-desktop", refresh_token: tokens.refresh_token }).toString(),
      });
      expect(refresh.statusCode).toBe(400);
      expect(refresh.json()).toEqual({ error: "invalid_grant" });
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
