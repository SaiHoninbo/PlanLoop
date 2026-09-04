import { describe, expect, it } from "vitest";
import { parseGoalSuccessorRequest, parseTerminalizeBlockedGoalRequest } from "../src/goalLifecycle.js";

const workspaceId = "11111111-1111-4111-8111-111111111111";
const sessionId = "33333333-3333-4333-8333-333333333333";
const deviceId = "44444444-4444-4444-8444-444444444444";
const membershipId = "55555555-5555-4555-8555-555555555555";
const repositoryId = "22222222-2222-4222-8222-222222222222";

describe("Goal lifecycle contract", () => {
  it("requires provider BLOCKED state and rejects unknown fields", () => {
    const valid = { workspaceId, sessionId, deviceId, membershipId, repositoryId, expectedAuthorityRevision: 2, expectedHead: "abc", providerGoalId: "provider-goal", providerThreadId: "provider-thread", providerState: "BLOCKED" as const, reason: "blocked", idempotencyKey: "once" };
    expect(() => parseTerminalizeBlockedGoalRequest({ ...valid, providerState: "COMPLETE" })).toThrow();
    expect(() => parseTerminalizeBlockedGoalRequest({ ...valid, activeGoalRef: "legacy" })).toThrow();
    expect(parseTerminalizeBlockedGoalRequest(valid).providerState).toBe("BLOCKED");
    expect(parseTerminalizeBlockedGoalRequest(valid).terminalizationMode).toBe("BOUND_GOAL");
    expect(parseTerminalizeBlockedGoalRequest({ ...valid, terminalizationMode: "ADMINISTRATIVE_PRE_BINDING_RECOVERY" }).terminalizationMode).toBe("ADMINISTRATIVE_PRE_BINDING_RECOVERY");
    expect(() => parseTerminalizeBlockedGoalRequest({ ...valid, terminalizationMode: "unknown" })).toThrow(/terminalization mode/i);
  });

  it("requires a distinct active successor provider identity", () => {
    expect(() => parseGoalSuccessorRequest({ workspaceId, predecessorProviderGoalId: "goal-a", predecessorProviderThreadId: "thread-a", successorProviderGoalId: "goal-b", successorProviderThreadId: "thread-b", successorProviderState: "ACTIVE", reason: "new thread", idempotencyKey: "successor-1" })).not.toThrow();
    expect(() => parseGoalSuccessorRequest({ workspaceId, predecessorProviderGoalId: "goal-a", predecessorProviderThreadId: "thread-a", successorProviderGoalId: "goal-a", successorProviderThreadId: "thread-a", successorProviderState: "BLOCKED", reason: "bad", idempotencyKey: "successor-2" })).toThrow();
  });
});
