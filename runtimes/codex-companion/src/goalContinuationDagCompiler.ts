import {
  parseGoalContractV2Payload,
  type EngineeringEvidenceApplicabilityResult,
  type GoalClaimCoverageProjection,
  type GoalContractPayloadV2,
  type TypedExecutionBoundaryV1,
} from "@planloop/shared-contracts";
import type { ContinuationCapability, ContinuationLane, MaterialOperation } from "./continuationEngine.js";

export interface GoalClaimBinding {
  contractClaimId: string;
  persistedClaimId: string;
}

/**
 * Readback-bound proof identity. The caller must populate this from the exact
 * latest Goal verification and its referenced evidence rows.
 */
export interface GoalObligationEvidenceApplicability {
  obligationId: string;
  contractClaimId: string;
  persistedClaimId: string;
  evidenceItemId: string;
  evidenceDigest: string;
  verificationId: string;
  verificationClaimId: string;
  verificationEvidenceItemIds: readonly string[];
  verificationObligationIds: readonly string[];
  verificationDigest: string;
  latestForClaim: boolean;
  applicability: EngineeringEvidenceApplicabilityResult;
}

export interface GoalContinuationAuthorityConstraints {
  valid: boolean;
  authorityRevision: number;
  sourceWriterId: string;
  allowedScope: readonly string[];
  allowedCapabilities: readonly ContinuationCapability[];
  /** Exact operation identity is rechecked by continuationEngine at execution. */
  materialOperation: MaterialOperation | null;
}

export interface GoalContinuationDagCompilerInput {
  boundary: TypedExecutionBoundaryV1;
  goalVersion: { goalId: string; goalVersionId: string; contractDigest: string; contractSchemaVersion: number };
  contractPayload: unknown;
  coverageIdentity: { goalVersionId: string; goalVersionDigest: string; semanticRevision: number };
  coverage: GoalClaimCoverageProjection;
  claimBindings: readonly GoalClaimBinding[];
  obligationEvidence: readonly GoalObligationEvidenceApplicability[];
  repairableClaimIds: readonly string[];
  authority: GoalContinuationAuthorityConstraints;
}

export interface EvidenceReuseEliminationProof {
  obligationId: string;
  contractClaimId: string;
  persistedClaimId: string;
  evidenceItemId: string;
  evidenceDigest: string;
  verificationId: string;
  verificationDigest: string;
  applicabilityDigest: string;
  applicabilityReasons: readonly string[];
}

export interface GoalContinuationDagCompilation {
  state: "COMPILED" | "NOT_PROVEN";
  lanes: readonly ContinuationLane[];
  evidenceReuseEliminations: readonly EvidenceReuseEliminationProof[];
  writerPolicy: { maxActiveWriters: 1; singleWriterEnforced: true; sourceWriterId: string };
  laneBlockers: Readonly<Record<string, readonly string[]>>;
  blockers: readonly string[];
}

const SHA256 = /^[a-f0-9]{64}$/i;
const REQUIRED_CAPABILITIES: Record<ContinuationLane["mode"], readonly ContinuationCapability[]> = {
  READONLY: ["LOCAL_REPO_READONLY"],
  VERIFIER: ["LOCAL_REPO_READONLY", "INDEPENDENT_VERIFIER"],
  WRITER: ["LOCAL_SOURCE_WRITE", "TEST_BUILD"],
  REPAIR: ["LOCAL_SOURCE_WRITE", "TEST_BUILD", "AUTO_REPAIR"],
};

function uniqueBy<T>(values: readonly T[], identity: (value: T) => string): Map<string, T> | null {
  const result = new Map<string, T>();
  for (const value of values) {
    const key = identity(value);
    if (!key || result.has(key)) return null;
    result.set(key, value);
  }
  return result;
}

/**
 * Compiles one exact GoalVersion and its readback facts to a dynamic lane DAG.
 * READY here means dependency/scope planning only; continuationEngine still
 * checks the live authority envelope, writer lease, fencing epoch, and grant.
 */
