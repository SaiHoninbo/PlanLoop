import { createHash } from "node:crypto";
import { describe, expect, it } from "vitest";
import {
  beginPasswordAuthorization,
  completeEmailOtpHumanToken,
  InMemoryHumanAuthPersistence,
  MemoryEmailOtpSender,
  verifyEmailPassword,
  type EmailOtpRuntime,
} from "../src/emailOtpHumanAuthService.js";
import { issuePlanLoopHumanBearerForBinding, validatePlanLoopHumanBearer, type FirstPartyHumanAuthRuntime } from "../src/firstPartyHumanAuthService.js";
import { InMemoryProviderCandidateStore } from "../src/providerBinding.js";
import { hashPlanLoopPassword, InMemoryPasswordCredentialLifecycleStore } from "../src/passwordAuthService.js";

const organizationId = "11111111-1111-4111-8111-111111111111";
const providerId = "22222222-2222-4222-8222-222222222222";
const userId = "44444444-4444-4444-8444-444444444444";
const identityId = "33333333-3333-4333-8333-333333333333";
const signingSecret = "password-primary-test-signing-secret-with-at-least-256-bits-123456";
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

async function makeRuntime() {
  const persistence = new InMemoryHumanAuthPersistence();
  const passwordStore = new InMemoryPasswordCredentialLifecycleStore();
  const passwordHash = await hashPlanLoopPassword("correct horse battery staple");
  await passwordStore.createOrReplace({ userId, passwordHash, mustChangePassword: false, now: 1_700_000_000_000 });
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
  const runtime: EmailOtpRuntime = {
    config,
    persistence,
    sender: new MemoryEmailOtpSender(),
    passwordAuth: { config: { enabled: true, maxAttempts: 3, lockSeconds: 900 }, store: passwordStore },
    now: () => 1_700_000_000_000,
  };
  const firstParty: FirstPartyHumanAuthRuntime = {
    config,
    upstreamStore: new InMemoryProviderCandidateStore([]),
    emailOtpRuntime: runtime,
    now: runtime.now,
  };
  persistence.identities.push({
    id: identityId,
    organizationId,
    userId,
    emailNormalized: "it@foodiebro.tech",
    subjectHashIssuer: upstream.normalizedIssuer,
    subjectHashSubject: "existing-subject",
    providerBindingId: providerId,
    status: "ACTIVE",
    verifiedAt: new Date(1_699_999_000_000),
  });
  persistence.providerBindings.set(providerId, { organizationId, enabled: true });
  return { runtime, firstParty };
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

describe("PlanLoop password-primary human auth", () => {
  it("uses password for normal login and the existing PKCE/bearer path", async () => {
    const { runtime, firstParty } = await makeRuntime();
    const started = await beginPasswordAuthorization(runtime, request());
    expect(started.html).toContain("/v1/auth/human/password/verify");
    expect(started.html).toContain('autocomplete="current-password"');
    const verified = await verifyEmailPassword(runtime, { transaction: started.transaction, email: " IT@foodiebro.tech ", password: "correct horse battery staple" });
    const callback = new URL(verified.redirectUrl);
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
  });

  it("rejects an invalid password without issuing an authorization code", async () => {
    const { runtime } = await makeRuntime();
    const started = await beginPasswordAuthorization(runtime, request());
    await expect(verifyEmailPassword(runtime, { transaction: started.transaction, email: "it@foodiebro.tech", password: "wrong password that is long enough" })).rejects.toMatchObject({ code: "PASSWORD_AUTH_INVALID" });
  });
});
