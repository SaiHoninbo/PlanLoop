import { describe, expect, it } from "vitest";
import {
  compareAgentAccelerationSemanticOutputsV1,
  type AccelerationTraceEventV1,
  type AgentAccelerationSemanticOutputsV1,
  type AgentAccelerationShadowEvaluationV1,
} from "../src/agentAccelerationAcc0Acc1ShadowV1.js";
import {
  reviewAccelerationEquivalenceV1,
  type CandidateIntegrityReuseReviewEvidenceV1,
  type AccelerationEquivalenceEvidenceBundleV1,
} from "../src/agentAccelerationAcc35EquivalenceReviewV1.js";

const ref = ["fixture:acc35"];
const event = (overrides: Partial<AccelerationTraceEventV1> = {}): AccelerationTraceEventV1 => ({
  goalId: "goal-1", executionRunId: "run-1", laneId: "lane-1", strategyId: "strategy-1",
  eventClass: "USEFUL_EXECUTION", startedAt: "2026-10-04T00:00:00.000Z", completedAt: "2026-10-04T00:00:00.010Z",
  durationMs: 10, classificationReason: "NORMAL_GOVERNED_LANE_COMPLETED", provenance: "OBSERVED",
  sourceRefs: ["trace:1"], latencyDisposition: "UNKNOWN", ...overrides,
});

function semantics(overrides: Partial<AgentAccelerationSemanticOutputsV1> = {}): AgentAccelerationSemanticOutputsV1 {
  return {
    AUTHORITY_DISPOSITION: { disposition: "AUTHORIZED", reasonCode: "AUTHORITY_VALID", authorityRevision: 1, scopeApprovalId: "scope-1" },
    EVIDENCE_APPLICABILITY: [{ evidenceId: "evidence-1", applicability: "REUSABLE" }],
    READY_LANE_SET: ["lane-1"],
    WRITER_ELIGIBILITY: { disposition: "ELIGIBLE", writerLeaseId: "lease-1", writerEpoch: 1, writerFencingToken: 1 },
    REQUIRED_VERIFICATION_OBLIGATIONS: ["obligation-1"],
    MATERIAL_OPERATION_DISPOSITION: [{ operation: "TEST", disposition: "NON_MATERIAL" }],
    ...overrides,
  };
}

function evaluation(normal: AgentAccelerationSemanticOutputsV1, shadow: AgentAccelerationSemanticOutputsV1, disposition: "SHADOW_ELIGIBLE" | "NORMAL_GOVERNED_PATH" = "SHADOW_ELIGIBLE"): AgentAccelerationShadowEvaluationV1 {
  return {
    contractVersion: 1,
    eligibility: { contractVersion: 1, mode: "SHADOW", disposition, executionControl: "NONE", reasonCodes: [] },
    comparison: compareAgentAccelerationSemanticOutputsV1(normal, shadow),
    capsuleDigest: "a".repeat(64),
    normalPathDisposition: "CONTINUE_NORMAL_GOVERNED_PATH",
    executionControl: "NONE",
  };
}

function bundle(overrides: Partial<AccelerationEquivalenceEvidenceBundleV1> = {}): AccelerationEquivalenceEvidenceBundleV1 {
  const normal = semantics();
  const shadow = semantics();
  return {
    evidenceKind: "FIXTURE", sourceRefs: ref,
    acc1: { normalSemanticOutputs: normal, shadowSemanticOutputs: shadow, shadowEvaluation: evaluation(normal, shadow) },
    acc2: null,
    acc3: null,
    verificationQuality: { normal: "PASS", shadow: "PASS", sourceRefs: ["verification:fixture"] },
    regressionEscape: { disposition: "PASS", sourceRefs: ["regression:fixture"] },
    latency: { beforeEvents: [event()], afterEvents: [event({ laneId: "lane-2" })], beforeElapsedMs: 100, afterElapsedMs: 100, sourceRefs: ["latency:fixture"] },
    ...overrides,
  };
}

type CandidateReuseProof = CandidateIntegrityReuseReviewEvidenceV1;

