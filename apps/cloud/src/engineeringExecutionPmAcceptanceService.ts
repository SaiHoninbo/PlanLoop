import { createHash, randomUUID } from "node:crypto";
import { Prisma, type PrismaClient } from "@prisma/client";
import {
  ENGINEERING_CONTEXT_CLAIM_LEVELS,
  canonicalContractBytes,
  type EngineeringContextClaimCeiling,
  type EngineeringContextPmAcceptanceStatus,
} from "@planloop/shared-contracts";
import { CloudDomainError } from "./errors.js";

type Db = PrismaClient & Record<string, any>;
type Tx = Record<string, any>;

export interface RecordEngineeringExecutionPmAcceptanceInput {
  organizationId: string;
  workspaceId: string;
  goalId: string;
  jobId: string;
  executionRunId: string;
  terminalProofDigest: string;
  reviewedCandidate: {
    custodyRevision: number;
    baselineCommit: string;
    escrowDigest?: string;
    candidateContentDigest?: string;
    diffSha256: string;
    changedPathsDigest: string;
  };
  decision: Extract<EngineeringContextPmAcceptanceStatus, "ACCEPTED" | "ACCEPTED_WITH_DECLARED_LIMITS" | "NOT_ACCEPTED">;
  acceptedClaimCeiling: EngineeringContextClaimCeiling | null;
  verificationId: string;
  evidenceItemIds: readonly string[];
  actorUserId: string;
  idempotencyKey: string;
  now?: Date;
}

export interface EngineeringExecutionPmAcceptanceReadback extends RecordEngineeringExecutionPmAcceptanceInput {
  id: string;
  goalVersionId: string;
  repositoryBindingId: string;
  repositoryId: string;
  deviceId: string;
  verifierId: string;
  verifierVersion: string;
  evidenceDigest: string;
  requestDigest: string;
  decisionDigest: string;
  auditEventId: string;
  decidedAt: string;
  createdAt: string;
}

