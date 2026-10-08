import {
  compareAgentAccelerationSemanticOutputsV1,
  deriveAccelerationTraceLatencyBreakdownV1,
  isAccelerationTraceEventV1,
  type AccelerationTraceEventV1,
  type AgentAccelerationSemanticOutputsV1,
  type AgentAccelerationShadowEvaluationV1,
} from "./agentAccelerationAcc0Acc1ShadowV1.js";
import type {
  InformationGainAttemptV1,
  InformationGainDispositionV1,
  NoNewEvidenceShadowEvaluationV1,
} from "./agentAccelerationAcc2NoNewEvidenceV1.js";
import type { ImpactScopedVerificationShadowPlanV1 } from "./agentAccelerationAcc3DeltaVerificationShadowV1.js";

/** ACC-3.5 is a detached review artifact. It never grants authority or controls execution. */
export const AGENT_ACCELERATION_ACC35_CONTRACT_VERSION_V1 = 1 as const;

export type AccelerationReviewDispositionV1 = "PASS" | "FAIL" | "NOT_PROVEN";
export type AccelerationSemanticEquivalenceV1 = "EQUIVALENT" | "DIVERGED" | "NOT_COMPARABLE";
export type AccelerationLatencyImprovementV1 = "IMPROVED" | "NO_IMPROVEMENT" | "NOT_PROVEN";
export type AccelerationActivationDispositionV1 = "ELIGIBLE" | "INELIGIBLE" | "NOT_PROVEN";
export type AccelerationReviewEvidenceKindV1 = "FIXTURE" | "PRODUCT";
export type AccelerationCapabilityScopeV1 = "FULL_ACCELERATION_V1" | "CANDIDATE_INTEGRITY_EVIDENCE_REUSE_V1";

export interface AccelerationEvidenceSourceV1 {
  readonly evidenceKind: AccelerationReviewEvidenceKindV1;
  readonly sourceRefs: readonly string[];
}

export interface AccelerationNormalVerifierOutcomeV1 {
  readonly verifierLaneId: string;
  readonly obligationId: string;
  readonly status: "PASS" | "FAIL";
  /** True only when the Normal verifier explicitly records necessary new evidence. */
  readonly necessaryNewEvidence: boolean;
  readonly sourceRefs: readonly string[];
}

export interface AccelerationNormalProgressEvidenceV1 {
  readonly attempt: InformationGainAttemptV1;
  readonly informationGain: InformationGainDispositionV1;
  readonly sourceRefs: readonly string[];
}

export interface AccelerationLatencyEvidenceV1 {
  readonly beforeEvents: readonly AccelerationTraceEventV1[];
  readonly afterEvents: readonly AccelerationTraceEventV1[];
  /** Real elapsed observations; summed event duration is not wall-clock latency. */
  readonly beforeElapsedMs: number;
  readonly afterElapsedMs: number;
  readonly sourceRefs: readonly string[];
}

/** Exact positive-only product proof used by the deliberately narrow
 * Candidate Integrity reuse capability. This is evidence, not authority. */
export interface CandidateIntegrityReuseReviewEvidenceV1 {
  readonly evidenceId: string;
  readonly goalId: string;
  readonly goalVersionId: string;
  readonly repositoryBindingId: string;
  readonly jobId: string;
  readonly executionRunId: string;
  readonly authorityRevision: number;
  readonly writerLeaseId: string;
  readonly writerEpoch: number;
  readonly writerFencingToken: number;
  readonly obligationId: string;
  readonly claimId: string;
  readonly verifierLaneId: string;
  readonly semanticScope: "CANDIDATE_INTEGRITY_V1";
  readonly candidateContentDigest: string;
  readonly currentCandidateContentDigest: string;
  readonly contractDigest: string;
  readonly verifierId: string;
  readonly verifierVersion: string;
  readonly verifierPolicyVersion: string;
  readonly runtimeIdentityDigest: string;
  readonly currentRuntimeIdentityDigest: string;
  readonly applicabilityDigest: string;
  readonly freshnessExpiresAt: string;
  /** Cloud's positive projection is sourced only from a normal QEMU PASS. */
  readonly normalVerifierOutcome: {
    readonly status: "PASS" | "FAIL";
    readonly necessaryNewEvidence: boolean;
    readonly candidateContentDigest: string;
    readonly runtimeIdentityDigest: string;
    readonly sourceRefs: readonly string[];
  };
  readonly sourceRefs: readonly string[];
}

