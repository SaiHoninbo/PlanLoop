import { createHash } from "node:crypto";
import { describe, expect, it } from "vitest";
import {
  beginPasswordAuthorization,
  completeEmailOtpHumanToken,
  InMemoryHumanAuthPersistence,
  MemoryEmailOtpSender,
  requestNativePasswordRecoveryOtp,
  verifyNativePasswordActivationOtp,
  verifyNativePasswordRecoveryOtp,
  verifyEmailPassword,
  type EmailOtpRuntime,
} from "../src/emailOtpHumanAuthService.js";
import { issuePlanLoopHumanBearerForBinding, issuePlanLoopNativeHumanBearer, validatePlanLoopHumanBearer, type FirstPartyHumanAuthRuntime } from "../src/firstPartyHumanAuthService.js";
import { InMemoryProviderCandidateStore } from "../src/providerBinding.js";
import { hashPlanLoopPassword, InMemoryPasswordCredentialLifecycleStore } from "../src/passwordAuthService.js";
import { activateCanonicalNativeAccount } from "../src/nativeAccountActivationService.js";

const organizationId = "11111111-1111-4111-8111-111111111111";
const providerId = "22222222-2222-4222-8222-222222222222";
const userId = "44444444-4444-4444-8444-444444444444";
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
const activationOperatorProduction = {
  ...upstream,
  normalizedIssuer: "https://foodiebrotech.cloudflareaccess.com",
  jwksUri: "https://foodiebrotech.cloudflareaccess.com/cdn-cgi/access/certs",
  authorizationEndpoint: "https://foodiebrotech.cloudflareaccess.com/cdn-cgi/access/oidc/authorize",
  tokenEndpoint: "https://foodiebrotech.cloudflareaccess.com/cdn-cgi/access/oidc/token",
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
  persistence.nativePrincipals.push({
    userId,
    membershipId: "55555555-5555-4555-8555-555555555555",
    organizationId,
    emailNormalized: "it@foodiebro.tech",
    subject: `planloop-native-user:${userId}`,
    userActive: true,
    membershipActive: true,
  });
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
    }, binding => issuePlanLoopHumanBearerForBinding(firstParty, binding), principal => issuePlanLoopNativeHumanBearer(firstParty, principal));
    const identity = await validatePlanLoopHumanBearer(tokenResponse.access_token, firstParty);
    expect(identity.organizationId).toBe(organizationId);
    expect(identity.providerBindingId).toBeNull();
    expect(identity.authorityKind).toBe("PLANLOOP_NATIVE");
    expect(identity.nativeUserId).toBe(userId);
  });

  it("rejects an invalid password without issuing an authorization code", async () => {
    const { runtime } = await makeRuntime();
    const started = await beginPasswordAuthorization(runtime, request());
    await expect(verifyEmailPassword(runtime, { transaction: started.transaction, email: "it@foodiebro.tech", password: "wrong password that is long enough" })).rejects.toMatchObject({ code: "PASSWORD_AUTH_INVALID" });
  });

  it("fails closed for ambiguous or inactive native principals without consulting providers", async () => {
    const { runtime } = await makeRuntime();
    runtime.persistence.nativePrincipals.push({ ...runtime.persistence.nativePrincipals[0]!, userId: "66666666-6666-4666-8666-666666666666", subject: "planloop-native-user:66666666-6666-4666-8666-666666666666" });
    const started = await beginPasswordAuthorization(runtime, request());
    await expect(verifyEmailPassword(runtime, { transaction: started.transaction, email: "it@foodiebro.tech", password: "correct horse battery staple" })).rejects.toMatchObject({ code: "PASSWORD_AUTH_INVALID" });

    const single = await makeRuntime();
    single.runtime.persistence.nativePrincipals[0]!.membershipActive = false;
    const inactive = await beginPasswordAuthorization(single.runtime, request());
    await expect(verifyEmailPassword(single.runtime, { transaction: inactive.transaction, email: "it@foodiebro.tech", password: "correct horse battery staple" })).rejects.toMatchObject({ code: "PASSWORD_AUTH_INVALID" });
  });

  it("uses OTP for native password recovery without creating a provider identity or login code", async () => {
    const { runtime } = await makeRuntime();
    const sender = runtime.sender as MemoryEmailOtpSender;
    const issued = await requestNativePasswordRecoveryOtp(runtime, { email: "IT@foodiebro.tech" });
    expect(runtime.persistence.identities).toHaveLength(0);
    expect(sender.deliveries).toHaveLength(1);
    const delivery = sender.deliveries[0]!;
    await verifyNativePasswordRecoveryOtp(runtime, { challengeId: issued.challengeId, otp: delivery.otp, newPassword: "new native password 123" });
    const started = await beginPasswordAuthorization(runtime, request());
    await expect(verifyEmailPassword(runtime, { transaction: started.transaction, email: "it@foodiebro.tech", password: "new native password 123" })).resolves.toHaveProperty("redirectUrl");
  });

  it("activates an explicitly bound native account through the existing OTP and password lifecycle", async () => {
    const { runtime } = await makeRuntime();
    runtime.passwordAuth = { config: { enabled: true, maxAttempts: 3, lockSeconds: 900 }, store: new InMemoryPasswordCredentialLifecycleStore() };
    const sender = runtime.sender as MemoryEmailOtpSender;
    const activated = await activateCanonicalNativeAccount(runtime, {
      config: {
        enabled: true,
        operationId: "77777777-7777-4777-8777-777777777777",
        operatorKeySha256: createHash("sha256").update("operator-key").digest("hex"),
        organizationId,
        organizationSlug: "foodiebro",
        production: activationOperatorProduction,
      },
      identity: {
        subject: "trusted-operator",
        normalizedIssuer: activationOperatorProduction.normalizedIssuer,
        organizationId,
        providerBindingId: null,
        authoritySource: "CONFIGURED_TRUST_ROOT",
      },
      rawOperatorKey: "operator-key",
    });
    expect(activated.status).toBe("ACTIVATION_CODE_SENT");
    expect(runtime.persistence.identities).toHaveLength(0);
    expect(sender.deliveries).toHaveLength(1);
    await verifyNativePasswordActivationOtp(runtime, { challengeId: activated.challengeId, otp: sender.deliveries[0]!.otp, newPassword: "native activation password 123" });
    expect(await runtime.passwordAuth.store.findByUserId(userId)).toMatchObject({ userId, active: true });
    expect(runtime.persistence.audits.map(item => item.action)).toContain("HUMAN_AUTH_NATIVE_IDENTITY_BOUND");
  });

  it("replays the fixed activation operation without issuing a second challenge", async () => {
    const { runtime } = await makeRuntime();
    runtime.passwordAuth = { config: { enabled: true, maxAttempts: 3, lockSeconds: 900 }, store: new InMemoryPasswordCredentialLifecycleStore() };
    const config = {
      enabled: true as const,
      operationId: "77777777-7777-4777-8777-777777777777",
      operatorKeySha256: createHash("sha256").update("operator-key").digest("hex"),
      organizationId,
      organizationSlug: "foodiebro" as const,
      production: activationOperatorProduction,
    };
    const identity = {
      subject: "trusted-operator",
      normalizedIssuer: activationOperatorProduction.normalizedIssuer,
      organizationId,
      providerBindingId: null,
      authoritySource: "CONFIGURED_TRUST_ROOT" as const,
    };
    const [first, replay] = await Promise.all([
      activateCanonicalNativeAccount(runtime, { config, identity, rawOperatorKey: "operator-key" }),
      activateCanonicalNativeAccount(runtime, { config, identity, rawOperatorKey: "operator-key" }),
    ]);
    expect(replay.challengeId).toBe(first.challengeId);
    expect((runtime.sender as MemoryEmailOtpSender).deliveries).toHaveLength(1);
    const persistence = runtime.persistence as InMemoryHumanAuthPersistence;
    expect(persistence.audits.filter(item => item.action === "HUMAN_AUTH_NATIVE_IDENTITY_BOUND")).toHaveLength(1);
  });

  it("fails closed when a fixed-operation audit replay is inconsistent", async () => {
    const { runtime } = await makeRuntime();
    const persistence = runtime.persistence as InMemoryHumanAuthPersistence;
    persistence.audits.push({
      organizationId,
      action: "HUMAN_AUTH_NATIVE_IDENTITY_BOUND",
      resourceId: userId,
      metadata: {
        operationId: "77777777-7777-4777-8777-777777777777",
        targetUserId: userId,
        targetMembershipId: "55555555-5555-4555-8555-555555555555",
        targetEmail: "other@example.com",
        activationChallengeId: "66666666-6666-4666-8666-666666666666",
        result: "ACTIVATION_CODE_SENT",
      },
    });
    await expect(activateCanonicalNativeAccount(runtime, {
      config: {
        enabled: true,
        operationId: "77777777-7777-4777-8777-777777777777",
        operatorKeySha256: createHash("sha256").update("operator-key").digest("hex"),
        organizationId,
        organizationSlug: "foodiebro",
        production: activationOperatorProduction,
      },
      identity: {
        subject: "trusted-operator",
        normalizedIssuer: activationOperatorProduction.normalizedIssuer,
        organizationId,
        providerBindingId: null,
        authoritySource: "CONFIGURED_TRUST_ROOT",
      },
      rawOperatorKey: "operator-key",
    })).rejects.toMatchObject({ code: "HUMAN_AUTH_ACTIVATION_REPLAY_INVALID" });
  });

  it("fails native activation closed when the operator key or explicit target conflicts", async () => {
    const { runtime } = await makeRuntime();
    await expect(activateCanonicalNativeAccount(runtime, {
      config: {
        enabled: true,
        operationId: "77777777-7777-4777-8777-777777777777",
        operatorKeySha256: "a".repeat(64),
        organizationId,
        organizationSlug: "foodiebro",
        production: activationOperatorProduction,
      },
      identity: {
        subject: "trusted-operator",
        normalizedIssuer: activationOperatorProduction.normalizedIssuer,
        organizationId,
        providerBindingId: null,
        authoritySource: "CONFIGURED_TRUST_ROOT",
      },
      rawOperatorKey: "wrong-key",
    })).rejects.toMatchObject({ code: "OPERATOR_KEY_INVALID" });
  });

  it("fails native activation closed when the email belongs to an external identity", async () => {
    const { runtime } = await makeRuntime();
    runtime.persistence.identities.push({
      id: "33333333-3333-4333-8333-333333333333",
      organizationId,
      userId: "66666666-6666-4666-8666-666666666666",
      providerBindingId: providerId,
      emailNormalized: "it@foodiebro.tech",
      subject: "external-subject",
      status: "ACTIVE",
    });
    await expect(activateCanonicalNativeAccount(runtime, {
      config: {
        enabled: true,
        operationId: "77777777-7777-4777-8777-777777777777",
        operatorKeySha256: createHash("sha256").update("operator-key").digest("hex"),
        organizationId,
        organizationSlug: "foodiebro",
        production: activationOperatorProduction,
      },
      identity: {
        subject: "trusted-operator",
        normalizedIssuer: activationOperatorProduction.normalizedIssuer,
        organizationId,
        providerBindingId: null,
        authoritySource: "CONFIGURED_TRUST_ROOT",
      },
      rawOperatorKey: "operator-key",
    })).rejects.toMatchObject({ code: "HUMAN_AUTH_IDENTITY_CONFLICT" });
  });

  it("resolves the canonical activation target and records operator provenance", async () => {
    const { runtime } = await makeRuntime();
    runtime.passwordAuth = { config: { enabled: true, maxAttempts: 3, lockSeconds: 900 }, store: new InMemoryPasswordCredentialLifecycleStore() };
    const result = await activateCanonicalNativeAccount(runtime, {
      config: {
        enabled: true,
        operationId: "77777777-7777-4777-8777-777777777777",
        operatorKeySha256: createHash("sha256").update("operator-key").digest("hex"),
        organizationId,
        organizationSlug: "foodiebro",
        production: activationOperatorProduction,
      },
      identity: {
        subject: "trusted-operator",
        normalizedIssuer: activationOperatorProduction.normalizedIssuer,
        organizationId,
        providerBindingId: null,
        authoritySource: "CONFIGURED_TRUST_ROOT",
      },
      rawOperatorKey: "operator-key",
    });
    expect(result.status).toBe("ACTIVATION_CODE_SENT");
    expect(runtime.persistence.audits.at(-1)?.metadata).toMatchObject({
      operationId: "77777777-7777-4777-8777-777777777777",
      operatorSubject: "trusted-operator",
      operatorIssuer: activationOperatorProduction.normalizedIssuer,
      operatorAuthoritySource: "CONFIGURED_TRUST_ROOT",
      operatorProviderBindingId: null,
      targetUserId: userId,
      targetMembershipId: "55555555-5555-4555-8555-555555555555",
      targetEmail: "it@foodiebro.tech",
      result: "ACTIVATION_CODE_SENT",
    });
  });

  it("fails closed when only an unbound NULL-email candidate exists", async () => {
    const { runtime } = await makeRuntime();
    (runtime.persistence as InMemoryHumanAuthPersistence).nativeActivationCandidates.push({
      userId,
      membershipId: "55555555-5555-4555-8555-555555555555",
      organizationId,
      emailNormalized: null,
      userActive: true,
      membershipActive: true,
    });
    (runtime.persistence as InMemoryHumanAuthPersistence).nativePrincipals.splice(0);
    await expect(activateCanonicalNativeAccount(runtime, {
      config: {
        enabled: true,
        operationId: "77777777-7777-4777-8777-777777777777",
        operatorKeySha256: createHash("sha256").update("operator-key").digest("hex"),
        organizationId,
        organizationSlug: "foodiebro",
        production: activationOperatorProduction,
      },
      identity: {
        subject: "trusted-operator",
        normalizedIssuer: activationOperatorProduction.normalizedIssuer,
        organizationId,
        providerBindingId: null,
        authoritySource: "CONFIGURED_TRUST_ROOT",
      },
      rawOperatorKey: "operator-key",
    })).rejects.toMatchObject({ code: "HUMAN_AUTH_ACTIVATION_TARGET_NOT_FOUND" });
  });

  it("rejects provider-backed or malformed operator principals before key verification", async () => {
    const { runtime } = await makeRuntime();
    await expect(activateCanonicalNativeAccount(runtime, {
      config: {
        enabled: true,
        operationId: "77777777-7777-4777-8777-777777777777",
        operatorKeySha256: "0".repeat(64),
        organizationId,
        organizationSlug: "foodiebro",
        production: activationOperatorProduction,
      },
      identity: {
        subject: "provider-operator",
        normalizedIssuer: activationOperatorProduction.normalizedIssuer,
        organizationId,
        providerBindingId: providerId,
        authoritySource: "PERSISTED_PROVIDER",
      },
      rawOperatorKey: "wrong-key",
    })).rejects.toMatchObject({ code: "HUMAN_AUTH_ACTIVATION_OPERATOR_INVALID" });

    const { runtime: issuerRuntime } = await makeRuntime();
    await expect(activateCanonicalNativeAccount(issuerRuntime, {
      config: {
        enabled: true,
        operationId: "77777777-7777-4777-8777-777777777777",
        operatorKeySha256: createHash("sha256").update("operator-key").digest("hex"),
        organizationId,
        organizationSlug: "foodiebro",
        production: activationOperatorProduction,
      },
      identity: {
        subject: "trusted-operator",
        normalizedIssuer: "https://unexpected.example.test",
        organizationId,
        providerBindingId: null,
        authoritySource: "CONFIGURED_TRUST_ROOT",
      },
      rawOperatorKey: "operator-key",
    })).rejects.toMatchObject({ code: "HUMAN_AUTH_ACTIVATION_OPERATOR_INVALID" });
  });

  it("fails closed when the canonical target is ambiguous", async () => {
    const { runtime } = await makeRuntime();
    runtime.persistence.nativePrincipals.push({ ...runtime.persistence.nativePrincipals[0]!, userId: "66666666-6666-4666-8666-666666666666", subject: "planloop-native-user:66666666-6666-4666-8666-666666666666" });
    await expect(activateCanonicalNativeAccount(runtime, {
      config: {
        enabled: true,
        operationId: "77777777-7777-4777-8777-777777777777",
        operatorKeySha256: createHash("sha256").update("operator-key").digest("hex"),
        organizationId,
        organizationSlug: "foodiebro",
        production: activationOperatorProduction,
      },
      identity: {
        subject: "trusted-operator",
        normalizedIssuer: activationOperatorProduction.normalizedIssuer,
        organizationId,
        providerBindingId: null,
        authoritySource: "CONFIGURED_TRUST_ROOT",
      },
      rawOperatorKey: "operator-key",
    })).rejects.toMatchObject({ code: "HUMAN_AUTH_ACTIVATION_TARGET_AMBIGUOUS" });
  });

  it("rejects a recovery challenge from another organization", async () => {
    const { runtime } = await makeRuntime();
    const sender = runtime.sender as MemoryEmailOtpSender;
    const issued = await requestNativePasswordRecoveryOtp(runtime, { email: "it@foodiebro.tech" });
    const challenge = runtime.persistence.challenges.get(issued.challengeId)!;
    challenge.organizationId = "99999999-9999-4999-8999-999999999999";
    await expect(verifyNativePasswordRecoveryOtp(runtime, {
      challengeId: issued.challengeId,
      otp: sender.deliveries[0]!.otp,
      newPassword: "new native password 123",
    })).rejects.toMatchObject({ code: "HUMAN_AUTH_OTP_INVALID" });

    const emailMismatch = await makeRuntime();
    const emailSender = emailMismatch.runtime.sender as MemoryEmailOtpSender;
    const emailIssued = await requestNativePasswordRecoveryOtp(emailMismatch.runtime, { email: "it@foodiebro.tech" });
    emailMismatch.runtime.persistence.nativePrincipals[0]!.emailNormalized = "other@example.com";
    await expect(verifyNativePasswordRecoveryOtp(emailMismatch.runtime, {
      challengeId: emailIssued.challengeId,
      otp: emailSender.deliveries[0]!.otp,
      newPassword: "new native password 123",
    })).rejects.toMatchObject({ code: "HUMAN_AUTH_IDENTITY_NOT_AUTHORIZED" });
  });

  it("does not let activation completion consume a recovery challenge", async () => {
    const { runtime } = await makeRuntime();
    const sender = runtime.sender as MemoryEmailOtpSender;
    const issued = await requestNativePasswordRecoveryOtp(runtime, { email: "it@foodiebro.tech" });
    await expect(verifyNativePasswordActivationOtp(runtime, {
      challengeId: issued.challengeId,
      otp: sender.deliveries[0]!.otp,
      newPassword: "new native password 123",
    })).rejects.toMatchObject({ code: "HUMAN_AUTH_OTP_INVALID" });
  });
});