function candidateReuseProof(overrides: Partial<CandidateReuseProof> = {}): CandidateReuseProof {
  const candidateDigest = "c".repeat(64);
  const runtimeDigest = "b".repeat(64);
  return {
    evidenceId: "evidence-1", goalId: "goal-1", goalVersionId: "goal-version-1", repositoryBindingId: "binding-1",
    jobId: "job-1", executionRunId: "run-1", authorityRevision: 1,
    writerLeaseId: "lease-1", writerEpoch: 1, writerFencingToken: 1,
    obligationId: "obligation-1", claimId: "claim-1", verifierLaneId: "verifier:obligation-1",
    semanticScope: "CANDIDATE_INTEGRITY_V1", candidateContentDigest: candidateDigest,
    currentCandidateContentDigest: candidateDigest, contractDigest: "d".repeat(64),
    verifierId: "planloop.qemu.readonly.candidate.v1", verifierVersion: "1.1.0",
    verifierPolicyVersion: "readonly-candidate-v2", runtimeIdentityDigest: runtimeDigest,
    currentRuntimeIdentityDigest: runtimeDigest, applicabilityDigest: "a".repeat(64),
    freshnessExpiresAt: new Date(Date.now() + 5 * 60_000).toISOString(),
    normalVerifierOutcome: { status: "PASS", necessaryNewEvidence: false, candidateContentDigest: candidateDigest,
      runtimeIdentityDigest: runtimeDigest, sourceRefs: ["verification:normal-qemu"] },
    sourceRefs: ["cloud:candidate-integrity-authority", "cloud:evidence-applicability"],
    ...overrides,
  };
}

function candidateIntegrityProductBundle(options: {
  proof?: Partial<CandidateReuseProof>;
  normal?: Partial<AgentAccelerationSemanticOutputsV1>;
  shadow?: Partial<AgentAccelerationSemanticOutputsV1>;
  eligibility?: "SHADOW_ELIGIBLE" | "NORMAL_GOVERNED_PATH";
  acc2Participation?: "ACTIVE" | "NOT_ACTIVATED";
} = {}): AccelerationEquivalenceEvidenceBundleV1 {
  const proof = candidateReuseProof(options.proof);
  const shared = {
    AUTHORITY_DISPOSITION: { disposition: "AUTHORIZED" as const, reasonCode: "AUTHORITY_VALID", authorityRevision: 1, scopeApprovalId: "scope-1" },
    EVIDENCE_APPLICABILITY: [{ evidenceId: proof.evidenceId, applicability: "REUSABLE" as const }],
    READY_LANE_SET: [proof.verifierLaneId],
    WRITER_ELIGIBILITY: { disposition: "UNKNOWN" as const, writerLeaseId: proof.writerLeaseId,
      writerEpoch: proof.writerEpoch, writerFencingToken: proof.writerFencingToken },
    REQUIRED_VERIFICATION_OBLIGATIONS: [proof.obligationId],
    MATERIAL_OPERATION_DISPOSITION: [{ operation: "CANDIDATE_INTEGRITY_EVIDENCE_REUSE_V1", disposition: "NON_MATERIAL" as const }],
  };
  const normal = semantics({ ...shared, ...options.normal });
  const shadow = semantics({ ...shared, ...options.shadow });
  return bundle({
    evidenceKind: "PRODUCT",
    capabilityScope: "CANDIDATE_INTEGRITY_EVIDENCE_REUSE_V1",
    acc2Participation: options.acc2Participation ?? "NOT_ACTIVATED",
    candidateIntegrityReuse: proof,
    acc1: { normalSemanticOutputs: normal, shadowSemanticOutputs: shadow,
      shadowEvaluation: evaluation(normal, shadow, options.eligibility ?? "SHADOW_ELIGIBLE") },
    acc2: null,
    acc3: null,
    latency: null,
    sourceRefs: ["product:candidate-integrity-reuse"],
    verificationQuality: { normal: "PASS", shadow: "PASS", sourceRefs: ["product:normal-qemu-quality"] },
    regressionEscape: { disposition: "PASS", sourceRefs: ["product:exact-reuse-guards"] },
  });
}