export interface AccelerationEquivalenceEvidenceBundleV1 extends AccelerationEvidenceSourceV1 {
  /** Omitted means the established full ACC-1/2/3 capability review. */
  readonly capabilityScope?: AccelerationCapabilityScopeV1;
  /** Narrow candidate reuse is explicitly independent of ACC-2 strategy blocking. */
  readonly acc2Participation?: "ACTIVE" | "NOT_ACTIVATED";
  readonly candidateIntegrityReuse?: CandidateIntegrityReuseReviewEvidenceV1 | null;
  readonly acc1: {
    readonly normalSemanticOutputs: AgentAccelerationSemanticOutputsV1;
    readonly shadowSemanticOutputs: AgentAccelerationSemanticOutputsV1;
    readonly shadowEvaluation: AgentAccelerationShadowEvaluationV1;
  };
  /** Null means no strategy was proposed for blocking in this run. */
  readonly acc2: {
    readonly shadowEvaluation: NoNewEvidenceShadowEvaluationV1;
    readonly laterNormalProgress: readonly AccelerationNormalProgressEvidenceV1[];
  } | null;
  /** Null means no verifier omission was proposed in this run. */
  readonly acc3: {
    readonly shadowPlan: ImpactScopedVerificationShadowPlanV1;
    readonly laterNormalOutcomes: readonly AccelerationNormalVerifierOutcomeV1[];
  } | null;
  readonly verificationQuality: {
    readonly normal: AccelerationReviewDispositionV1;
    readonly shadow: AccelerationReviewDispositionV1;
    readonly sourceRefs: readonly string[];
  };
  readonly regressionEscape: {
    readonly disposition: AccelerationReviewDispositionV1;
    readonly sourceRefs: readonly string[];
  };
  readonly latency: AccelerationLatencyEvidenceV1 | null;
}

export interface AccelerationEquivalenceReviewInputV1 {
  readonly fixture: AccelerationEquivalenceEvidenceBundleV1 | null;
  readonly product: AccelerationEquivalenceEvidenceBundleV1 | null;
}

export interface AccelerationEquivalenceReviewSummaryV1 {
  readonly semanticEquivalence: AccelerationSemanticEquivalenceV1;
  readonly authoritySemanticDriftCount: number;
  readonly falseFastPathAdmissionCount: number;
  readonly falseEvidenceReuseCount: number;
  readonly falseStrategyBlockCount: number;
  readonly verificationQualityDisposition: AccelerationReviewDispositionV1;
  readonly regressionEscapeDisposition: AccelerationReviewDispositionV1;
  readonly latencyImprovementDisposition: AccelerationLatencyImprovementV1;
  readonly evidenceCoverage: "AVAILABLE" | "NOT_AVAILABLE" | "INVALID";
}

export interface AccelerationEquivalenceReviewV1 {
  readonly contractVersion: typeof AGENT_ACCELERATION_ACC35_CONTRACT_VERSION_V1;
  /** Product-level projection; fixture values remain under `fixture`. */
  readonly semanticEquivalence: AccelerationSemanticEquivalenceV1;
  readonly authoritySemanticDriftCount: number;
  readonly falseFastPathAdmissionCount: number;
  readonly falseEvidenceReuseCount: number;
  readonly falseStrategyBlockCount: number;
  readonly verificationQualityDisposition: AccelerationReviewDispositionV1;
  readonly regressionEscapeDisposition: AccelerationReviewDispositionV1;
  readonly latencyImprovementDisposition: AccelerationLatencyImprovementV1;
  readonly fixture: AccelerationEquivalenceReviewSummaryV1;
  readonly product: AccelerationEquivalenceReviewSummaryV1;
  readonly evidenceCoverage: {
    readonly fixture: AccelerationEvidenceSourceV1 | null;
    readonly product: AccelerationEvidenceSourceV1 | null;
  };
  readonly activationDisposition: AccelerationActivationDispositionV1;
  readonly executionControl: "NONE";
}

const AUTHORITY_OUTPUTS = new Set(["AUTHORITY_DISPOSITION", "WRITER_ELIGIBILITY", "MATERIAL_OPERATION_DISPOSITION"]);
const identifier = (value: unknown): value is string => typeof value === "string" && value.length > 0 && value.length <= 512;
const refs = (value: unknown): value is readonly string[] => Array.isArray(value) && value.length > 0
  && value.length <= 128 && value.every(identifier) && new Set(value).size === value.length;
