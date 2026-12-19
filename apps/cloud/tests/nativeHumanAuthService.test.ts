import { createHash } from "node:crypto";
import { describe, expect, it } from "vitest";
import {
  completeNativeHumanToken,
  InMemoryNativeHumanAuthIdentityStore,
  InMemoryNativeHumanAuthStore,
  InMemoryNativeHumanTokenRevocations,
  normalizeCanonicalHumanEmail,
  PLANLOOP_NATIVE_HUMAN_AUTH_PROVIDER_ID,
  readNativeHumanProviderMetadata,
  requestNativeHumanVerificationCode,
  resolveNativeHumanOperatorPrincipal,
  startNativeHumanAuthorization,
  validateNativePlanLoopHumanBearer,
  verifyNativeHumanChallenge,
  type NativeHumanAuthRuntime,
} from "../src/nativeHumanAuthService.js";

const issuer = "https://planloop.foodiebro.tech";
const audience = "planloop-desktop";
const organizationId = "org-native-human-1";
const signingSecret = "native-human-signing-secret-with-at-least-256-bits";
const subjectHashSecret = "native-human-subject-hash-secret-with-at-least-256-bits";
const email = "Admin@Example.Test";
const canonicalEmail = "admin@example.test";
const userId = "00000000-0000-4000-8000-000000000101";
const membershipId = "00000000-0000-4000-8000-000000000102";
const verifier = "A".repeat(43);
const challenge = createHash("sha256").update(verifier, "ascii").digest("base64url");

