import { describe, expect, it } from "vitest";
import {
  createGoalContinuationSuccessorLineageV1,
  disabledGoalContinuationSuccessorAuthorizationV1,
  goalContinuationSuccessorAuthorizationDigestV1,
  goalContinuationSuccessorPlanDigestV1,
  evaluateGoalContinuationSuccessorAuthorizationV1,
  parseGoalContinuationSuccessorAuthorizationV1,
  parseGoalContinuationSuccessorLineageV1,
  readGoalContinuationSuccessorAuthorizationFromGoalContractV1,
  readGoalContinuationSuccessorAuthorizationV1,
  type GoalContinuationSuccessorDispatchIdentityInputV1,
} from "../src/goalContinuationSuccessorV1.js";

const authorization = {
  contractVersion: 1,
  mode: "SAME_GOAL_BOUNDED",
  expiresAt: "2026-12-01T00:00:00.000Z",
  maxSuccessorJobs: 12,
  allowedCapabilities: ["AUTO_REPAIR", "LOCAL_SOURCE_WRITE", "TEST_BUILD"],
} as const;

const dispatchInput: GoalContinuationSuccessorDispatchIdentityInputV1 = {
  rootIntentId: "intent-root",
  rootIntentRevisionId: "revision-root-1",
  rootIntentPayloadDigest: "a".repeat(64),
  predecessorJobId: "job-predecessor",
  predecessorRunId: "run-predecessor",
  predecessorTerminalProofDigest: "b".repeat(64),
  goalId: "goal-1",
  goalVersionId: "goal-version-1",
  goalVersionDigest: "c".repeat(64),
  repositoryId: "repository-1",
  repositoryBindingId: "binding-1",
  authorityRevision: 7,
  executionScopeApprovalId: "scope-approval-1",
  scopeDigest: "d".repeat(64),
  authorizationDigest: goalContinuationSuccessorAuthorizationDigestV1(authorization),
  sourceGraphDigest: "f".repeat(64),
  dispatchPlan: [{ laneId: "writer:goal", mode: "WRITER", strategyId: "strategy:writer", dependencies: [], scope: ["src"], requiredCapabilities: ["LOCAL_SOURCE_WRITE", "TEST_BUILD"], materialGate: false }],
};

