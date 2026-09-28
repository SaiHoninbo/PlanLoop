import type { GoalClaimCoverageProjection } from "./claimEvidence.js";
import type { EngineeringEvidenceApplicability } from "./engineeringContextReconciliation.js";
import type { GoalScopedGovernanceConvergenceProjection } from "./goalGovernanceConvergence.js";
import type { StructuralGraphProviderIdentity } from "./structuralGraphProvider.js";

export interface StructuralGraphAdvisoryReference {
  provider: StructuralGraphProviderIdentity;
  generationId: string;
  sourceFingerprint: string;
  snapshotDigest: string;
  freshness: "FRESH" | "STALE" | "UNKNOWN";
  /** Graph advice is never an authority or proof source by itself. */
  advisoryOnly: true;
}

export interface SystemBoundaryEvidenceApplicability {
  evidenceId: string;
  state: EngineeringEvidenceApplicability;
  applicabilityDigest: string;
}

export interface SystemBoundaryRuntimeReadiness {
  protocolSupport: "SUPPORTED" | "UNSUPPORTED" | "UNKNOWN";
  activeReadiness: "READY" | "NOT_READY" | "UNKNOWN";
  readinessSource: "ACTIVE_RUNTIME_READBACK" | "OTHER" | "UNKNOWN";
  authorityBinding: "MATCHED" | "MISMATCHED" | "UNKNOWN";
  authorityRevision: number | null;
}

export interface SystemBoundarySnapshotInput {
  sourceIdentity: string;
  sourceFingerprint: string | null;
  structuralGraphAdvisory: StructuralGraphAdvisoryReference | null;
  engineeringContextMatrixDigest: string | null;
  engineeringRealityGovernance: GoalScopedGovernanceConvergenceProjection | null;
  engineeringRealityGovernanceDigest: string | null;
  goalContractDigest: string | null;
  claimGraphRevision: { semanticRevision: number; graphDigest: string } | null;
  claimCoverageProjection: GoalClaimCoverageProjection | null;
  evidenceApplicability: readonly SystemBoundaryEvidenceApplicability[];
  runtimeReadiness: SystemBoundaryRuntimeReadiness;
}

export interface SystemBoundarySnapshot {
  state: "PROVEN" | "PARTIAL" | "NOT_PROVEN" | "CONFLICTED";
  sourceIdentity: string | null;
  sourceFingerprint: string | null;
  structuralGraphAdvisory: StructuralGraphAdvisoryReference | null;
  engineeringContextMatrixDigest: string | null;
  engineeringRealityGovernanceDigest: string | null;
  goalContractDigest: string | null;
  claimGraphRevision: { semanticRevision: number; graphDigest: string } | null;
  claimCoverageProjection: GoalClaimCoverageProjection | null;
  evidenceApplicability: readonly SystemBoundaryEvidenceApplicability[];
  runtimeReadiness: SystemBoundaryRuntimeReadiness;
  blockers: readonly string[];
  /** Derived evidence snapshot only. Its existence never upgrades a Goal claim. */
  authority: { readonly canGrantExecution: false; readonly persistsCanonicalTruth: false };
}

const SHA256 = /^[a-f0-9]{64}$/i;

