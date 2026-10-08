import { createHash } from "node:crypto";
import { canonicalContractBytes } from "./canonical.js";
import { canonicalJson } from "./goalBinding.js";
import type { GoalAcceptanceClaim, GoalProofObligation } from "./goalContractV2.js";
import type { GoalVerificationContract } from "./goalBinding.js";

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

function object(value: unknown, keys: readonly string[]): Record<string, unknown> {
  if (!value || typeof value !== "object" || Array.isArray(value)) throw new Error("invalid candidate integrity object");
  const root = value as Record<string, unknown>;
  if (Object.keys(root).length !== keys.length || Object.keys(root).some(key => !keys.includes(key))) throw new Error("invalid candidate integrity fields");
  return root;
}
function text(value: unknown): string {
  if (typeof value !== "string" || !value || value !== value.trim() || Buffer.byteLength(value, "utf8") > 256 || /[\u0000-\u001f\u007f]/u.test(value)) throw new Error("invalid candidate integrity identity");
  if (Buffer.from(value, "utf8").toString("utf8") !== value) throw new Error("invalid Unicode scalar identity");
  // Match Swift's explicit Unicode White_Space boundary rule and also reject
  // BOM at the edge. JS trim and Foundation trimming disagree on U+0085/U+FEFF.
  const scalars = [...value];
  const edgeWhitespace = (scalar: string) => /^\p{White_Space}$/u.test(scalar) || scalar === "\uFEFF";
  if (edgeWhitespace(scalars[0]) || edgeWhitespace(scalars.at(-1)!)) throw new Error("invalid candidate integrity identity boundary");
  return value;
}
function hash(value: unknown): string {
  if (typeof value !== "string" || !/^[a-f0-9]{64}$/.test(value)) throw new Error("invalid candidate integrity digest");
  return value;
}
function time(value: unknown): string {
  const result = text(value);
  if (!Number.isFinite(Date.parse(result)) || new Date(result).toISOString() !== result) throw new Error("invalid candidate integrity time");
  return result;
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
