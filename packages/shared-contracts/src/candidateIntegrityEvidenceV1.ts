import { createHash } from "node:crypto";
import { canonicalContractBytes } from "./canonical.js";
import { canonicalJson } from "./goalBinding.js";
import type { GoalAcceptanceClaim, GoalProofObligation } from "./goalContractV2.js";
import type { GoalVerificationContract } from "./goalBinding.js";
import type { GoalClaimCoverageProjection } from "./claimEvidence.js";

export const CANDIDATE_INTEGRITY_EVIDENCE_CLASS_V1 = "CANDIDATE_INTEGRITY" as const;
export const CANDIDATE_INTEGRITY_EVIDENCE_PURPOSE_V1 = "CANDIDATE_INTEGRITY_EVIDENCE_V1" as const;
export const CANDIDATE_INTEGRITY_SCOPE_V1 = "CANDIDATE_INTEGRITY_V1" as const;
export const CANDIDATE_INTEGRITY_VERIFIER_V1 = {
  verifierId: "planloop.qemu.readonly.candidate.v1", verifierVersion: "1.1.0", verifierPolicyVersion: "readonly-candidate-v2",
} as const;

/** This scope means byte/tree integrity and fixed runtime isolation only.
 * Natural-language labels cannot broaden this typed capability into a functional test. */
export function admitCandidateIntegrityObligationV1(claim: GoalAcceptanceClaim, obligation: GoalProofObligation, verification: GoalVerificationContract): void {
  text(claim.claimId); text(obligation.claimId); text(obligation.obligationId);
  if (claim.claimId !== obligation.claimId || claim.applicability !== "APPLICABLE"
    || canonicalJson(claim.scope) !== canonicalJson({ kind: CANDIDATE_INTEGRITY_SCOPE_V1 })
    || canonicalJson(obligation.acceptableEvidenceClasses) !== canonicalJson([CANDIDATE_INTEGRITY_EVIDENCE_CLASS_V1])
    || canonicalJson(obligation.completenessRequirement) !== canonicalJson({ required: true, kind: CANDIDATE_INTEGRITY_SCOPE_V1 })
    || canonicalJson(obligation.independenceRequirement) !== canonicalJson({ required: false })
    || canonicalJson(obligation.freshnessRequirement) !== canonicalJson({ required: true })
    || Object.entries(CANDIDATE_INTEGRITY_VERIFIER_V1).some(([key, value]) => verification[key as keyof typeof CANDIDATE_INTEGRITY_VERIFIER_V1] !== value)
    || verification.freeFormCommand !== false
    || canonicalJson(Object.keys(verification.typedParameters)) !== canonicalJson(["timeoutMs"])
    || !Number.isSafeInteger(verification.typedParameters.timeoutMs)
    || Number(verification.typedParameters.timeoutMs) < 100 || Number(verification.typedParameters.timeoutMs) > 300_000
    || canonicalJson(verification.expectedResult) !== canonicalJson({ status: "PASS" })) {
    throw new Error("CANDIDATE_INTEGRITY_SEMANTIC_SCOPE_REJECTED");
  }
}

export interface CandidateIntegrityRuntimeIdentityV1 {
  qemuExecutableSha256: string;
  qemuDependencyManifestSha256: string;
  guestKernelSha256: string;
  guestInitrdSha256: string;
  verificationInputDigest: string;
  candidateTreeSha256: string;
  candidateMountMode: "ro";
  scratchMountMode: "rw";
}

/** Configured by the product/server operator, never taken from a request.
 * Pins identify an approved fixed implementation, not hardware remote attestation. */
export interface CandidateIntegrityApprovedRuntimeV1 {
  schemaVersion: 1;
  approvalRef: string;
  qemuExecutableSha256: string;
  qemuDependencyManifestSha256: string;
  guestKernelSha256: string;
  guestInitrdSha256: string;
}