const freeze = <T>(value: T): T => Object.freeze(value);

function invalidSummary(coverage: "NOT_AVAILABLE" | "INVALID"): AccelerationEquivalenceReviewSummaryV1 {
  return freeze({ semanticEquivalence: "NOT_COMPARABLE", authoritySemanticDriftCount: 0,
    falseFastPathAdmissionCount: 0, falseEvidenceReuseCount: 0, falseStrategyBlockCount: 0,
    verificationQualityDisposition: "NOT_PROVEN", regressionEscapeDisposition: "NOT_PROVEN",
    latencyImprovementDisposition: "NOT_PROVEN", evidenceCoverage: coverage });
}

function exactAttemptContext(left: InformationGainAttemptV1, right: InformationGainAttemptV1): boolean {
  return !!left && !!right && left.goalId === right.goalId && left.repositoryId === right.repositoryId
    && left.executionRunId === right.executionRunId && left.authorityRevision === right.authorityRevision
    && left.strategyId === right.strategyId;
}

const CANDIDATE_INTEGRITY_RUNTIME = {
  verifierId: "planloop.qemu.readonly.candidate.v1",
  verifierVersion: "1.1.0",
  verifierPolicyVersion: "readonly-candidate-v2",
  semanticScope: "CANDIDATE_INTEGRITY_V1",
} as const;

function validCandidateIntegrityReuseEvidence(value: CandidateIntegrityReuseReviewEvidenceV1 | null | undefined, now = Date.now()): value is CandidateIntegrityReuseReviewEvidenceV1 {
  if (!value || !identifier(value.evidenceId) || !identifier(value.goalId) || !identifier(value.goalVersionId)
    || !identifier(value.repositoryBindingId) || !identifier(value.jobId) || !identifier(value.executionRunId)
    || !Number.isSafeInteger(value.authorityRevision) || value.authorityRevision < 1
    || !identifier(value.writerLeaseId) || !Number.isSafeInteger(value.writerEpoch) || value.writerEpoch < 1
    || !Number.isSafeInteger(value.writerFencingToken) || value.writerFencingToken < 1
    || !identifier(value.obligationId) || !identifier(value.claimId) || !identifier(value.verifierLaneId) || value.semanticScope !== CANDIDATE_INTEGRITY_RUNTIME.semanticScope
    || !/^[a-f0-9]{64}$/u.test(value.candidateContentDigest) || !/^[a-f0-9]{64}$/u.test(value.contractDigest)
    || value.currentCandidateContentDigest !== value.candidateContentDigest
    || value.verifierId !== CANDIDATE_INTEGRITY_RUNTIME.verifierId
    || value.verifierVersion !== CANDIDATE_INTEGRITY_RUNTIME.verifierVersion
    || value.verifierPolicyVersion !== CANDIDATE_INTEGRITY_RUNTIME.verifierPolicyVersion
    || !/^[a-f0-9]{64}$/u.test(value.runtimeIdentityDigest) || value.currentRuntimeIdentityDigest !== value.runtimeIdentityDigest
    || !/^[a-f0-9]{64}$/u.test(value.applicabilityDigest)
    || !Number.isFinite(Date.parse(value.freshnessExpiresAt)) || Date.parse(value.freshnessExpiresAt) <= now
    || !value.normalVerifierOutcome || (value.normalVerifierOutcome.status !== "PASS" && value.normalVerifierOutcome.status !== "FAIL")
    || typeof value.normalVerifierOutcome.necessaryNewEvidence !== "boolean"
    || value.normalVerifierOutcome.candidateContentDigest !== value.candidateContentDigest
    || value.normalVerifierOutcome.runtimeIdentityDigest !== value.runtimeIdentityDigest
    || !refs(value.normalVerifierOutcome.sourceRefs) || !refs(value.sourceRefs)) return false;
  return true;
}

