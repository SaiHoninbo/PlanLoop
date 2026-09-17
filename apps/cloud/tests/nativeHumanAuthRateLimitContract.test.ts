import { describe, expect, it } from "vitest";
import {
  InMemoryNativeHumanAuthIdentityStore,
  InMemoryNativeHumanAuthStore,
  type InMemoryNativeHumanAuthStoreState,
  requestNativeHumanVerificationCode,
  startNativeHumanAuthorization,
  type NativeHumanAuthRuntime,
} from "../src/nativeHumanAuthService.js";

const issuer = "https://planloop.foodiebro.tech";
const organizationId = "org-native-rate-limit-1";
const subjectHashSecret = "native-rate-limit-subject-secret-at-least-256-bits";
const signingSecret = "native-rate-limit-signing-secret-at-least-256-bits";

function runtime(
  overrides: Partial<NativeHumanAuthRuntime["config"]> = {},
  state?: InMemoryNativeHumanAuthStoreState,
): NativeHumanAuthRuntime {
  return {
    config: {
      enabled: true,
      issuer,
      audience: "planloop-desktop",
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
      ...overrides,
    },
    store: new InMemoryNativeHumanAuthStore(state),
    identityStore: new InMemoryNativeHumanAuthIdentityStore(),
    delivery: { sendVerificationCode: async () => undefined },
    now: () => 1_700_000_000_000,
    generateVerificationCode: () => "123456",
  };
}

async function begin(service: NativeHumanAuthRuntime, state: string) {
  return startNativeHumanAuthorization(service, {
    responseType: "code",
    clientId: "planloop-desktop",
    redirectUri: "com.planloop.desktop://oauth/callback",
    scope: "openid",
    state,
    codeChallenge: "A".repeat(43),
    codeChallengeMethod: "S256",
  });
}

async function attach(service: NativeHumanAuthRuntime, transactionId: string, state: string, email: string, sourceKey: string) {
  return requestNativeHumanVerificationCode(service, { transactionId, state, email, sourceKey });
}

describe("native human auth atomic durable rate-limit contract", () => {
  it("admits subject/source limits atomically and leaves a rejected transaction unattached", async () => {
    const service = runtime({ maxChallengesPerSubject: 1, maxChallengesPerSource: 1 });
    const first = await begin(service, "first-state");
    const second = await begin(service, "second-state");
    await expect(attach(service, first.transactionId, first.state, "first@example.test", "198.51.100.10")).resolves.toMatchObject({ status: "CODE_SENT" });
    await expect(attach(service, second.transactionId, second.state, "second@example.test", "198.51.100.10")).rejects.toMatchObject({ code: "HUMAN_AUTH_RATE_LIMITED" });
    await expect(service.store.readTransaction(second.transactionId)).resolves.toMatchObject({ status: "EMAIL_PENDING", subjectHash: null, rateSourceKeyHash: null, challengeHash: null });
  });

  it("keeps different subject and source projections independent", async () => {
    const service = runtime({ maxChallengesPerSubject: 1, maxChallengesPerSource: 1 });
    const first = await begin(service, "independent-first");
    const second = await begin(service, "independent-second");
    await expect(attach(service, first.transactionId, first.state, "first@example.test", "198.51.100.11")).resolves.toMatchObject({ status: "CODE_SENT" });
    await expect(attach(service, second.transactionId, second.state, "second@example.test", "198.51.100.12")).resolves.toMatchObject({ status: "CODE_SENT" });
  });

  it("prevents two concurrent admissions from crossing the final slot", async () => {
    const service = runtime({ maxChallengesPerSubject: 1, maxChallengesPerSource: 20 });
    const first = await begin(service, "concurrent-first");
    const second = await begin(service, "concurrent-second");
    const results = await Promise.allSettled([
      attach(service, first.transactionId, first.state, "same@example.test", "198.51.100.13"),
      attach(service, second.transactionId, second.state, "same@example.test", "198.51.100.14"),
    ]);
    expect(results.filter(result => result.status === "fulfilled")).toHaveLength(1);
    expect(results.filter(result => result.status === "rejected")).toHaveLength(1);
    const rejected = results.find(result => result.status === "rejected");
    expect(rejected).toMatchObject({ reason: { code: "HUMAN_AUTH_RATE_LIMITED" } });
  });

  it("shares admission history across a new adapter instance and never persists the raw source", async () => {
    const sharedState: InMemoryNativeHumanAuthStoreState = { records: new Map(), mutationTail: Promise.resolve() };
    const firstService = runtime({ maxChallengesPerSubject: 1, maxChallengesPerSource: 20 }, sharedState);
    const first = await begin(firstService, "restart-first");
    const rawSource = "198.51.100.99";
    await attach(firstService, first.transactionId, first.state, "restart@example.test", rawSource);
    const firstRecord = await firstService.store.readTransaction(first.transactionId);
    expect(firstRecord?.rateSourceKeyHash).toBeTruthy();
    expect(firstRecord?.rateSourceKeyHash).not.toBe(rawSource);
    expect(JSON.stringify(firstRecord)).not.toContain(rawSource);

    const restartedService = runtime({ maxChallengesPerSubject: 1, maxChallengesPerSource: 20 }, sharedState);
    const second = await begin(restartedService, "restart-second");
    await expect(attach(restartedService, second.transactionId, second.state, "restart@example.test", "198.51.100.100")).rejects.toMatchObject({ code: "HUMAN_AUTH_RATE_LIMITED" });
  });
});