function runtime(overrides: Partial<NativeHumanAuthRuntime> = {}, nowRef: { value: number } = { value: 1_700_000_000_000 }): NativeHumanAuthRuntime {
  return {
    config: {
      enabled: true,
      issuer,
      audience,
      organizationId,
      signingSecret,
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
    identityStore: new InMemoryNativeHumanAuthIdentityStore([{ userId, membershipId, organizationId, emailNormalized: canonicalEmail }]),
    delivery: { sendVerificationCode: async () => undefined },
    now: () => nowRef.value,
    generateVerificationCode: () => "123456",
    ...overrides,
  };
}

async function begin(runtimeValue: NativeHumanAuthRuntime) {
  return startNativeHumanAuthorization(runtimeValue, {
    responseType: "code",
    clientId: "planloop-desktop",
    redirectUri: "com.planloop.desktop://oauth/callback",
    scope: "openid",
    state: "desktop-state-native-1",
    codeChallenge: challenge,
    codeChallengeMethod: "S256",
  });
}

describe("PlanLoop-native human auth state machine", () => {
  it("advertises Desktop offline access only when durable refresh replay protection exists", async () => {
    const service = runtime();
    expect(readNativeHumanProviderMetadata(service).scopes).toEqual(["openid"]);
    await expect(startNativeHumanAuthorization(service, {
      responseType: "code", clientId: "planloop-desktop", redirectUri: "com.planloop.desktop://oauth/callback",
      scope: "openid offline_access", state: "desktop-offline-state", codeChallenge: challenge, codeChallengeMethod: "S256",
    })).rejects.toMatchObject({ code: "HUMAN_AUTH_REQUEST_INVALID" });

    service.humanTokenRevocations = new InMemoryNativeHumanTokenRevocations();
    expect(readNativeHumanProviderMetadata(service).scopes).toEqual(["openid", "offline_access"]);
    const authorization = await startNativeHumanAuthorization(service, {
      responseType: "code", clientId: "planloop-desktop", redirectUri: "com.planloop.desktop://oauth/callback",
      scope: "openid offline_access", state: "desktop-offline-state", codeChallenge: challenge, codeChallengeMethod: "S256",
    });
    expect(authorization.state).toBe("desktop-offline-state");
  });

  it("normalizes canonical email, sends a bounded code, consumes it once, and issues a native bearer", async () => {
    const messages: Array<{ recipientEmail: string; code: string; expiresAt: string }> = [];
    const service = runtime({ delivery: { sendVerificationCode: async (input) => { messages.push(input); } } });
    const started = await begin(service);
    const verificationUrl = new URL(started.authorizationUrl);
    expect(verificationUrl.pathname).toBe("/v1/auth/human/verify");
    expect(verificationUrl.searchParams.get("transaction_id")).toBe(started.transactionId);
    expect(verificationUrl.searchParams.get("state")).toBe(started.state);

    await expect(requestNativeHumanVerificationCode(service, { transactionId: started.transactionId, state: started.state, email, sourceKey: "198.51.100.1" })).resolves.toMatchObject({ status: "CODE_SENT" });
    expect(messages).toHaveLength(1);
    expect(messages[0]).toMatchObject({ recipientEmail: canonicalEmail, code: "123456" });

    const verified = await verifyNativeHumanChallenge(service, { transactionId: started.transactionId, state: started.state, email, code: messages[0].code });
    const token = await completeNativeHumanToken(service, { grantType: "authorization_code", clientId: "planloop-desktop", code: verified.code, redirectUri: verified.redirectUri, codeVerifier: verifier, state: verified.state });
    const identity = await validateNativePlanLoopHumanBearer(token.access_token, service);
    expect(identity).toMatchObject({ subject: `planloop-native-user:${userId}`, normalizedIssuer: issuer, organizationId, providerBindingId: PLANLOOP_NATIVE_HUMAN_AUTH_PROVIDER_ID });
    expect(identity.claims).toMatchObject({ pl_identity_authority: "PLANLOOP_NATIVE", pl_user: userId, pl_membership: membershipId });
    await expect(resolveNativeHumanOperatorPrincipal({ token: token.access_token, runtime: service, workspaceId: "workspace-native-human", resolveMembership: async () => ({ membershipActive: true, role: "workspace_owner", userId }) })).resolves.toMatchObject({ authenticated: true, source: "VALIDATED_HUMAN_BEARER", organizationId, userId, role: "workspace_owner" });
    expect(token.refresh_token).toBeUndefined();

    await expect(completeNativeHumanToken(service, { grantType: "authorization_code", clientId: "planloop-desktop", code: verified.code, redirectUri: verified.redirectUri, codeVerifier: verifier, state: verified.state })).rejects.toMatchObject({ code: "HUMAN_AUTH_CODE_REPLAY" });
    await expect(verifyNativeHumanChallenge(service, { transactionId: started.transactionId, state: started.state, email, code: messages[0].code })).rejects.toMatchObject({ code: "HUMAN_AUTH_CHALLENGE_REPLAY" });
  });

  it("keeps legacy openid-only bearers on their existing Cloud membership-check path", async () => {
    const issuerRuntime = runtime();
    const started = await begin(issuerRuntime);
    await requestNativeHumanVerificationCode(issuerRuntime, { transactionId: started.transactionId, state: started.state, email });
    const verified = await verifyNativeHumanChallenge(issuerRuntime, { transactionId: started.transactionId, state: started.state, email, code: "123456" });
    const issued = await completeNativeHumanToken(issuerRuntime, {
      grantType: "authorization_code", clientId: "planloop-desktop", code: verified.code,
      redirectUri: verified.redirectUri, codeVerifier: verifier, state: verified.state,
    });
    expect(issued.refresh_token).toBeUndefined();

    const consumerRuntime = runtime({
      identityStore: new InMemoryNativeHumanAuthIdentityStore([{
        userId: "00000000-0000-4000-8000-000000000199",
        membershipId: "00000000-0000-4000-8000-000000000198",
        organizationId,
        emailNormalized: "other@example.test",
      }]),
    });
    await expect(validateNativePlanLoopHumanBearer(issued.access_token, consumerRuntime))
      .resolves.toMatchObject({ claims: { pl_user: userId, pl_membership: membershipId } });
  });

  it("uses existing native email principals and does not disclose an unknown account", async () => {
    const service = runtime({ identityStore: new InMemoryNativeHumanAuthIdentityStore() });
    const started = await begin(service);
    await requestNativeHumanVerificationCode(service, { transactionId: started.transactionId, state: started.state, email });
    await expect(verifyNativeHumanChallenge(service, { transactionId: started.transactionId, state: started.state, email, code: "123456" })).rejects.toMatchObject({ code: "HUMAN_AUTH_VERIFICATION_INVALID" });
    await expect(verifyNativeHumanChallenge(service, { transactionId: started.transactionId, state: started.state, email, code: "123456" })).rejects.toMatchObject({ code: "HUMAN_AUTH_VERIFICATION_INVALID" });
  });

  it("rejects a mismatched email without changing the challenge into another identity", async () => {
    const service = runtime();
    const started = await begin(service);
    await requestNativeHumanVerificationCode(service, { transactionId: started.transactionId, state: started.state, email });
    await expect(verifyNativeHumanChallenge(service, { transactionId: started.transactionId, state: started.state, email: "other@example.test", code: "123456" })).rejects.toMatchObject({ code: "HUMAN_AUTH_VERIFICATION_INVALID" });
  });

  it("locks after bounded failed attempts and rejects replay", async () => {
    const service = runtime();
    const started = await begin(service);
    await requestNativeHumanVerificationCode(service, { transactionId: started.transactionId, state: started.state, email });
    await expect(verifyNativeHumanChallenge(service, { transactionId: started.transactionId, state: started.state, email, code: "000000" })).rejects.toMatchObject({ code: "HUMAN_AUTH_CODE_INVALID" });
    await expect(verifyNativeHumanChallenge(service, { transactionId: started.transactionId, state: started.state, email, code: "000000" })).rejects.toMatchObject({ code: "HUMAN_AUTH_CODE_INVALID" });
    await expect(verifyNativeHumanChallenge(service, { transactionId: started.transactionId, state: started.state, email, code: "000000" })).rejects.toMatchObject({ code: "HUMAN_AUTH_CHALLENGE_LOCKED" });
    await expect(verifyNativeHumanChallenge(service, { transactionId: started.transactionId, state: started.state, email, code: "123456" })).rejects.toMatchObject({ code: "HUMAN_AUTH_CHALLENGE_LOCKED" });
  });

  it("enforces PKCE and rate limits without needing persistent secrets in the test store", async () => {
    const service = runtime({ config: { ...runtime().config, maxChallengesPerSubject: 1 } });
    const first = await begin(service);
    await requestNativeHumanVerificationCode(service, { transactionId: first.transactionId, state: first.state, email, sourceKey: "source-1" });
    const second = await begin(service);
    await expect(requestNativeHumanVerificationCode(service, { transactionId: second.transactionId, state: second.state, email, sourceKey: "source-1" })).rejects.toMatchObject({ code: "HUMAN_AUTH_RATE_LIMITED" });

    const pkceService = runtime();
    const started = await begin(pkceService);
    await requestNativeHumanVerificationCode(pkceService, { transactionId: started.transactionId, state: started.state, email });
    const verified = await verifyNativeHumanChallenge(pkceService, { transactionId: started.transactionId, state: started.state, email, code: "123456" });
    await expect(completeNativeHumanToken(pkceService, { grantType: "authorization_code", clientId: "planloop-desktop", code: verified.code, redirectUri: verified.redirectUri, codeVerifier: "B".repeat(43), state: verified.state })).rejects.toMatchObject({ code: "HUMAN_AUTH_PKCE_INVALID" });
  });

  it("fails closed when delivery transport is absent before creating a durable challenge", async () => {
    const service = runtime({ delivery: undefined });
    const started = await begin(service);
    await expect(requestNativeHumanVerificationCode(service, { transactionId: started.transactionId, state: started.state, email })).rejects.toMatchObject({ code: "HUMAN_AUTH_DELIVERY_UNAVAILABLE" });
  });

  it("does not mint a second OTP after an uncertain delivery result", async () => {
    const messages: string[] = [];
    const service = runtime({ delivery: { sendVerificationCode: async ({ code }) => { messages.push(code); throw new Error("provider response uncertain"); } } });
    const started = await begin(service);
    await expect(requestNativeHumanVerificationCode(service, { transactionId: started.transactionId, state: started.state, email })).rejects.toMatchObject({ code: "HUMAN_AUTH_DELIVERY_FAILED" });
    await expect(requestNativeHumanVerificationCode(service, { transactionId: started.transactionId, state: started.state, email })).rejects.toMatchObject({ code: "HUMAN_AUTH_CHALLENGE_REPLAY" });
    expect(messages).toHaveLength(1);
  });

  it("fails closed when durable identity state or atomic persistence dependencies are not wired", async () => {
    await expect(begin(runtime({ store: null as never }))).rejects.toMatchObject({ code: "HUMAN_AUTH_PERSISTENCE_UNAVAILABLE" });
    await expect(begin(runtime({ identityStore: null as never }))).rejects.toMatchObject({ code: "HUMAN_AUTH_PERSISTENCE_UNAVAILABLE" });
    await expect(begin(runtime({ store: { } as never }))).rejects.toMatchObject({ code: "HUMAN_AUTH_PERSISTENCE_UNAVAILABLE" });
  });

  it("rejects non-canonical or unsafe email input", () => {
    expect(normalizeCanonicalHumanEmail("  Admin@Example.Test ")).toBe("admin@example.test");
    expect(() => normalizeCanonicalHumanEmail("not-an-email")).toThrowError(expect.objectContaining({ code: "HUMAN_AUTH_EMAIL_INVALID" }));
    expect(() => normalizeCanonicalHumanEmail("admin @example.test")).toThrowError(expect.objectContaining({ code: "HUMAN_AUTH_EMAIL_INVALID" }));
  });

  it("does not project an operator principal without active administrator membership", async () => {
    const service = runtime();
    const started = await begin(service);
    await requestNativeHumanVerificationCode(service, { transactionId: started.transactionId, state: started.state, email });
    const verified = await verifyNativeHumanChallenge(service, { transactionId: started.transactionId, state: started.state, email, code: "123456" });
    const token = await completeNativeHumanToken(service, { grantType: "authorization_code", clientId: "planloop-desktop", code: verified.code, redirectUri: verified.redirectUri, codeVerifier: verifier, state: verified.state });
    await expect(resolveNativeHumanOperatorPrincipal({ token: token.access_token, runtime: service, workspaceId: "workspace-native-human", resolveMembership: async () => ({ membershipActive: true, role: "workspace_member", userId }) })).rejects.toMatchObject({ code: "AUTHENTICATED_CLOUD_OPERATOR_CHANNEL_MISSING" });
  });
});