describe("Goal Continuation Successor V1", () => {
  it("defaults missing historical policy to disabled", () => {
    expect(readGoalContinuationSuccessorAuthorizationV1({ action: "test" })).toEqual(disabledGoalContinuationSuccessorAuthorizationV1());
    expect(readGoalContinuationSuccessorAuthorizationFromGoalContractV1({ verificationPolicy: {} })).toEqual(disabledGoalContinuationSuccessorAuthorizationV1());
    expect(readGoalContinuationSuccessorAuthorizationFromGoalContractV1({ verificationPolicy: { successorExecutionV1: authorization } }, 2)).toEqual(parseGoalContinuationSuccessorAuthorizationV1(authorization));
    expect(readGoalContinuationSuccessorAuthorizationFromGoalContractV1({ verificationPolicy: { successorExecutionV1: authorization } }, 1)).toEqual(disabledGoalContinuationSuccessorAuthorizationV1());
    expect(readGoalContinuationSuccessorAuthorizationFromGoalContractV1({ verificationPolicy: { successorExecutionV1: authorization } }, 3)).toEqual(disabledGoalContinuationSuccessorAuthorizationV1());
  });

  it("parses a bounded explicit grant and hashes its canonical meaning", () => {
    const parsed = parseGoalContinuationSuccessorAuthorizationV1(authorization);
    expect(parsed).toEqual({ ...authorization, allowedCapabilities: ["AUTO_REPAIR", "LOCAL_SOURCE_WRITE", "TEST_BUILD"] });
    expect(goalContinuationSuccessorAuthorizationDigestV1(authorization)).toBe(goalContinuationSuccessorAuthorizationDigestV1({
      ...authorization,
      allowedCapabilities: ["TEST_BUILD", "AUTO_REPAIR", "LOCAL_SOURCE_WRITE"],
    }));
    expect(readGoalContinuationSuccessorAuthorizationV1({ action: "test", successorExecutionV1: authorization })).toEqual(parsed);
  });

  it("allows only a fresh successor inside the current path and capability envelope", () => {
    expect(evaluateGoalContinuationSuccessorAuthorizationV1({
      authorization,
      now: new Date("2026-11-13T00:00:00.000Z"),
      existingSuccessorJobs: 2,
      approvedRelativePaths: ["apps/cloud/src", "packages/shared-contracts"],
      requestedRelativePaths: ["apps/cloud/src/goalService.ts"],
      requiredCapabilities: ["LOCAL_SOURCE_WRITE", "TEST_BUILD"],
      materialGate: false,
      predecessorLeaseStatus: "RELEASED",
    })).toEqual({ state: "AUTHORIZED" });
  });

  it.each([
    [{ ...authorization, mode: "DISABLED", expiresAt: null, maxSuccessorJobs: null, allowedCapabilities: [] }, 0, ["apps/cloud/src/a.ts"], ["LOCAL_SOURCE_WRITE"], "NOT_AUTHORIZED"],
    [authorization, 12, ["apps/cloud/src/a.ts"], ["LOCAL_SOURCE_WRITE"], "SUCCESSOR_LIMIT_REACHED"],
    [authorization, 0, ["apps/cloud/src/a.ts"], ["DEPLOY"], "CAPABILITY_EXPANSION"],
    [authorization, 0, ["outside/a.ts"], ["LOCAL_SOURCE_WRITE"], "SCOPE_EXPANSION"],
    [authorization, 0, ["apps/cloud/src/../outside.ts"], ["LOCAL_SOURCE_WRITE"], "SCOPE_EXPANSION"],
  ] as const)("blocks disabled, exhausted, expanded, or unsafe successor requests", (grant, existingSuccessorJobs, requestedRelativePaths, requiredCapabilities, reason) => {
    expect(evaluateGoalContinuationSuccessorAuthorizationV1({
      authorization: grant,
      now: new Date("2026-11-13T00:00:00.000Z"),
      existingSuccessorJobs,
      approvedRelativePaths: ["apps/cloud/src"],
      requestedRelativePaths,
      requiredCapabilities,
      materialGate: false,
      predecessorLeaseStatus: "RELEASED",
    })).toEqual({ state: "BLOCKED", reason });
  });

  it("keeps material operations behind the existing human gate", () => {
    expect(evaluateGoalContinuationSuccessorAuthorizationV1({
      authorization,
      now: new Date("2026-11-13T00:00:00.000Z"),
      existingSuccessorJobs: 0,
      approvedRelativePaths: ["apps/cloud/src"],
      requestedRelativePaths: ["apps/cloud/src/a.ts"],
      requiredCapabilities: ["LOCAL_SOURCE_WRITE"],
      materialGate: true,
      predecessorLeaseStatus: "RELEASED",
    })).toEqual({ state: "BLOCKED", reason: "MATERIAL_GATE_REQUIRED" });
  });

  it("blocks an expired grant without consuming successor capacity", () => {
    expect(evaluateGoalContinuationSuccessorAuthorizationV1({
      authorization: { ...authorization, expiresAt: "2026-11-12T23:59:59.000Z" },
      now: new Date("2026-11-13T00:00:00.000Z"),
      existingSuccessorJobs: 0,
      approvedRelativePaths: ["apps/cloud/src"],
      requestedRelativePaths: ["apps/cloud/src/a.ts"],
      requiredCapabilities: ["LOCAL_SOURCE_WRITE"],
      materialGate: false,
      predecessorLeaseStatus: "RELEASED",
    })).toEqual({ state: "BLOCKED", reason: "EXPIRED" });
  });

  it.each(["ACTIVE", "FENCED", "UNKNOWN"] as const)("blocks a successor while predecessor lease state is %s", predecessorLeaseStatus => {
    expect(evaluateGoalContinuationSuccessorAuthorizationV1({
      authorization,
      now: new Date("2026-11-13T00:00:00.000Z"),
      existingSuccessorJobs: 0,
      approvedRelativePaths: ["apps/cloud/src"],
      requestedRelativePaths: ["apps/cloud/src/a.ts"],
      requiredCapabilities: ["LOCAL_SOURCE_WRITE"],
      materialGate: false,
      predecessorLeaseStatus,
    })).toEqual({ state: "BLOCKED", reason: "PREDECESSOR_LEASE_NOT_CLOSED" });
  });

  it.each([
    { ...authorization, mode: "SAME_GOAL_BOUNDED", expiresAt: "not-a-date" },
    { ...authorization, maxSuccessorJobs: 0 },
    { ...authorization, allowedCapabilities: ["LOCAL_SOURCE_WRITE", "LOCAL_SOURCE_WRITE"] },
    { ...authorization, allowedCapabilities: ["UNRECOGNIZED_CAPABILITY"] },
    { ...authorization, extraAuthority: true },
  ])("rejects malformed or expanded authorization records", value => {
    expect(() => parseGoalContinuationSuccessorAuthorizationV1(value)).toThrow();
  });

  it("derives the same server-owned successor Intent ID for duplicate terminal wakeups", () => {
    const first = createGoalContinuationSuccessorLineageV1(dispatchInput);
    const retry = createGoalContinuationSuccessorLineageV1({ ...dispatchInput });
    expect(retry).toEqual(first);
    expect(first.successorIntentId).toMatch(/^successor-v1-[a-f0-9]{64}$/u);
    expect(parseGoalContinuationSuccessorLineageV1(JSON.parse(JSON.stringify(first)))).toEqual(first);
  });

  it.each([
    { ...dispatchInput, predecessorTerminalProofDigest: "f".repeat(64) },
    { ...dispatchInput, predecessorJobId: "job-predecessor-2" },
    { ...dispatchInput, goalVersionId: "goal-version-2" },
  ])("changes the successor identity when its terminal or GoalVersion changes", changed => {
    expect(createGoalContinuationSuccessorLineageV1(changed).successorIntentId)
      .not.toBe(createGoalContinuationSuccessorLineageV1(dispatchInput).successorIntentId);
  });

  it.each([
    { ...dispatchInput, goalVersionDigest: "f".repeat(64) },
    { ...dispatchInput, repositoryBindingId: "binding-2" },
    { ...dispatchInput, scopeDigest: "f".repeat(64) },
    { ...dispatchInput, authorityRevision: 8 },
  ])("keeps the terminal key stable while binding authority changes into dispatch content", changed => {
    const original = createGoalContinuationSuccessorLineageV1(dispatchInput);
    const changedLineage = createGoalContinuationSuccessorLineageV1(changed);
    expect(changedLineage.successorIntentId).toBe(original.successorIntentId);
    expect(changedLineage.dispatchDigest).not.toBe(original.dispatchDigest);
  });

  it("keeps one successor Intent identity when a fresh READY plan changes for the same terminal", () => {
    const first = createGoalContinuationSuccessorLineageV1(dispatchInput);
    const changedPlan = createGoalContinuationSuccessorLineageV1({
      ...dispatchInput,
      dispatchPlan: [{ laneId: "verify:goal", mode: "VERIFIER", strategyId: "strategy:verify", dependencies: [], scope: ["src"], requiredCapabilities: ["LOCAL_REPO_READONLY", "INDEPENDENT_VERIFIER"], materialGate: false }],
    });
    expect(changedPlan.successorIntentId).toBe(first.successorIntentId);
    expect(changedPlan.dispatchPlanDigest).not.toBe(first.dispatchPlanDigest);
    expect(changedPlan.dispatchDigest).not.toBe(first.dispatchDigest);
  });

  it("keeps the terminal idempotency key stable when the authoritative graph changes", () => {
    const first = createGoalContinuationSuccessorLineageV1(dispatchInput);
    const refreshed = createGoalContinuationSuccessorLineageV1({ ...dispatchInput, sourceGraphDigest: "1".repeat(64) });
    expect(refreshed.successorIntentId).toBe(first.successorIntentId);
    expect(refreshed.dispatchDigest).not.toBe(first.dispatchDigest);
  });

  it("canonicalizes the READY plan set and rejects duplicate lane identities", () => {
    const forward = [
      { laneId: "verify-api", mode: "VERIFIER", strategyId: "strategy-api", dependencies: [], scope: ["src/api"], requiredCapabilities: ["LOCAL_REPO_READONLY", "INDEPENDENT_VERIFIER"], materialGate: false },
      { laneId: "verify-ui", mode: "VERIFIER", strategyId: "strategy-ui", dependencies: [], scope: ["src/ui"], requiredCapabilities: ["LOCAL_REPO_READONLY", "INDEPENDENT_VERIFIER"], materialGate: false },
    ] as const;
    expect(goalContinuationSuccessorPlanDigestV1(forward)).toBe(goalContinuationSuccessorPlanDigestV1([...forward].reverse()));
    expect(() => goalContinuationSuccessorPlanDigestV1([forward[0], forward[0]])).toThrow(/duplicate lanes/);
  });

  it("keeps missing READONLY strategy identity explicit and refuses an unmapped verifier", () => {
    const lane = { laneId: "readonly:claim", mode: "READONLY", strategyId: null, dependencies: [], scope: ["src"], requiredCapabilities: ["LOCAL_REPO_READONLY"], materialGate: false };
    expect(goalContinuationSuccessorPlanDigestV1([lane])).toMatch(/^[a-f0-9]{64}$/u);
    expect(() => goalContinuationSuccessorPlanDigestV1([{ ...lane, laneId: "verifier:claim", mode: "VERIFIER" }])).toThrow(/strategyId/);
  });

  it("rejects a forged dispatch digest or a caller-selected successor Intent ID", () => {
    const lineage = createGoalContinuationSuccessorLineageV1(dispatchInput);
    expect(() => parseGoalContinuationSuccessorLineageV1({ ...lineage, successorIdentityDigest: "f".repeat(64) })).toThrow(/derived identity mismatch/);
    expect(() => parseGoalContinuationSuccessorLineageV1({ ...lineage, dispatchPlanDigest: "f".repeat(64) })).toThrow(/derived identity mismatch/);
    expect(() => parseGoalContinuationSuccessorLineageV1({ ...lineage, dispatchDigest: "f".repeat(64) })).toThrow(/derived identity mismatch/);
    expect(() => parseGoalContinuationSuccessorLineageV1({ ...lineage, successorIntentId: "caller-chosen" })).toThrow(/derived identity mismatch/);
  });
});