export const CANDIDATE_INTEGRITY_BINDING_FIELDS_V1 = [
  "organizationId", "workspaceId", "sessionId", "membershipId", "deviceId", "goalId", "goalVersionId",
  "repositoryId", "repositoryBindingId", "authorityRevision", "jobId", "executionRunId", "writerLeaseId",
  "writerEpoch", "writerFencingToken", "baselineCommit", "terminalProofDigest", "changedPathsDigest",
  "candidateContentDigest", "contractDigest",
] as const;
const TEXT_BINDING = CANDIDATE_INTEGRITY_BINDING_FIELDS_V1.filter(key => !["authorityRevision", "writerEpoch", "writerFencingToken"].includes(key));
const RUNTIME_HASHES = ["qemuExecutableSha256", "qemuDependencyManifestSha256", "guestKernelSha256", "guestInitrdSha256"] as const;
const RUNTIME_FIELDS = [...RUNTIME_HASHES, "verificationInputDigest", "candidateTreeSha256", "candidateMountMode", "scratchMountMode"] as const;
const FACT_FIELDS = [...CANDIDATE_INTEGRITY_BINDING_FIELDS_V1, "obligationId", "claimId", "verifierId", "verifierVersion", "verifierPolicyVersion", "executionResult", "exitStatus", "startedAt", "completedAt", "runtimeIdentity", "requestId", "nonce", "issuedAt"] as const;

export interface CandidateIntegrityEvidenceFactsV1 {
  organizationId: string; workspaceId: string; sessionId: string; membershipId: string; deviceId: string;
  goalId: string; goalVersionId: string; repositoryId: string; repositoryBindingId: string; authorityRevision: number;
  jobId: string; executionRunId: string; writerLeaseId: string; writerEpoch: number; writerFencingToken: number;
  baselineCommit: string; terminalProofDigest: string; changedPathsDigest: string; candidateContentDigest: string; contractDigest: string;
  obligationId: string; claimId: string;
  verifierId: string; verifierVersion: string; verifierPolicyVersion: string;
  executionResult: "PASS"; exitStatus: 0; startedAt: string; completedAt: string;
  runtimeIdentity: CandidateIntegrityRuntimeIdentityV1;
  requestId: string; nonce: string; issuedAt: string;
}
export interface CandidateIntegrityEvidenceEnvelopeV1 {
  schemaVersion: 1;
  purpose: typeof CANDIDATE_INTEGRITY_EVIDENCE_PURPOSE_V1;
  facts: CandidateIntegrityEvidenceFactsV1;
  signature: string;
}

export interface CandidateIntegrityRunEvidenceV1 {
  readonly evidenceId: string;
  readonly requestId: string;
  readonly laneId: string;
  readonly obligationId: string;
  readonly claimId: string;
  readonly verifierId: string;
  readonly verifierVersion: string;
  readonly verifierPolicyVersion: string;
  readonly candidateContentDigest: string;
  /** Exact signed terminal proof that produced this evidence; absent only in legacy readbacks. */
  readonly terminalProofDigest?: string;
  readonly payloadDigest: string;
  readonly eventStartedAt: string;
  readonly eventCompletedAt: string;
  readonly cloudAcceptedAt: string;
  readonly readbackAt: string;
  readonly sourceRef: string;
  readonly freshnessExpiresAt: string;
  readonly applicability: "REUSABLE" | "STALE" | "INAPPLICABLE" | "NOT_PROVEN";
  readonly applicabilityReasons: readonly string[];
  readonly applicabilityDigest: string;
  readonly attemptAttribution: "NOT_PROVEN";
}

