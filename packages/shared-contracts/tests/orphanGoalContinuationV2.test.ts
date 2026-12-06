import { describe, expect, it } from "vitest";
import {
  createOrphanGoalContinuationLineageV2,
  disabledGoalContinuationOrphanAuthorizationV2,
  evaluateGoalContinuationOrphanAuthorizationV2,
  goalContinuationOrphanAuthorizationDigestV2,
  parseGoalContinuationOrphanAuthorizationV2,
  parseOrphanGoalContinuationLineageV2,
  readGoalContinuationOrphanAuthorizationFromGoalContractV2,
  readGoalContinuationOrphanAuthorizationFromScopeV2,
} from "../src/orphanGoalContinuationV2.js";

const authorization = { contractVersion: 2, mode: "SAME_GOAL_ORPHAN_DISPOSITION", expiresAt: "2026-12-06T00:00:00.000Z",
  maxSuccessorJobs: 3, allowedCapabilities: ["AUTO_REPAIR", "LOCAL_SOURCE_WRITE", "TEST_BUILD"] } as const;
const lane = { laneId: "writer:goal", mode: "WRITER", strategyId: "strategy:writer", dependencies: [], scope: ["apps/cloud/src"],
  requiredCapabilities: ["LOCAL_SOURCE_WRITE", "TEST_BUILD"], materialGate: false } as const;

function lineage() {
  return createOrphanGoalContinuationLineageV2({
    rootIntentId: "intent-root", rootIntentRevisionId: "revision-root", rootIntentPayloadDigest: "a".repeat(64),
    predecessorJobId: "job-old", predecessorRunId: "run-old", predecessorLeaseId: "lease-old", predecessorBindingId: "binding-old",
    sourceWriterEpoch: 4, sourceWriterFencingToken: 5, sourceCurrentEpoch: 5, sourceCurrentFencingToken: 6,
    dispositionId: "disposition-old", dispositionDigest: "b".repeat(64), fenceRecoveryId: "recovery-old", fenceEventDigest: "c".repeat(64),
    goalId: "goal-1", sourceGoalVersionId: "goal-version-1", sourceGoalVersion: 1, sourceContractSchemaVersion: 2, sourceGoalVersionDigest: "9".repeat(64),
    goalVersionId: "goal-version-2", goalVersion: 2, contractSchemaVersion: 2, goalVersionDigest: "d".repeat(64), repositoryId: "repo-1",
    successorBindingId: "binding-current", authorityRevision: 5, executionScopeApprovalId: "scope-1", scopeDigest: "e".repeat(64),
      authorizationDigest: goalContinuationOrphanAuthorizationDigestV2(authorization), sourceGraphDigest: "f".repeat(64), dispatchPlan: [lane],
  });
}

describe("Goal Continuation Orphan V2", () => {
  it("defaults absent, V1 and unknown GoalVersion policies to disabled", () => {
    expect(readGoalContinuationOrphanAuthorizationFromGoalContractV2({ verificationPolicy: {} }, 2)).toEqual(disabledGoalContinuationOrphanAuthorizationV2());
    expect(readGoalContinuationOrphanAuthorizationFromGoalContractV2({ verificationPolicy: { orphanContinuationV2: authorization } }, 1)).toEqual(disabledGoalContinuationOrphanAuthorizationV2());
    expect(readGoalContinuationOrphanAuthorizationFromScopeV2({ successorExecutionV1: authorization })).toEqual(disabledGoalContinuationOrphanAuthorizationV2());
  });

  it("requires the exact explicit GoalVersion and Scope policy for same-Goal orphan continuation", () => {
    const parsed = parseGoalContinuationOrphanAuthorizationV2(authorization);
    expect(parsed.mode).toBe("SAME_GOAL_ORPHAN_DISPOSITION");
    expect(readGoalContinuationOrphanAuthorizationFromGoalContractV2({ verificationPolicy: { orphanContinuationV2: authorization } }, 2)).toEqual(parsed);
    expect(readGoalContinuationOrphanAuthorizationFromScopeV2({ orphanContinuationV2: authorization })).toEqual(parsed);
    expect(evaluateGoalContinuationOrphanAuthorizationV2({ authorization: parsed, now: new Date("2026-12-05T00:00:00.000Z"),
      existingSuccessorJobs: 0, approvedRelativePaths: ["apps/cloud/src"], requestedRelativePaths: ["apps/cloud/src/a.ts"],
      requiredCapabilities: ["LOCAL_SOURCE_WRITE", "TEST_BUILD"], materialGate: false, orphanDispositionApplied: true })).toEqual({ state: "AUTHORIZED" });
  });

  it("keeps V1, missing disposition, expired grant, scope expansion and writer lease limits fail-closed", () => {
    const input = { authorization, now: new Date("2026-12-05T00:00:00.000Z"), existingSuccessorJobs: 0,
      approvedRelativePaths: ["apps/cloud/src"], requestedRelativePaths: ["apps/cloud/src/a.ts"], requiredCapabilities: ["LOCAL_SOURCE_WRITE"], materialGate: false, orphanDispositionApplied: true };
    expect(evaluateGoalContinuationOrphanAuthorizationV2({ ...input, authorization: disabledGoalContinuationOrphanAuthorizationV2() })).toEqual({ state: "BLOCKED", reason: "NOT_AUTHORIZED" });
    expect(evaluateGoalContinuationOrphanAuthorizationV2({ ...input, orphanDispositionApplied: false })).toEqual({ state: "BLOCKED", reason: "ORPHAN_DISPOSITION_NOT_APPLIED" });
    expect(evaluateGoalContinuationOrphanAuthorizationV2({ ...input, existingSuccessorJobs: 3 })).toEqual({ state: "BLOCKED", reason: "SUCCESSOR_LIMIT_REACHED" });
    expect(evaluateGoalContinuationOrphanAuthorizationV2({ ...input, requestedRelativePaths: ["outside/a.ts"] })).toEqual({ state: "BLOCKED", reason: "SCOPE_EXPANSION" });
    expect(evaluateGoalContinuationOrphanAuthorizationV2({ ...input, now: new Date("2026-12-07T00:00:00.000Z") })).toEqual({ state: "BLOCKED", reason: "EXPIRED" });
  });

  it("binds a deterministic child identity to the exact disposition and current scope dispatch", () => {
    const value = lineage();
    expect(parseOrphanGoalContinuationLineageV2(value)).toEqual(value);
    expect(lineage().successorIntentId).toBe(value.successorIntentId);
    expect(value.sourceGoalVersionId).toBe("goal-version-1");
    expect(value.goalVersionId).toBe("goal-version-2");
    expect(() => parseOrphanGoalContinuationLineageV2({ ...value, sourceGoalVersion: 2 })).toThrow(/identity digest mismatch/u);
    expect(() => parseOrphanGoalContinuationLineageV2({ ...value, predecessorBindingId: "binding-other" })).toThrow(/digest mismatch|identity mismatch/u);
    expect(() => parseOrphanGoalContinuationLineageV2({ ...value, dispatchPlan: [{ ...lane, materialGate: true }] })).toThrow(/material gate/u);
  });
});