/** Build a disposable projection from canonical references; no table is required. */
export function projectSystemBoundarySnapshot(input: SystemBoundarySnapshotInput): SystemBoundarySnapshot {
  const blockers = new Set<string>();
  const graph = input.structuralGraphAdvisory;
  const governance = input.engineeringRealityGovernance;
  const coverage = input.claimCoverageProjection;
  const evidence = input.evidenceApplicability;

  if (!input.sourceIdentity.trim()) blockers.add("SOURCE_IDENTITY_MISSING");
  if (!input.sourceFingerprint || !SHA256.test(input.sourceFingerprint)) blockers.add("SOURCE_FINGERPRINT_MISSING");
  if (!graph || graph.advisoryOnly !== true || !graph.provider.providerId || !graph.provider.providerVersion || !graph.generationId
    || graph.freshness !== "FRESH" || !SHA256.test(graph.sourceFingerprint) || !SHA256.test(graph.snapshotDigest)
    || graph.sourceFingerprint.toLowerCase() !== input.sourceFingerprint?.toLowerCase()) {
    blockers.add("STRUCTURAL_GRAPH_ADVISORY_NOT_FRESH");
  }
  if (!input.engineeringContextMatrixDigest || !SHA256.test(input.engineeringContextMatrixDigest)) blockers.add("ENGINEERING_CONTEXT_MATRIX_DIGEST_MISSING");
  if (!input.engineeringRealityGovernanceDigest || !SHA256.test(input.engineeringRealityGovernanceDigest)) blockers.add("ENGINEERING_REALITY_GOVERNANCE_DIGEST_MISSING");
  if (!governance) blockers.add("GOAL_GOVERNANCE_PROJECTION_MISSING");
  else if (governance.state === "CONFLICTED") blockers.add("GOAL_GOVERNANCE_CONFLICTED");
  else if (governance.state !== "PROVEN") blockers.add("GOAL_GOVERNANCE_NOT_PROVEN");
  if (!input.goalContractDigest || !SHA256.test(input.goalContractDigest)) blockers.add("GOAL_CONTRACT_DIGEST_MISSING");
  if (governance && input.goalContractDigest && governance.goalVersionDigest.toLowerCase() !== input.goalContractDigest.toLowerCase()) blockers.add("GOAL_GOVERNANCE_VERSION_MISMATCH");
  if (!input.claimGraphRevision
    || !Number.isSafeInteger(input.claimGraphRevision.semanticRevision)
    || input.claimGraphRevision.semanticRevision < 0
    || !SHA256.test(input.claimGraphRevision.graphDigest)) blockers.add("CLAIM_GRAPH_REVISION_MISSING");
  if (governance && input.claimGraphRevision && governance.semanticRevision !== input.claimGraphRevision.semanticRevision) blockers.add("GOAL_GOVERNANCE_GRAPH_REVISION_MISMATCH");
  if (!coverage) blockers.add("GOAL_CLAIM_COVERAGE_MISSING");
  else if (coverage.closureCoverageState === "CONFLICTED") blockers.add("GOAL_CLAIM_COVERAGE_CONFLICTED");
  else if (coverage.closureCoverageState !== "COMPLETE") blockers.add("GOAL_CLAIM_COVERAGE_NOT_COMPLETE");

  const seenEvidenceIds = new Set<string>();
  if (evidence.length === 0) blockers.add("EVIDENCE_APPLICABILITY_MISSING");
  for (const item of evidence) {
    if (!item.evidenceId || seenEvidenceIds.has(item.evidenceId)) blockers.add("EVIDENCE_APPLICABILITY_IDENTITY_INVALID");
    seenEvidenceIds.add(item.evidenceId);
    if (!SHA256.test(item.applicabilityDigest)) blockers.add("EVIDENCE_APPLICABILITY_DIGEST_INVALID");
    if (item.state !== "REUSABLE") blockers.add(`EVIDENCE_${item.state}_IN_SYSTEM_BOUNDARY`);
  }

  const runtime = input.runtimeReadiness;
  if (runtime.protocolSupport !== "SUPPORTED") blockers.add("COMPANION_PROTOCOL_SUPPORT_NOT_PROVEN");
  if (runtime.activeReadiness !== "READY" || runtime.readinessSource !== "ACTIVE_RUNTIME_READBACK") blockers.add("ACTIVE_RUNTIME_READINESS_NOT_PROVEN");
  if (runtime.authorityBinding === "MISMATCHED") blockers.add("RUNTIME_AUTHORITY_BINDING_CONFLICTED");
  else if (runtime.authorityBinding !== "MATCHED" || !Number.isSafeInteger(runtime.authorityRevision) || (runtime.authorityRevision ?? -1) < 0) blockers.add("RUNTIME_AUTHORITY_BINDING_NOT_PROVEN");

  const blockerList = [...blockers].sort();
  const conflicted = blockerList.some((blocker) => blocker.includes("CONFLICTED") || blocker.includes("CONFLICT"));
  const anyReference = Boolean(input.sourceIdentity || input.sourceFingerprint || graph || input.engineeringContextMatrixDigest || governance || input.goalContractDigest || input.claimGraphRevision || coverage || evidence.length);
  const state = conflicted
    ? "CONFLICTED"
    : blockerList.length === 0
      ? "PROVEN"
      : anyReference
        ? "PARTIAL"
        : "NOT_PROVEN";

  return {
    state,
    sourceIdentity: input.sourceIdentity.trim() || null,
    sourceFingerprint: validDigest(input.sourceFingerprint),
    structuralGraphAdvisory: graph,
    engineeringContextMatrixDigest: validDigest(input.engineeringContextMatrixDigest),
    engineeringRealityGovernanceDigest: validDigest(input.engineeringRealityGovernanceDigest),
    goalContractDigest: validDigest(input.goalContractDigest),
    claimGraphRevision: input.claimGraphRevision,
    claimCoverageProjection: coverage,
    evidenceApplicability: evidence,
    runtimeReadiness: runtime,
    blockers: blockerList,
    authority: { canGrantExecution: false, persistsCanonicalTruth: false },
  };
}

function validDigest(value: string | null | undefined): string | null {
  return value && SHA256.test(value) ? value.toLowerCase() : null;
}
