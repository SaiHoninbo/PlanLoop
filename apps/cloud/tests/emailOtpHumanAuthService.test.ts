import { createHash } from "node:crypto";
import { describe, expect, it } from "vitest";
import {
  beginEmailOtpAuthorization,
  completeEmailOtpHumanToken,
  InMemoryHumanAuthPersistence,
  MemoryEmailOtpSender,
  requestEmailOtp,
  verifyEmailOtp,
  type EmailOtpRuntime,
} from "../src/emailOtpHumanAuthService.js";
import { issuePlanLoopHumanBearerForBinding, validatePlanLoopHumanBearer, type FirstPartyHumanAuthRuntime } from "../src/firstPartyHumanAuthService.js";
import { InMemoryProviderCandidateStore } from "../src/providerBinding.js";
import { buildCloudApp } from "../src/app.js";
import { InMemoryDeviceStore } from "../src/deviceService.js";

const organizationId = "11111111-1111-4111-8111-111111111111";
const providerId = "22222222-2222-4222-8222-222222222222";
const signingSecret = "email-otp-test-signing-secret-with-at-least-256-bits-123456";
const upstream = {
  id: providerId,
  normalizedIssuer: "https://identity.example.test",
  canonicalAudience: "planloop-upstream",
  jwksUri: "https://identity.example.test/jwks",
  authorizationEndpoint: "https://identity.example.test/authorize",
  tokenEndpoint: "https://identity.example.test/token",
  oauthClientId: "legacy-unused-client",
  oauthScopes: ["openid"],
} as const;

function makeRuntime() {
  const persistence = new InMemoryHumanAuthPersistence();
  const sender = new MemoryEmailOtpSender();
  const config = {
    enabled: true as const,
    issuer: "https://planloop.foodiebro.tech",
    audience: "planloop-desktop",
    organizationId,
    organizationSlug: "foodiebro",
    signingSecret,
    ttlSeconds: 300,
    upstream,
    emailOtp: {
      enabled: true as const,
      fromAddress: "no-reply@planloop.foodiebro.tech",
      providerEndpoint: "https://mail.example.test/send",
      providerToken: "test-provider-token-not-used-in-memory",
      challengeTtlSeconds: 600,
      authorizationCodeTtlSeconds: 120,
      maxAttempts: 3,
      resendCooldownSeconds: 30,
    },
  };
  const runtime: EmailOtpRuntime = { config, persistence, sender, now: () => 1_700_000_000_000 };
  const firstParty: FirstPartyHumanAuthRuntime = { config, upstreamStore: new InMemoryProviderCandidateStore([]), emailOtpRuntime: runtime, now: runtime.now };
  persistence.identities.push({
    id: "33333333-3333-4333-8333-333333333333",
    organizationId,
    userId: "44444444-4444-4444-8444-444444444444",
    emailNormalized: "it@foodiebro.tech",
    subjectHashIssuer: upstream.normalizedIssuer,
    subjectHashSubject: "existing-subject",
    providerBindingId: providerId,
    status: "ACTIVE",
    verifiedAt: new Date(1_699_999_000_000),
  });
  persistence.providerBindings.set(providerId, { organizationId, enabled: true });
  return { runtime, firstParty, persistence, sender };
}

function request(codeVerifier = "verifier-0123456789abcdefghijklmnopqrstuvwxyz") {
  return {
    responseType: "code",
    clientId: "planloop-desktop",
    redirectUri: "com.planloop.desktop://oauth/callback",
    scope: "openid",
    state: "desktop-state",
    codeChallenge: createHash("sha256").update(codeVerifier, "ascii").digest("base64url"),
    codeChallengeMethod: "S256",
  } as const;
}

