import { createHash, randomUUID } from "node:crypto";
import { Prisma, type PrismaClient } from "@prisma/client";
import {
  canonicalContractBytes,
  createAcceptedCandidateEscrowManifestV2,
  verifyAcceptedCandidateEscrowManifestV2,
  type AcceptedCandidateEscrowV2Manifest,
  type CandidateContentIdentityV1FileManifest,
} from "@planloop/shared-contracts";
import { CloudDomainError } from "./errors.js";
import { materializeEngineeringExecutionPmAcceptanceV2Evidence } from "./engineeringExecutionPmAcceptanceService.js";
import { readWriterLeaseCustody, type WriterLeaseCustodyStore } from "./writerLeaseRecoveryService.js";

type Db = PrismaClient & Record<string, any>;
type Tx = Record<string, any>;
type Row = Record<string, any>;

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const DIGEST = /^[a-f0-9]{64}$/i;
const MAX_EVIDENCE_AGE_MS = 24 * 60 * 60 * 1_000;
const MAX_FILE_BYTES = 32 * 1024 * 1024;
const MAX_FILE_COUNT = 2_048;

export interface ComposeAcceptedCandidateEscrowAuthorityInput {
  organizationId: string;
  workspaceId: string;
  jobId: string;
  executionRunId: string;
  terminalProofDigest: string;
  changedPaths: readonly string[];
  files: readonly CandidateContentIdentityV1FileManifest[];
  idempotencyKey: string;
  actorUserId: string;
  now?: Date;
}

export interface AcceptedCandidateEscrowAuthorityReadback {
  id: string;
  organizationId: string;
  workspaceId: string;
  goalId: string;
  goalVersionId: string;
  repositoryBindingId: string;
  repositoryId: string;
  deviceId: string;
  jobId: string;
  executionRunId: string;
  pmAcceptanceId: string;
  terminalProofDigest: string;
  candidateContentDigest: string;
  custodyRevision: number;
  baselineCommit: string;
  acceptedDiffSha256: string;
  changedPathsDigest: string;
  reviewEvidenceSetDigest: string;
  verifierEvidenceDigest: string;
  pmAcceptanceDigest: string;
  acceptedEscrowDigest: string;
  durableEscrowProven: false;
  manifest: AcceptedCandidateEscrowV2Manifest;
  requestDigest: string;
  auditEventId: string;
  createdAt: string;
}

function reject(code: string, message: string, status = 409): never {
  throw new CloudDomainError(code, message, status);
}

function sha256(bytes: Uint8Array): string {
  return createHash("sha256").update(bytes).digest("hex");
}

function canonicalDigest(domain: string, entries: readonly (readonly [string, string])[]): string {
  return sha256(canonicalContractBytes(domain, entries));
}

