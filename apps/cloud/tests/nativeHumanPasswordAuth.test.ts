import { createHash } from "node:crypto";
import { describe, expect, it } from "vitest";
import {
  InMemoryNativeHumanAuthIdentityStore,
  InMemoryNativeHumanAuthStore,
  completeNativeHumanToken,
  startNativeHumanAuthorization,
  validateNativePlanLoopHumanBearer,
  verifyNativeHumanPassword,
  type NativeHumanAuthRuntime,
} from "../src/nativeHumanAuthService.js";
import { hashPlanLoopPassword, InMemoryPasswordCredentialStore, type PasswordCredentialRecord } from "../src/passwordAuthService.js";

const issuer = "https://planloop.foodiebro.tech";
const organizationId = "org-password-auth";
const email = "it@foodiebro.tech";
const subjectHashSecret = "password-subject-hash-secret-with-at-least-256-bits";
const signingSecret = "password-signing-secret-with-at-least-256-bits";
const verifier = "A".repeat(43);
const challenge = createHash("sha256").update(verifier, "ascii").digest("base64url");
const userId = "00000000-0000-4000-8000-000000000201";
const membershipId = "00000000-0000-4000-8000-000000000202";

async function runtime(): Promise<NativeHumanAuthRuntime> {
  const passwordHash = await hashPlanLoopPassword("correct horse battery staple");
  const credential: PasswordCredentialRecord = { userId, passwordHash, failedAttempts: 0, lockedUntil: null, mustChangePassword: false, active: true, passwordChangedAt: null };
  return {
    config: { enabled: true, issuer, audience: "planloop-desktop", organizationId, subjectHashSecret, signingSecret },
    store: new InMemoryNativeHumanAuthStore(),
    identityStore: new InMemoryNativeHumanAuthIdentityStore([{ userId, membershipId, organizationId, emailNormalized: email }]),
    passwordAuth: { config: { enabled: true, maxAttempts: 2, lockSeconds: 60 }, store: new InMemoryPasswordCredentialStore({ [userId]: credential }) },
    now: () => 1_700_000_000_000,
  };
}

describe("PlanLoop password primary auth factor", () => {
  it("enters the existing authorization-code, PKCE and bearer path", async () => {
    const service = await runtime();
    const started = await startNativeHumanAuthorization(service, { responseType: "code", clientId: "planloop-desktop", redirectUri: "com.planloop.desktop://oauth/callback", scope: "openid", state: "password-state", codeChallenge: challenge, codeChallengeMethod: "S256" });
    const authorization = await verifyNativeHumanPassword(service, { transactionId: started.transactionId, state: started.state, email, password: "correct horse battery staple" });
    const token = await completeNativeHumanToken(service, { grantType: "authorization_code", clientId: "planloop-desktop", code: authorization.code, redirectUri: authorization.redirectUri, codeVerifier: verifier, state: authorization.state });
    await expect(validateNativePlanLoopHumanBearer(token.access_token, service)).resolves.toMatchObject({ subject: `planloop-native-user:${userId}`, organizationId });
  });

  it("fails closed on wrong passwords and locks after bounded failures", async () => {
    const service = await runtime();
    const first = await startNativeHumanAuthorization(service, { responseType: "code", clientId: "planloop-desktop", redirectUri: "com.planloop.desktop://oauth/callback", scope: "openid", state: "wrong-state-1", codeChallenge: challenge, codeChallengeMethod: "S256" });
    await expect(verifyNativeHumanPassword(service, { transactionId: first.transactionId, state: first.state, email, password: "wrong password" })).rejects.toMatchObject({ code: "PASSWORD_AUTH_INVALID" });
    const second = await startNativeHumanAuthorization(service, { responseType: "code", clientId: "planloop-desktop", redirectUri: "com.planloop.desktop://oauth/callback", scope: "openid", state: "wrong-state-2", codeChallenge: challenge, codeChallengeMethod: "S256" });
    await expect(verifyNativeHumanPassword(service, { transactionId: second.transactionId, state: second.state, email, password: "wrong password" })).rejects.toMatchObject({ code: "PASSWORD_AUTH_LOCKED" });
  });
});