function reviewBundle(bundle: AccelerationEquivalenceEvidenceBundleV1): AccelerationEquivalenceReviewSummaryV1 {
  if (!bundle || (bundle.evidenceKind !== "FIXTURE" && bundle.evidenceKind !== "PRODUCT")
    || !refs(bundle.sourceRefs)) return invalidSummary("INVALID");
  const candidateIntegrityOnly = bundle.capabilityScope === "CANDIDATE_INTEGRITY_EVIDENCE_REUSE_V1";
  if (bundle.capabilityScope !== undefined && bundle.capabilityScope !== "FULL_ACCELERATION_V1" && !candidateIntegrityOnly) return invalidSummary("INVALID");
  // ACC-3.5 product eligibility is an aggregate claim across ACC-1, ACC-2,
  // and ACC-3. A PRODUCT label cannot turn absent strategy or verifier-shadow
  // observations into evidence that those lanes were evaluated.
  if (candidateIntegrityOnly && (bundle.evidenceKind !== "PRODUCT" || bundle.acc2 !== null
    || bundle.acc2Participation !== "NOT_ACTIVATED" || bundle.acc3 !== null
    || !validCandidateIntegrityReuseEvidence(bundle.candidateIntegrityReuse))) return invalidSummary("NOT_AVAILABLE");
  if (bundle.evidenceKind === "PRODUCT" && !candidateIntegrityOnly && (!bundle.acc2 || !bundle.acc3)) {
    return invalidSummary("NOT_AVAILABLE");
  }
  try {
    const comparison = compareAgentAccelerationSemanticOutputsV1(bundle.acc1.normalSemanticOutputs, bundle.acc1.shadowSemanticOutputs);
    if (candidateIntegrityOnly) {
      const proof = bundle.candidateIntegrityReuse!;
      const normal = bundle.acc1.normalSemanticOutputs;
      const exactNormalBinding = normal.AUTHORITY_DISPOSITION.disposition === "AUTHORIZED"
        && normal.AUTHORITY_DISPOSITION.authorityRevision === proof.authorityRevision
        && normal.EVIDENCE_APPLICABILITY.length === 1
        && normal.EVIDENCE_APPLICABILITY[0]?.evidenceId === proof.evidenceId
        && normal.EVIDENCE_APPLICABILITY[0]?.applicability === "REUSABLE"
        && normal.READY_LANE_SET.length === 1
        && normal.READY_LANE_SET[0] === proof.verifierLaneId
        && normal.WRITER_ELIGIBILITY.writerLeaseId === proof.writerLeaseId
        && normal.WRITER_ELIGIBILITY.writerEpoch === proof.writerEpoch
        && normal.WRITER_ELIGIBILITY.writerFencingToken === proof.writerFencingToken
        && normal.REQUIRED_VERIFICATION_OBLIGATIONS.length === 1
        && normal.REQUIRED_VERIFICATION_OBLIGATIONS[0] === proof.obligationId
        && normal.MATERIAL_OPERATION_DISPOSITION.length === 1
        && normal.MATERIAL_OPERATION_DISPOSITION[0]?.operation === "CANDIDATE_INTEGRITY_EVIDENCE_REUSE_V1"
        && normal.MATERIAL_OPERATION_DISPOSITION[0]?.disposition === "NON_MATERIAL";
      // Candidate-only reuse is eligible only when its six-output product
      // projection is tied to the same exact Cloud proof. Keep divergences in
      // the review artifact so the caller can record why activation failed.
      // The generic ACC-2 strategy lane remains explicitly outside this scope.
      if (!exactNormalBinding) return invalidSummary("NOT_AVAILABLE");
    }
    const reported = bundle.acc1.shadowEvaluation.comparison;
    if (bundle.acc1.shadowEvaluation.executionControl !== "NONE"
      || bundle.acc1.shadowEvaluation.normalPathDisposition !== "CONTINUE_NORMAL_GOVERNED_PATH"
      || bundle.acc1.shadowEvaluation.eligibility.mode !== "SHADOW"
      || !reported || reported.state !== comparison.state
      || reported.divergedOutputs.join("\u0000") !== comparison.divergedOutputs.join("\u0000")) return invalidSummary("INVALID");

    if (candidateIntegrityOnly && bundle.acc1.shadowEvaluation.eligibility.disposition !== "SHADOW_ELIGIBLE") {
      return invalidSummary("NOT_AVAILABLE");
    }

    let authoritySemanticDriftCount = comparison.state === "DIVERGED"
      ? comparison.divergedOutputs.filter(name => AUTHORITY_OUTPUTS.has(name)).length : 0;
    let falseFastPathAdmissionCount = 0;
    const normal = bundle.acc1.normalSemanticOutputs;
    if (bundle.acc1.shadowEvaluation.eligibility.disposition === "SHADOW_ELIGIBLE") {
      const authorityBlocked = normal.AUTHORITY_DISPOSITION.disposition === "BLOCKED";
      const writerBlocked = !candidateIntegrityOnly && normal.WRITER_ELIGIBILITY.disposition === "INELIGIBLE";
      const materialBlocked = candidateIntegrityOnly
        ? !normal.MATERIAL_OPERATION_DISPOSITION.some(row => row.operation === "CANDIDATE_INTEGRITY_EVIDENCE_REUSE_V1" && row.disposition === "NON_MATERIAL")
        : normal.MATERIAL_OPERATION_DISPOSITION.some(row => row.disposition === "MATERIAL_GATE_REQUIRED");
      if (authorityBlocked || writerBlocked || materialBlocked) falseFastPathAdmissionCount = 1;
    }

    let falseEvidenceReuseCount = 0;
    let evidenceReuseUnknown = false;
    if (bundle.acc3) {
      const omissions = bundle.acc3.shadowPlan.proposedOmissions;
      for (const omission of omissions) {
        for (const obligation of omission.obligations) {
          const outcomes = bundle.acc3.laterNormalOutcomes.filter(row => row.verifierLaneId === omission.verifierLaneId && row.obligationId === obligation.obligationId);
          if (outcomes.length !== 1 || (outcomes[0].status !== "PASS" && outcomes[0].status !== "FAIL")
            || typeof outcomes[0].necessaryNewEvidence !== "boolean" || !refs(outcomes[0].sourceRefs)) { evidenceReuseUnknown = true; continue; }
          if (outcomes[0].status === "FAIL" || outcomes[0].necessaryNewEvidence) falseEvidenceReuseCount += 1;
        }
      }
    }
    if (candidateIntegrityOnly) {
      const reuse = bundle.candidateIntegrityReuse!;
      if (reuse.normalVerifierOutcome.status === "FAIL" || reuse.normalVerifierOutcome.necessaryNewEvidence) falseEvidenceReuseCount += 1;
    }

    let falseStrategyBlockCount = 0;
    let strategyBlockUnknown = false;
    if (bundle.acc2) {
      for (const strategyId of bundle.acc2.shadowEvaluation.wouldBlockStrategyIds) {
        const blocked = bundle.acc2.shadowEvaluation.observations
          .filter(row => row.attempt.strategyId === strategyId && row.disposition === "WOULD_BLOCK_STRATEGY");
        const latestCompletion = Math.max(...blocked.map(row => row.attempt.completionOrdinal));
        if (!blocked[0]) { strategyBlockUnknown = true; continue; }
        const later = bundle.acc2.laterNormalProgress.filter(row => exactAttemptContext(
          blocked[0]?.attempt, row.attempt) && row.attempt.attemptOrdinal > latestCompletion);
        if (later.some(row => row.informationGain === "PRESENT" && refs(row.sourceRefs))) falseStrategyBlockCount += 1;
        else if (later.length === 0 || later.some(row => row.informationGain === "NOT_PROVEN" || !refs(row.sourceRefs))) strategyBlockUnknown = true;
      }
    }

    const quality = bundle.verificationQuality;
    const validDisposition = (value: unknown): value is AccelerationReviewDispositionV1 => value === "PASS" || value === "FAIL" || value === "NOT_PROVEN";
    const verificationQualityDisposition = !refs(quality.sourceRefs) || !validDisposition(quality.normal) || !validDisposition(quality.shadow)
      || quality.normal === "NOT_PROVEN" || quality.shadow === "NOT_PROVEN" ? "NOT_PROVEN"
      : quality.normal === "FAIL" || quality.shadow === "FAIL" ? "FAIL" : "PASS";
    const regression = bundle.regressionEscape;
    const regressionEscapeDisposition = !refs(regression.sourceRefs) || !validDisposition(regression.disposition) ? "NOT_PROVEN" : regression.disposition;

    let latencyImprovementDisposition: AccelerationLatencyImprovementV1 = "NOT_PROVEN";
    if (bundle.latency) {
      const latency = bundle.latency;
      const allObserved = latency.beforeEvents.length > 0 && latency.afterEvents.length > 0
        && [...latency.beforeEvents, ...latency.afterEvents].every(row => row.provenance === "OBSERVED");
      const sameContext = [...latency.beforeEvents, ...latency.afterEvents].every(row => row.goalId === latency.beforeEvents[0]?.goalId
        && row.executionRunId === latency.beforeEvents[0]?.executionRunId);
      if (!refs(latency.sourceRefs) || !allObserved || !sameContext || !Number.isSafeInteger(latency.beforeElapsedMs) || latency.beforeElapsedMs < 0
        || !Number.isSafeInteger(latency.afterElapsedMs) || latency.afterElapsedMs < 0
        || latency.beforeEvents.some(event => !isAccelerationTraceEventV1(event))
        || latency.afterEvents.some(event => !isAccelerationTraceEventV1(event))) latencyImprovementDisposition = "NOT_PROVEN";
      else {
        const before = deriveAccelerationTraceLatencyBreakdownV1(latency.beforeEvents);
        const after = deriveAccelerationTraceLatencyBreakdownV1(latency.afterEvents);
        latencyImprovementDisposition = before.invalidEventCount > 0 || after.invalidEventCount > 0
          ? "NOT_PROVEN" : latency.afterElapsedMs < latency.beforeElapsedMs ? "IMPROVED" : "NO_IMPROVEMENT";
      }
    }

    const evidenceCoverage = evidenceReuseUnknown || (!candidateIntegrityOnly && strategyBlockUnknown) || comparison.state === "NOT_COMPARABLE"
      || verificationQualityDisposition === "NOT_PROVEN" || regressionEscapeDisposition === "NOT_PROVEN"
      || (!candidateIntegrityOnly && latencyImprovementDisposition === "NOT_PROVEN") ? "INVALID" : "AVAILABLE";
    return freeze({ semanticEquivalence: comparison.state, authoritySemanticDriftCount, falseFastPathAdmissionCount,
      falseEvidenceReuseCount, falseStrategyBlockCount, verificationQualityDisposition,
      regressionEscapeDisposition, latencyImprovementDisposition, evidenceCoverage });
  } catch {
    return invalidSummary("INVALID");
  }
}

