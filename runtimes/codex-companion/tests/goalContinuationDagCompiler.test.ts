import test from "node:test";
import assert from "node:assert/strict";
import { CONTINUATION_CAPABILITIES } from "../src/continuationEngine.js";
import { compileGoalToContinuationDag, type GoalContinuationDagCompilerInput } from "../src/goalContinuationDagCompiler.js";
import type { TypedExecutionBoundaryV1 } from "@planloop/shared-contracts";

const goalId = "goal-1";
const goalVersionId = "goal-version-1";
const contractDigest = "a".repeat(64);

const contractPayload = {
  objective: "prove one source claim",
  acceptanceClaims: [{ claimId: "claim-1", proposition: "Source behavior matches the requirement.", scope: { repository: "planloop" }, required: true, criticality: "CRITICAL", applicability: "APPLICABLE" }],
  proofObligations: [{ obligationId: "proof-1", claimId: "claim-1", acceptableEvidenceClasses: ["TEST"], freshnessRequirement: { required: true }, independenceRequirement: { required: true }, completenessRequirement: { required: true } }],
  constraints: [], nonGoals: [], stopConditions: ["Stop if authority changes."], verificationPolicy: {},
};

function boundary(overrides: Partial<TypedExecutionBoundaryV1> = {}): TypedExecutionBoundaryV1 {
  return {
    contractVersion: 1,
    goal: { goalId, goalVersionId, goalVersionDigest: contractDigest, contractSchemaVersion: 2 },
    intent: { intentId: "intent-1", revisionId: "intent-revision-1", revisionNumber: 1, state: "INTENT_READY" },
    request: { action: "Verify the source claim", source: "USER", authorityKind: "USER_DELEGATION", authorityRef: "user-delegation:1", admissionDecision: "ADMITTED_TO_EXECUTION_LANE", materialGate: "NONE" },
    executionClass: "WRITER",
    reviewDepth: "DEEP",
    deliverable: "A verified local change.",
    sourceOfTruthPolicy: "LIVE_REPOSITORY_WITH_BOUND_GOAL",
    scope: ["src/"],
    mutationAllowed: true,
    materialActionAllowed: false,
    stopConditions: ["Stop if authority changes."],
    executionAuthorized: false,
    ...overrides,
  };
}

function coverage(overrides: Partial<GoalContinuationDagCompilerInput["coverage"]> = {}): GoalContinuationDagCompilerInput["coverage"] {
  return {
    coverageNumerator: 1,
    coverageDenominator: 1,
    coverageRatio: 1,
    coverageState: "COMPLETE",
    unresolvedRequiredClaimIds: [],
    conflictedRequiredClaimIds: [],
    requiredObligationCount: 1,
    satisfiedObligationCount: 1,
    obligationCoverageRatio: 1,
    unresolvedObligationIds: [],
    conflictedCriticalClaimIds: [],
    closureCoverageState: "COMPLETE",
    ...overrides,
  };
}

function base(overrides: Partial<GoalContinuationDagCompilerInput> = {}): GoalContinuationDagCompilerInput {
  return {
    boundary: boundary(),
    goalVersion: { goalId, goalVersionId, contractDigest, contractSchemaVersion: 2 },
    contractPayload,
    coverageIdentity: { goalVersionId, goalVersionDigest: contractDigest, semanticRevision: 3 },
    coverage: coverage(),
    claimBindings: [{ contractClaimId: "claim-1", persistedClaimId: "db-claim-1" }],
    obligationEvidence: [{
      obligationId: "proof-1",
      contractClaimId: "claim-1",
      persistedClaimId: "db-claim-1",
      evidenceItemId: "evidence-1",
      evidenceDigest: "b".repeat(64),
      verificationId: "verification-1",
      verificationClaimId: "db-claim-1",
      verificationEvidenceItemIds: ["evidence-1"],
      verificationObligationIds: ["proof-1"],
      verificationDigest: "c".repeat(64),
      latestForClaim: true,
      applicability: { applicability: "REUSABLE", reasons: ["DECLARED_DEPENDENCIES_MATCH"], contentDigest: "d".repeat(64) },
    }],
    repairableClaimIds: ["db-claim-1"],
    authority: {
      valid: true,
      authorityRevision: 8,
      sourceWriterId: "writer-1",
      allowedScope: ["src/"],
      allowedCapabilities: [...CONTINUATION_CAPABILITIES],
      materialOperation: null,
    },
    ...overrides,
  };
}

