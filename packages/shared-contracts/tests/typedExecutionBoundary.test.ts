import { describe, expect, it } from "vitest";
import {
  admitExecutionRequest,
  createTypedExecutionBoundaryV1,
  type EngineeringIntent,
} from "../src/index.js";

const goal = {
  goalId: "goal-1",
  goalVersionId: "goal-version-1",
  goalVersionDigest: "a".repeat(64),
  contractSchemaVersion: 2,
  contractPayload: {
    objective: "ship a verified change",
    acceptanceClaims: [{ claimId: "claim-1", proposition: "The change is correct.", scope: { repository: "planloop" }, required: true, criticality: "CRITICAL", applicability: "APPLICABLE" }],
    proofObligations: [{ obligationId: "proof-1", claimId: "claim-1", acceptableEvidenceClasses: ["TEST"], freshnessRequirement: { required: true }, independenceRequirement: { required: true }, completenessRequirement: { required: true } }],
    constraints: [], nonGoals: [], stopConditions: ["Stop if the bound GoalVersion changes."], verificationPolicy: {},
  },
};

const intent = {
  state: "INTENT_READY",
  intentId: "intent-1",
  revisionIdentity: { revisionId: "intent-revision-2", revisionNumber: 2, reason: "EXECUTION_IMPLEMENTATION_DEFECT" },
} as unknown as EngineeringIntent;

const request = {
  goal: goal.goalId,
  action: "Implement the requested typed contract",
  scope: ["packages/shared-contracts/src"],
  source: "USER" as const,
  authority: { kind: "USER_DELEGATION" as const, verified: true as const, authorityRef: "user-delegation:1" },
  directiveText: "Please implement this bounded request.",
  untrustedContext: "Bearer secret-must-not-be-copied",
  materialGate: "NONE" as const,
};

describe("typed execution boundary v1", () => {
  it("binds an INTENT_READY request to exact GoalVersion identity without granting execution", () => {
    const result = createTypedExecutionBoundaryV1({
      goal,
      intent,
      admissionInput: request,
      admission: admitExecutionRequest(request),
      execution: {
        executionClass: "READONLY",
        reviewDepth: "STANDARD",
        deliverable: "A source-backed implementation and targeted verification report.",
        sourceOfTruthPolicy: "LIVE_REPOSITORY_WITH_BOUND_GOAL",
        mutationAllowed: false,
        materialActionAllowed: false,
      },
    });

    expect(result).toMatchObject({
      contractVersion: 1,
      goal: { goalId: goal.goalId, goalVersionId: goal.goalVersionId, contractSchemaVersion: 2 },
      intent: { intentId: "intent-1", revisionId: "intent-revision-2", revisionNumber: 2, state: "INTENT_READY" },
      executionClass: "READONLY",
      scope: request.scope,
      stopConditions: goal.contractPayload.stopConditions,
      executionAuthorized: false,
    });
    expect(JSON.stringify(result)).not.toContain("Bearer secret-must-not-be-copied");
  });

  it("rejects stale or non-ready intent, Goal mismatch, blocked admission, and incoherent mutation scope", () => {
    const base = {
      goal,
      intent,
      admissionInput: request,
      admission: admitExecutionRequest(request),
      execution: {
        executionClass: "WRITER" as const,
        reviewDepth: "DEEP" as const,
        deliverable: "A code change.",
        sourceOfTruthPolicy: "LIVE_REPOSITORY_WITH_BOUND_GOAL" as const,
        mutationAllowed: true,
        materialActionAllowed: false,
      },
    };

    expect(() => createTypedExecutionBoundaryV1({ ...base, goal: { ...goal, goalVersionDigest: "stale" } })).toThrow(/GoalContractV2 identity/);
    expect(() => createTypedExecutionBoundaryV1({ ...base, admissionInput: { ...request, goal: "another-goal" } })).toThrow(/does not match/);
    expect(() => createTypedExecutionBoundaryV1({ ...base, admission: { ...base.admission, decision: "BLOCKED_BY_MATERIAL_GATE" } })).toThrow(/admission result/);
    expect(() => createTypedExecutionBoundaryV1({ ...base, execution: { ...base.execution, mutationAllowed: false } })).toThrow(/mutation boundary/);
    expect(() => createTypedExecutionBoundaryV1({ ...base, intent: { ...intent, state: "INTENT_DRAFT" } as EngineeringIntent })).toThrow(/INTENT_READY/);
  });
});
