import { createHash } from "node:crypto";
import {
  CANDIDATE_INTEGRITY_EVIDENCE_CLASS_V1,
  CANDIDATE_INTEGRITY_SCOPE_V1,
  CANDIDATE_INTEGRITY_VERIFIER_V1,
  canonicalJson,
  candidateIntegrityEvidenceRequestDigestV1,
  parseCandidateVerifierPostWriteGoalCoverageReadbackV1,
  parseCandidateIntegrityEvidenceEnvelopeV1,
  type CandidateVerifierPostWriteGoalCoverageReadbackV1,
  type CandidateIntegrityRunEvidenceReadbackV1,
  type CandidateIntegrityRunEvidenceV1,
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

function runEvidenceScope(authority: CandidateVerifierEvidenceReuseAuthorityV1): CandidateIntegrityRunEvidenceReadbackV1["scope"] {
  return {
    organizationId: authority.organizationId,
    workspaceId: authority.workspaceId,
    sessionId: authority.sessionId,
    goalId: authority.goalId,
    goalVersionId: authority.goalVersionId,
    repositoryId: authority.repositoryId,
    repositoryBindingId: authority.repositoryBindingId,
    authorityRevision: authority.authorityRevision,
    jobId: authority.jobId,
    executionRunId: authority.executionRunId,
  };
}

function postWriteCoverageScope(authority: CandidateVerifierEvidenceReuseAuthorityV1): CandidateVerifierPostWriteGoalCoverageReadbackV1["scope"] {
  return {
    organizationId: authority.organizationId,
    workspaceId: authority.workspaceId,
    sessionId: authority.sessionId,
    membershipId: authority.membershipId,
    deviceId: authority.deviceId,
    goalId: authority.goalId,
    goalVersionId: authority.goalVersionId,
    repositoryId: authority.repositoryId,
    repositoryBindingId: authority.repositoryBindingId,
    authorityRevision: authority.authorityRevision,
    jobId: authority.jobId,
    executionRunId: authority.executionRunId,
    writerLeaseId: authority.writerLeaseId,
    writerEpoch: authority.writerEpoch,
    writerFencingToken: authority.writerFencingToken,
    terminalProofDigest: authority.terminalProofDigest,
    candidateContentDigest: authority.candidateContentDigest,
  };
}

export function unprovenCandidateVerifierPostWriteGoalCoverageReadbackV1(
  authority: CandidateVerifierEvidenceReuseAuthorityV1,
  now = Date.now(),
): CandidateVerifierPostWriteGoalCoverageReadbackV1 {
  return parseCandidateVerifierPostWriteGoalCoverageReadbackV1({
    schemaVersion: 1,
    state: "NOT_PROVEN",
    scope: postWriteCoverageScope(authority),
    goalVersionDigest: authority.contractDigest.toLowerCase(),
    semanticRevision: null,
    readbackAt: Number.isFinite(now) ? new Date(now).toISOString() : new Date(0).toISOString(),
    sourceSnapshotDigest: null,
    coverage: null,
  });
}

/** Exact post-write Goal coverage from the same transactionally scoped Cloud
 * Claim Graph read used by the candidate-verifier authority endpoint. */
export function projectCandidateVerifierPostWriteGoalCoverageReadbackV1(
  authority: CandidateVerifierEvidenceReuseAuthorityV1,
  graph: GoalClaimGraphReadback,
  now = Date.now(),
): CandidateVerifierPostWriteGoalCoverageReadbackV1 {
  const scope = postWriteCoverageScope(authority);
  const goalCoverage = graph.goalClaimCoverage;
  if (!Number.isFinite(now) || graph.goalId !== authority.goalId
    || goalCoverage.state !== "PROJECTED"
    || goalCoverage.goalVersionId !== authority.goalVersionId
    || goalCoverage.goalVersionDigest !== authority.contractDigest.toLowerCase()
    || !Number.isSafeInteger(goalCoverage.semanticRevision)
    || !goalCoverage.projection) return unprovenCandidateVerifierPostWriteGoalCoverageReadbackV1(authority, now);
  const semanticRevision = goalCoverage.semanticRevision!;
  const goalVersionDigest = authority.contractDigest.toLowerCase();
  const snapshot = { scope, goalVersionDigest, semanticRevision, coverage: goalCoverage.projection };
  return parseCandidateVerifierPostWriteGoalCoverageReadbackV1({
    schemaVersion: 1,
    state: "PROJECTED",
    scope,
    goalVersionDigest,
    semanticRevision,
    readbackAt: new Date(now).toISOString(),
    sourceSnapshotDigest: createHash("sha256").update(canonicalJson(snapshot), "utf8").digest("hex"),
    coverage: goalCoverage.projection,
  });
}

export function unprovenCandidateIntegrityRunEvidenceReadbackV1(
  authority: CandidateVerifierEvidenceReuseAuthorityV1,
  now = Date.now(),
): CandidateIntegrityRunEvidenceReadbackV1 {
  return {
    schemaVersion: 1,
    state: "NOT_PROVEN",
    scope: runEvidenceScope(authority),
    readbackAt: Number.isFinite(now) ? new Date(now).toISOString() : new Date(0).toISOString(),
    sourceSnapshotDigest: null,
    candidateIntegrityEvidenceCount: null,
    matchingRunEvidenceCount: null,
    producerCompletion: "NOT_PROVEN",
    attemptAttribution: "NOT_PROVEN",
    evidence: [],
  };
}

/**
 * Run-level Candidate Integrity readback over the Cloud's complete Goal
 * EvidenceItem snapshot. A positive event is returned only when the existing
 * producer proof and current Run applicability checks both succeed. This does
 * not claim Continuation Lane/Attempt attribution or producer completion.
 */
export function projectCandidateIntegrityRunEvidenceReadbackV1(
  authority: CandidateVerifierEvidenceReuseAuthorityV1,
  graph: GoalClaimGraphReadback,
  now = Date.now(),
): CandidateIntegrityRunEvidenceReadbackV1 {
  const unavailable = () => unprovenCandidateIntegrityRunEvidenceReadbackV1(authority, now);
  try {
    if (!Number.isFinite(now) || authority.contractSchemaVersion !== 2
      || graph.goalId !== authority.goalId
      || graph.goalClaimCoverage.state !== "PROJECTED"
      || graph.goalClaimCoverage.goalVersionId !== authority.goalVersionId
      || graph.goalClaimCoverage.goalVersionDigest !== authority.contractDigest.toLowerCase()
      || !Array.isArray(graph.evidenceItems) || !Array.isArray(graph.evidenceDependencyApplicability)
      || !Array.isArray(authority.proofObligationBindings) || !Array.isArray(authority.verificationCriteria)) return unavailable();

    const candidateRows = graph.evidenceItems.filter(row => row.evidenceClass === CANDIDATE_INTEGRITY_EVIDENCE_CLASS_V1);
    const applicabilityByEvidenceId = new Map<string, Array<(typeof graph.evidenceDependencyApplicability)[number]>>();
    for (const applicability of graph.evidenceDependencyApplicability) {
      const rows = applicabilityByEvidenceId.get(applicability.evidenceId) ?? [];
      rows.push(applicability);
      applicabilityByEvidenceId.set(applicability.evidenceId, rows);
    }
    const bindings = new Map(authority.proofObligationBindings.map(binding => [binding.obligationId, binding]));
    const evidence: CandidateIntegrityRunEvidenceV1[] = [];
    const snapshotRows: Array<Record<string, unknown>> = [];
    const seenEvidenceIds = new Set<string>();
    const seenRequestIds = new Set<string>();
    let matchingRunEvidenceCount = 0;
    for (const row of candidateRows) {
      const applicabilityRows = applicabilityByEvidenceId.get(row.id) ?? [];
      if (applicabilityRows.length !== 1 || !/^[a-f0-9]{64}$/i.test(applicabilityRows[0]?.contentDigest ?? "")
        || typeof row.sourceRef !== "string" || row.sourceRef.length === 0
        || typeof row.payloadDigest !== "string" || !/^[a-f0-9]{64}$/i.test(row.payloadDigest)) return unavailable();
      const proof = parseCandidateIntegrityEvidenceEnvelopeV1(row.provenance.proof);
      const facts = proof.facts;
      snapshotRows.push({ evidenceId: row.id, payloadDigest: row.payloadDigest, terminalProofDigest: facts.terminalProofDigest,
        cloudAcceptedAt: new Date(row.observedAt).toISOString(), sourceRef: row.sourceRef,
        applicabilityDigest: applicabilityRows[0].contentDigest });
      if (facts.jobId !== authority.jobId || facts.executionRunId !== authority.executionRunId) continue;
      matchingRunEvidenceCount += 1;
      if (BINDING_FIELDS.some(key => facts[key] !== authority[key])
        || candidateIntegrityEvidenceRequestDigestV1(facts) !== row.payloadDigest) return unavailable();
      if (seenEvidenceIds.has(row.id) || seenRequestIds.has(facts.requestId)) return unavailable();
      seenEvidenceIds.add(row.id);
      seenRequestIds.add(facts.requestId);
      const binding = bindings.get(facts.obligationId);
      const criterion = authority.verificationCriteria.find(item => item.criterionId === facts.obligationId);
      const applicability = applicabilityRows[0];
      if (!binding || binding.claimId !== facts.claimId || binding.semanticScope !== CANDIDATE_INTEGRITY_SCOPE_V1
        || !criterion || criterion.verification.verifierId !== facts.verifierId
        || criterion.verification.verifierVersion !== facts.verifierVersion
        || criterion.verification.verifierPolicyVersion !== facts.verifierPolicyVersion
        || applicability.applicability === "NOT_PROVEN") return unavailable();
      const freshnessExpiresAt = row.freshnessExpiresAt ? new Date(row.freshnessExpiresAt).toISOString() : "";
      if (!freshnessExpiresAt) return unavailable();
      if (applicability.applicability === "REUSABLE" && !applicability.attestation) return unavailable();
      const freshnessExpired = Date.parse(freshnessExpiresAt) <= now;
      evidence.push(Object.freeze({
        evidenceId: row.id,
        requestId: facts.requestId,
        laneId: `verifier:${facts.obligationId}`,
        obligationId: facts.obligationId,
        claimId: facts.claimId,
        verifierId: facts.verifierId,
        verifierVersion: facts.verifierVersion,
        verifierPolicyVersion: facts.verifierPolicyVersion,
        candidateContentDigest: facts.candidateContentDigest,
        terminalProofDigest: facts.terminalProofDigest,
        payloadDigest: row.payloadDigest,
        eventStartedAt: facts.startedAt,
        eventCompletedAt: facts.completedAt,
        cloudAcceptedAt: new Date(row.observedAt).toISOString(),
        readbackAt: new Date(now).toISOString(),
        sourceRef: row.sourceRef,
        freshnessExpiresAt,
        applicability: freshnessExpired ? "STALE" : applicability.applicability,
        applicabilityReasons: Object.freeze(freshnessExpired
          ? [...new Set([...applicability.reasons, "CANDIDATE_INTEGRITY_EVIDENCE_EXPIRED"])]
          : [...applicability.reasons]),
        applicabilityDigest: applicability.contentDigest,
        attemptAttribution: "NOT_PROVEN",
      }));
    }
    const sourceSnapshotDigest = createHash("sha256").update(canonicalJson({
      contractVersion: 1,
      scope: runEvidenceScope(authority),
      goalVersionDigest: graph.goalClaimCoverage.goalVersionDigest,
      semanticRevision: graph.goalClaimCoverage.semanticRevision,
      candidateRows: snapshotRows.sort((a, b) => String(a.evidenceId).localeCompare(String(b.evidenceId))),
    }), "utf8").digest("hex");
    return {
      schemaVersion: 1,
      state: "PROVEN_COMPLETE",
      scope: runEvidenceScope(authority),
      readbackAt: new Date(now).toISOString(),
      sourceSnapshotDigest,
      candidateIntegrityEvidenceCount: candidateRows.length,
      matchingRunEvidenceCount,
      producerCompletion: "NOT_PROVEN",
      attemptAttribution: "NOT_PROVEN",
      evidence: Object.freeze(evidence),
    };
  } catch {
    return unavailable();
  }
}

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
