import { describe, expect, it } from "vitest";
import {
  convergeGoalScopedGovernance,
  type EngineeringRealityGovernanceProjection,
  type GoalClaimCoverageProjection,
  type RequiredContradictionSearchEvaluation,
  type GoalScopedGovernanceConvergenceInput,
} from "../src/index.js";

const goalId = "goal-1";
const goalVersionId = "goal-version-1";
const digest = "a".repeat(64);

function coverage(overrides: Partial<GoalClaimCoverageProjection> = {}): GoalClaimCoverageProjection {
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

function governance(claimId: string, state: "PROVEN" | "PARTIAL" | "NOT_PROVEN" | "CONFLICTED" = "PROVEN") {
  return {
    contractVersion: 1,
    state,
    claimReconciliation: {
      contractVersion: 1,
      claim: { claimId, domain: "REPOSITORY", kind: "IMPLEMENTATION", subject: "source state", goalId, goalVersionId, repositoryBindingId: "repo-1" },
      state,
      selectedEvidenceId: "evidence-1",
      activeEvidenceIds: ["evidence-1"],
      supersededEvidenceIds: [],
      reasons: [],
      contentDigest: digest,
    },
    repositoryLifecycle: null,
    blockers: [],
    nextAction: "CONTINUE_ALLOWED",
    projectionAuthority: { canGrantExecution: false },
    contentDigest: digest,
  } as unknown as EngineeringRealityGovernanceProjection;
}

function input(overrides: Partial<GoalScopedGovernanceConvergenceInput> = {}): GoalScopedGovernanceConvergenceInput {
  return {
    goalId,
    goalVersionId,
    goalVersionDigest: digest,
    semanticRevision: 3,
    claims: [{
      claimId: "claim-1",
      required: true,
      criticality: "CRITICAL",
      applicability: "APPLICABLE",
      governance: governance("claim-1"),
      evidenceApplicability: "REUSABLE",
    }],
    coverage: coverage(),
    requiredContradictionSearches: [],
    contradictionSearchEvaluations: [],
    ...overrides,
  };
}

describe("Goal-scoped governance convergence", () => {
  it("proves only when claim governance, reusable evidence, coverage, and declared searches all agree", () => {
    expect(convergeGoalScopedGovernance(input())).toMatchObject({
      state: "PROVEN",
      goalId,
      goalVersionId,
      semanticRevision: 3,
      projectionAuthority: { canGrantExecution: false },
      blockers: [],
    });
  });

  it("rejects cross-claim governance substitution and non-reusable evidence", () => {
    const projection = convergeGoalScopedGovernance(input({
      claims: [{
        claimId: "claim-1",
        required: true,
        criticality: "CRITICAL",
        applicability: "APPLICABLE",
        governance: governance("claim-2"),
        evidenceApplicability: "STALE",
      }],
    }));

    expect(projection.state).not.toBe("PROVEN");
    expect(projection.blockers).toContain("CROSS_CLAIM_GOVERNANCE_MISMATCH");
    expect(projection.unresolvedClaimIds).toContain("claim-1");
  });

  it("keeps missing required contradiction proof unproven and a found contradiction conflicted", () => {
    const requirement = { requirementId: "search-1", claimId: "claim-1", surfaceId: "repo:src/", strategyId: "search-v1" };
    const missing = convergeGoalScopedGovernance(input({ requiredContradictionSearches: [requirement] }));
    expect(missing.state).toBe("PARTIAL");
    expect(missing.unresolvedSearchRequirementIds).toEqual(["search-1"]);

    const found = {
      requirement,
      state: "FOUND_CONTRADICTION",
      reason: "MATCHED_REQUIREMENT_AND_SOURCE",
      proof: null,
    } as unknown as RequiredContradictionSearchEvaluation;
    const conflicted = convergeGoalScopedGovernance(input({
      requiredContradictionSearches: [requirement],
      contradictionSearchEvaluations: [found],
    }));
    expect(conflicted.state).toBe("CONFLICTED");
    expect(conflicted.conflictedClaimIds).toEqual(["claim-1"]);
  });

  it("does not promote conflicted Goal claim coverage", () => {
    expect(convergeGoalScopedGovernance(input({
      coverage: coverage({ closureCoverageState: "CONFLICTED", conflictedCriticalClaimIds: ["claim-1"] }),
    }))).toMatchObject({ state: "CONFLICTED", conflictedClaimIds: ["claim-1"] });
  });
});
