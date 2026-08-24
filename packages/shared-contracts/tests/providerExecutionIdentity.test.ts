import { describe, expect, it } from "vitest";
import {
  digestProviderExecutionIdentity,
  parseProviderExecutionIdentity,
  providerExecutionIdentityKey,
  type ProviderExecutionIdentity,
} from "../src/providerExecutionIdentity.js";

const baseBinding = {
  organizationId: "org-1",
  workspaceId: "workspace-1",
  sessionId: "session-1",
  deviceId: "device-1",
  membershipId: "membership-1",
  repositoryId: "repository-1",
  goalId: "goal-1",
  goalVersionId: "goal-version-1",
  goalRepoBindingId: "goal-repo-binding-1",
  providerGoalId: "provider-goal-1",
  providerThreadId: "provider-thread-1",
  canonicalRemoteIdentity: "https://github.com/saihoninbo/planloop",
  branch: "main",
  inheritedHead: "1049dadb31422b423563cc789bf3e8d0b7da2112",
  inheritedStatusDigest: "b".repeat(64),
} as const;

function makeIdentity(identityType: "GOAL_ID" | "THREAD_ID" = "GOAL_ID", providerGoalId: string | null = baseBinding.providerGoalId): ProviderExecutionIdentity {
  const identityValue = identityType === "GOAL_ID" ? baseBinding.providerGoalId : baseBinding.providerThreadId;
  const core: Omit<ProviderExecutionIdentity, "collisionGuard"> = {
    contractVersion: 1,
    provider: "codex-app-server",
    identityType,
    identityValue,
    providerNative: true,
    durableReadback: { confirmed: true, source: "PROVIDER_NATIVE", observedAt: "2026-08-25T01:30:00.000Z" },
    objectiveBinding: { objective: "PLANLOOP_PROVIDER_EXECUTION_IDENTITY_MODEL_SUPERSESSION_V1", exact: true },
    lifecycleStateReadback: { state: "ACTIVE", readable: true, observedAt: "2026-08-25T01:30:01.000Z" },
    planloopBinding: { ...baseBinding, providerGoalId },
    authorityRevision: 7,
    attestation: {
      attestationId: "attestation-1",
      evidenceDigest: "c".repeat(64),
      provenance: "PROVIDER_NATIVE_DURABLE_READBACK",
      observedAt: "2026-08-25T01:30:02.000Z",
      expiresAt: "2026-08-25T02:30:02.000Z",
    },
    historyPreservation: { preserved: true, predecessorIdentityDigest: "d".repeat(64) },
    singleWriter: { enforced: true, writerId: "agent-source-writer" },
    gplMa: {
      admitted: true,
      mode: "MULTI_AGENT",
      sourceWriterId: "agent-source-writer",
      reviewerIds: ["agent-contract-reviewer"],
      verifierIds: ["agent-independent-verifier"],
    },
  };
  return {
    ...core,
    collisionGuard: {
      scope: "PROVIDER_EXECUTION_IDENTITY",
      identityKey: providerExecutionIdentityKey(core),
      identityDigest: digestProviderExecutionIdentity(core),
    },
  };
}