describe("PlanLoop native Email OTP", () => {
  it("serves the native authorize page and never redirects normal users to Cloudflare", async () => {
    const { runtime, firstParty, persistence } = makeRuntime();
    const app = buildCloudApp({
      providerStore: new InMemoryProviderCandidateStore([]),
      deviceStore: new InMemoryDeviceStore(),
      firstPartyHumanAuth: firstParty,
      resolveMembership: async () => ({ membershipActive: false, role: "none" }),
    });
    try {
      const response = await app.inject({ method: "GET", url: `/v1/auth/human/authorize?response_type=code&client_id=planloop-desktop&redirect_uri=${encodeURIComponent("com.planloop.desktop://oauth/callback")}&scope=openid&state=desktop-state&code_challenge=${request().codeChallenge}&code_challenge_method=S256` });
      expect(response.statusCode).toBe(200);
      expect(response.headers.location).toBeUndefined();
      expect(response.body).toContain("Sign in to PlanLoop");
      const transaction = response.body.match(/name="transaction" value="([^"]+)"/)?.[1];
      expect(transaction).toBeTruthy();
      const requestResponse = await app.inject({ method: "POST", url: "/v1/auth/human/otp/request", headers: { "content-type": "application/x-www-form-urlencoded" }, payload: new URLSearchParams({ transaction: transaction!, email: "it@foodiebro.tech" }).toString() });
      expect(requestResponse.statusCode).toBe(200);
      expect(persistence.challenges.size).toBe(1);
    } finally {
      await app.close();
    }
  });

  it("issues a PlanLoop bearer through native OTP while preserving the existing PKCE contract", async () => {
    const { runtime, firstParty, persistence, sender } = makeRuntime();
    const started = await beginEmailOtpAuthorization(runtime, request());
    expect(started.html).toContain("/v1/auth/human/otp/request");
    await requestEmailOtp(runtime, { transaction: started.transaction, email: " IT@foodiebro.tech " });
    expect(sender.deliveries).toHaveLength(1);
    expect(sender.deliveries[0]?.to).toBe("it@foodiebro.tech");
    expect(sender.deliveries[0]?.otp).toMatch(/^\d{6}$/u);
    const persisted = [...persistence.challenges.values()][0]!;
    expect(persisted.otpHash).not.toBe(sender.deliveries[0]?.otp);
    const verified = await verifyEmailOtp(runtime, { transaction: started.transaction, challengeId: persisted.id, otp: sender.deliveries[0]!.otp });
    const callback = new URL(verified.redirectUrl);
    expect(callback.protocol).toBe("com.planloop.desktop:");
    const tokenResponse = await completeEmailOtpHumanToken(runtime, {
      grantType: "authorization_code",
      clientId: "planloop-desktop",
      code: callback.searchParams.get("code")!,
      redirectUri: "com.planloop.desktop://oauth/callback",
      codeVerifier: "verifier-0123456789abcdefghijklmnopqrstuvwxyz",
      state: callback.searchParams.get("state")!,
    }, binding => issuePlanLoopHumanBearerForBinding(firstParty, binding));
    const identity = await validatePlanLoopHumanBearer(tokenResponse.access_token, firstParty);
    expect(identity.organizationId).toBe(organizationId);
    expect(identity.providerBindingId).toBe(providerId);
    expect(identity.subject).toBe("existing-subject");
  });

  it("fails closed for missing/ambiguous identities, wrong OTP, and authorization-code replay", async () => {
    const { runtime, persistence, sender } = makeRuntime();
    const started = await beginEmailOtpAuthorization(runtime, request());
    await expect(requestEmailOtp(runtime, { transaction: started.transaction, email: "unknown@example.test" })).rejects.toMatchObject({ code: "HUMAN_AUTH_IDENTITY_NOT_PROVISIONED" });
    persistence.identities.push({ ...persistence.identities[0]!, id: "55555555-5555-4555-8555-555555555555" });
    await expect(requestEmailOtp(runtime, { transaction: started.transaction, email: "it@foodiebro.tech" })).rejects.toMatchObject({ code: "HUMAN_AUTH_IDENTITY_AMBIGUOUS" });
    persistence.identities.splice(1, 1);
    await requestEmailOtp(runtime, { transaction: started.transaction, email: "it@foodiebro.tech" });
    const challenge = [...persistence.challenges.values()][0]!;
    await expect(verifyEmailOtp(runtime, { transaction: started.transaction, challengeId: challenge.id, otp: "000000" })).rejects.toMatchObject({ code: "HUMAN_AUTH_OTP_INVALID" });
    const verified = await verifyEmailOtp(runtime, { transaction: started.transaction, challengeId: challenge.id, otp: sender.deliveries[0]!.otp });
    const callback = new URL(verified.redirectUrl);
    const req = {
      grantType: "authorization_code",
      clientId: "planloop-desktop",
      code: callback.searchParams.get("code")!,
      redirectUri: "com.planloop.desktop://oauth/callback",
      codeVerifier: "verifier-0123456789abcdefghijklmnopqrstuvwxyz",
      state: callback.searchParams.get("state")!,
    } as const;
    await completeEmailOtpHumanToken(runtime, req, () => Promise.resolve({ access_token: "unused", token_type: "Bearer", expires_in: 300 }));
    await expect(completeEmailOtpHumanToken(runtime, req, () => Promise.resolve({ access_token: "unused", token_type: "Bearer", expires_in: 300 }))).rejects.toMatchObject({ code: "HUMAN_AUTH_CODE_INVALID" });
  });

  it("accepts a correct OTP at most once under concurrent verification", async () => {
    const { runtime, persistence, sender } = makeRuntime();
    const started = await beginEmailOtpAuthorization(runtime, request());
    await requestEmailOtp(runtime, { transaction: started.transaction, email: "it@foodiebro.tech" });
    const challenge = [...persistence.challenges.values()][0]!;
    const results = await Promise.allSettled([
      verifyEmailOtp(runtime, { transaction: started.transaction, challengeId: challenge.id, otp: sender.deliveries[0]!.otp }),
      verifyEmailOtp(runtime, { transaction: started.transaction, challengeId: challenge.id, otp: sender.deliveries[0]!.otp }),
    ]);
    expect(results.filter(result => result.status === "fulfilled")).toHaveLength(1);
    expect(results.filter(result => result.status === "rejected")).toHaveLength(1);
    expect(persistence.challenges.get(challenge.id)?.consumedAt).toBeInstanceOf(Date);
  });
});
