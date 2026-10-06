import { createHash } from "node:crypto";
import {
  completeNativeHumanToken,
  InMemoryNativeHumanAuthIdentityStore,
  InMemoryNativeHumanAuthStore,
  requestNativeHumanVerificationCode,
  startNativeHumanAuthorization,
  verifyNativeHumanChallenge,
  type NativeHumanAuthRuntime,
} from "../../src/nativeHumanAuthService.js";

export const NATIVE_API_TEST_ISSUER = "https://planloop.example.test";
export const NATIVE_API_TEST_USER_ID = "00000000-0000-4000-8000-000000000901";
export const NATIVE_API_TEST_MEMBERSHIP_ID = "00000000-0000-4000-8000-000000000902";

export function nativeApiTestUserId(subject = NATIVE_API_TEST_USER_ID): string {
  if (/^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/iu.test(subject)) return subject;
  const hex = createHash("sha256").update(subject).digest("hex");
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-4${hex.slice(13, 16)}-8${hex.slice(17, 20)}-${hex.slice(20, 32)}`;
}

/** Synthetic existing principal; consumer tests still use the real native validator. */
export function createNativeApiTestRuntime(
  organizationId: string,
  principal: { userId?: string; membershipId?: string; email?: string } = {},
): NativeHumanAuthRuntime {
  const userId = nativeApiTestUserId(principal.userId);
  const membershipId = principal.membershipId ?? NATIVE_API_TEST_MEMBERSHIP_ID;
  const emailNormalized = principal.email ?? "native-api-fixture@example.test";
  return {
    config: {
      enabled: true,
      issuer: NATIVE_API_TEST_ISSUER,
      audience: "planloop-desktop",
      organizationId,
      subjectHashSecret: "native-api-fixture-subject-secret-32-bytes!",
      signingSecret: "native-api-fixture-signing-secret-32-bytes!",
      bearerTtlSeconds: 600,
    },
    store: new InMemoryNativeHumanAuthStore(),
    identityStore: new InMemoryNativeHumanAuthIdentityStore([{ organizationId, userId, membershipId, emailNormalized }]),
    delivery: { sendVerificationCode: async () => undefined },
    generateVerificationCode: () => "123456",
  };
}

/** Issues fixture bearer through production authorization/code/PKCE functions. */
export async function issueNativeApiTestBearer(
  organizationId: string,
  subject = NATIVE_API_TEST_USER_ID,
  principal: { membershipId?: string; email?: string } = {},
  oauthClient?: { clientId: string; redirectUri: string; resource: string },
): Promise<string> {
  const runtime = createNativeApiTestRuntime(organizationId, { ...principal, userId: subject });
  if (oauthClient) runtime.config.chatgptMcpClient = oauthClient;
  const verifier = "native-api-test-pkce-verifier-".padEnd(43, "A");
  const clientId = oauthClient?.clientId ?? "planloop-desktop";
  const redirectUri = oauthClient?.redirectUri ?? "com.planloop.desktop://oauth/callback";
  const resource = oauthClient?.resource;
  const authorization = await startNativeHumanAuthorization(runtime, {
    responseType: "code", clientId, redirectUri,
    scope: "openid", state: "native-api-test-state", codeChallengeMethod: "S256",
    codeChallenge: createHash("sha256").update(verifier).digest("base64url"),
    ...(resource ? { resource } : {}),
  });
  const url = new URL(authorization.authorizationUrl);
  const transactionId = url.searchParams.get("transaction_id")!;
  const state = url.searchParams.get("state")!;
  const email = principal.email ?? "native-api-fixture@example.test";
  await requestNativeHumanVerificationCode(runtime, { transactionId, state, email, sourceKey: "native-api-fixture" });
  const code = await verifyNativeHumanChallenge(runtime, { transactionId, state, email, code: "123456" });
  return (await completeNativeHumanToken(runtime, {
    grantType: "authorization_code", clientId, redirectUri: code.redirectUri,
    code: code.code, state: code.state, codeVerifier: verifier,
    ...(resource ? { resource } : {}),
  })).access_token;
}