test("reusable, current, obligation-bound evidence removes duplicate verifier work", () => {
  const result = compileGoalToContinuationDag(base());

  assert.equal(result.state, "COMPILED");
  assert.deepEqual(result.lanes.map((lane) => lane.mode), ["READONLY"]);
  assert.deepEqual(result.evidenceReuseEliminations.map((proof) => proof.obligationId), ["proof-1"]);
  assert.equal(result.evidenceReuseEliminations[0].applicabilityDigest, "d".repeat(64));
  assert.deepEqual(result.writerPolicy, { maxActiveWriters: 1, singleWriterEnforced: true, sourceWriterId: "writer-1" });
});

test("stale or unresolved proof evidence never eliminates verifier work", () => {
  const stale = base({
    obligationEvidence: [{ ...base().obligationEvidence[0], applicability: { applicability: "STALE", reasons: ["HEAD_CHANGED"], contentDigest: "e".repeat(64) } }],
  });
  const wrongVerificationLink = base({
    obligationEvidence: [{ ...base().obligationEvidence[0], verificationEvidenceItemIds: [] }],
  });
  const unresolved = base({ coverage: coverage({ unresolvedObligationIds: ["proof-1"], closureCoverageState: "PARTIAL", satisfiedObligationCount: 0, obligationCoverageRatio: 0 }) });

  for (const input of [stale, wrongVerificationLink, unresolved]) {
    const result = compileGoalToContinuationDag(input);
    assert.equal(result.evidenceReuseEliminations.length, 0);
    assert.ok(result.lanes.some((lane) => lane.mode === "VERIFIER" && lane.status === "READY"));
  }
});

test("incomplete coverage emits one writer lane behind all READY read and verifier prerequisites", () => {
  const result = compileGoalToContinuationDag(base({
    coverage: coverage({ coverageState: "PARTIAL", closureCoverageState: "PARTIAL", unresolvedRequiredClaimIds: ["db-claim-1"], unresolvedObligationIds: ["proof-1"], coverageNumerator: 0, coverageRatio: 0, satisfiedObligationCount: 0, obligationCoverageRatio: 0 }),
    obligationEvidence: [{ ...base().obligationEvidence[0], applicability: { applicability: "STALE", reasons: ["HEAD_CHANGED"], contentDigest: "e".repeat(64) } }],
    authority: { ...base().authority, materialOperation: "DEPLOY" },
    boundary: boundary({ materialActionAllowed: true }),
  }));
  const writer = result.lanes.find((lane) => lane.mode === "WRITER");

  assert.equal(result.state, "COMPILED");
  assert.equal(result.lanes.filter((lane) => lane.mode === "WRITER" || lane.mode === "REPAIR").length, 1);
  assert.equal(writer?.materialGate, true);
  assert.deepEqual(new Set(writer?.dependencies), new Set(result.lanes.filter((lane) => lane.mode !== "WRITER" && lane.mode !== "REPAIR").map((lane) => lane.laneId)));
});

test("a blocked lane stays local while other lanes remain READY", () => {
  const result = compileGoalToContinuationDag(base({
    authority: { ...base().authority, allowedCapabilities: ["INDEPENDENT_VERIFIER"] },
  }));
  const read = result.lanes.find((lane) => lane.mode === "READONLY");

  assert.equal(result.state, "COMPILED");
  assert.equal(read?.status, "BLOCKED");
  assert.deepEqual(result.laneBlockers[read!.laneId], ["REQUIRED_CAPABILITY_UNAVAILABLE"]);
});

test("rejects coverage readback from a different GoalVersion", () => {
  const result = compileGoalToContinuationDag(base({
    coverageIdentity: { goalVersionId: "other-version", goalVersionDigest: contractDigest, semanticRevision: 3 },
  }));
  assert.equal(result.state, "NOT_PROVEN");
  assert.deepEqual(result.blockers, ["GOAL_VERSION_BOUNDARY_MISMATCH"]);
});