describe("ProviderExecutionIdentity contract", () => {
  it("accepts provider-native GOAL_ID and THREAD_ID without conflating them", () => {
    const goalIdentity = parseProviderExecutionIdentity(makeIdentity("GOAL_ID"));
    const threadIdentity = parseProviderExecutionIdentity(makeIdentity("THREAD_ID"));
    expect(goalIdentity.identityValue).toBe(goalIdentity.planloopBinding.providerGoalId);
    expect(threadIdentity.identityValue).toBe(threadIdentity.planloopBinding.providerThreadId);
    expect(threadIdentity.identityValue).not.toBe(threadIdentity.planloopBinding.providerGoalId);
    expect(threadIdentity.identityType).toBe("THREAD_ID");
  });

  it("accepts a provider-native THREAD_ID without an unproven provider Goal ID", () => {
    const identity = parseProviderExecutionIdentity(makeIdentity("THREAD_ID", null));
    expect(identity.planloopBinding.providerGoalId).toBeNull();
    expect(identity.identityValue).toBe(identity.planloopBinding.providerThreadId);
  });

  it("requires a provider Goal ID for GOAL_ID identities", () => {
    expect(() => parseProviderExecutionIdentity(makeIdentity("GOAL_ID", null))).toThrow(/non-null providerGoalId|providerGoalId/i);
    const identity = makeIdentity("GOAL_ID");
    const { providerGoalId: _missing, ...bindingWithoutGoalId } = identity.planloopBinding;
    expect(() => parseProviderExecutionIdentity({ ...identity, planloopBinding: bindingWithoutGoalId })).toThrow(/missing providerGoalId|providerGoalId/i);
  });

  it("rejects a thread identity mapped to the Goal identity field", () => {
    const identity = makeIdentity("THREAD_ID");
    identity.planloopBinding.providerGoalId = identity.identityValue;
    expect(() => parseProviderExecutionIdentity(identity)).toThrow(/distinct|providerGoalId|codexGoalId|digest/i);
  });

  it("rejects unknown fields at every contract boundary", () => {
    expect(() => parseProviderExecutionIdentity({ ...makeIdentity(), codexGoalId: "must-not-exist" })).toThrow();
    expect(() => parseProviderExecutionIdentity({ ...makeIdentity(), planloopBinding: { ...baseBinding, threadId: "transport-only" } })).toThrow();
    expect(() => parseProviderExecutionIdentity({ ...makeIdentity(), objectiveBinding: { objective: "x", exact: true, extra: true } })).toThrow();
    expect(() => parseProviderExecutionIdentity({ ...makeIdentity(), collisionGuard: { ...makeIdentity().collisionGuard, extra: true } })).toThrow();
  });

  it("fails closed for provider-native, objective, lifecycle, authority and attestation violations", () => {
    expect(() => parseProviderExecutionIdentity({ ...makeIdentity(), providerNative: false })).toThrow();
    expect(() => parseProviderExecutionIdentity({ ...makeIdentity(), identityType: "CODEX_THREAD" })).toThrow();
    expect(() => parseProviderExecutionIdentity({ ...makeIdentity(), objectiveBinding: { objective: "different", exact: false } })).toThrow();
    expect(() => parseProviderExecutionIdentity({ ...makeIdentity(), lifecycleStateReadback: { state: "ACTIVE", readable: false, observedAt: "2026-08-25T01:30:01.000Z" } })).toThrow();
    expect(() => parseProviderExecutionIdentity({ ...makeIdentity(), lifecycleStateReadback: { state: "STALE", readable: true, observedAt: "2026-08-25T01:30:01.000Z" } })).toThrow();
    expect(() => parseProviderExecutionIdentity({ ...makeIdentity(), authorityRevision: 0 })).toThrow();
    expect(() => parseProviderExecutionIdentity({ ...makeIdentity(), attestation: { ...makeIdentity().attestation, expiresAt: "2026-08-25T01:00:00.000Z" } })).toThrow();
  });

  it("requires single-writer and GPL-MA source-writer convergence", () => {
    expect(() => parseProviderExecutionIdentity({ ...makeIdentity(), singleWriter: { enforced: true, writerId: "other-writer" } })).toThrow();
    expect(() => parseProviderExecutionIdentity({ ...makeIdentity(), gplMa: { ...makeIdentity().gplMa, sourceWriterId: "other-writer" } })).toThrow();
    expect(() => parseProviderExecutionIdentity({ ...makeIdentity(), gplMa: { ...makeIdentity().gplMa, reviewerIds: [], verifierIds: [] } })).toThrow();
    expect(() => parseProviderExecutionIdentity({ ...makeIdentity(), historyPreservation: { preserved: false, predecessorIdentityDigest: null } })).toThrow();
  });

  it("binds collision identity key and digest to the complete canonical identity", () => {
    const identity = makeIdentity();
    expect(parseProviderExecutionIdentity(identity)).toEqual(identity);
    const threadWithoutGoal = makeIdentity("THREAD_ID", null);
    expect(parseProviderExecutionIdentity(threadWithoutGoal).planloopBinding.providerGoalId).toBeNull();
    expect(() => parseProviderExecutionIdentity({ ...threadWithoutGoal, collisionGuard: { ...threadWithoutGoal.collisionGuard, identityDigest: "e".repeat(64) } })).toThrow();
    const { collisionGuard: _collisionGuard, ...core } = identity;
    expect(digestProviderExecutionIdentity(identity)).toBe(digestProviderExecutionIdentity(core));
    expect(() => parseProviderExecutionIdentity({ ...identity, collisionGuard: { ...identity.collisionGuard, identityKey: "codex-app-server:THREAD_ID:provider-goal-1" } })).toThrow();
    expect(() => parseProviderExecutionIdentity({ ...identity, collisionGuard: { ...identity.collisionGuard, identityDigest: "e".repeat(64) } })).toThrow();
    const { providerThreadId, ...bindingWithoutThreadId } = identity.planloopBinding;
    const reordered = { ...identity, planloopBinding: { ...bindingWithoutThreadId, providerThreadId } };
    expect(parseProviderExecutionIdentity(reordered)).toEqual(identity);
  });
});
