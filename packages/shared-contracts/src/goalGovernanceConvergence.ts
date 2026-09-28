import type { GoalClaimCoverageProjection } from "./claimEvidence.js";
import type { ContradictionSearchRequirement, RequiredContradictionSearchEvaluation } from "./contradictionSearchProof.js";
import type { EngineeringEvidenceApplicability } from "./engineeringContextReconciliation.js";
import type { EngineeringRealityGovernanceProjection } from "./engineeringRealityGovernance.js";
import type { GoalClaimApplicability, GoalClaimCriticality } from "./goalContractV2.js";

export interface GoalScopedClaimGovernanceInput {
  /** Stable Claim key from the exact GoalContractV2 acceptance claim. */
  claimId: string;
  required: boolean;
  criticality: GoalClaimCriticality;
  applicability: GoalClaimApplicability;
  /** Result of the existing strict single-claim reconciler. */
  governance: EngineeringRealityGovernanceProjection | null;
  /** Current dependency-aware applicability result for the proof evidence. */
  evidenceApplicability: EngineeringEvidenceApplicability | null;
}

export interface GoalScopedGovernanceConvergenceInput {
  goalId: string;
  goalVersionId: string;
  goalVersionDigest: string;
  semanticRevision: number;
  claims: readonly GoalScopedClaimGovernanceInput[];
  coverage: GoalClaimCoverageProjection;
  requiredContradictionSearches: readonly ContradictionSearchRequirement[];
  contradictionSearchEvaluations: readonly RequiredContradictionSearchEvaluation[];
}

export interface GoalScopedGovernanceConvergenceProjection {
  state: "PROVEN" | "PARTIAL" | "NOT_PROVEN" | "CONFLICTED";
  goalId: string;
  goalVersionId: string;
  goalVersionDigest: string;
  semanticRevision: number;
  coverage: GoalClaimCoverageProjection;
  unresolvedClaimIds: readonly string[];
  conflictedClaimIds: readonly string[];
  unresolvedSearchRequirementIds: readonly string[];
  conflictedSearchRequirementIds: readonly string[];
  blockers: readonly string[];
  projectionAuthority: { readonly canGrantExecution: false };
}

const SHA256 = /^[a-f0-9]{64}$/i;

/**
 * Goal-scoped aggregation over already-reconciled per-claim facts. It does not
 * weaken reconcileEngineeringClaim or infer authority from a projection.
 */
