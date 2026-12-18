import { createHash } from "node:crypto";
import { canonicalJson, canonicalGoalVersionBytes } from "./goalBinding.js";
import { readGoalExecutableVerifierBindingsV1 } from "./goalExecutableVerifierBindingV1.js";
import type { EngineeringEvidenceApplicabilityResult } from "./engineeringContextReconciliation.js";
import type { GoalClaimCoverageProjection } from "./claimEvidence.js";
import { parseGoalContractV2Payload, type GoalContractPayloadV2 } from "./goalContractV2.js";
import type { GoalVerificationContract } from "./goalBinding.js";
import type { TypedExecutionBoundaryV1 } from "./typedExecutionBoundary.js";
import type { GoalContinuationSuccessorLineageV1 } from "./goalContinuationSuccessorV1.js";
import type { OrphanGoalContinuationLineageV2 } from "./orphanGoalContinuationV2.js";

export type GoalDagCapabilityV1 =
  | "LOCAL_REPO_READONLY" | "LOCAL_SOURCE_WRITE" | "TEST_BUILD" | "AUTO_REPAIR"
  | "INDEPENDENT_VERIFIER" | "GIT_LIFECYCLE" | "CLOUD_SYNC" | "PLUGIN_SYNC"
  | "MULTI_AGENT" | "EXTERNAL_MCP_CONNECTORS";
export type GoalDagLaneModeV1 = "READONLY" | "WRITER" | "VERIFIER" | "REPAIR";
export type GoalDagLaneStatusV1 = "READY" | "RUNNING" | "PASS" | "FAIL" | "BLOCKED" | "WAITING";
export type GoalDagMaterialOperationV1 =
  | "PUSH" | "PR" | "MERGE" | "RELEASE" | "DEPLOY" | "PRODUCTION_MUTATION"
  | "PRODUCTION_DB_MUTATION" | "SCHEMA_MIGRATION" | "SECRET_ACCESS"
  | "EXTERNAL_INFRASTRUCTURE_MUTATION" | "CLOUDFLARE_TUNNEL_DNS_MUTATION"
  | "NEW_AUTHORITY_SCOPE" | "NEW_CAPABILITY_AUTHORITY" | "PRIVILEGED_SYSTEM_INTEGRATION"
  | "TRUSTED_OPERATOR_RUNTIME_PROVISIONING" | "NATIVE_ACCOUNT_ACTIVATION"
  | "PASSWORD_CREDENTIAL_MATERIALIZATION";

export interface GoalDagLaneV1 {
  laneId: string;
  mode: GoalDagLaneModeV1;
  status: GoalDagLaneStatusV1;
  dependencies: readonly string[];
  scope: readonly string[];
  semanticStrategyIdV1?: string;
  requiredCapabilities?: readonly GoalDagCapabilityV1[];
  repairable?: boolean;
  materialGate?: boolean;
}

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
  allowedCapabilities: readonly GoalDagCapabilityV1[];
  /** Exact operation identity is rechecked by continuationEngine at execution. */
  materialOperation: GoalDagMaterialOperationV1 | null;
}

