import {
  CANDIDATE_INTEGRITY_EVIDENCE_CLASS_V1,
  CANDIDATE_INTEGRITY_SCOPE_V1,
  CANDIDATE_INTEGRITY_VERIFIER_V1,
  parseCandidateIntegrityEvidenceEnvelopeV1,
  type CandidateIntegrityRuntimeIdentityV1,
} from "@planloop/shared-contracts";
import type { GoalClaimGraphReadback } from "./claimEvidenceService.js";

export interface CandidateVerifierEvidenceReuseAuthorityV1 {
  schemaVersion: number;
  organizationId: string;
  workspaceId: string;
  sessionId: string;
  membershipId: string;
  deviceId: string;
  goalId: string;
  goalVersionId: string;
  repositoryId: string;
  repositoryBindingId: string;
  authorityRevision: number;
  baselineCommit: string;
  jobId: string;
  executionRunId: string;
  writerLeaseId: string;
  writerEpoch: number;
  writerFencingToken: number;
  terminalProofDigest: string;
  changedPathsDigest: string;
  candidateContentDigest: string;
  contractDigest: string;
  contractSchemaVersion: number;
  verificationCriteria: readonly { criterionId: string; verification: { verifierId: string; verifierVersion: string; verifierPolicyVersion: string } }[];
  proofObligationBindings?: readonly { obligationId: string; claimId: string; semanticScope?: string }[];
}

/** Positive-only, path-free evidence projection. A missing, stale, ambiguous,
 * mismatched, or malformed row produces no reusable item and leaves the
 * verifier required. The underlying readGoalClaimGraph read already performs
 * the Candidate Integrity signature, current authority, verification, edge,
 * freshness, runtime-approval, and exact Job/Run applicability checks. */
export interface CandidateVerifierEvidenceReuseV1 {
  schemaVersion: 1;
  evidenceId: string;
  obligationId: string;
  claimId: string;
  candidateContentDigest: string;
  contractDigest: string;
  verifierId: string;
  verifierVersion: string;
  verifierPolicyVersion: string;
  runtimeIdentity: CandidateIntegrityRuntimeIdentityV1;
  completedAt: string;
  freshnessExpiresAt: string;
  applicabilityDigest: string;
}

const BINDING_FIELDS = [
  "organizationId", "workspaceId", "sessionId", "membershipId", "deviceId", "goalId", "goalVersionId",
  "repositoryId", "repositoryBindingId", "authorityRevision", "jobId", "executionRunId", "writerLeaseId",
  "writerEpoch", "writerFencingToken", "baselineCommit", "terminalProofDigest", "changedPathsDigest",
  "candidateContentDigest", "contractDigest",
] as const;

export function projectReusableCandidateIntegrityEvidenceV1(
  authority: CandidateVerifierEvidenceReuseAuthorityV1,
  graph: GoalClaimGraphReadback,
  now = Date.now(),
): CandidateVerifierEvidenceReuseV1[] {
  if (authority.contractSchemaVersion !== 2 || graph.goalId !== authority.goalId
    || !Array.isArray(authority.proofObligationBindings) || authority.proofObligationBindings.length === 0
    || authority.proofObligationBindings.length !== authority.verificationCriteria.length) return [];

  const projected: CandidateVerifierEvidenceReuseV1[] = [];
  const seen = new Set<string>();
  const applicabilityByEvidenceId = new Map<string, Array<(typeof graph.evidenceDependencyApplicability)[number]>>();
  for (const applicability of graph.evidenceDependencyApplicability) {
    const values = applicabilityByEvidenceId.get(applicability.evidenceId) ?? [];
    values.push(applicability);
    applicabilityByEvidenceId.set(applicability.evidenceId, values);
  }
  for (const binding of authority.proofObligationBindings) {
    if (binding.semanticScope !== CANDIDATE_INTEGRITY_SCOPE_V1 || seen.has(binding.obligationId)) continue;
    seen.add(binding.obligationId);
    const criteria = authority.verificationCriteria.filter(value => value.criterionId === binding.obligationId);
    if (criteria.length !== 1) continue;
    const verification = criteria[0].verification;
    if (Object.entries(CANDIDATE_INTEGRITY_VERIFIER_V1).some(([key, value]) => verification[key as keyof typeof verification] !== value)) continue;

    const matches: CandidateVerifierEvidenceReuseV1[] = [];
    for (const evidence of graph.evidenceItems) {
      if (evidence.evidenceClass !== CANDIDATE_INTEGRITY_EVIDENCE_CLASS_V1) continue;
      const dependencies = applicabilityByEvidenceId.get(evidence.id) ?? [];
      if (dependencies.length !== 1 || dependencies[0].applicability !== "REUSABLE" || !dependencies[0].attestation) continue;
      try {
        const proof = parseCandidateIntegrityEvidenceEnvelopeV1(evidence.provenance.proof);
        const facts = proof.facts;
        if (facts.obligationId !== binding.obligationId || facts.claimId !== binding.claimId
          || facts.verifierId !== verification.verifierId || facts.verifierVersion !== verification.verifierVersion
          || facts.verifierPolicyVersion !== verification.verifierPolicyVersion
          || BINDING_FIELDS.some(key => facts[key] !== authority[key])) continue;
        const completedAt = Date.parse(facts.completedAt);
        const freshnessExpiresAt = evidence.freshnessExpiresAt ? Date.parse(evidence.freshnessExpiresAt) : NaN;
        if (!Number.isFinite(completedAt) || !Number.isFinite(freshnessExpiresAt)
          || completedAt > now || freshnessExpiresAt <= now || freshnessExpiresAt - completedAt !== 5 * 60_000) continue;
        matches.push({
          schemaVersion: 1,
          evidenceId: evidence.id,
          obligationId: facts.obligationId,
          claimId: facts.claimId,
          candidateContentDigest: facts.candidateContentDigest,
          contractDigest: facts.contractDigest,
          verifierId: facts.verifierId,
          verifierVersion: facts.verifierVersion,
          verifierPolicyVersion: facts.verifierPolicyVersion,
          runtimeIdentity: facts.runtimeIdentity,
          completedAt: facts.completedAt,
          freshnessExpiresAt: new Date(freshnessExpiresAt).toISOString(),
          applicabilityDigest: dependencies[0].contentDigest,
        });
      } catch {
        // Invalid or unknown proof never becomes a positive reuse projection.
      }
    }
    // Multiple apparently reusable rows are ambiguous. Do not choose newest or
    // otherwise let caller ordering select a reuse authority.
    if (matches.length === 1 && !projected.some(value => value.obligationId === binding.obligationId)) projected.push(matches[0]);
  }
  return projected;
}