export function canonicalEngineeringExecutionPmAcceptanceDecisionV2Bytes(input: {
  acceptanceId: string;
  jobId: string;
  executionRunId: string;
  terminalProofDigest: string;
  decision: string;
  reviewedCustodyRevision: number;
  reviewedBaselineCommit: string;
  reviewedCandidateContentDigest: string;
  reviewedDiffSha256: string;
  reviewedChangedPathsDigest: string;
  acceptedClaimCeiling: string | null;
  verificationId: string;
  evidenceDigest: string;
  actorUserId: string;
  decidedAt: string;
}): Uint8Array {
  return canonicalContractBytes("ENGINEERING_EXECUTION_PM_ACCEPTANCE_DECISION_V2", [
    ["acceptance_id", input.acceptanceId], ["job_id", input.jobId], ["execution_run_id", input.executionRunId],
    ["terminal_proof_digest", input.terminalProofDigest.toLowerCase()], ["decision", input.decision],
    ["reviewed_custody_revision", String(input.reviewedCustodyRevision)],
    ["reviewed_baseline_commit", input.reviewedBaselineCommit.toLowerCase()],
    ["reviewed_candidate_content_digest", input.reviewedCandidateContentDigest.toLowerCase()],
    ["reviewed_diff_sha256", input.reviewedDiffSha256.toLowerCase()],
    ["reviewed_changed_paths_digest", input.reviewedChangedPathsDigest.toLowerCase()],
    ["accepted_claim_ceiling", input.acceptedClaimCeiling ?? "null"], ["verification_id", input.verificationId],
    ["evidence_digest", input.evidenceDigest.toLowerCase()], ["actor_user_id", input.actorUserId], ["decided_at", input.decidedAt],
  ]);
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const DIGEST = /^[a-f0-9]{64}$/i;
const COMMIT = /^(?:[a-f0-9]{40}|[a-f0-9]{64})$/i;
const MAX_VERIFICATION_AGE_MS = 24 * 60 * 60 * 1_000;
const MAX_EVIDENCE_AGE_MS = 24 * 60 * 60 * 1_000;

function fail(code: string, message: string, status = 409): never {
  throw new CloudDomainError(code, message, status);
}

function sha256(bytes: Uint8Array): string {
  return createHash("sha256").update(bytes).digest("hex");
}

function canonicalDigest(domain: string, entries: readonly (readonly [string, string])[]): string {
  return sha256(canonicalContractBytes(domain, entries));
}

function parseInput(input: RecordEngineeringExecutionPmAcceptanceInput): RecordEngineeringExecutionPmAcceptanceInput {
  for (const [field, value] of Object.entries({
    organizationId: input.organizationId,
    workspaceId: input.workspaceId,
    goalId: input.goalId,
    jobId: input.jobId,
    executionRunId: input.executionRunId,
    verificationId: input.verificationId,
    actorUserId: input.actorUserId,
  })) {
    if (typeof value !== "string" || !UUID.test(value)) fail("EXECUTION_PM_ACCEPTANCE_REQUEST_INVALID", `${field} must be a UUID`, 400);
  }
  if (!DIGEST.test(input.terminalProofDigest)) fail("EXECUTION_PM_ACCEPTANCE_REQUEST_INVALID", "terminalProofDigest must be SHA-256", 400);
  const accepting = input.decision === "ACCEPTED" || input.decision === "ACCEPTED_WITH_DECLARED_LIMITS";
  if (!accepting && input.decision !== "NOT_ACCEPTED") fail("EXECUTION_PM_ACCEPTANCE_REQUEST_INVALID", "decision is unsupported", 400);
  if (accepting && (!input.acceptedClaimCeiling || !ENGINEERING_CONTEXT_CLAIM_LEVELS.includes(input.acceptedClaimCeiling))) {
    fail("EXECUTION_PM_ACCEPTANCE_REQUEST_INVALID", "accepting decisions require a supported acceptedClaimCeiling", 400);
  }
  if (!accepting && input.acceptedClaimCeiling !== null) fail("EXECUTION_PM_ACCEPTANCE_REQUEST_INVALID", "NOT_ACCEPTED cannot carry an acceptedClaimCeiling", 400);
  const hasLegacyEscrowIdentity = typeof input.reviewedCandidate?.escrowDigest === "string";
  const hasCandidateContentIdentity = typeof input.reviewedCandidate?.candidateContentDigest === "string";
  if (!Number.isSafeInteger(input.reviewedCandidate?.custodyRevision) || input.reviewedCandidate.custodyRevision < 1
    || !COMMIT.test(input.reviewedCandidate?.baselineCommit ?? "")
    || hasLegacyEscrowIdentity === hasCandidateContentIdentity
    || (hasLegacyEscrowIdentity && !DIGEST.test(input.reviewedCandidate?.escrowDigest ?? ""))
    || (hasCandidateContentIdentity && !DIGEST.test(input.reviewedCandidate?.candidateContentDigest ?? ""))
    || !DIGEST.test(input.reviewedCandidate?.diffSha256 ?? "")
    || !DIGEST.test(input.reviewedCandidate?.changedPathsDigest ?? "")) {
    fail("EXECUTION_PM_ACCEPTANCE_REQUEST_INVALID", "reviewed candidate identity must be complete and bounded", 400);
  }
  if (typeof input.idempotencyKey !== "string" || input.idempotencyKey.length < 1 || input.idempotencyKey.length > 256 || input.idempotencyKey !== input.idempotencyKey.trim()) fail("EXECUTION_PM_ACCEPTANCE_REQUEST_INVALID", "idempotencyKey must be bounded", 400);
  if (!Array.isArray(input.evidenceItemIds) || input.evidenceItemIds.length < 1 || input.evidenceItemIds.length > 64) fail("EXECUTION_PM_ACCEPTANCE_REQUEST_INVALID", "evidenceItemIds must be a bounded non-empty list", 400);
  if (input.evidenceItemIds.some(id => typeof id !== "string" || !UUID.test(id)) || new Set(input.evidenceItemIds).size !== input.evidenceItemIds.length) fail("EXECUTION_PM_ACCEPTANCE_REQUEST_INVALID", "evidenceItemIds must be unique UUIDs", 400);
  return {
    ...input,
    terminalProofDigest: input.terminalProofDigest.toLowerCase(),
    reviewedCandidate: {
      custodyRevision: input.reviewedCandidate.custodyRevision,
      baselineCommit: input.reviewedCandidate.baselineCommit.toLowerCase(),
      ...(input.reviewedCandidate.escrowDigest ? { escrowDigest: input.reviewedCandidate.escrowDigest.toLowerCase() } : {}),
      ...(input.reviewedCandidate.candidateContentDigest ? { candidateContentDigest: input.reviewedCandidate.candidateContentDigest.toLowerCase() } : {}),
      diffSha256: input.reviewedCandidate.diffSha256.toLowerCase(),
      changedPathsDigest: input.reviewedCandidate.changedPathsDigest.toLowerCase(),
    },
    evidenceItemIds: [...input.evidenceItemIds].sort(),
  };
}

function evidenceScopeMatches(
  scope: unknown,
  job: any,
  terminalProofDigest: string,
  reviewedCandidate: RecordEngineeringExecutionPmAcceptanceInput["reviewedCandidate"],
): boolean {
  if (!scope || typeof scope !== "object" || Array.isArray(scope)) return false;
  const value = scope as Record<string, unknown>;
  return value.goalId === job.goalId
    && value.goalVersionId === job.goalVersionId
    && value.repositoryBindingId === job.repositoryBindingId
    && value.executionRunId === job.executionRunId
    && value.engineeringExecutionJobId === job.id
    && value.terminalProofDigest === terminalProofDigest
    && value.custodyRevision === reviewedCandidate.custodyRevision
    && value.baselineCommit === reviewedCandidate.baselineCommit
    && (reviewedCandidate.candidateContentDigest
      ? value.candidateContentDigest === reviewedCandidate.candidateContentDigest
      : value.escrowDigest === reviewedCandidate.escrowDigest)
    && value.diffSha256 === reviewedCandidate.diffSha256
    && value.changedPathsDigest === reviewedCandidate.changedPathsDigest;
}

function readback(row: any): EngineeringExecutionPmAcceptanceReadback {
  const schemaVersion = row.reviewedCandidateSchemaVersion ?? 1;
  if ((schemaVersion === 2 && (typeof row.reviewedCandidateContentDigest !== "string" || !DIGEST.test(row.reviewedCandidateContentDigest)
      || row.reviewedEscrowDigest !== null))
    || (schemaVersion === 1 && (typeof row.reviewedEscrowDigest !== "string" || !DIGEST.test(row.reviewedEscrowDigest)
      || row.reviewedCandidateContentDigest !== null))) {
    fail("EXECUTION_PM_ACCEPTANCE_LEDGER_INTEGRITY_FAILURE", "persisted PM candidate identity is inconsistent", 500);
  }
  return {
    id: row.id,
    organizationId: row.organizationId,
    workspaceId: row.workspaceId,
    goalId: row.goalId,
    jobId: row.jobId,
    goalVersionId: row.goalVersionId,
    repositoryBindingId: row.repositoryBindingId,
    repositoryId: row.repositoryId,
    deviceId: row.deviceId,
    executionRunId: row.executionRunId,
    terminalProofDigest: row.terminalProofDigest,
    reviewedCandidate: {
      custodyRevision: row.reviewedCustodyRevision,
      baselineCommit: row.reviewedBaselineCommit,
      ...(schemaVersion === 2
        ? { candidateContentDigest: row.reviewedCandidateContentDigest }
        : { escrowDigest: row.reviewedEscrowDigest }),
      diffSha256: row.reviewedDiffSha256,
      changedPathsDigest: row.reviewedChangedPathsDigest,
    },
    decision: row.decision,
    acceptedClaimCeiling: row.acceptedClaimCeiling,
    verificationId: row.verificationId,
    verifierId: row.verifierId,
    verifierVersion: row.verifierVersion,
    evidenceItemIds: row.evidenceItemIds,
    evidenceDigest: row.evidenceDigest,
    actorUserId: row.actorUserId,
    idempotencyKey: row.idempotencyKey,
    requestDigest: row.requestDigest,
    decisionDigest: row.decisionDigest,
    auditEventId: row.auditEventId,
    decidedAt: new Date(row.decidedAt).toISOString(),
    createdAt: new Date(row.createdAt).toISOString(),
  };
}

function isPositiveDecision(decision: unknown): boolean {
  return decision === "ACCEPTED" || decision === "ACCEPTED_WITH_DECLARED_LIMITS";
}

async function rejectSelfAssertedIndependentVerification(db: any, acceptance: any): Promise<void> {
  if (!acceptance || !isPositiveDecision(acceptance.decision)) return;
  const verification = await db.verification.findUnique({ where: { id: acceptance.verificationId } });
  if (verification?.independent === true) {
    fail("EXECUTION_PM_ACCEPTANCE_VERIFICATION_NOT_QUALIFIED", "persisted independent=true has no Cloud-owned verifier provenance", 409);
  }
}

/** Rebuild V2 PM evidence bytes from one persisted authoritative decision row. */
export function materializeEngineeringExecutionPmAcceptanceV2Evidence(row: Record<string, any>): Uint8Array {
  if (row.reviewedCandidateSchemaVersion !== 2
    || typeof row.reviewedCandidateContentDigest !== "string"
    || !DIGEST.test(row.reviewedCandidateContentDigest)
    || row.reviewedEscrowDigest !== null
    || typeof row.decisionDigest !== "string" || !DIGEST.test(row.decisionDigest)) {
    fail("EXECUTION_PM_ACCEPTANCE_V2_REQUIRED", "a persisted V2 candidate-bound PM decision is required");
  }
  const bytes = canonicalEngineeringExecutionPmAcceptanceDecisionV2Bytes({
    acceptanceId: row.id,
    jobId: row.jobId,
    executionRunId: row.executionRunId,
    terminalProofDigest: row.terminalProofDigest,
    decision: row.decision,
    reviewedCustodyRevision: row.reviewedCustodyRevision,
    reviewedBaselineCommit: row.reviewedBaselineCommit,
    reviewedCandidateContentDigest: row.reviewedCandidateContentDigest,
    reviewedDiffSha256: row.reviewedDiffSha256,
    reviewedChangedPathsDigest: row.reviewedChangedPathsDigest,
    acceptedClaimCeiling: row.acceptedClaimCeiling,
    verificationId: row.verificationId,
    evidenceDigest: row.evidenceDigest,
    actorUserId: row.actorUserId,
    decidedAt: new Date(row.decidedAt).toISOString(),
  });
  if (sha256(bytes) !== row.decisionDigest.toLowerCase()) {
    fail("EXECUTION_PM_ACCEPTANCE_DECISION_DIGEST_MISMATCH", "persisted PM decision digest does not match its canonical V2 evidence", 500);
  }
  return bytes;
}

export async function recordEngineeringExecutionPmAcceptance(
  prisma: PrismaClient,
  rawInput: RecordEngineeringExecutionPmAcceptanceInput,
): Promise<EngineeringExecutionPmAcceptanceReadback> {
  const input = parseInput(rawInput);
  const now = input.now ?? new Date();
  const candidateSchemaVersion = input.reviewedCandidate.candidateContentDigest ? 2 : 1;
  const requestDigest = canonicalDigest(candidateSchemaVersion === 2 ? "ENGINEERING_EXECUTION_PM_ACCEPTANCE_REQUEST_V2" : "ENGINEERING_EXECUTION_PM_ACCEPTANCE_REQUEST_V1", [
    ["organization_id", input.organizationId], ["workspace_id", input.workspaceId], ["goal_id", input.goalId],
    ["job_id", input.jobId], ["execution_run_id", input.executionRunId], ["terminal_proof_digest", input.terminalProofDigest],
    ["reviewed_custody_revision", String(input.reviewedCandidate.custodyRevision)],
    ["reviewed_baseline_commit", input.reviewedCandidate.baselineCommit],
    ...(candidateSchemaVersion === 2
      ? [["reviewed_candidate_content_digest", input.reviewedCandidate.candidateContentDigest!] as const]
      : [["reviewed_escrow_digest", input.reviewedCandidate.escrowDigest!] as const]),
    ["reviewed_diff_sha256", input.reviewedCandidate.diffSha256], ["reviewed_changed_paths_digest", input.reviewedCandidate.changedPathsDigest],
    ["decision", input.decision], ["accepted_claim_ceiling", input.acceptedClaimCeiling ?? "null"], ["verification_id", input.verificationId],
    ["evidence_item_ids", JSON.stringify(input.evidenceItemIds)], ["actor_user_id", input.actorUserId],
  ]);

  return (prisma as Db).$transaction(async (rawTx: unknown) => {
    const tx = rawTx as Tx;
    await tx.$queryRaw`SELECT "id" FROM "EngineeringExecutionJob" WHERE "id" = ${input.jobId}::uuid AND "organizationId" = ${input.organizationId}::uuid AND "workspaceId" = ${input.workspaceId}::uuid FOR UPDATE`;
    const byIdempotency = await tx.engineeringExecutionPmAcceptance.findFirst({ where: { jobId: input.jobId, idempotencyKey: input.idempotencyKey } });
    if (byIdempotency) {
      if (byIdempotency.requestDigest !== requestDigest) fail("EXECUTION_PM_ACCEPTANCE_IDEMPOTENCY_CONFLICT", "idempotencyKey was reused with a different PM acceptance request");
      await rejectSelfAssertedIndependentVerification(tx, byIdempotency);
      return readback(byIdempotency);
    }

    const job = await tx.engineeringExecutionJob.findUnique({ where: { id: input.jobId } });
    if (!job || job.organizationId !== input.organizationId || job.workspaceId !== input.workspaceId || job.goalId !== input.goalId) fail("EXECUTION_JOB_NOT_FOUND", "the execution job is outside the PM acceptance scope", 404);
    const terminal = job.terminalResult as Record<string, unknown> | null;
    if (job.status !== "COMPLETED" || !terminal || job.executionRunId !== input.executionRunId || terminal.executionRunId !== input.executionRunId || terminal.terminalProofDigest !== input.terminalProofDigest
      || (candidateSchemaVersion === 2 && (typeof terminal.candidateContentDigest !== "string"
        || terminal.candidateContentDigest.toLowerCase() !== input.reviewedCandidate.candidateContentDigest))) {
      fail("EXECUTION_PM_ACCEPTANCE_TERMINAL_MISMATCH", "PM decision must bind the exact persisted completed terminal result");
    }

    const existingRunAcceptance = await tx.engineeringExecutionPmAcceptance.findFirst({ where: { jobId: job.id, executionRunId: input.executionRunId } });
    if (existingRunAcceptance) {
      if (existingRunAcceptance.requestDigest === requestDigest) {
        await rejectSelfAssertedIndependentVerification(tx, existingRunAcceptance);
        return readback(existingRunAcceptance);
      }
      fail("EXECUTION_PM_ACCEPTANCE_CONFLICT", "this execution run already has a different immutable PM acceptance");
    }

    const verification = await tx.verification.findUnique({ where: { id: input.verificationId }, include: { claim: true } });
    if (!verification || verification.organizationId !== input.organizationId || verification.workspaceId !== input.workspaceId || verification.goalId !== job.goalId) {
      fail("EXECUTION_PM_ACCEPTANCE_VERIFICATION_NOT_FOUND", "the verification is outside the exact Goal scope", 404);
    }
    if (isPositiveDecision(input.decision) && verification.independent === true) {
      fail("EXECUTION_PM_ACCEPTANCE_VERIFICATION_NOT_QUALIFIED", "persisted independent=true has no Cloud-owned verifier provenance", 409);
    }
    if (verification.epistemicState !== "SUPPORTED" || verification.classificationReason !== "NONE" || !verification.independent || !verification.complete || !verification.fresh || !verification.verifierId || !verification.verifierVersion) {
      fail("EXECUTION_PM_ACCEPTANCE_VERIFICATION_NOT_QUALIFIED", "PM acceptance requires a current independent complete supported verification");
    }
    const verificationIds = Array.isArray(verification.evidenceItemIds) ? verification.evidenceItemIds.filter((id: unknown): id is string => typeof id === "string").sort() : [];
    if (JSON.stringify(verificationIds) !== JSON.stringify(input.evidenceItemIds)) fail("EXECUTION_PM_ACCEPTANCE_EVIDENCE_MISMATCH", "acceptance evidence must exactly match the persisted verification evidence set");
    if (!verification.claim || verification.claim.id !== verification.claimId
      || verification.claim.organizationId !== input.organizationId || verification.claim.workspaceId !== input.workspaceId
      || verification.claim.goalId !== job.goalId || verification.claim.epistemicState !== "SUPPORTED"
      || verification.claim.classificationReason !== "NONE" || verification.claim.applicability !== "APPLICABLE") {
      fail("EXECUTION_PM_ACCEPTANCE_CLAIM_NOT_SUPPORTED", "the verification claim is not supported for this Goal");
    }

    const evidenceRows = await tx.evidenceItem.findMany({ where: { id: { in: [...input.evidenceItemIds] }, organizationId: input.organizationId, workspaceId: input.workspaceId, goalId: job.goalId } });
    if (evidenceRows.length !== input.evidenceItemIds.length) fail("EXECUTION_PM_ACCEPTANCE_EVIDENCE_NOT_FOUND", "acceptance evidence is outside the exact Goal scope", 404);
    const verificationTime = new Date(verification.evaluatedAt).getTime();
    const nowMs = now.getTime();
    if (!Number.isFinite(verificationTime) || verificationTime > nowMs || nowMs - verificationTime > MAX_VERIFICATION_AGE_MS) {
      fail("EXECUTION_PM_ACCEPTANCE_VERIFICATION_STALE", "verification time is invalid, future-dated, or older than the bounded freshness window");
    }
    for (const evidence of evidenceRows) {
      const observedAt = new Date(evidence.observedAt).getTime();
      const expiresAt = evidence.freshnessExpiresAt ? new Date(evidence.freshnessExpiresAt).getTime() : Number.NaN;
      if (!Number.isFinite(observedAt) || observedAt > nowMs || nowMs - observedAt > MAX_EVIDENCE_AGE_MS
        || !Number.isFinite(expiresAt) || expiresAt <= nowMs) {
        fail("EXECUTION_PM_ACCEPTANCE_EVIDENCE_STALE", "all reviewed evidence must have a current bounded freshness expiry");
      }
      if (!evidenceScopeMatches(evidence.scope, job, input.terminalProofDigest, input.reviewedCandidate)) fail("EXECUTION_PM_ACCEPTANCE_EVIDENCE_BINDING_MISMATCH", "evidence does not bind the exact Job, run, GoalVersion, RepoBinding, terminal proof, and reviewed candidate");
      if (typeof evidence.payloadDigest !== "string" || !DIGEST.test(evidence.payloadDigest)) fail("EXECUTION_PM_ACCEPTANCE_EVIDENCE_INVALID", "evidence payload digest is invalid", 500);
    }

    const evidenceDigest = canonicalDigest("ENGINEERING_EXECUTION_PM_ACCEPTANCE_EVIDENCE_V1", evidenceRows
      .slice()
      .sort((a: any, b: any) => String(a.id).localeCompare(String(b.id)))
      .map((evidence: any) => [evidence.id, `${evidence.evidenceClass}:${String(evidence.payloadDigest).toLowerCase()}:${new Date(evidence.observedAt).toISOString()}:${new Date(evidence.freshnessExpiresAt).toISOString()}`] as const));
    const acceptanceId = randomUUID();
    const auditEventId = randomUUID();
    const decidedAt = now;
    const decisionEntries: readonly (readonly [string, string])[] = [
      ["acceptance_id", acceptanceId], ["job_id", job.id], ["execution_run_id", input.executionRunId],
      ["terminal_proof_digest", input.terminalProofDigest], ["decision", input.decision],
      ["reviewed_custody_revision", String(input.reviewedCandidate.custodyRevision)],
      ["reviewed_baseline_commit", input.reviewedCandidate.baselineCommit],
      ...(candidateSchemaVersion === 2
        ? [["reviewed_candidate_content_digest", input.reviewedCandidate.candidateContentDigest!] as const]
        : [["reviewed_escrow_digest", input.reviewedCandidate.escrowDigest!] as const]),
      ["reviewed_diff_sha256", input.reviewedCandidate.diffSha256], ["reviewed_changed_paths_digest", input.reviewedCandidate.changedPathsDigest],
      ["accepted_claim_ceiling", input.acceptedClaimCeiling ?? "null"], ["verification_id", verification.id],
      ["evidence_digest", evidenceDigest], ["actor_user_id", input.actorUserId], ["decided_at", decidedAt.toISOString()],
    ];
    const decisionDigest = candidateSchemaVersion === 2
      ? sha256(canonicalEngineeringExecutionPmAcceptanceDecisionV2Bytes({
          acceptanceId, jobId: job.id, executionRunId: input.executionRunId, terminalProofDigest: input.terminalProofDigest,
          decision: input.decision, reviewedCustodyRevision: input.reviewedCandidate.custodyRevision,
          reviewedBaselineCommit: input.reviewedCandidate.baselineCommit, reviewedCandidateContentDigest: input.reviewedCandidate.candidateContentDigest!,
          reviewedDiffSha256: input.reviewedCandidate.diffSha256, reviewedChangedPathsDigest: input.reviewedCandidate.changedPathsDigest,
          acceptedClaimCeiling: input.acceptedClaimCeiling, verificationId: verification.id, evidenceDigest, actorUserId: input.actorUserId,
          decidedAt: decidedAt.toISOString(),
        }))
      : canonicalDigest("ENGINEERING_EXECUTION_PM_ACCEPTANCE_DECISION_V1", decisionEntries);
    await tx.auditEvent.create({ data: {
      id: auditEventId,
      organizationId: input.organizationId,
      actorUserId: input.actorUserId,
      action: "ENGINEERING_EXECUTION_PM_DECISION_RECORDED",
      resourceType: "ENGINEERING_EXECUTION_JOB",
      resourceId: job.id,
      metadata: {
        acceptanceId,
        executionRunId: input.executionRunId,
        terminalProofDigest: input.terminalProofDigest,
        reviewedCandidate: input.reviewedCandidate,
        decision: input.decision,
        acceptedClaimCeiling: input.acceptedClaimCeiling,
        verificationId: verification.id,
        evidenceDigest,
        requestDigest,
        decisionDigest,
      },
      createdAt: decidedAt,
    } });
    const created = await tx.engineeringExecutionPmAcceptance.create({ data: {
      id: acceptanceId,
      jobId: job.id,
      organizationId: input.organizationId,
      workspaceId: input.workspaceId,
      goalId: job.goalId,
      goalVersionId: job.goalVersionId,
      repositoryBindingId: job.repositoryBindingId,
      repositoryId: job.repositoryId,
      deviceId: job.targetDeviceId,
      executionRunId: input.executionRunId,
      terminalProofDigest: input.terminalProofDigest,
      reviewedCandidateSchemaVersion: candidateSchemaVersion,
      reviewedCustodyRevision: input.reviewedCandidate.custodyRevision,
      reviewedBaselineCommit: input.reviewedCandidate.baselineCommit,
      reviewedEscrowDigest: input.reviewedCandidate.escrowDigest ?? null,
      reviewedCandidateContentDigest: input.reviewedCandidate.candidateContentDigest ?? null,
      reviewedDiffSha256: input.reviewedCandidate.diffSha256,
      reviewedChangedPathsDigest: input.reviewedCandidate.changedPathsDigest,
      decision: input.decision,
      acceptedClaimCeiling: input.acceptedClaimCeiling,
      verificationId: verification.id,
      verifierId: verification.verifierId,
      verifierVersion: verification.verifierVersion,
      evidenceItemIds: [...input.evidenceItemIds],
      evidenceDigest,
      actorUserId: input.actorUserId,
      idempotencyKey: input.idempotencyKey,
      requestDigest,
      decisionDigest,
      auditEventId,
      decidedAt,
      createdAt: decidedAt,
    } });
    return readback(created);
  }, { isolationLevel: Prisma.TransactionIsolationLevel.Serializable });
}

export async function readEngineeringExecutionPmAcceptance(
  prisma: PrismaClient,
  input: { organizationId: string; workspaceId: string; jobId: string; executionRunId: string },
): Promise<EngineeringExecutionPmAcceptanceReadback | null> {
  if (![input.organizationId, input.workspaceId, input.jobId, input.executionRunId].every(value => UUID.test(value))) fail("EXECUTION_PM_ACCEPTANCE_READBACK_INVALID", "acceptance readback identity is invalid", 400);
  const row = await (prisma as Db).engineeringExecutionPmAcceptance.findFirst({
    where: { organizationId: input.organizationId, workspaceId: input.workspaceId, jobId: input.jobId, executionRunId: input.executionRunId },
  });
  await rejectSelfAssertedIndependentVerification(prisma as Db, row);
  return row ? readback(row) : null;
}