export interface GoalContinuationDagCompilerInput {
  boundary: TypedExecutionBoundaryV1;
  goalVersion: { goalId: string; goalVersionId: string; contractDigest: string; contractSchemaVersion: number };
  /** Exact owner-readback identity; this compiler validates shape but cannot establish provenance. */
  repositoryIdentity: { repositoryId: string; repositoryBindingId: string; expectedHead: string };
  contractPayload: unknown;
  coverageIdentity: { goalVersionId: string; goalVersionDigest: string; semanticRevision: number };
  coverage: GoalClaimCoverageProjection;
  claimBindings: readonly GoalClaimBinding[];
  obligationEvidence: readonly GoalObligationEvidenceApplicability[];
  repairableClaimIds: readonly string[];
  authority: GoalContinuationAuthorityConstraints;
  /** Cloud-authenticated source readback context carried in the owner-held
   * compiler envelope. This is provenance for READONLY lanes, not authority. */
  sourceReadbackV1?: {
    contractVersion: 1;
    source: "CLOUD_GOAL_CLAIM_GRAPH";
    observedAt: string;
    organizationId: string;
    workspaceId: string;
    sessionId: string;
    deviceId: string;
    repositoryId: string;
    goalId: string;
    goalVersionId: string;
    goalVersionDigest: string;
    repositoryBindingId: string;
    executionJobId: string;
    executionRunId: string;
    writerLeaseId: string;
    authorityRevision: number;
    membershipId?: string;
    writerEpoch?: number;
    writerFencingToken?: number;
    terminalProofDigest?: string;
    candidateContentDigest?: string;
    sourceSnapshotDigest?: string;
  };
  /** Optional Cloud-verified child lineage consumed by the Companion after
   * compilation. The compiler ignores it and never grants execution authority. */
  successorV1?: GoalContinuationSuccessorLineageV1;
  /** Separate same-Goal lineage for an already applied, Supervisor-verified orphan disposition. */
  orphanSuccessorV2?: OrphanGoalContinuationLineageV2;
  /**
   * Cloud-verified terminal candidate context for a read-only re-evaluation.
   * This is an observation marker only: it never grants a successor Run,
   * Writer Lease, or execution capability.
   */
  postWriteTerminalV1?: {
    contractVersion: 1;
    source: "CLOUD_COMPLETED_WRITER_TERMINAL";
    organizationId: string;
    workspaceId: string;
    sessionId: string;
    deviceId: string;
    membershipId: string;
    goalId: string;
    goalVersionId: string;
    goalVersionDigest: string;
    repositoryId: string;
    repositoryBindingId: string;
    authorityRevision: number;
    jobId: string;
    executionRunId: string;
    writerLeaseId: string;
    writerEpoch: number;
    writerFencingToken: number;
    terminalProofDigest: string;
    candidateContentDigest: string;
    readbackAt: string;
    sourceSnapshotDigest: string;
  };
}

/** Exact observation-only boundary; it contains no request, admission or scope grant. */
export interface GoalDagObservationBoundaryV1 {
  contractVersion: 1;
  goal: {
    goalId: string;
    goalVersionId: string;
    goalVersionDigest: string;
    contractSchemaVersion: 2;
  };
  executionClass: "READONLY";
  scope: readonly [];
  mutationAllowed: false;
  materialActionAllowed: false;
  executionAuthorized: false;
}

/** Read-only terminal reevaluation input shares the compiler, but no execution authority. */
export interface GoalContinuationDagObservationInputV1 extends Omit<GoalContinuationDagCompilerInput, "boundary" | "postWriteTerminalV1" | "sourceReadbackV1"> {
  boundary: GoalDagObservationBoundaryV1;
  postWriteTerminalV1: NonNullable<GoalContinuationDagCompilerInput["postWriteTerminalV1"]>;
  sourceReadbackV1: NonNullable<GoalContinuationDagCompilerInput["sourceReadbackV1"]> & {
    membershipId: string;
    writerEpoch: number;
    writerFencingToken: number;
    terminalProofDigest: string;
    candidateContentDigest: string;
    sourceSnapshotDigest: string;
  };
}

export type GoalContinuationDagCompileInputV1 = GoalContinuationDagCompilerInput | GoalContinuationDagObservationInputV1;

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
  lanes: readonly GoalDagLaneV1[];
  evidenceReuseEliminations: readonly EvidenceReuseEliminationProof[];
  writerPolicy: { maxActiveWriters: 1; singleWriterEnforced: true; sourceWriterId: string };
  laneBlockers: Readonly<Record<string, readonly string[]>>;
  blockers: readonly string[];
  /** Read-only terminal re-evaluation metadata, absent on execution planning. */
  readOnlyReevaluation?: {
    executionAuthority: "NONE";
    completedWriterJobId: string;
    completedWriterRunId: string;
    terminalProofDigest: string;
    candidateContentDigest: string;
    readbackAt: string;
    disposition: "VERIFICATION_REQUIRED" | "FURTHER_REVIEW_REQUIRED" | "ACCEPTANCE_PENDING" | "NOT_PROVEN";
  };
}