/** Cloud-complete Run snapshot; an empty evidence list never proves producer completion. */
export interface CandidateIntegrityRunEvidenceReadbackV1 {
  readonly schemaVersion: 1;
  readonly state: "PROVEN_COMPLETE" | "NOT_PROVEN";
  readonly scope: {
    readonly organizationId: string;
    readonly workspaceId: string;
    readonly sessionId: string;
    readonly goalId: string;
    readonly goalVersionId: string;
    readonly repositoryId: string;
    readonly repositoryBindingId: string;
    readonly authorityRevision: number;
    readonly jobId: string;
    readonly executionRunId: string;
  };
  readonly readbackAt: string;
  readonly sourceSnapshotDigest: string | null;
  readonly candidateIntegrityEvidenceCount: number | null;
  readonly matchingRunEvidenceCount: number | null;
  readonly producerCompletion: "NOT_PROVEN";
  readonly attemptAttribution: "NOT_PROVEN";
  readonly evidence: readonly CandidateIntegrityRunEvidenceV1[];
}

/** Fresh, read-only Goal coverage projected alongside a completed candidate's
 * exact terminal authority. It does not accept the candidate, grant another
 * Run, or close the Goal. */
export interface CandidateVerifierPostWriteGoalCoverageReadbackV1 {
  readonly schemaVersion: 1;
  readonly state: "PROJECTED" | "NOT_PROVEN";
  readonly scope: {
    readonly organizationId: string;
    readonly workspaceId: string;
    readonly sessionId: string;
    readonly membershipId: string;
    readonly deviceId: string;
    readonly goalId: string;
    readonly goalVersionId: string;
    readonly repositoryId: string;
    readonly repositoryBindingId: string;
    readonly authorityRevision: number;
    readonly jobId: string;
    readonly executionRunId: string;
    readonly writerLeaseId: string;
    readonly writerEpoch: number;
    readonly writerFencingToken: number;
    readonly terminalProofDigest: string;
    readonly candidateContentDigest: string;
  };
  readonly goalVersionDigest: string;
  readonly semanticRevision: number | null;
  readonly readbackAt: string;
  readonly sourceSnapshotDigest: string | null;
  readonly coverage: GoalClaimCoverageProjection | null;
}

const POST_WRITE_COVERAGE_STATES = ["COMPLETE", "PARTIAL", "CONFLICTED", "NOT_APPLICABLE"] as const;

function parseCoverageProjection(value: unknown): GoalClaimCoverageProjection {
  const root = object(value, [
    "coverageNumerator", "coverageDenominator", "coverageRatio", "coverageState",
    "unresolvedRequiredClaimIds", "conflictedRequiredClaimIds", "requiredObligationCount",
    "satisfiedObligationCount", "obligationCoverageRatio", "unresolvedObligationIds",
    "conflictedCriticalClaimIds", "closureCoverageState",
  ]);
  const count = (entry: unknown, name: string): number => nonnegativeCount(entry, name);
  const ratio = (entry: unknown, name: string): number | null => {
    if (entry === null) return null;
    if (typeof entry !== "number" || !Number.isFinite(entry) || entry < 0 || entry > 1) throw new Error(`invalid ${name}`);
    return entry;
  };
  const ids = (entry: unknown, name: string, maximum = 256): readonly string[] => {
    if (!Array.isArray(entry) || entry.length > maximum) throw new Error(`invalid ${name}`);
    return Object.freeze(entry.map(item => text(item)));
  };
  if (!(POST_WRITE_COVERAGE_STATES as readonly unknown[]).includes(root.coverageState)
    || !(POST_WRITE_COVERAGE_STATES as readonly unknown[]).includes(root.closureCoverageState)) throw new Error("invalid Goal coverage state");
  const coverageNumerator = count(root.coverageNumerator, "coverage numerator");
  const coverageDenominator = count(root.coverageDenominator, "coverage denominator");
  const requiredObligationCount = count(root.requiredObligationCount, "required obligation count");
  const satisfiedObligationCount = count(root.satisfiedObligationCount, "satisfied obligation count");
  if (coverageNumerator > coverageDenominator || satisfiedObligationCount > requiredObligationCount) throw new Error("invalid Goal coverage counts");
  return Object.freeze({
    coverageNumerator,
    coverageDenominator,
    coverageRatio: ratio(root.coverageRatio, "coverage ratio"),
    coverageState: root.coverageState as GoalClaimCoverageProjection["coverageState"],
    unresolvedRequiredClaimIds: ids(root.unresolvedRequiredClaimIds, "unresolved claim IDs"),
    conflictedRequiredClaimIds: ids(root.conflictedRequiredClaimIds, "conflicted claim IDs"),
    requiredObligationCount,
    satisfiedObligationCount,
    obligationCoverageRatio: ratio(root.obligationCoverageRatio, "obligation coverage ratio"),
    unresolvedObligationIds: ids(root.unresolvedObligationIds, "unresolved obligation IDs"),
    conflictedCriticalClaimIds: ids(root.conflictedCriticalClaimIds, "conflicted critical claim IDs"),
    closureCoverageState: root.closureCoverageState as GoalClaimCoverageProjection["closureCoverageState"],
  });
}

