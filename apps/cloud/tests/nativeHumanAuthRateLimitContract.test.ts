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
const organizationId = "00000000-0000-4000-8000-000000000401";
const userId = "00000000-0000-4000-8000-000000000402";
const membershipId = "00000000-0000-4000-8000-000000000403";
const email = "native@example.test";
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
      subjectHashSecret: "unused-native-compat-secret-at-least-256-bits",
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
    identityStore: new InMemoryNativeHumanAuthIdentityStore([{ userId, membershipId, organizationId, emailNormalized: email }]),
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

async function attach(service: NativeHumanAuthRuntime, transactionId: string, state: string, sourceKey: string) {
  return requestNativeHumanVerificationCode(service, { transactionId, state, email, sourceKey });
}

describe("native human auth atomic durable rate-limit contract", () => {
  it("admits subject/source limits atomically", async () => {
    const service = runtime({ maxChallengesPerSubject: 1, maxChallengesPerSource: 1 });
    const first = await begin(service, "first-state");
    const second = await begin(service, "second-state");
    await expect(attach(service, first.transactionId, first.state, "198.51.100.10")).resolves.toMatchObject({ status: "CODE_SENT" });
    await expect(attach(service, second.transactionId, second.state, "198.51.100.10")).rejects.toMatchObject({ code: "HUMAN_AUTH_RATE_LIMITED" });
  });

  it("keeps different subjects and sources independent", async () => {
    const service = runtime({ maxChallengesPerSubject: 1, maxChallengesPerSource: 1 });
    const first = await begin(service, "independent-first");
    await expect(attach(service, first.transactionId, first.state, "198.51.100.11")).resolves.toMatchObject({ status: "CODE_SENT" });
    const secondService = runtime({ maxChallengesPerSubject: 1, maxChallengesPerSource: 1 });
    const second = await begin(secondService, "independent-second");
    await expect(requestNativeHumanVerificationCode(secondService, { transactionId: second.transactionId, state: second.state, email, sourceKey: "198.51.100.12" })).resolves.toMatchObject({ status: "CODE_SENT" });
  });

  it("prevents two concurrent admissions from crossing the final slot", async () => {
    const service = runtime({ maxChallengesPerSubject: 1, maxChallengesPerSource: 20 });
    const first = await begin(service, "concurrent-first");
    const second = await begin(service, "concurrent-second");
    const results = await Promise.allSettled([
      attach(service, first.transactionId, first.state, "198.51.100.13"),
      attach(service, second.transactionId, second.state, "198.51.100.14"),
    ]);
    expect(results.filter(result => result.status === "fulfilled")).toHaveLength(1);
    expect(results.filter(result => result.status === "rejected")).toHaveLength(1);
    expect(results.find(result => result.status === "rejected")).toMatchObject({ reason: { code: "HUMAN_AUTH_RATE_LIMITED" } });
  });

  it("shares durable admission history across a new adapter instance without persisting the raw source", async () => {
    const sharedState: InMemoryNativeHumanAuthStoreState = { records: new Map(), mutationTail: Promise.resolve() };
    const firstService = runtime({ maxChallengesPerSubject: 1, maxChallengesPerSource: 20 }, sharedState);
    const first = await begin(firstService, "restart-first");
    const rawSource = "198.51.100.99";
    await attach(firstService, first.transactionId, first.state, rawSource);
    const record = [...sharedState.records.values()][0];
    expect(record?.transactionHash).toBeTruthy();
    expect(record?.transactionHash).not.toContain(rawSource);
    expect(JSON.stringify(record)).not.toContain(rawSource);

    const restartedService = runtime({ maxChallengesPerSubject: 1, maxChallengesPerSource: 20 }, sharedState);
    const second = await begin(restartedService, "restart-second");
    await expect(attach(restartedService, second.transactionId, second.state, "198.51.100.100")).rejects.toMatchObject({ code: "HUMAN_AUTH_RATE_LIMITED" });
  });
});