const SHA256 = /^[a-f0-9]{64}$/i;
const REPOSITORY_HEAD = /^[a-f0-9]{40,64}$/i;
const IDENTIFIER = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/u;
const REQUIRED_CAPABILITIES: Record<GoalDagLaneV1["mode"], readonly GoalDagCapabilityV1[]> = {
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

function semanticStrategyIdentityV1(
  input: GoalContinuationDagCompileInputV1,
  lane: GoalDagLaneV1,
  verification?: GoalVerificationContract,
): string {
  // semanticRevision is intentionally excluded: evidence writes advance it
  // without changing the GoalVersion or this exact compiled lane strategy.
  const identity = {
    contractVersion: 1,
    goalId: input.goalVersion.goalId,
    goalVersionId: input.goalVersion.goalVersionId,
    goalVersionDigest: input.goalVersion.contractDigest.toLowerCase(),
    repositoryId: input.repositoryIdentity.repositoryId,
    repositoryBindingId: input.repositoryIdentity.repositoryBindingId,
    expectedHead: input.repositoryIdentity.expectedHead.toLowerCase(),
    authorityRevision: input.authority.authorityRevision,
    laneId: lane.laneId,
    mode: lane.mode,
    dependencies: [...lane.dependencies].sort(),
    scope: [...lane.scope].sort(),
    requiredCapabilities: [...(lane.requiredCapabilities ?? [])].sort(),
    repairable: lane.repairable ?? false,
    materialGate: lane.materialGate ?? false,
    verification: verification ? {
      verifierId: verification.verifierId,
      verifierVersion: verification.verifierVersion,
      verifierPolicyVersion: verification.verifierPolicyVersion,
      verificationParameters: verification.typedParameters,
      expectedResult: verification.expectedResult,
      freeFormCommand: verification.freeFormCommand,
    } : null,
  };
  return `acc2-v1-${createHash("sha256").update(canonicalJson(identity), "utf8").digest("hex")}`;
}

/**
 * Compiles one exact GoalVersion and its readback facts to a dynamic lane DAG.
 * READY here means dependency/scope planning only; continuationEngine still
 * checks the live authority envelope, writer lease, fencing epoch, and grant.
 */
export function compileGoalToContinuationDag(input: GoalContinuationDagCompileInputV1): GoalContinuationDagCompilation {
  const observation = "postWriteTerminalV1" in input ? input.postWriteTerminalV1 : null;
  const blockers = new Set<string>();
  const lanes: GoalDagLaneV1[] = [];
  const evidenceReuseEliminations: EvidenceReuseEliminationProof[] = [];
  const laneBlockers: Record<string, string[]> = {};
  const readOnlyMetadata = (state: GoalContinuationDagCompilation["state"]): GoalContinuationDagCompilation["readOnlyReevaluation"] | undefined => {
    if (!observation) return undefined;
    const hasOutstandingObligations = input.coverage.closureCoverageState !== "COMPLETE"
      || input.coverage.unresolvedObligationIds.length > 0
      || input.coverage.unresolvedRequiredClaimIds.length > 0
      || input.coverage.conflictedRequiredClaimIds.length > 0
      || input.coverage.conflictedCriticalClaimIds.length > 0;
    return {
      executionAuthority: "NONE",
      completedWriterJobId: observation.jobId,
      completedWriterRunId: observation.executionRunId,
      terminalProofDigest: observation.terminalProofDigest,
      candidateContentDigest: observation.candidateContentDigest,
      readbackAt: observation.readbackAt,
      disposition: state !== "COMPILED" ? "NOT_PROVEN"
        : lanes.some(lane => lane.mode === "VERIFIER" && lane.status === "BLOCKED") ? "VERIFICATION_REQUIRED"
          : hasOutstandingObligations ? "FURTHER_REVIEW_REQUIRED" : "ACCEPTANCE_PENDING",
    };
  };
  if (observation && (input.authority.valid || input.authority.allowedCapabilities.length !== 0 || input.authority.allowedScope.length !== 0)) {
    return {
      state: "NOT_PROVEN", lanes: [], evidenceReuseEliminations: [],
      writerPolicy: { maxActiveWriters: 1, singleWriterEnforced: true, sourceWriterId: input.authority.sourceWriterId },
      laneBlockers: {}, blockers: ["POST_WRITE_REEVALUATION_MUST_NOT_CARRY_EXECUTION_AUTHORITY"],
      readOnlyReevaluation: { executionAuthority: "NONE", completedWriterJobId: observation.jobId,
        completedWriterRunId: observation.executionRunId, terminalProofDigest: observation.terminalProofDigest,
        candidateContentDigest: observation.candidateContentDigest, readbackAt: observation.readbackAt,
        disposition: "NOT_PROVEN" },
    };
  }
  const emptyResult = (state: GoalContinuationDagCompilation["state"]): GoalContinuationDagCompilation => ({
    state,
    lanes,
    evidenceReuseEliminations,
    writerPolicy: { maxActiveWriters: 1, singleWriterEnforced: true, sourceWriterId: input.authority.sourceWriterId ?? "" },
    laneBlockers,
    blockers: [...blockers].sort(),
    ...(readOnlyMetadata(state) ? { readOnlyReevaluation: readOnlyMetadata(state)! } : {}),
  });

  let contract: GoalContractPayloadV2;
  try {
    contract = parseGoalContractV2Payload(input.contractPayload);
  } catch {
    blockers.add("GOAL_CONTRACT_V2_INVALID");
    return emptyResult("NOT_PROVEN");
  }
  let executableVerifierBindings: ReturnType<typeof readGoalExecutableVerifierBindingsV1>;
  try {
    executableVerifierBindings = readGoalExecutableVerifierBindingsV1(contract);
  } catch {
    blockers.add("EXECUTABLE_VERIFIER_BINDINGS_INVALID");
    return emptyResult("NOT_PROVEN");
  }
  if (observation) {
    const applicableObligations = contract.proofObligations.filter(obligation =>
      contract.acceptanceClaims.some(claim => claim.claimId === obligation.claimId && claim.applicability === "APPLICABLE"));
    if (applicableObligations.some(obligation => !executableVerifierBindings?.bindings.some(binding => binding.obligationId === obligation.obligationId))) {
      blockers.add("POST_WRITE_VERIFIER_BINDING_MISSING");
      return emptyResult("NOT_PROVEN");
    }
  }
  try {
    const computedDigest = createHash("sha256")
      .update(canonicalGoalVersionBytes(contract, input.goalVersion.contractSchemaVersion))
      .digest("hex");
    if (computedDigest !== input.goalVersion.contractDigest.toLowerCase()) {
      blockers.add("GOAL_VERSION_CONTRACT_DIGEST_MISMATCH");
      return emptyResult("NOT_PROVEN");
    }
  } catch {
    blockers.add("GOAL_VERSION_CONTRACT_DIGEST_UNVERIFIABLE");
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
  if (observation) {
    const readback = input.sourceReadbackV1;
    const exactIdentity = Boolean(readback)
      && readback!.contractVersion === 1 && readback!.source === "CLOUD_GOAL_CLAIM_GRAPH"
      && readback!.organizationId === observation.organizationId
      && readback!.workspaceId === observation.workspaceId
      && readback!.sessionId === observation.sessionId
      && readback!.deviceId === observation.deviceId
      && readback!.repositoryId === observation.repositoryId
      && readback!.goalId === observation.goalId
      && readback!.goalVersionId === observation.goalVersionId
      && readback!.goalVersionDigest.toLowerCase() === observation.goalVersionDigest.toLowerCase()
      && readback!.repositoryBindingId === observation.repositoryBindingId
      && readback!.executionJobId === observation.jobId
      && readback!.executionRunId === observation.executionRunId
      && readback!.writerLeaseId === observation.writerLeaseId
      && readback!.authorityRevision === observation.authorityRevision
      && readback!.membershipId === observation.membershipId
      && readback!.writerEpoch === observation.writerEpoch
      && readback!.writerFencingToken === observation.writerFencingToken
      && readback!.terminalProofDigest === observation.terminalProofDigest
      && readback!.candidateContentDigest === observation.candidateContentDigest
      && readback!.sourceSnapshotDigest === observation.sourceSnapshotDigest
      && input.goalVersion.goalId === observation.goalId
      && input.goalVersion.goalVersionId === observation.goalVersionId
      && input.goalVersion.contractDigest.toLowerCase() === observation.goalVersionDigest.toLowerCase()
      && input.repositoryIdentity.repositoryId === observation.repositoryId
      && input.repositoryIdentity.repositoryBindingId === observation.repositoryBindingId
      && input.authority.authorityRevision === observation.authorityRevision
      && input.authority.sourceWriterId === observation.writerLeaseId
      && readback!.observedAt === observation.readbackAt
      && observation.contractVersion === 1
      && observation.source === "CLOUD_COMPLETED_WRITER_TERMINAL"
      && observation.membershipId.length > 0
      && SHA256.test(observation.terminalProofDigest)
      && SHA256.test(observation.candidateContentDigest)
      && SHA256.test(observation.sourceSnapshotDigest)
      && Number.isSafeInteger(observation.writerEpoch) && observation.writerEpoch > 0
      && Number.isSafeInteger(observation.writerFencingToken) && observation.writerFencingToken > 0
      && Number.isFinite(Date.parse(observation.readbackAt))
      && new Date(observation.readbackAt).toISOString() === observation.readbackAt;
    if (!exactIdentity) {
      blockers.add("POST_WRITE_TERMINAL_READBACK_IDENTITY_MISMATCH");
      return emptyResult("NOT_PROVEN");
    }
  }
  const repositoryIdentity = input.repositoryIdentity;
  if (!repositoryIdentity
    || !IDENTIFIER.test(repositoryIdentity.repositoryId)
    || !IDENTIFIER.test(repositoryIdentity.repositoryBindingId)
    || !REPOSITORY_HEAD.test(repositoryIdentity.expectedHead)) {
    blockers.add("GOAL_REPOSITORY_IDENTITY_INVALID");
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

  const requiredLaneState = (mode: GoalDagLaneV1["mode"], laneId: string, materialGate = false): GoalDagLaneV1["status"] => {
    if (observation && mode === "READONLY") return "PASS";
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

  const goalNeedsMutation = input.coverage.closureCoverageState !== "COMPLETE" || input.coverage.unresolvedObligationIds.length > 0;
  let mutationLane: GoalDagLaneV1 | null = null;
  if (goalNeedsMutation && observation) {
    blockers.add("POST_WRITE_REEVALUATION_HAS_NO_EXECUTION_AUTHORITY");
  } else if (goalNeedsMutation) {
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
      const authorityStatus = requiredLaneState(mode, laneId, materialGate);
      mutationLane = {
        laneId,
        mode,
        status: authorityStatus === "READY" && (mode !== "REPAIR" || repairable) ? "READY" : "BLOCKED",
        dependencies: [...discoveryLaneByClaim.values()],
        scope: [...input.boundary.scope],
        requiredCapabilities: REQUIRED_CAPABILITIES[mode],
        repairable,
        materialGate,
      };
    }
  }

  if (observation) {
    // This PASS is the Cloud-verified historical terminal, not a new Writer
    // execution or authorization. The envelope's readOnlyReevaluation marker
    // is mandatory for consumers of this result.
    lanes.push({
      laneId: "writer:goal",
      mode: "WRITER",
      status: "PASS",
      dependencies: [...discoveryLaneByClaim.values()],
      scope: [],
      requiredCapabilities: REQUIRED_CAPABILITIES.WRITER,
      repairable: false,
      materialGate: false,
    });
  }

  const verifierByLane = new Map<string, GoalVerificationContract>();
  const verifierByObligation = new Map((executableVerifierBindings?.bindings ?? []).map(binding => [binding.obligationId, binding.verification]));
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
    // Existing evidence was read before a mutation-ready lane. It may describe
    // the baseline that the Writer is about to change, so it cannot eliminate
    // the post-write Verifier in that execution plan.
    const reusable = mutationLane?.status !== "READY"
      && !unresolved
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
    const verification = verifierByObligation.get(obligation.obligationId);
    if (verification) verifierByLane.set(laneId, verification);
    // When authorized mutation is actually ready, verify the resulting state
    // after that mutation. A baseline Verifier must not gate the Writer whose
    // implementation may be required to make the verification pass.
    const dependencies = observation
      ? ["writer:goal"]
      : mutationLane?.status === "READY"
      ? [mutationLane.laneId]
      : [discoveryLaneByClaim.get(obligation.claimId)!];
    lanes.push({
      laneId,
      mode: "VERIFIER",
      status: observation ? "BLOCKED" : requiredLaneState("VERIFIER", laneId),
      dependencies,
      scope: [...input.boundary.scope],
      requiredCapabilities: REQUIRED_CAPABILITIES.VERIFIER,
      repairable: false,
      materialGate: false,
    });
    if (observation) laneBlockers[laneId] = ["POST_WRITE_REEVALUATION_DOES_NOT_AUTHORIZE_VERIFIER_EXECUTION"];
  }

  if (mutationLane) lanes.push(mutationLane);

  for (const lane of lanes) {
    const verification = verifierByLane.get(lane.laneId);
    // Compiler-issued strategy identity covers every governed executable/read
    // lane. Verifier lanes still require an explicit Goal contract binding;
    // never infer verifier identity from a generic TEST claim.
    if (!observation && (lane.mode !== "VERIFIER" || verification)) {
      lane.semanticStrategyIdV1 = semanticStrategyIdentityV1(input, lane, verification);
    }
  }
  return emptyResult("COMPILED");
}