export function parseCandidateVerifierPostWriteGoalCoverageReadbackV1(value: unknown): CandidateVerifierPostWriteGoalCoverageReadbackV1 {
  const raw = object(value, ["schemaVersion", "state", "scope", "goalVersionDigest", "semanticRevision", "readbackAt", "sourceSnapshotDigest", "coverage"]);
  if (raw.schemaVersion !== 1 || (raw.state !== "PROJECTED" && raw.state !== "NOT_PROVEN")) throw new Error("invalid post-write Goal coverage readback");
  const scope = object(raw.scope, ["organizationId", "workspaceId", "sessionId", "membershipId", "deviceId", "goalId", "goalVersionId", "repositoryId", "repositoryBindingId", "authorityRevision", "jobId", "executionRunId", "writerLeaseId", "writerEpoch", "writerFencingToken", "terminalProofDigest", "candidateContentDigest"]);
  const uuid = (entry: unknown, name: string): string => {
    const result = text(entry, name);
    if (!/^[a-f0-9]{8}-[a-f0-9]{4}-[1-5][a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/iu.test(result)) throw new Error(`invalid ${name}`);
    return result;
  };
  if (!Number.isSafeInteger(scope.authorityRevision) || Number(scope.authorityRevision) < 1
    || !Number.isSafeInteger(scope.writerEpoch) || Number(scope.writerEpoch) < 1
    || !Number.isSafeInteger(scope.writerFencingToken) || Number(scope.writerFencingToken) < 1) throw new Error("invalid post-write authority or lease revision");
  const normalizedScope = Object.freeze({
    organizationId: uuid(scope.organizationId, "organizationId"),
    workspaceId: uuid(scope.workspaceId, "workspaceId"),
    sessionId: uuid(scope.sessionId, "sessionId"),
    membershipId: uuid(scope.membershipId, "membershipId"),
    deviceId: uuid(scope.deviceId, "deviceId"),
    goalId: uuid(scope.goalId, "goalId"),
    goalVersionId: uuid(scope.goalVersionId, "goalVersionId"),
    repositoryId: uuid(scope.repositoryId, "repositoryId"),
    repositoryBindingId: uuid(scope.repositoryBindingId, "repositoryBindingId"),
    authorityRevision: Number(scope.authorityRevision),
    jobId: uuid(scope.jobId, "jobId"),
    executionRunId: uuid(scope.executionRunId, "executionRunId"),
    writerLeaseId: text(scope.writerLeaseId, "writerLeaseId"),
    writerEpoch: Number(scope.writerEpoch),
    writerFencingToken: Number(scope.writerFencingToken),
    terminalProofDigest: hash(scope.terminalProofDigest, "terminalProofDigest"),
    candidateContentDigest: hash(scope.candidateContentDigest, "candidateContentDigest"),
  });
  const goalVersionDigest = hash(raw.goalVersionDigest, "goalVersionDigest");
  const readbackAt = time(raw.readbackAt);
  if (raw.state === "NOT_PROVEN") {
    if (raw.semanticRevision !== null || raw.sourceSnapshotDigest !== null || raw.coverage !== null) throw new Error("invalid NOT_PROVEN post-write coverage readback");
    return Object.freeze({ schemaVersion: 1, state: "NOT_PROVEN", scope: normalizedScope, goalVersionDigest, semanticRevision: null, readbackAt, sourceSnapshotDigest: null, coverage: null });
  }
  if (!Number.isSafeInteger(raw.semanticRevision) || Number(raw.semanticRevision) < 0) throw new Error("invalid post-write semantic revision");
  const semanticRevision = Number(raw.semanticRevision);
  const coverage = parseCoverageProjection(raw.coverage);
  const sourceSnapshotDigest = hash(raw.sourceSnapshotDigest, "sourceSnapshotDigest");
  const expectedDigest = createHash("sha256").update(canonicalJson({ scope: normalizedScope, goalVersionDigest, semanticRevision, coverage }), "utf8").digest("hex");
  if (expectedDigest !== sourceSnapshotDigest) throw new Error("post-write Goal coverage source digest mismatch");
  return Object.freeze({ schemaVersion: 1, state: "PROJECTED", scope: normalizedScope, goalVersionDigest, semanticRevision, readbackAt, sourceSnapshotDigest, coverage });
}

function object(value: unknown, keys: readonly string[], optionalKeys: readonly string[] = []): Record<string, unknown> {
  if (!value || typeof value !== "object" || Array.isArray(value)) throw new Error("invalid candidate integrity object");
  const root = value as Record<string, unknown>;
  const allowedKeys = new Set([...keys, ...optionalKeys]);
  if (keys.some(key => !Object.hasOwn(root, key)) || Object.keys(root).some(key => !allowedKeys.has(key))) throw new Error("invalid candidate integrity fields");
  return root;
}
function text(value: unknown, name = "identity"): string {
  if (typeof value !== "string" || !value || value !== value.trim() || Buffer.byteLength(value, "utf8") > 256 || /[\u0000-\u001f\u007f]/u.test(value)) throw new Error(`invalid candidate integrity ${name}`);
  if (Buffer.from(value, "utf8").toString("utf8") !== value) throw new Error("invalid Unicode scalar identity");
  // Match Swift's explicit Unicode White_Space boundary rule and also reject
  // BOM at the edge. JS trim and Foundation trimming disagree on U+0085/U+FEFF.
  const scalars = [...value];
  const edgeWhitespace = (scalar: string) => /^\p{White_Space}$/u.test(scalar) || scalar === "\uFEFF";
  if (edgeWhitespace(scalars[0]) || edgeWhitespace(scalars.at(-1)!)) throw new Error("invalid candidate integrity identity boundary");
  return value;
}
function hash(value: unknown, name = "digest"): string {
  if (typeof value !== "string" || !/^[a-f0-9]{64}$/.test(value)) throw new Error(`invalid candidate integrity ${name}`);
  return value;
}
function time(value: unknown): string {
  const result = text(value);
  if (!Number.isFinite(Date.parse(result)) || new Date(result).toISOString() !== result) throw new Error("invalid candidate integrity time");
  return result;
}

function nonnegativeCount(value: unknown, field: string): number {
  if (!Number.isSafeInteger(value) || Number(value) < 0 || Number(value) > 100_000) throw new Error(`invalid ${field}`);
  return Number(value);
}

export function parseCandidateIntegrityRunEvidenceReadbackV1(value: unknown): CandidateIntegrityRunEvidenceReadbackV1 {
  const raw = object(value, ["schemaVersion", "state", "scope", "readbackAt", "sourceSnapshotDigest", "candidateIntegrityEvidenceCount", "matchingRunEvidenceCount", "producerCompletion", "attemptAttribution", "evidence"]);
  if (raw.schemaVersion !== 1 || (raw.state !== "PROVEN_COMPLETE" && raw.state !== "NOT_PROVEN")
    || raw.producerCompletion !== "NOT_PROVEN" || raw.attemptAttribution !== "NOT_PROVEN") throw new Error("invalid Candidate Integrity Run readback");
  const scopeRaw = object(raw.scope, ["organizationId", "workspaceId", "sessionId", "goalId", "goalVersionId", "repositoryId", "repositoryBindingId", "authorityRevision", "jobId", "executionRunId"]);
  for (const key of ["organizationId", "workspaceId", "sessionId", "goalId", "goalVersionId", "repositoryId", "repositoryBindingId", "jobId", "executionRunId"] as const) {
    if (!/^[a-f0-9]{8}-[a-f0-9]{4}-[1-5][a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/iu.test(String(scopeRaw[key]))) throw new Error("invalid Candidate Integrity Run readback scope");
  }
  if (!Number.isSafeInteger(scopeRaw.authorityRevision) || Number(scopeRaw.authorityRevision) < 1) throw new Error("invalid Candidate Integrity Run authority revision");
  const authorityRevision = Number(scopeRaw.authorityRevision);
  const readbackAt = time(raw.readbackAt);
  if (!Array.isArray(raw.evidence) || raw.evidence.length > 1_024) throw new Error("invalid Candidate Integrity Run evidence list");
  const evidence = raw.evidence.map(input => {
    const item = object(input, ["evidenceId", "requestId", "laneId", "obligationId", "claimId", "verifierId", "verifierVersion", "verifierPolicyVersion", "candidateContentDigest", "payloadDigest", "eventStartedAt", "eventCompletedAt", "cloudAcceptedAt", "readbackAt", "sourceRef", "freshnessExpiresAt", "applicability", "applicabilityReasons", "applicabilityDigest", "attemptAttribution"], ["terminalProofDigest"]);
    const evidenceId = text(item.evidenceId);
    if (!/^[a-f0-9]{8}-[a-f0-9]{4}-[1-5][a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/iu.test(evidenceId)) throw new Error("invalid Candidate Integrity Run evidence ID");
    const obligationId = text(item.obligationId);
    if (item.laneId !== `verifier:${obligationId}` || item.attemptAttribution !== "NOT_PROVEN") throw new Error("invalid Candidate Integrity Run lane binding");
    if (item.applicability !== "REUSABLE" && item.applicability !== "STALE" && item.applicability !== "INAPPLICABLE" && item.applicability !== "NOT_PROVEN") throw new Error("invalid Candidate Integrity Run applicability");
    if (!Array.isArray(item.applicabilityReasons) || item.applicabilityReasons.length > 64) throw new Error("invalid Candidate Integrity Run applicability reasons");
    const eventStartedAt = time(item.eventStartedAt);
    const eventCompletedAt = time(item.eventCompletedAt);
    const cloudAcceptedAt = time(item.cloudAcceptedAt);
    const eventReadbackAt = time(item.readbackAt);
    const freshnessExpiresAt = time(item.freshnessExpiresAt);
    if (Date.parse(eventCompletedAt) < Date.parse(eventStartedAt)
      || Date.parse(cloudAcceptedAt) < Date.parse(eventCompletedAt)
      || Date.parse(eventReadbackAt) < Date.parse(cloudAcceptedAt)
      || Date.parse(freshnessExpiresAt) <= Date.parse(eventCompletedAt)
      || Date.parse(eventReadbackAt) > Date.parse(readbackAt)) throw new Error("invalid Candidate Integrity Run event timing");
    return Object.freeze({
      evidenceId,
      requestId: text(item.requestId),
      laneId: `verifier:${obligationId}`,
      obligationId,
      claimId: text(item.claimId),
      verifierId: text(item.verifierId),
      verifierVersion: text(item.verifierVersion),
      verifierPolicyVersion: text(item.verifierPolicyVersion),
      candidateContentDigest: hash(item.candidateContentDigest),
      ...(item.terminalProofDigest === undefined ? {} : { terminalProofDigest: hash(item.terminalProofDigest, "terminalProofDigest") }),
      payloadDigest: hash(item.payloadDigest),
      eventStartedAt,
      eventCompletedAt,
      cloudAcceptedAt,
      readbackAt: eventReadbackAt,
      sourceRef: text(item.sourceRef),
      freshnessExpiresAt,
      applicability: item.applicability,
      applicabilityReasons: Object.freeze(item.applicabilityReasons.map(reason => text(reason))),
      applicabilityDigest: hash(item.applicabilityDigest),
      attemptAttribution: "NOT_PROVEN" as const,
    });
  });
  const candidateIntegrityEvidenceCount = raw.candidateIntegrityEvidenceCount === null ? null : nonnegativeCount(raw.candidateIntegrityEvidenceCount, "candidate integrity evidence count");
  const matchingRunEvidenceCount = raw.matchingRunEvidenceCount === null ? null : nonnegativeCount(raw.matchingRunEvidenceCount, "matching Run evidence count");
  const sourceSnapshotDigest = raw.sourceSnapshotDigest === null ? null : hash(raw.sourceSnapshotDigest);
  if (raw.state === "PROVEN_COMPLETE") {
    if (candidateIntegrityEvidenceCount === null || matchingRunEvidenceCount === null || sourceSnapshotDigest === null
      || matchingRunEvidenceCount !== evidence.length || candidateIntegrityEvidenceCount < matchingRunEvidenceCount) throw new Error("incomplete Candidate Integrity Run snapshot");
  } else if (candidateIntegrityEvidenceCount !== null || matchingRunEvidenceCount !== null || sourceSnapshotDigest !== null || evidence.length !== 0) {
    throw new Error("invalid NOT_PROVEN Candidate Integrity Run snapshot");
  }
  return Object.freeze({
    schemaVersion: 1,
    state: raw.state,
    scope: Object.freeze({
      organizationId: String(scopeRaw.organizationId), workspaceId: String(scopeRaw.workspaceId), sessionId: String(scopeRaw.sessionId),
      goalId: String(scopeRaw.goalId), goalVersionId: String(scopeRaw.goalVersionId), repositoryId: String(scopeRaw.repositoryId),
      repositoryBindingId: String(scopeRaw.repositoryBindingId), authorityRevision, jobId: String(scopeRaw.jobId), executionRunId: String(scopeRaw.executionRunId),
    }),
    readbackAt,
    sourceSnapshotDigest,
    candidateIntegrityEvidenceCount,
    matchingRunEvidenceCount,
    producerCompletion: "NOT_PROVEN",
    attemptAttribution: "NOT_PROVEN",
    evidence: Object.freeze(evidence),
  });
}

export function parseCandidateIntegrityApprovedRuntimeV1(value: unknown): CandidateIntegrityApprovedRuntimeV1 {
  const raw = object(value, ["schemaVersion", "approvalRef", ...RUNTIME_HASHES]);
  if (raw.schemaVersion !== 1) throw new Error("invalid approved runtime version");
  const result = { schemaVersion: 1 as const, approvalRef: text(raw.approvalRef), ...Object.fromEntries(RUNTIME_HASHES.map(key => [key, hash(raw[key])])) } as CandidateIntegrityApprovedRuntimeV1;
  return Object.freeze(result);
}
export function candidateIntegrityRuntimeApprovalDigestV1(value: CandidateIntegrityApprovedRuntimeV1): string {
  return createHash("sha256").update(canonicalJson({ ...parseCandidateIntegrityApprovedRuntimeV1(value), ...CANDIDATE_INTEGRITY_VERIFIER_V1 })).digest("hex");
}

export function parseCandidateIntegrityEvidenceFactsV1(value: unknown): CandidateIntegrityEvidenceFactsV1 {
  const raw = object(value, FACT_FIELDS);
  text(raw.requestId);
  const nonce = text(raw.nonce);
  for (const key of TEXT_BINDING) text(raw[key]);
  for (const key of ["organizationId", "workspaceId", "sessionId", "membershipId", "deviceId", "goalId", "goalVersionId", "repositoryId", "repositoryBindingId", "jobId", "executionRunId", "requestId"]) {
    if (!/^[a-f0-9]{8}-[a-f0-9]{4}-[1-5][a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/.test(String(raw[key]))) throw new Error("invalid candidate integrity UUID");
  }
  for (const key of ["authorityRevision", "writerEpoch", "writerFencingToken"]) if (!Number.isSafeInteger(raw[key]) || Number(raw[key]) < 1) throw new Error("invalid candidate integrity fencing");
  for (const key of ["terminalProofDigest", "changedPathsDigest", "candidateContentDigest", "contractDigest"]) hash(raw[key]);
  if (!/^(?:[a-f0-9]{40}|[a-f0-9]{64})$/.test(String(raw.baselineCommit))) throw new Error("invalid candidate integrity baseline");
  text(raw.obligationId); text(raw.claimId);
  if (Object.entries(CANDIDATE_INTEGRITY_VERIFIER_V1).some(([key, value]) => raw[key] !== value) || raw.executionResult !== "PASS" || raw.exitStatus !== 0) throw new Error("unsupported candidate integrity result");
  const startedAt = time(raw.startedAt), completedAt = time(raw.completedAt), issuedAt = time(raw.issuedAt);
  if (Date.parse(startedAt) > Date.parse(completedAt) || Date.parse(completedAt) > Date.parse(issuedAt) || Date.parse(completedAt) - Date.parse(startedAt) > 360_000) throw new Error("invalid candidate integrity execution window");
  if (!/^[A-Za-z0-9_-]{8,256}$/.test(nonce)) throw new Error("invalid candidate integrity nonce");
  const runtime = object(raw.runtimeIdentity, RUNTIME_FIELDS);
  for (const key of [...RUNTIME_HASHES, "verificationInputDigest", "candidateTreeSha256"]) hash(runtime[key]);
  if (runtime.candidateMountMode !== "ro" || runtime.scratchMountMode !== "rw") throw new Error("invalid candidate integrity isolation");
  return Object.freeze({ ...raw, runtimeIdentity: Object.freeze({ ...runtime }) }) as unknown as CandidateIntegrityEvidenceFactsV1;
}

export function parseCandidateIntegrityEvidenceEnvelopeV1(value: unknown): CandidateIntegrityEvidenceEnvelopeV1 {
  const raw = object(value, ["schemaVersion", "purpose", "facts", "signature"]);
  if (raw.schemaVersion !== 1 || raw.purpose !== CANDIDATE_INTEGRITY_EVIDENCE_PURPOSE_V1 || typeof raw.signature !== "string" || !/^[A-Za-z0-9_-]{86}$/.test(raw.signature)) throw new Error("invalid candidate integrity envelope");
  if (Buffer.from(raw.signature, "base64url").length !== 64 || Buffer.from(raw.signature, "base64url").toString("base64url") !== raw.signature) throw new Error("noncanonical candidate integrity signature");
  return { schemaVersion: 1, purpose: CANDIDATE_INTEGRITY_EVIDENCE_PURPOSE_V1, facts: parseCandidateIntegrityEvidenceFactsV1(raw.facts), signature: raw.signature };
}

export function canonicalCandidateIntegrityEvidenceV1Bytes(value: CandidateIntegrityEvidenceFactsV1): Uint8Array {
  const facts = parseCandidateIntegrityEvidenceFactsV1(value);
  return canonicalContractBytes(CANDIDATE_INTEGRITY_EVIDENCE_PURPOSE_V1, [
    ["method", "POST"], ["path", `/v1/goals/${facts.goalId}/candidate-integrity-evidence`],
    ...FACT_FIELDS.map(key => [key, key === "runtimeIdentity" ? canonicalJson(facts.runtimeIdentity) : String(facts[key])] as const),
  ]);
}
export function candidateIntegrityEvidenceRequestDigestV1(facts: CandidateIntegrityEvidenceFactsV1): string {
  return createHash("sha256").update(canonicalCandidateIntegrityEvidenceV1Bytes(facts)).digest("hex");
}