export function compileGoalToContinuationDag(input: GoalContinuationDagCompilerInput): GoalContinuationDagCompilation {
  const blockers = new Set<string>();
  const lanes: ContinuationLane[] = [];
  const evidenceReuseEliminations: EvidenceReuseEliminationProof[] = [];
  const laneBlockers: Record<string, string[]> = {};
  const emptyResult = (state: GoalContinuationDagCompilation["state"]): GoalContinuationDagCompilation => ({
    state,
    lanes,
    evidenceReuseEliminations,
    writerPolicy: { maxActiveWriters: 1, singleWriterEnforced: true, sourceWriterId: input.authority.sourceWriterId ?? "" },
    laneBlockers,
    blockers: [...blockers].sort(),
  });

  let contract: GoalContractPayloadV2;
  try {
    contract = parseGoalContractV2Payload(input.contractPayload);
  } catch {
    blockers.add("GOAL_CONTRACT_V2_INVALID");
    return emptyResult("NOT_PROVEN");
  }
  if (input.boundary.contractVersion !== 1
    || input.goalVersion.contractSchemaVersion !== 2
    || input.boundary.goal.contractSchemaVersion !== 2
    || input.boundary.goal.goalId !== input.goalVersion.goalId
    || input.boundary.goal.goalVersionId !== input.goalVersion.goalVersionId
    || input.boundary.goal.goalVersionDigest.toLowerCase() !== input.goalVersion.contractDigest.toLowerCase()
    || input.coverageIdentity.goalVersionId !== input.goalVersion.goalVersionId
    || input.coverageIdentity.goalVersionDigest.toLowerCase() !== input.goalVersion.contractDigest.toLowerCase()
    || !Number.isSafeInteger(input.coverageIdentity.semanticRevision)
    || input.coverageIdentity.semanticRevision < 0
    || !SHA256.test(input.goalVersion.contractDigest)) {
    blockers.add("GOAL_VERSION_BOUNDARY_MISMATCH");
    return emptyResult("NOT_PROVEN");
  }
  const claimBindings = uniqueBy(input.claimBindings, (binding) => binding.contractClaimId);
  const evidenceByObligation = uniqueBy(input.obligationEvidence, (record) => record.obligationId);
  if (!claimBindings || !evidenceByObligation) {
    blockers.add("DUPLICATE_OR_EMPTY_GOAL_FACT_IDENTITY");
    return emptyResult("NOT_PROVEN");
  }
  if (!Number.isSafeInteger(input.authority.authorityRevision) || input.authority.authorityRevision < 0 || !input.authority.sourceWriterId) {
    blockers.add("AUTHORITY_IDENTITY_INVALID");
    return emptyResult("NOT_PROVEN");
  }

  const neededClaims = contract.acceptanceClaims.filter((claim) => claim.applicability === "APPLICABLE");
  for (const claim of neededClaims) {
    const binding = claimBindings.get(claim.claimId);
    if (!binding || !binding.persistedClaimId) {
      blockers.add("GOAL_CLAIM_BINDING_MISSING");
      return emptyResult("NOT_PROVEN");
    }
  }
  if (claimBindings.size !== neededClaims.length) {
    blockers.add("UNDECLARED_GOAL_CLAIM_BINDING");
    return emptyResult("NOT_PROVEN");
  }

  const requiredLaneState = (mode: ContinuationLane["mode"], laneId: string, materialGate = false): ContinuationLane["status"] => {
    const reasons: string[] = [...(laneBlockers[laneId] ?? [])];
    if (!input.authority.valid) reasons.push("AUTHORITY_CONSTRAINTS_NOT_VALID");
    const capsAvailable = REQUIRED_CAPABILITIES[mode].every((capability) => input.authority.allowedCapabilities.includes(capability));
    const scopeAvailable = input.boundary.scope.length > 0 && input.boundary.scope.every((entry) => input.authority.allowedScope.includes(entry));
    if (!capsAvailable) reasons.push("REQUIRED_CAPABILITY_UNAVAILABLE");
    if (!scopeAvailable) reasons.push("REQUEST_SCOPE_NOT_AUTHORIZED");
    if (materialGate && !input.boundary.materialActionAllowed) reasons.push("MATERIAL_ACTION_OUTSIDE_REQUEST_BOUNDARY");
    if (reasons.length > 0) laneBlockers[laneId] = reasons;
    return reasons.length > 0 ? "BLOCKED" : "READY";
  };

  const discoveryLaneByClaim = new Map<string, string>();
  for (const claim of neededClaims) {
    const laneId = `readonly:${claim.claimId}`;
    discoveryLaneByClaim.set(claim.claimId, laneId);
    lanes.push({
      laneId,
      mode: "READONLY",
      status: requiredLaneState("READONLY", laneId),
      dependencies: [],
      scope: [...input.boundary.scope],
      requiredCapabilities: REQUIRED_CAPABILITIES.READONLY,
      repairable: false,
      materialGate: false,
    });
  }

  const verifierLaneIds: string[] = [];
  const unresolvedClaimIds = new Set([
    ...input.coverage.unresolvedRequiredClaimIds,
    ...input.coverage.conflictedRequiredClaimIds,
    ...input.coverage.conflictedCriticalClaimIds,
  ]);
  for (const obligation of contract.proofObligations) {
    const claim = contract.acceptanceClaims.find((candidate) => candidate.claimId === obligation.claimId);
    const binding = claimBindings.get(obligation.claimId);
    if (!claim || claim.applicability !== "APPLICABLE" || !binding) continue;
    const unresolved = input.coverage.unresolvedObligationIds.includes(obligation.obligationId)
      || unresolvedClaimIds.has(binding.persistedClaimId);
    const reuseRecord = evidenceByObligation.get(obligation.obligationId);
    const reusable = !unresolved
      && reuseRecord?.contractClaimId === obligation.claimId
      && reuseRecord.persistedClaimId === binding.persistedClaimId
      && reuseRecord.verificationClaimId === binding.persistedClaimId
      && Array.isArray(reuseRecord.verificationEvidenceItemIds)
      && reuseRecord.verificationEvidenceItemIds.includes(reuseRecord.evidenceItemId)
      && Array.isArray(reuseRecord.verificationObligationIds)
      && reuseRecord.verificationObligationIds.includes(obligation.obligationId)
      && Boolean(reuseRecord.evidenceItemId)
      && Boolean(reuseRecord.verificationId)
      && reuseRecord.latestForClaim
      && /^[a-f0-9]{64}$/i.test(reuseRecord.evidenceDigest)
      && /^[a-f0-9]{64}$/i.test(reuseRecord.verificationDigest)
      && /^[a-f0-9]{64}$/i.test(reuseRecord.applicability.contentDigest)
      && reuseRecord.applicability.applicability === "REUSABLE";
    if (reusable && reuseRecord) {
      evidenceReuseEliminations.push({
        obligationId: obligation.obligationId,
        contractClaimId: obligation.claimId,
        persistedClaimId: binding.persistedClaimId,
        evidenceItemId: reuseRecord.evidenceItemId,
        evidenceDigest: reuseRecord.evidenceDigest.toLowerCase(),
        verificationId: reuseRecord.verificationId,
        verificationDigest: reuseRecord.verificationDigest.toLowerCase(),
        applicabilityDigest: reuseRecord.applicability.contentDigest.toLowerCase(),
        applicabilityReasons: [...reuseRecord.applicability.reasons],
      });
      continue;
    }
    const laneId = `verifier:${obligation.obligationId}`;
    verifierLaneIds.push(laneId);
    lanes.push({
      laneId,
      mode: "VERIFIER",
      status: requiredLaneState("VERIFIER", laneId),
      dependencies: [discoveryLaneByClaim.get(obligation.claimId)!],
      scope: [...input.boundary.scope],
      requiredCapabilities: REQUIRED_CAPABILITIES.VERIFIER,
      repairable: false,
      materialGate: false,
    });
  }

  const goalNeedsMutation = input.coverage.closureCoverageState !== "COMPLETE" || input.coverage.unresolvedObligationIds.length > 0;
  if (goalNeedsMutation) {
    if (!input.boundary.mutationAllowed || (input.boundary.executionClass !== "WRITER" && input.boundary.executionClass !== "REPAIR")) {
      blockers.add("MUTATION_NOT_ALLOWED_BY_TYPED_BOUNDARY");
    } else {
      const mode = input.boundary.executionClass;
      const mutationTargetIds = [...new Set([
        ...input.coverage.unresolvedRequiredClaimIds,
        ...input.coverage.conflictedRequiredClaimIds,
        ...input.coverage.conflictedCriticalClaimIds,
        ...contract.proofObligations.filter((obligation) => input.coverage.unresolvedObligationIds.includes(obligation.obligationId))
          .map((obligation) => claimBindings.get(obligation.claimId)?.persistedClaimId ?? ""),
      ].filter(Boolean))];
      const repairable = mutationTargetIds.length > 0 && mutationTargetIds.every((claimId) => input.repairableClaimIds.includes(claimId));
      const materialGate = input.authority.materialOperation !== null;
      const laneId = mode === "REPAIR" ? "repair:goal" : "writer:goal";
      if (mode === "REPAIR" && !repairable) laneBlockers[laneId] = ["REPAIRABILITY_NOT_PROVEN"];
      lanes.push({
        laneId,
        mode,
        status: requiredLaneState(mode, laneId, materialGate) === "READY" && (mode !== "REPAIR" || repairable) ? "READY" : "BLOCKED",
        dependencies: [...new Set([...discoveryLaneByClaim.values(), ...verifierLaneIds])],
        scope: [...input.boundary.scope],
        requiredCapabilities: REQUIRED_CAPABILITIES[mode],
        repairable,
        materialGate,
      });
    }
  }

  return emptyResult("COMPILED");
}