export function convergeGoalScopedGovernance(
  input: GoalScopedGovernanceConvergenceInput,
): GoalScopedGovernanceConvergenceProjection {
  const blockers = new Set<string>();
  const unresolvedClaimIds = new Set<string>();
  const conflictedClaimIds = new Set<string>();
  const unresolvedSearchRequirementIds = new Set<string>();
  const conflictedSearchRequirementIds = new Set<string>();

  if (!input.goalId || !input.goalVersionId || !SHA256.test(input.goalVersionDigest)
    || !Number.isSafeInteger(input.semanticRevision) || input.semanticRevision < 0) {
    blockers.add("GOAL_SNAPSHOT_IDENTITY_INVALID");
  }

  const claimCounts = new Map<string, number>();
  for (const claim of input.claims) claimCounts.set(claim.claimId, (claimCounts.get(claim.claimId) ?? 0) + 1);
  for (const claim of input.claims) {
    if (!claim.claimId || claimCounts.get(claim.claimId) !== 1) {
      blockers.add("DUPLICATE_OR_EMPTY_GOAL_CLAIM_ID");
      if (claim.claimId) unresolvedClaimIds.add(claim.claimId);
      continue;
    }
    if (claim.applicability !== "APPLICABLE" || (!claim.required && claim.criticality !== "CRITICAL")) continue;

    const governance = claim.governance;
    if (!governance?.claimReconciliation) {
      unresolvedClaimIds.add(claim.claimId);
      blockers.add("REQUIRED_CLAIM_GOVERNANCE_MISSING");
      continue;
    }
    if (governance.claimReconciliation.claim.claimId !== claim.claimId
      || governance.claimReconciliation.claim.goalId !== input.goalId
      || governance.claimReconciliation.claim.goalVersionId !== input.goalVersionId) {
      unresolvedClaimIds.add(claim.claimId);
      blockers.add("CROSS_CLAIM_GOVERNANCE_MISMATCH");
      continue;
    }
    if (governance.state === "CONFLICTED" || governance.claimReconciliation.state === "CONFLICTED") {
      conflictedClaimIds.add(claim.claimId);
      blockers.add("REQUIRED_CLAIM_GOVERNANCE_CONFLICT");
      continue;
    }
    if (governance.state !== "PROVEN" || governance.claimReconciliation.state !== "PROVEN") {
      unresolvedClaimIds.add(claim.claimId);
      blockers.add("REQUIRED_CLAIM_GOVERNANCE_NOT_PROVEN");
      continue;
    }
    if (claim.evidenceApplicability !== "REUSABLE") {
      unresolvedClaimIds.add(claim.claimId);
      blockers.add(claim.evidenceApplicability === null
        ? "REQUIRED_CLAIM_EVIDENCE_APPLICABILITY_MISSING"
        : `REQUIRED_CLAIM_EVIDENCE_${claim.evidenceApplicability}`);
    }
  }

  const requiredIds = new Set<string>();
  for (const requirement of input.requiredContradictionSearches) {
    if (!requirement.requirementId || requiredIds.has(requirement.requirementId)) {
      blockers.add("DUPLICATE_OR_EMPTY_SEARCH_REQUIREMENT_ID");
      continue;
    }
    requiredIds.add(requirement.requirementId);
    const matches = input.contradictionSearchEvaluations.filter((evaluation) =>
      evaluation.requirement.requirementId === requirement.requirementId,
    );
    if (matches.length !== 1) {
      unresolvedSearchRequirementIds.add(requirement.requirementId);
      blockers.add(matches.length === 0 ? "REQUIRED_CONTRADICTION_SEARCH_MISSING" : "DUPLICATE_CONTRADICTION_SEARCH_PROOFS");
      continue;
    }
    const evaluation = matches[0];
    if (evaluation.requirement.claimId !== requirement.claimId
      || evaluation.requirement.surfaceId !== requirement.surfaceId
      || evaluation.requirement.strategyId !== requirement.strategyId) {
      unresolvedSearchRequirementIds.add(requirement.requirementId);
      blockers.add("CONTRADICTION_SEARCH_REQUIREMENT_MISMATCH");
    } else if (evaluation.state === "FOUND_CONTRADICTION") {
      conflictedSearchRequirementIds.add(requirement.requirementId);
      conflictedClaimIds.add(requirement.claimId);
      blockers.add("REQUIRED_CONTRADICTION_FOUND");
    } else if (evaluation.state !== "NO_CONTRADICTION_FOUND_WITHIN_DECLARED_SURFACE") {
      unresolvedSearchRequirementIds.add(requirement.requirementId);
      blockers.add("REQUIRED_CONTRADICTION_SEARCH_NOT_PROVEN");
    }
  }

  for (const evaluation of input.contradictionSearchEvaluations) {
    if (!requiredIds.has(evaluation.requirement.requirementId)) blockers.add("UNDECLARED_CONTRADICTION_SEARCH_EVALUATION");
  }

  if (input.coverage.closureCoverageState === "CONFLICTED"
    || input.coverage.conflictedRequiredClaimIds.length > 0
    || input.coverage.conflictedCriticalClaimIds.length > 0) {
    blockers.add("GOAL_CLAIM_COVERAGE_CONFLICTED");
    for (const claimId of [...input.coverage.conflictedRequiredClaimIds, ...input.coverage.conflictedCriticalClaimIds]) conflictedClaimIds.add(claimId);
  } else if (input.coverage.closureCoverageState !== "COMPLETE") {
    blockers.add("GOAL_CLAIM_COVERAGE_INCOMPLETE");
    for (const claimId of input.coverage.unresolvedRequiredClaimIds) unresolvedClaimIds.add(claimId);
  }

  const state = conflictedClaimIds.size > 0 || conflictedSearchRequirementIds.size > 0 || input.coverage.closureCoverageState === "CONFLICTED"
    ? "CONFLICTED"
    : blockers.size === 0 && input.claims.some((claim) => claim.applicability === "APPLICABLE" && (claim.required || claim.criticality === "CRITICAL"))
      ? "PROVEN"
      : input.claims.some((claim) => claim.governance !== null) || input.coverage.coverageNumerator > 0
        ? "PARTIAL"
        : "NOT_PROVEN";

  return {
    state,
    goalId: input.goalId,
    goalVersionId: input.goalVersionId,
    goalVersionDigest: input.goalVersionDigest.toLowerCase(),
    semanticRevision: input.semanticRevision,
    coverage: input.coverage,
    unresolvedClaimIds: [...unresolvedClaimIds].sort(),
    conflictedClaimIds: [...conflictedClaimIds].sort(),
    unresolvedSearchRequirementIds: [...unresolvedSearchRequirementIds].sort(),
    conflictedSearchRequirementIds: [...conflictedSearchRequirementIds].sort(),
    blockers: [...blockers].sort(),
    projectionAuthority: { canGrantExecution: false },
  };
}