function stableJson(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(stableJson).join(",")}]`;
  if (value && typeof value === "object") {
    const record = value as Record<string, unknown>;
    return `{${Object.keys(record).sort().map(key => `${JSON.stringify(key)}:${stableJson(record[key])}`).join(",")}}`;
  }
  return JSON.stringify(value) ?? "null";
}

function iso(value: unknown, field: string): string {
  const date = value instanceof Date ? value : new Date(value as string | number);
  if (!Number.isFinite(date.getTime())) reject("ACCEPTED_ESCROW_EVIDENCE_INVALID", `${field} is invalid`, 500);
  return date.toISOString();
}

function parseInput(input: ComposeAcceptedCandidateEscrowAuthorityInput): ComposeAcceptedCandidateEscrowAuthorityInput {
  for (const [field, value] of Object.entries({
    organizationId: input.organizationId,
    workspaceId: input.workspaceId,
    jobId: input.jobId,
    executionRunId: input.executionRunId,
    actorUserId: input.actorUserId,
  })) {
    if (typeof value !== "string" || !UUID.test(value)) reject("ACCEPTED_ESCROW_REQUEST_INVALID", `${field} must be a UUID`, 400);
  }
  if (!DIGEST.test(input.terminalProofDigest)) reject("ACCEPTED_ESCROW_REQUEST_INVALID", "terminalProofDigest must be SHA-256", 400);
  if (!Array.isArray(input.changedPaths) || input.changedPaths.length < 1 || input.changedPaths.length > MAX_FILE_COUNT
    || input.changedPaths.some(path => typeof path !== "string" || path.length < 1 || path.length > 512)
    || new Set(input.changedPaths).size !== input.changedPaths.length) {
    reject("ACCEPTED_ESCROW_REQUEST_INVALID", "changedPaths must be a unique bounded path list", 400);
  }
  if (!Array.isArray(input.files) || input.files.length !== input.changedPaths.length || input.files.length > MAX_FILE_COUNT) {
    reject("ACCEPTED_ESCROW_REQUEST_INVALID", "file identities must exactly cover changedPaths", 400);
  }
  let totalBytes = 0;
  for (const file of input.files) {
    if (!file || typeof file.path !== "string" || typeof file.sha256 !== "string" || !DIGEST.test(file.sha256)
      || !Number.isSafeInteger(file.byteLength) || file.byteLength < 0 || file.byteLength > MAX_FILE_BYTES - totalBytes) {
      reject("ACCEPTED_ESCROW_REQUEST_INVALID", "candidate file identities are invalid or exceed the byte limit", 400);
    }
    totalBytes += file.byteLength;
  }
  if (typeof input.idempotencyKey !== "string" || input.idempotencyKey.length < 1 || input.idempotencyKey.length > 256
    || input.idempotencyKey !== input.idempotencyKey.trim()) reject("ACCEPTED_ESCROW_REQUEST_INVALID", "idempotencyKey must be bounded", 400);
  return {
    ...input,
    terminalProofDigest: input.terminalProofDigest.toLowerCase(),
    changedPaths: [...input.changedPaths],
    files: input.files.map(file => ({ path: file.path, sha256: file.sha256.toLowerCase(), byteLength: file.byteLength })),
  };
}

function evidenceDigest(rows: readonly Row[]): string {
  const entries = rows.slice().sort((left, right) => String(left.id).localeCompare(String(right.id))).map(row => [
    String(row.id),
    `${String(row.evidenceClass)}:${String(row.payloadDigest).toLowerCase()}:${iso(row.observedAt, "observedAt")}:${iso(row.freshnessExpiresAt, "freshnessExpiresAt")}`,
  ] as const);
  return canonicalDigest("ENGINEERING_EXECUTION_PM_ACCEPTANCE_EVIDENCE_V1", entries);
}

function materializeReviewEvidenceSet(input: {
  job: Row;
  acceptance: Row;
  candidateContentDigest: string;
  evidenceRows: readonly Row[];
}): Uint8Array {
  const rows = input.evidenceRows.slice().sort((left, right) => String(left.id).localeCompare(String(right.id)));
  const fields: [string, string][] = [
    ["organization_id", input.job.organizationId], ["workspace_id", input.job.workspaceId], ["goal_id", input.job.goalId],
    ["goal_version_id", input.job.goalVersionId], ["repository_binding_id", input.job.repositoryBindingId],
    ["repository_id", input.job.repositoryId], ["device_id", input.job.targetDeviceId], ["job_id", input.job.id],
    ["execution_run_id", input.job.executionRunId], ["terminal_proof_digest", input.acceptance.terminalProofDigest],
    ["candidate_content_digest", input.candidateContentDigest], ["reviewed_custody_revision", String(input.acceptance.reviewedCustodyRevision)],
    ["baseline_commit", String(input.acceptance.reviewedBaselineCommit).toLowerCase()],
    ["accepted_diff_sha256", String(input.acceptance.reviewedDiffSha256).toLowerCase()],
    ["changed_paths_digest", String(input.acceptance.reviewedChangedPathsDigest).toLowerCase()],
    ["evidence_count", String(rows.length)],
  ];
  rows.forEach((row, index) => {
    const prefix = `evidence_${String(index).padStart(4, "0")}`;
    fields.push(
      [`${prefix}_id`, String(row.id)], [`${prefix}_class`, String(row.evidenceClass)],
      [`${prefix}_payload_digest`, String(row.payloadDigest).toLowerCase()],
      [`${prefix}_observed_at`, iso(row.observedAt, "observedAt")],
      [`${prefix}_freshness_expires_at`, iso(row.freshnessExpiresAt, "freshnessExpiresAt")],
    );
  });
  return canonicalContractBytes("REVIEW_EVIDENCE_SET_V1", fields);
}

export function acceptedCandidateReviewEvidenceSetDigestV1(input: {
  job: Row;
  acceptance: Row;
  candidateContentDigest: string;
  evidenceRows: readonly Row[];
}): string {
  return sha256(materializeReviewEvidenceSet(input));
}

function materializeVerifierEvidence(input: { job: Row; acceptance: Row; verification: Row; candidateContentDigest: string }): Uint8Array {
  const claim = input.verification.claim;
  if (!claim) reject("ACCEPTED_ESCROW_VERIFICATION_INVALID", "the exact independent verification claim is missing");
  return canonicalContractBytes("EXECUTION_VERIFIER_EVIDENCE_V1", [
    ["organization_id", input.job.organizationId], ["workspace_id", input.job.workspaceId], ["goal_id", input.job.goalId],
    ["goal_version_id", input.job.goalVersionId], ["repository_binding_id", input.job.repositoryBindingId],
    ["repository_id", input.job.repositoryId], ["device_id", input.job.targetDeviceId], ["job_id", input.job.id],
    ["execution_run_id", input.job.executionRunId], ["terminal_proof_digest", input.acceptance.terminalProofDigest],
    ["candidate_content_digest", input.candidateContentDigest], ["verification_id", input.verification.id],
    ["claim_id", claim.id], ["claim_epistemic_state", claim.epistemicState],
    ["claim_classification_reason", claim.classificationReason], ["claim_applicability", claim.applicability],
    ["verification_epistemic_state", input.verification.epistemicState],
    ["verification_classification_reason", input.verification.classificationReason],
    ["independent", String(input.verification.independent)], ["complete", String(input.verification.complete)],
    ["fresh", String(input.verification.fresh)], ["verifier_id", String(input.verification.verifierId)],
    ["verifier_version", String(input.verification.verifierVersion)], ["evaluated_at", iso(input.verification.evaluatedAt, "evaluatedAt")],
    ["evidence_item_ids", JSON.stringify((input.verification.evidenceItemIds as string[]).slice().sort())],
    ["pm_evidence_digest", String(input.acceptance.evidenceDigest).toLowerCase()],
  ]);
}

export interface AcceptedCandidateVerifierEvidenceDigestInputV1 {
  job: Record<string, any>;
  acceptance: Record<string, any>;
  verification: Record<string, any>;
  candidateContentDigest: string;
}

/** Rebuild the original escrow verifier bytes from current persisted authorities. */
export function acceptedCandidateVerifierEvidenceDigestV1(
  input: AcceptedCandidateVerifierEvidenceDigestInputV1,
): string {
  return sha256(materializeVerifierEvidence(input));
}

export function matchesAcceptedCandidateVerifierEvidenceDigestV1(input: AcceptedCandidateVerifierEvidenceDigestInputV1 & {
  expectedDigest: string;
}): boolean {
  return acceptedCandidateVerifierEvidenceDigestV1(input) === input.expectedDigest.toLowerCase();
}

function authorityRequestDigest(input: {
  organizationId: string;
  workspaceId: string;
  goalId: string;
  goalVersionId: string;
  repositoryBindingId: string;
  repositoryId: string;
  deviceId: string;
  jobId: string;
  executionRunId: string;
  pmAcceptanceId: string;
  manifest: AcceptedCandidateEscrowV2Manifest;
}): string {
  const manifest = input.manifest;
  return canonicalDigest("ACCEPTED_CANDIDATE_ESCROW_AUTHORITY_REQUEST_V1", [
    ["organization_id", input.organizationId], ["workspace_id", input.workspaceId], ["goal_id", input.goalId],
    ["goal_version_id", input.goalVersionId], ["repository_binding_id", input.repositoryBindingId],
    ["repository_id", input.repositoryId], ["device_id", input.deviceId], ["job_id", input.jobId],
    ["execution_run_id", input.executionRunId], ["pm_acceptance_id", input.pmAcceptanceId],
    ["terminal_proof_digest", manifest.terminalProofDigest], ["candidate_content_digest", manifest.candidateContentDigest],
    ["custody_revision", String(manifest.custodyRevision)], ["baseline_commit", manifest.baselineCommit],
    ["accepted_diff_sha256", manifest.acceptedDiffSha256], ["changed_paths_digest", manifest.changedPathsDigest],
    ["manifest", stableJson(manifest)],
  ]);
}

function readback(row: Row): AcceptedCandidateEscrowAuthorityReadback {
  let manifest: AcceptedCandidateEscrowV2Manifest;
  try { manifest = verifyAcceptedCandidateEscrowManifestV2(row.manifest); }
  catch { reject("ACCEPTED_ESCROW_AUTHORITY_INTEGRITY_FAILURE", "persisted escrow manifest failed canonical verification", 500); }
  const equalFields: Array<[unknown, unknown]> = [
    [row.organizationId, manifest.organizationId], [row.workspaceId, manifest.workspaceId], [row.goalId, manifest.goalId],
    [row.goalVersionId, manifest.goalVersionId], [row.repositoryBindingId, manifest.repositoryBindingId],
    [row.repositoryId, manifest.repositoryId], [row.deviceId, manifest.deviceId], [row.jobId, manifest.jobId],
    [row.executionRunId, manifest.executionRunId], [row.terminalProofDigest, manifest.terminalProofDigest],
    [row.candidateContentDigest, manifest.candidateContentDigest], [row.custodyRevision, manifest.custodyRevision],
    [row.baselineCommit, manifest.baselineCommit], [row.acceptedDiffSha256, manifest.acceptedDiffSha256],
    [row.changedPathsDigest, manifest.changedPathsDigest], [row.reviewEvidenceSetDigest, manifest.reviewEvidenceSetDigest],
    [row.verifierEvidenceDigest, manifest.verifierEvidenceDigest], [row.pmAcceptanceDigest, manifest.pmAcceptanceDigest],
    [row.acceptedEscrowDigest, manifest.escrowDigest], [row.durableEscrowProven, false],
  ];
  if (equalFields.some(([left, right]) => left !== right) || !DIGEST.test(row.requestDigest)) {
    reject("ACCEPTED_ESCROW_AUTHORITY_INTEGRITY_FAILURE", "persisted accepted escrow authority does not match its manifest", 500);
  }
  const expectedRequestDigest = authorityRequestDigest({
    organizationId: row.organizationId,
    workspaceId: row.workspaceId,
    goalId: row.goalId,
    goalVersionId: row.goalVersionId,
    repositoryBindingId: row.repositoryBindingId,
    repositoryId: row.repositoryId,
    deviceId: row.deviceId,
    jobId: row.jobId,
    executionRunId: row.executionRunId,
    pmAcceptanceId: row.pmAcceptanceId,
    manifest,
  });
  if (expectedRequestDigest !== row.requestDigest) {
    reject("ACCEPTED_ESCROW_AUTHORITY_INTEGRITY_FAILURE", "persisted accepted escrow authority request digest is invalid", 500);
  }
  return {
    id: row.id, organizationId: row.organizationId, workspaceId: row.workspaceId, goalId: row.goalId,
    goalVersionId: row.goalVersionId, repositoryBindingId: row.repositoryBindingId, repositoryId: row.repositoryId,
    deviceId: row.deviceId, jobId: row.jobId, executionRunId: row.executionRunId, pmAcceptanceId: row.pmAcceptanceId,
    terminalProofDigest: row.terminalProofDigest, candidateContentDigest: row.candidateContentDigest,
    custodyRevision: row.custodyRevision, baselineCommit: row.baselineCommit, acceptedDiffSha256: row.acceptedDiffSha256,
    changedPathsDigest: row.changedPathsDigest, reviewEvidenceSetDigest: row.reviewEvidenceSetDigest,
    verifierEvidenceDigest: row.verifierEvidenceDigest, pmAcceptanceDigest: row.pmAcceptanceDigest,
    acceptedEscrowDigest: row.acceptedEscrowDigest, durableEscrowProven: false, manifest,
    requestDigest: row.requestDigest, auditEventId: row.auditEventId, createdAt: iso(row.createdAt, "createdAt"),
  };
}

async function composeInTransaction(input: {
  tx: Tx;
  request: ComposeAcceptedCandidateEscrowAuthorityInput;
  writerLeaseCustody: WriterLeaseCustodyStore;
}): Promise<AcceptedCandidateEscrowAuthorityReadback> {
  const { tx, request } = input;
  await tx.$queryRaw`SELECT "id" FROM "EngineeringExecutionJob" WHERE "id" = ${request.jobId}::uuid AND "organizationId" = ${request.organizationId}::uuid AND "workspaceId" = ${request.workspaceId}::uuid FOR UPDATE`;
  const job = await tx.engineeringExecutionJob.findUnique({ where: { id: request.jobId } });
  if (!job || job.organizationId !== request.organizationId || job.workspaceId !== request.workspaceId
    || job.executionRunId !== request.executionRunId || job.status !== "COMPLETED") {
    reject("ACCEPTED_ESCROW_JOB_SCOPE_MISMATCH", "one exact completed Job and Run are required", 404);
  }
  const terminal = job.terminalResult as Row | null;
  if (!terminal || terminal.jobId !== job.id || terminal.executionRunId !== request.executionRunId
    || terminal.status !== "COMPLETED" || terminal.terminalProofDigest !== request.terminalProofDigest
    || typeof terminal.candidateContentDigest !== "string" || !DIGEST.test(terminal.candidateContentDigest)) {
    reject("ACCEPTED_ESCROW_TERMINAL_IDENTITY_MISMATCH", "the exact persisted terminal candidate identity is required");
  }
  const acceptance = await tx.engineeringExecutionPmAcceptance.findFirst({ where: {
    organizationId: request.organizationId, workspaceId: request.workspaceId, jobId: job.id,
    executionRunId: request.executionRunId, terminalProofDigest: request.terminalProofDigest,
  } });
  if (!acceptance || acceptance.reviewedCandidateSchemaVersion !== 2 || acceptance.reviewedEscrowDigest !== null
    || acceptance.reviewedCandidateContentDigest !== terminal.candidateContentDigest.toLowerCase()
    || !["ACCEPTED", "ACCEPTED_WITH_DECLARED_LIMITS"].includes(acceptance.decision)
    || acceptance.acceptedClaimCeiling === null) {
    reject("ACCEPTED_ESCROW_PM_ACCEPTANCE_REQUIRED", "an authoritative positive PM V2 acceptance for the exact candidate is required");
  }
  if (acceptance.organizationId !== job.organizationId || acceptance.workspaceId !== job.workspaceId
    || acceptance.goalId !== job.goalId || acceptance.goalVersionId !== job.goalVersionId
    || acceptance.repositoryBindingId !== job.repositoryBindingId || acceptance.repositoryId !== job.repositoryId
    || acceptance.deviceId !== job.targetDeviceId || acceptance.executionRunId !== job.executionRunId) {
    reject("ACCEPTED_ESCROW_PM_SCOPE_MISMATCH", "the PM decision is not bound to the exact Job execution scope");
  }

  const leaseEvents = await input.writerLeaseCustody.listEvents({
    organizationId: job.organizationId, workspaceId: job.workspaceId, repositoryBindingId: job.repositoryBindingId,
  });
  const issued = leaseEvents.find(event => event.action === "WRITER_LEASE_ISSUED"
    && event.lease.leaseId === job.writerLeaseId && event.lease.executionRunId === request.executionRunId);
  const terminalEvent = leaseEvents.find(event => (event.action === "WRITER_LEASE_TERMINAL_RECORDED" || event.action === "WRITER_LEASE_RELEASED")
    && event.lease.leaseId === job.writerLeaseId && event.lease.executionRunId === request.executionRunId
    && event.terminal?.terminalProofDigest === request.terminalProofDigest);
  if (!issued || !terminalEvent || issued.lease.expectedHead.toLowerCase() !== String(acceptance.reviewedBaselineCommit).toLowerCase()
    || terminalEvent.terminal?.executionStatus !== "completed"
    || terminalEvent.terminal?.candidateContentDigest !== terminal.candidateContentDigest.toLowerCase()
    || terminalEvent.terminal?.changedPathsDigest !== acceptance.reviewedChangedPathsDigest
    || terminal.changedPathsDigest !== acceptance.reviewedChangedPathsDigest) {
    reject("ACCEPTED_ESCROW_WRITER_TERMINAL_MISMATCH", "WriterLease issue and immutable terminal record do not bind the exact accepted candidate");
  }
  if (terminalEvent.action === "WRITER_LEASE_TERMINAL_RECORDED") {
    const current = await readWriterLeaseCustody(input.writerLeaseCustody, {
      organizationId: job.organizationId, workspaceId: job.workspaceId, repositoryBindingId: job.repositoryBindingId,
    }, (request.now ?? new Date()).getTime());
    if (current.resolutionStatus !== "ACTIVE" || current.writerAuthority !== "ACTIVE"
      || current.lease?.leaseId !== terminalEvent.lease.leaseId
      || current.lease.epoch !== terminalEvent.lease.epoch
      || current.lease.fencingToken !== terminalEvent.lease.fencingToken
      || current.currentEpoch !== terminalEvent.lease.epoch
      || current.currentFencingToken !== terminalEvent.lease.fencingToken) {
      reject("ACCEPTED_ESCROW_WRITER_TERMINAL_MISMATCH", "the exact terminal candidate WriterLease must remain active for custody integration");
    }
  }

  const verification = await tx.verification.findUnique({ where: { id: acceptance.verificationId }, include: { claim: true } });
  const now = (request.now ?? new Date()).getTime();
  const evaluatedAt = verification?.evaluatedAt instanceof Date ? verification.evaluatedAt.getTime() : Number.NaN;
  if (!verification || verification.organizationId !== job.organizationId || verification.workspaceId !== job.workspaceId
    || verification.goalId !== job.goalId || verification.epistemicState !== "SUPPORTED"
    || verification.classificationReason !== "NONE" || !verification.independent || !verification.complete || !verification.fresh
    || verification.verifierId !== acceptance.verifierId || verification.verifierVersion !== acceptance.verifierVersion
    || !Number.isFinite(evaluatedAt) || evaluatedAt > now || now - evaluatedAt > MAX_EVIDENCE_AGE_MS
    || !verification.claim || verification.claim.id !== verification.claimId || verification.claim.organizationId !== job.organizationId
    || verification.claim.workspaceId !== job.workspaceId || verification.claim.goalId !== job.goalId
    || verification.claim.epistemicState !== "SUPPORTED" || verification.claim.classificationReason !== "NONE"
    || verification.claim.applicability !== "APPLICABLE") {
    reject("ACCEPTED_ESCROW_VERIFICATION_INVALID", "a fresh independent complete supported verification is required");
  }
  const verificationEvidenceIds = Array.isArray(verification.evidenceItemIds) ? verification.evidenceItemIds : [];
  const acceptedEvidenceIds = Array.isArray(acceptance.evidenceItemIds) ? acceptance.evidenceItemIds : [];
  if (!verificationEvidenceIds.every((id: unknown) => typeof id === "string")
    || JSON.stringify([...verificationEvidenceIds].sort()) !== JSON.stringify([...acceptedEvidenceIds].sort())
    || acceptedEvidenceIds.length < 1 || acceptedEvidenceIds.length > 64 || new Set(acceptedEvidenceIds).size !== acceptedEvidenceIds.length) {
    reject("ACCEPTED_ESCROW_EVIDENCE_SET_MISMATCH", "the persisted verification and PM evidence set differ");
  }
  const evidenceRows = await tx.evidenceItem.findMany({
    where: { id: { in: acceptedEvidenceIds }, organizationId: job.organizationId, workspaceId: job.workspaceId, goalId: job.goalId },
  });
  if (evidenceRows.length !== acceptedEvidenceIds.length) reject("ACCEPTED_ESCROW_EVIDENCE_NOT_FOUND", "the exact PM evidence set is incomplete");
  for (const row of evidenceRows as Row[]) {
    const observedAt = row.observedAt instanceof Date ? row.observedAt.getTime() : Number.NaN;
    const expiresAt = row.freshnessExpiresAt instanceof Date ? row.freshnessExpiresAt.getTime() : Number.NaN;
    const scope = row.scope as Row | null;
    if (!scope || scope.goalId !== job.goalId || scope.goalVersionId !== job.goalVersionId
      || scope.repositoryBindingId !== job.repositoryBindingId || scope.executionRunId !== job.executionRunId
      || scope.engineeringExecutionJobId !== job.id || scope.terminalProofDigest !== request.terminalProofDigest
      || scope.candidateContentDigest !== terminal.candidateContentDigest.toLowerCase()
      || scope.custodyRevision !== acceptance.reviewedCustodyRevision
      || String(scope.baselineCommit).toLowerCase() !== acceptance.reviewedBaselineCommit.toLowerCase()
      || String(scope.diffSha256).toLowerCase() !== acceptance.reviewedDiffSha256.toLowerCase()
      || String(scope.changedPathsDigest).toLowerCase() !== acceptance.reviewedChangedPathsDigest.toLowerCase()
      || !DIGEST.test(row.payloadDigest) || !Number.isFinite(observedAt) || observedAt > now || now - observedAt > MAX_EVIDENCE_AGE_MS
      || !Number.isFinite(expiresAt) || expiresAt <= now) {
      reject("ACCEPTED_ESCROW_EVIDENCE_SCOPE_OR_FRESHNESS_INVALID", "evidence does not bind the exact candidate or its freshness window");
    }
  }
  const persistedEvidenceDigest = evidenceDigest(evidenceRows as Row[]);
  if (persistedEvidenceDigest !== String(acceptance.evidenceDigest).toLowerCase()) {
    reject("ACCEPTED_ESCROW_PM_EVIDENCE_DIGEST_MISMATCH", "persisted PM evidence does not reproduce the accepted evidence digest", 500);
  }
  const pmBytes = materializeEngineeringExecutionPmAcceptanceV2Evidence(acceptance);
  const reviewBytes = materializeReviewEvidenceSet({ job, acceptance, candidateContentDigest: terminal.candidateContentDigest.toLowerCase(), evidenceRows: evidenceRows as Row[] });
  const verifierBytes = materializeVerifierEvidence({ job, acceptance, verification, candidateContentDigest: terminal.candidateContentDigest.toLowerCase() });
  const files = request.files as CandidateContentIdentityV1FileManifest[];
  const manifest = createAcceptedCandidateEscrowManifestV2({
    organizationId: job.organizationId,
    workspaceId: job.workspaceId,
    goalId: job.goalId,
    goalVersionId: job.goalVersionId,
    repositoryBindingId: job.repositoryBindingId,
    repositoryId: job.repositoryId,
    deviceId: job.targetDeviceId,
    jobId: job.id,
    executionRunId: job.executionRunId,
    terminalProofDigest: request.terminalProofDigest,
    candidateContentDigest: terminal.candidateContentDigest.toLowerCase(),
    custodyRevision: acceptance.reviewedCustodyRevision,
    baselineCommit: acceptance.reviewedBaselineCommit,
    acceptedDiffSha256: acceptance.reviewedDiffSha256,
    changedPathsDigest: acceptance.reviewedChangedPathsDigest,
    changedPaths: request.changedPaths,
    files,
    evidence: { reviewEvidenceSet: reviewBytes, verifier: verifierBytes, pmAcceptance: pmBytes },
  });
  const computedRequestDigest = authorityRequestDigest({
    organizationId: job.organizationId,
    workspaceId: job.workspaceId,
    goalId: job.goalId,
    goalVersionId: job.goalVersionId,
    repositoryBindingId: job.repositoryBindingId,
    repositoryId: job.repositoryId,
    deviceId: job.targetDeviceId,
    jobId: job.id,
    executionRunId: job.executionRunId,
    pmAcceptanceId: acceptance.id,
    manifest,
  });
  const existing = await tx.acceptedCandidateEscrowAuthority.findFirst({ where: { jobId: job.id, executionRunId: job.executionRunId } });
  if (existing) {
    if (existing.requestDigest !== computedRequestDigest) reject("ACCEPTED_ESCROW_AUTHORITY_CONFLICT", "this execution already has a different immutable accepted escrow identity");
    return readback(existing);
  }
  const keyUse = await tx.acceptedCandidateEscrowAuthority.findFirst({ where: { jobId: job.id, idempotencyKey: request.idempotencyKey } });
  if (keyUse) {
    if (keyUse.requestDigest !== computedRequestDigest) reject("ACCEPTED_ESCROW_IDEMPOTENCY_CONFLICT", "idempotencyKey was reused with different accepted escrow facts");
    return readback(keyUse);
  }

  const id = randomUUID();
  const auditEventId = randomUUID();
  const createdAt = request.now ?? new Date();
  await tx.auditEvent.create({ data: {
    id: auditEventId,
    organizationId: job.organizationId,
    actorUserId: request.actorUserId,
    action: "ACCEPTED_CANDIDATE_ESCROW_AUTHORITY_COMPOSED",
    resourceType: "ENGINEERING_EXECUTION_JOB",
    resourceId: job.id,
    metadata: {
      acceptedCandidateEscrowAuthorityId: id,
      executionRunId: job.executionRunId,
      pmAcceptanceId: acceptance.id,
      candidateContentDigest: manifest.candidateContentDigest,
      acceptedEscrowDigest: manifest.escrowDigest,
      durableEscrowProven: false,
    },
    createdAt,
  } });
  const row = await tx.acceptedCandidateEscrowAuthority.create({ data: {
    id,
    organizationId: job.organizationId,
    workspaceId: job.workspaceId,
    goalId: job.goalId,
    goalVersionId: job.goalVersionId,
    repositoryBindingId: job.repositoryBindingId,
    repositoryId: job.repositoryId,
    deviceId: job.targetDeviceId,
    jobId: job.id,
    executionRunId: job.executionRunId,
    pmAcceptanceId: acceptance.id,
    terminalProofDigest: manifest.terminalProofDigest,
    candidateContentDigest: manifest.candidateContentDigest,
    custodyRevision: manifest.custodyRevision,
    baselineCommit: manifest.baselineCommit,
    acceptedDiffSha256: manifest.acceptedDiffSha256,
    changedPathsDigest: manifest.changedPathsDigest,
    reviewEvidenceSetDigest: manifest.reviewEvidenceSetDigest,
    verifierEvidenceDigest: manifest.verifierEvidenceDigest,
    pmAcceptanceDigest: manifest.pmAcceptanceDigest,
    acceptedEscrowDigest: manifest.escrowDigest,
    manifest: manifest as unknown as Prisma.InputJsonValue,
    durableEscrowProven: false,
    idempotencyKey: request.idempotencyKey,
    requestDigest: computedRequestDigest,
    auditEventId,
    createdAt,
  } });
  return readback(row);
}

export async function composeAcceptedCandidateEscrowAuthority(
  prisma: PrismaClient,
  writerLeaseCustody: WriterLeaseCustodyStore,
  rawInput: ComposeAcceptedCandidateEscrowAuthorityInput,
): Promise<AcceptedCandidateEscrowAuthorityReadback> {
  const request = parseInput(rawInput);
  return (prisma as Db).$transaction(async (tx: Tx) => composeInTransaction({ tx, request, writerLeaseCustody }), {
    isolationLevel: Prisma.TransactionIsolationLevel.Serializable,
  });
}

export async function readAcceptedCandidateEscrowAuthority(
  prisma: PrismaClient,
  input: { organizationId: string; workspaceId: string; jobId: string; executionRunId: string },
): Promise<AcceptedCandidateEscrowAuthorityReadback | null> {
  if (![input.organizationId, input.workspaceId, input.jobId, input.executionRunId].every(value => UUID.test(value))) {
    reject("ACCEPTED_ESCROW_READBACK_INVALID", "accepted escrow readback identity is invalid", 400);
  }
  const row = await (prisma as Db).acceptedCandidateEscrowAuthority.findFirst({
    where: { organizationId: input.organizationId, workspaceId: input.workspaceId, jobId: input.jobId, executionRunId: input.executionRunId },
  });
  return row ? readback(row) : null;
}