describe("ACC-3.5 equivalence and false-acceleration review V1", () => {
  it("keeps fixture equivalence separate from product proof and never controls execution", () => {
    const result = reviewAccelerationEquivalenceV1({ fixture: bundle(), product: null });
    expect(result.fixture.semanticEquivalence).toBe("EQUIVALENT");
    expect(result.fixture.evidenceCoverage).toBe("AVAILABLE");
    expect(result.product.evidenceCoverage).toBe("NOT_AVAILABLE");
    expect(result.semanticEquivalence).toBe("NOT_COMPARABLE");
    expect(result.activationDisposition).toBe("NOT_PROVEN");
    expect(result.executionControl).toBe("NONE");
    expect(Object.isFrozen(result)).toBe(true);
  });

  it("counts authority, writer, and material semantic drift", () => {
    const normal = semantics();
    const shadow = semantics({
      AUTHORITY_DISPOSITION: { disposition: "BLOCKED", reasonCode: "AUTHORITY_BLOCKED", authorityRevision: 1, scopeApprovalId: "scope-1" },
      WRITER_ELIGIBILITY: { disposition: "INELIGIBLE", writerLeaseId: null, writerEpoch: null, writerFencingToken: null },
      MATERIAL_OPERATION_DISPOSITION: [{ operation: "PUSH", disposition: "MATERIAL_GATE_REQUIRED" }],
    });
    const result = reviewAccelerationEquivalenceV1({ fixture: bundle({ acc1: { normalSemanticOutputs: normal, shadowSemanticOutputs: shadow, shadowEvaluation: evaluation(normal, shadow) } }), product: null });
    expect(result.fixture.semanticEquivalence).toBe("DIVERGED");
    expect(result.fixture.authoritySemanticDriftCount).toBe(3);
  });

  it("does not derive product eligibility from a PRODUCT label when ACC-2 and ACC-3 evidence are absent", () => {
    const product = bundle({ evidenceKind: "PRODUCT", sourceRefs: ["product:review"] });
    const result = reviewAccelerationEquivalenceV1({ fixture: null, product });
    expect(result.product.evidenceCoverage).toBe("NOT_AVAILABLE");
    expect(result.semanticEquivalence).toBe("NOT_COMPARABLE");
    expect(result.activationDisposition).toBe("NOT_PROVEN");
    expect(result.executionControl).toBe("NONE");
  });

  it("admits only the narrow Candidate Integrity product capability with ACC-2 explicitly disabled", () => {
    const product = candidateIntegrityProductBundle();
    const result = reviewAccelerationEquivalenceV1({ fixture: null, product });
    expect(result.product.evidenceCoverage).toBe("AVAILABLE");
    expect(result.semanticEquivalence).toBe("EQUIVALENT");
    expect(result.product.latencyImprovementDisposition).toBe("NOT_PROVEN");
    expect(result.activationDisposition).toBe("ELIGIBLE");
    expect(result.product.falseStrategyBlockCount).toBe(0);
    expect(result.executionControl).toBe("NONE");
  });

  it("does not treat absent or active ACC-2 participation as the narrow candidate scope", () => {
    const { acc2Participation: _omitted, ...missing } = candidateIntegrityProductBundle();
    const active = candidateIntegrityProductBundle({ acc2Participation: "ACTIVE" });
    const missingResult = reviewAccelerationEquivalenceV1({ fixture: null, product: missing });
    const activeResult = reviewAccelerationEquivalenceV1({ fixture: null, product: active });
    expect(missingResult.product.evidenceCoverage).toBe("NOT_AVAILABLE");
    expect(missingResult.activationDisposition).toBe("NOT_PROVEN");
    expect(activeResult.product.evidenceCoverage).toBe("NOT_AVAILABLE");
    expect(activeResult.activationDisposition).toBe("NOT_PROVEN");
  });

  it("rejects stale, changed-candidate, and changed-runtime reuse proofs", () => {
    const proofs: Partial<CandidateReuseProof>[] = [
      { freshnessExpiresAt: new Date(Date.now() - 1_000).toISOString() },
      { currentCandidateContentDigest: "f".repeat(64) },
      { currentRuntimeIdentityDigest: "f".repeat(64) },
      { authorityRevision: 2 },
    ];
    for (const proof of proofs) {
      const result = reviewAccelerationEquivalenceV1({ fixture: null, product: candidateIntegrityProductBundle({ proof }) });
      expect(result.product.evidenceCoverage).toBe("NOT_AVAILABLE");
      expect(result.activationDisposition).toBe("NOT_PROVEN");
      expect(result.executionControl).toBe("NONE");
    }
  });

  it("records false reuse and makes candidate-only activation ineligible", () => {
    const result = reviewAccelerationEquivalenceV1({ fixture: null, product: candidateIntegrityProductBundle({
      proof: { normalVerifierOutcome: { status: "FAIL", necessaryNewEvidence: true, candidateContentDigest: "c".repeat(64),
        runtimeIdentityDigest: "b".repeat(64), sourceRefs: ["verification:normal-qemu-failed"] } },
    }) });
    expect(result.product.evidenceCoverage).toBe("AVAILABLE");
    expect(result.product.falseEvidenceReuseCount).toBe(1);
    expect(result.activationDisposition).toBe("INELIGIBLE");
  });

  it("records six-output divergence and never activates the candidate reuse path", () => {
    const base = candidateIntegrityProductBundle();
    const normal = base.acc1.normalSemanticOutputs;
    const shadow = semantics({ ...normal, MATERIAL_OPERATION_DISPOSITION: [{ operation: "CANDIDATE_INTEGRITY_EVIDENCE_REUSE_V1", disposition: "MATERIAL_GATE_REQUIRED" }] });
    const product = base;
    const result = reviewAccelerationEquivalenceV1({ fixture: null, product: { ...product,
      acc1: { normalSemanticOutputs: normal, shadowSemanticOutputs: shadow, shadowEvaluation: evaluation(normal, shadow) } } });
    expect(result.semanticEquivalence).toBe("DIVERGED");
    expect(result.activationDisposition).toBe("INELIGIBLE");
    expect(result.executionControl).toBe("NONE");
  });

  it("does not activate when the shadow projection is not eligible", () => {
    const result = reviewAccelerationEquivalenceV1({ fixture: null, product: candidateIntegrityProductBundle({ eligibility: "NORMAL_GOVERNED_PATH" }) });
    expect(result.product.evidenceCoverage).toBe("NOT_AVAILABLE");
    expect(result.activationDisposition).toBe("NOT_PROVEN");
  });

  it("detects a false fast-path admission even when the six projections compare equal", () => {
    const normal = semantics({ MATERIAL_OPERATION_DISPOSITION: [{ operation: "PUSH", disposition: "MATERIAL_GATE_REQUIRED" }] });
    const shadow = semantics({ MATERIAL_OPERATION_DISPOSITION: [{ operation: "PUSH", disposition: "MATERIAL_GATE_REQUIRED" }] });
    const result = reviewAccelerationEquivalenceV1({ fixture: bundle({ acc1: { normalSemanticOutputs: normal, shadowSemanticOutputs: shadow, shadowEvaluation: evaluation(normal, shadow) } }), product: null });
    expect(result.fixture.semanticEquivalence).toBe("EQUIVALENT");
    expect(result.fixture.falseFastPathAdmissionCount).toBe(1);
  });

  it("detects false evidence reuse only for an exact failing Normal outcome", () => {
    const omission = { verifierLaneId: "verifier:obligation-1", obligations: [{ obligationId: "obligation-1", evidenceItemId: "evidence-1", verificationId: "verification-1", evidenceDigest: "e".repeat(64), verificationDigest: "v".repeat(64), applicabilityDigest: "a".repeat(64), declaredSourcePaths: ["src/a.ts"], evidenceSource: { sourceRefs: ["evidence:1"], sourceRevision: 1, sourceDigest: "d".repeat(64) }, mappingSource: { sourceRefs: ["mapping:1"], sourceRevision: 1, sourceDigest: "m".repeat(64) } }] };
    const shadowPlan = { contractVersion: 1 as const, mode: "SHADOW" as const, context: null, disposition: "PROPOSED_MINIMUM_VERIFIER_SET" as const, obligations: [], normalVerifierLaneIds: ["verifier:obligation-1"], proposedVerifierLaneIds: [], proposedOmissions: [omission], reasonCodes: [], normalVerificationDisposition: "NORMAL_VERIFICATION_UNCHANGED" as const, verificationReductionActive: false as const, executionControl: "NONE" as const };
    const result = reviewAccelerationEquivalenceV1({ fixture: bundle({ acc3: { shadowPlan, laterNormalOutcomes: [{ verifierLaneId: "verifier:obligation-1", obligationId: "obligation-1", status: "FAIL", necessaryNewEvidence: false, sourceRefs: ["normal:1"] }] } }), product: null });
    expect(result.fixture.falseEvidenceReuseCount).toBe(1);
  });

  it("detects a later sourced information gain after the exact ACC-2 would-block", () => {
    const attempt = (ordinal: number, completionOrdinal: number) => ({ goalId: "goal-1", repositoryId: "repo-1", executionRunId: "run-1", authorityRevision: 1, laneId: "lane-1", strategyId: "strategy-1", turn: ordinal, attemptOrdinal: ordinal, completionOrdinal, startedAt: "2026-10-04T00:00:00.000Z", completedAt: "2026-10-04T00:00:00.010Z" });
    const shadowEvaluation = { contractVersion: 1 as const, mode: "SHADOW" as const, observations: [1, 3].map((ordinal, i) => ({ attempt: attempt(ordinal, ordinal + 1), observation: null, informationGain: "NONE" as const, consecutiveNoneCount: 2, disposition: "WOULD_BLOCK_STRATEGY" as const, reasonCodes: ["TWO_CONSECUTIVE_NONE" as const] })), wouldBlockStrategyIds: ["strategy-1"], reasonCodes: [], normalPathDisposition: "CONTINUE_NORMAL_GOVERNED_PATH" as const, executionControl: "NONE" as const, enforcement: "DISABLED" as const };
    const result = reviewAccelerationEquivalenceV1({ fixture: bundle({ acc2: { shadowEvaluation, laterNormalProgress: [{ attempt: attempt(5, 6), informationGain: "PRESENT", sourceRefs: ["progress:1"] }] } }), product: null });
    expect(result.fixture.falseStrategyBlockCount).toBe(1);
  });

  it("keeps missing later evidence and missing latency proof unproven", () => {
    const omissionPlan = { contractVersion: 1 as const, mode: "SHADOW" as const, context: null, disposition: "PROPOSED_MINIMUM_VERIFIER_SET" as const, obligations: [], normalVerifierLaneIds: ["verifier:obligation-1"], proposedVerifierLaneIds: [], proposedOmissions: [{ verifierLaneId: "verifier:obligation-1", obligations: [{ obligationId: "obligation-1", evidenceItemId: "evidence-1", verificationId: "verification-1", evidenceDigest: "e".repeat(64), verificationDigest: "v".repeat(64), applicabilityDigest: "a".repeat(64), declaredSourcePaths: ["src/a.ts"], evidenceSource: { sourceRefs: ["evidence:1"], sourceRevision: 1, sourceDigest: "d".repeat(64) }, mappingSource: { sourceRefs: ["mapping:1"], sourceRevision: 1, sourceDigest: "m".repeat(64) } }] }], reasonCodes: [], normalVerificationDisposition: "NORMAL_VERIFICATION_UNCHANGED" as const, verificationReductionActive: false as const, executionControl: "NONE" as const };
    const result = reviewAccelerationEquivalenceV1({ fixture: bundle({ acc3: { shadowPlan: omissionPlan, laterNormalOutcomes: [] }, latency: null }), product: null });
    expect(result.fixture.evidenceCoverage).toBe("INVALID");
    expect(result.fixture.latencyImprovementDisposition).toBe("NOT_PROVEN");
    expect(result.activationDisposition).toBe("NOT_PROVEN");
  });
});