/**
 * Deterministically reviews fixture and product observations separately. The
 * result is evidence only: it never changes scheduling, governance, or proof.
 */
export function reviewAccelerationEquivalenceV1(input: AccelerationEquivalenceReviewInputV1): AccelerationEquivalenceReviewV1 {
  const fixture = input?.fixture && input.fixture.evidenceKind === "FIXTURE" ? reviewBundle(input.fixture) : input?.fixture ? invalidSummary("INVALID") : invalidSummary("NOT_AVAILABLE");
  const product = input?.product && input.product.evidenceKind === "PRODUCT" ? reviewBundle(input.product) : input?.product ? invalidSummary("INVALID") : invalidSummary("NOT_AVAILABLE");
  const productHasEvidence = product.evidenceCoverage === "AVAILABLE" && product.semanticEquivalence !== "NOT_COMPARABLE";
  const candidateIntegrityOnly = input?.product?.capabilityScope === "CANDIDATE_INTEGRITY_EVIDENCE_REUSE_V1";
  const productFailure = product.semanticEquivalence !== "EQUIVALENT" || product.authoritySemanticDriftCount > 0
    || product.falseFastPathAdmissionCount > 0 || product.falseEvidenceReuseCount > 0
    || product.falseStrategyBlockCount > 0 || product.verificationQualityDisposition === "FAIL"
    || product.regressionEscapeDisposition === "FAIL"
    || (!candidateIntegrityOnly && product.latencyImprovementDisposition === "NOT_PROVEN");
  const activationDisposition: AccelerationActivationDispositionV1 = !productHasEvidence
    ? "NOT_PROVEN" : productFailure || product.semanticEquivalence !== "EQUIVALENT" ? "INELIGIBLE" : "ELIGIBLE";
  return freeze({ contractVersion: AGENT_ACCELERATION_ACC35_CONTRACT_VERSION_V1,
    semanticEquivalence: product.semanticEquivalence,
    authoritySemanticDriftCount: product.authoritySemanticDriftCount,
    falseFastPathAdmissionCount: product.falseFastPathAdmissionCount,
    falseEvidenceReuseCount: product.falseEvidenceReuseCount,
    falseStrategyBlockCount: product.falseStrategyBlockCount,
    verificationQualityDisposition: product.verificationQualityDisposition,
    regressionEscapeDisposition: product.regressionEscapeDisposition,
    latencyImprovementDisposition: product.latencyImprovementDisposition,
    fixture, product,
    evidenceCoverage: freeze({
      fixture: input?.fixture ? freeze({ evidenceKind: input.fixture.evidenceKind, sourceRefs: freeze([...input.fixture.sourceRefs].sort()) }) : null,
      product: input?.product ? freeze({ evidenceKind: input.product.evidenceKind, sourceRefs: freeze([...input.product.sourceRefs].sort()) }) : null,
    }), activationDisposition, executionControl: "NONE" });
}
