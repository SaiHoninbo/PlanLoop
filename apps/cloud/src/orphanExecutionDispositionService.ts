import { createHash, createPublicKey, randomUUID, verify as verifySignature } from "node:crypto";
import { Prisma, type PrismaClient } from "@prisma/client";
import {
  canonicalGoalVersionBytes,
  canonicalOrphanDispositionEvidenceBytesV1,
  computePayloadDigest,
  engineeringIntentDigest,
  evaluateOrphanDispositionEvidenceV1,
  orphanDispositionEvidenceDigestV1,
  parseEngineeringIntentByVersion,
  parseGoalContractPayloadByVersion,
  parseOrphanDispositionEvidenceV1,
  parseOrphanDispositionAppliedRecordV1,
  type WriterLeaseCustodyReadback,
  type OrphanDispositionAppliedRecordV1,
  type OrphanDispositionEvidenceV1,
} from "@planloop/shared-contracts";
import { CloudDomainError } from "./errors.js";
import { canonicalizeApprovedRelativePaths, canonicalizeExecutionPlanPayload, executionPlanDigest, executionScopeDigest } from "./executionScopeApprovalService.js";
import {
  readWriterLeaseCustody,
  withWriterLeaseScopeLockInTransaction,
  WRITER_LEASE_LEDGER_ACTIONS,
  WRITER_LEASE_LEDGER_ORDER_AMBIGUOUS,
  type WriterLeaseLedgerEvent,
} from "./writerLeaseRecoveryService.js";
import type { OrphanDispositionSupervisorVerifier } from "./orphanDispositionSupervisorVerifier.js";

const OBSERVATION_MAX_AGE_MS = 60_000;

function fail(code: string, message: string, status = 409): never {
  throw new CloudDomainError(code, message, status);
}

/** Require the complete Repo open-Job query to include the exact locked source Job alone. */
export function assertOrphanDispositionOpenJobCoverageV1(openJobs: unknown, sourceJobId: string): void {
  if (!Array.isArray(openJobs) || openJobs.length > 256) {
    fail("ORPHAN_REPOSITORY_OPEN_JOB_COVERAGE_UNPROVEN", "the open Job set for this logical Repo could not be completely read", 503);
  }
  if (openJobs.length !== 1 || openJobs[0]?.id !== sourceJobId) {
    fail("ORPHAN_COMPETING_REPOSITORY_JOB", "the original RUNNING Job must be the only open Job for this logical Repo", 409);
  }
}

function verifyDeviceSignature(publicKeyPem: string, evidence: OrphanDispositionEvidenceV1): string {
  try {
    const publicKey = createPublicKey(publicKeyPem);
    if (publicKey.asymmetricKeyType !== "ed25519") fail("ORPHAN_DEVICE_KEY_INVALID", "the registered device key is not an Ed25519 public key", 401);
    const signature = Buffer.from(evidence.deviceSignature, "base64url");
    if (signature.length !== 64 || signature.toString("base64url") !== evidence.deviceSignature
      || !verifySignature(null, Buffer.from(canonicalOrphanDispositionEvidenceBytesV1(evidence)), publicKey, signature)) {
      fail("ORPHAN_DEVICE_ATTESTATION_INVALID", "the orphan disposition device signature is invalid", 401);
    }
    return createHash("sha256").update(publicKey.export({ type: "spki", format: "der" })).digest("hex");
  } catch (error) {
    if (error instanceof CloudDomainError) throw error;
    fail("ORPHAN_DEVICE_ATTESTATION_INVALID", "the orphan disposition device signature is invalid", 401);
  }
}

function assertCustodyIsClosed(
  custody: WriterLeaseCustodyReadback,
  bindingId: string,
  sourceLeaseId: string,
  sourceEpoch: number,
  sourceFencingToken: number,
): void {
  if (custody.repositoryBindingId !== bindingId) fail("ORPHAN_CUSTODY_SCOPE_MISMATCH", "writer custody scope does not match a repository Binding", 503);
  if (bindingId === custody.lease?.repositoryBindingId && custody.lease?.leaseId === sourceLeaseId) {
    if (custody.resolutionStatus !== "FENCED" || custody.writerAuthority !== "RELEASED"
      || custody.lease.epoch !== sourceEpoch || custody.lease.fencingToken !== sourceFencingToken
      || custody.currentEpoch === null || custody.currentFencingToken === null
      || custody.currentEpoch <= sourceEpoch || custody.currentFencingToken <= sourceFencingToken) {
      fail("ORPHAN_WRITER_FENCE_NOT_PROVEN", "the exact original Writer Lease is not durably fenced", 409);
    }
    return;
  }
  if (custody.resolutionStatus === "NOT_FOUND") return;
  if (custody.resolutionStatus === "FENCED" && custody.writerAuthority === "RELEASED" && custody.reason === "LEASE_RELEASED") return;
  fail("ORPHAN_CROSS_BINDING_WRITER_CUSTODY_UNRESOLVED", "another Binding for this logical Repo has active, expired, or unresolved Writer custody", 409);
}

async function assertOriginalExecutorPathMatchesAdmission(tx: any, input: {
  job: any; session: any; device: any; evidence: OrphanDispositionEvidenceV1;
}): Promise<void> {
  const { job, session, device, evidence } = input;
  if (!tx.authoritySnapshotNonce?.findMany || !tx.deviceRepositoryLocation?.findUnique
    || !tx.deviceRepositoryLocationRevision?.findMany) {
    fail("ORPHAN_REPOSITORY_LOCATION_HISTORY_UNPROVEN", "the original Admission path history is unavailable", 503);
  }
  const [nonceRows, location] = await Promise.all([
    tx.authoritySnapshotNonce.findMany({ where: { deviceId: device.id, sessionId: session.id,
      requestId: job.repositoryObservationId, purpose: "EXECUTION_ADMISSION" },
      orderBy: [{ createdAt: "asc" }, { id: "asc" }], take: 2,
      select: { id: true, deviceId: true, sessionId: true, requestId: true, runId: true, purpose: true, createdAt: true } }),
    tx.deviceRepositoryLocation.findUnique({ where: { deviceId_repositoryId: { deviceId: device.id, repositoryId: job.repositoryId } } }),
  ]);
  if (!Array.isArray(nonceRows) || nonceRows.length !== 1 || !location
    || location.organizationId !== job.organizationId || location.workspaceId !== job.workspaceId
    || location.membershipId !== session.membershipId || location.deviceId !== device.id || location.repositoryId !== job.repositoryId) {
    fail("ORPHAN_REPOSITORY_LOCATION_HISTORY_UNPROVEN", "the exact signed Admission or repository-location row is unavailable", 503);
  }
  const nonce = nonceRows[0];
  const admittedAt = nonce.createdAt instanceof Date ? nonce.createdAt.getTime() : Date.parse(String(nonce.createdAt ?? ""));
  if (nonce.deviceId !== device.id || nonce.sessionId !== session.id || nonce.requestId !== job.repositoryObservationId
    || nonce.runId !== job.repositoryObservationId || nonce.purpose !== "EXECUTION_ADMISSION" || !Number.isFinite(admittedAt)) {
    fail("ORPHAN_REPOSITORY_LOCATION_HISTORY_UNPROVEN", "the signed Admission nonce does not match the original Job", 503);
  }
  const revisions = await tx.deviceRepositoryLocationRevision.findMany({ where: { deviceRepositoryLocationId: location.id },
    orderBy: [{ locationRevision: "asc" }, { createdAt: "asc" }], take: 257,
    select: { id: true, deviceRepositoryLocationId: true, organizationId: true, workspaceId: true,
      membershipId: true, deviceId: true, repositoryId: true, canonicalRepoPathHash: true,
      locationRevision: true, observedAt: true, createdAt: true } });
  if (!Array.isArray(revisions) || revisions.length === 0 || revisions.length > 256
    || revisions.length !== location.locationRevision
    || revisions.some((row: any, index: number) => row.locationRevision !== index + 1
      || row.deviceRepositoryLocationId !== location.id || row.organizationId !== job.organizationId
      || row.workspaceId !== job.workspaceId || row.membershipId !== session.membershipId
      || row.deviceId !== device.id || row.repositoryId !== job.repositoryId)) {
    fail("ORPHAN_REPOSITORY_LOCATION_HISTORY_UNPROVEN", "repository-location revision coverage is incomplete or mixed", 503);
  }
  const current = revisions.at(-1);
  const currentObservedAt = location.observedAt instanceof Date ? location.observedAt.getTime() : Date.parse(String(location.observedAt ?? ""));
  if (!current || current.locationRevision !== location.locationRevision
    || current.canonicalRepoPathHash !== location.canonicalRepoPathHash
    || !(current.observedAt instanceof Date) || current.observedAt.getTime() !== currentObservedAt) {
    fail("ORPHAN_REPOSITORY_LOCATION_HISTORY_UNPROVEN", "the current repository location does not match its immutable history", 503);
  }
  const priorToAdmission = revisions.filter((row: any) => {
    const createdAt = row.createdAt instanceof Date ? row.createdAt.getTime() : Date.parse(String(row.createdAt ?? ""));
    return Number.isFinite(createdAt) && createdAt <= admittedAt;
  });
  if (priorToAdmission.length === 0) fail("ORPHAN_REPOSITORY_LOCATION_HISTORY_UNPROVEN", "no repository-location revision preceded the original Admission", 503);
  const latestCreatedAt = Math.max(...priorToAdmission.map((row: any) => row.createdAt instanceof Date ? row.createdAt.getTime() : Date.parse(String(row.createdAt))));
  const latestAtAdmission = priorToAdmission.filter((row: any) =>
    (row.createdAt instanceof Date ? row.createdAt.getTime() : Date.parse(String(row.createdAt))) === latestCreatedAt);
  const admittedPathHashes = new Set(latestAtAdmission.map((row: any) => row.canonicalRepoPathHash));
  if (admittedPathHashes.size !== 1) fail("ORPHAN_REPOSITORY_LOCATION_HISTORY_UNPROVEN", "location history is ambiguous at the original Admission time", 503);
  if (latestAtAdmission[0]?.canonicalRepoPathHash !== evidence.savedExecutorEvidence.workspace.pathDigest) {
    fail("ORPHAN_EXECUTOR_PATH_HISTORY_MISMATCH", "the signed executor path does not match the Repo path authoritative at original Admission", 409);
  }
}

function matchingIssue(events: readonly WriterLeaseLedgerEvent[], input: {
  job: any;
  session: any;
  device: any;
  membership: any;
  binding: any;
  scope: any;
  evidence: OrphanDispositionEvidenceV1;
}): WriterLeaseLedgerEvent {
  const evidence = input.evidence;
  const matches = events.filter(event => event.action === "WRITER_LEASE_ISSUED" && event.lease.leaseId === evidence.savedExecutorEvidence.writerLeaseId);
  const event = matches.length === 1 ? matches[0] : null;
  const admission = event?.admission;
  const lease = event?.lease;
  if (!event || !admission || !lease || event.actorUserId !== input.membership.userId
    || admission.sessionId !== input.session.id || admission.requestId !== input.job.repositoryObservationId
    || admission.requestDigest !== input.job.repositoryObservationDigest
    || lease.leaseId !== input.job.writerLeaseId || lease.executionRunId !== input.job.executionRunId
    || lease.ownerId !== input.device.id || lease.repositoryBindingId !== input.binding.id
    || lease.epoch !== evidence.savedExecutorEvidence.leaseEpoch || lease.fencingToken !== evidence.savedExecutorEvidence.fencingToken
    || lease.scopeDigest !== input.scope.scopeDigest || evidence.savedExecutorEvidence.scopeDigest !== input.scope.scopeDigest
    || evidence.savedExecutorEvidence.allowedPathsDigest !== computePayloadDigest([...input.scope.allowedRelativePaths].sort())
    || lease.expectedHead !== input.job.repositoryObservationHead
    || input.job.repositoryObservationBranch !== input.binding.branch
    || JSON.stringify(lease.allowedRelativePaths) !== JSON.stringify(input.scope.allowedRelativePaths)) {
    fail("ORPHAN_ORIGINAL_ADMISSION_MISMATCH", "the original Writer Lease issue does not match the exact Job, Session, Device and Scope", 409);
  }
  return event;
}

export function historicalBindingMatchesGoalVersionIdentityV1(
  binding: { goalVersionId?: unknown; goalVersion?: unknown } | null | undefined,
  goalVersion: { id?: unknown; version?: unknown } | null | undefined,
  expectedGoalVersionId: string,
): boolean {
  return Boolean(binding && goalVersion
    && binding.goalVersionId === expectedGoalVersionId
    && goalVersion.id === expectedGoalVersionId
    && Number.isSafeInteger(binding.goalVersion)
    && binding.goalVersion === goalVersion.version);
}

export interface ApplyOrphanExecutionDispositionInputV1 {
  prisma: PrismaClient;
  organizationId: string;
  workspaceId: string;
  actorUserId: string;
  actorMembershipId: string;
  evidence: unknown;
  supervisorVerifier: OrphanDispositionSupervisorVerifier | null;
  now?: Date;
}

export interface ApplyOrphanExecutionDispositionReadbackV1 {
  state: "APPLIED" | "REUSED";
  executionAuthority: false;
  jobId: string;
  executionRunId: string;
  repositoryBindingId: string;
  dispositionId: string;
  dispositionDigest: string;
  fenceRecoveryId: string;
  currentEpoch: number;
  currentFencingToken: number;
  appliedAt: string;
}

export async function verifyStoredAppliedOrphanDispositionV1(input: {
  tx: any;
  job: any;
  supervisorVerifier: OrphanDispositionSupervisorVerifier | null;
}): Promise<OrphanDispositionAppliedRecordV1 | null> {
  if (!input.job?.orphanDisposition) return null;
  if (!input.supervisorVerifier) fail("ORPHAN_SUPERVISOR_TRUST_ROOT_UNAVAILABLE", "an independently configured Supervisor trust root is required", 503);
  let record: OrphanDispositionAppliedRecordV1;
  try { record = parseOrphanDispositionAppliedRecordV1(input.job.orphanDisposition); }
  catch { return null; }
  const job = input.job;
  if (record.jobId !== job.id || record.organizationId !== job.organizationId || record.workspaceId !== job.workspaceId
    || record.intentId !== job.intentId || record.intentRevisionId !== job.intentRevisionId || record.goalId !== job.goalId
    || record.goalVersionId !== job.goalVersionId || record.executionRunId !== job.executionRunId
    || record.repositoryId !== job.repositoryId || record.repositoryBindingId !== job.repositoryBindingId
    || record.deviceId !== job.targetDeviceId || record.writerLeaseId !== job.writerLeaseId) return null;
  const eligibility = evaluateOrphanDispositionEvidenceV1(record.evidence, new Date(record.appliedAt), OBSERVATION_MAX_AGE_MS, 120_000);
  if (eligibility.state !== "ELIGIBLE") return null;
  const supervisor = await input.supervisorVerifier.verify(record.evidence.supervisorObservation);
  if (!supervisor) return null;
  const device = await input.tx.device.findUnique({ where: { id: record.deviceId } });
  if (!device || device.organizationId !== record.organizationId || device.workspaceId !== record.workspaceId) return null;
  const deviceFingerprint = verifyDeviceSignature(device.publicKeyPem, record.evidence);
  if (deviceFingerprint === supervisor.publicKeyFingerprint) return null;
  return record;
}

/**
 * Stores independently verified orphan evidence on the original RUNNING Job.
 * This function never fences/releases a Writer Lease, changes Job lifecycle,
 * issues a successor Job, or issues execution authority. The original Job
 * remains RUNNING with terminalResult/terminalAt NULL.
 */
export async function applyOrphanExecutionDispositionV1(
  input: ApplyOrphanExecutionDispositionInputV1,
): Promise<ApplyOrphanExecutionDispositionReadbackV1> {
  let evidence: OrphanDispositionEvidenceV1;
  try { evidence = parseOrphanDispositionEvidenceV1(input.evidence); }
  catch { fail("ORPHAN_DISPOSITION_EVIDENCE_INVALID", "orphan disposition evidence is invalid", 400); }
  const now = input.now ?? new Date();
  const eligibility = evaluateOrphanDispositionEvidenceV1(evidence, now, OBSERVATION_MAX_AGE_MS, 120_000);
  if (eligibility.state !== "ELIGIBLE") {
    const status = eligibility.state === "INELIGIBLE" ? 409 : 503;
    fail(`ORPHAN_DISPOSITION_${eligibility.reason ?? "NOT_PROVEN"}`, "orphan process, workspace and preservation evidence is not sufficient", status);
  }
  if (evidence.jobAuthority.organizationId !== input.organizationId || evidence.jobAuthority.workspaceId !== input.workspaceId) {
    fail("ORPHAN_DISPOSITION_TENANT_MISMATCH", "the signed Job authority is outside the authenticated workspace", 403);
  }
  if (!input.supervisorVerifier) fail("ORPHAN_SUPERVISOR_TRUST_ROOT_UNAVAILABLE", "an independently configured Supervisor trust root is required", 503);
  const supervisorVerification = await input.supervisorVerifier.verify(evidence.supervisorObservation);
  if (!supervisorVerification) fail("ORPHAN_SUPERVISOR_ATTESTATION_INVALID", "the Supervisor signature is not trusted or does not match its identity", 401);
  const digest = orphanDispositionEvidenceDigestV1(evidence);
  const scope = { organizationId: input.organizationId, workspaceId: input.workspaceId, repositoryBindingId: evidence.savedExecutorEvidence.repositoryBindingId };
  const hint = await (input.prisma as any).engineeringExecutionJob.findFirst({
    where: { id: evidence.savedExecutorEvidence.jobId, organizationId: input.organizationId, workspaceId: input.workspaceId },
    select: { id: true, repositoryId: true, goalId: true },
  });
  if (!hint) fail("ORPHAN_JOB_NOT_FOUND", "the target Job was not found in this workspace", 404);
  if (hint.repositoryId !== evidence.savedExecutorEvidence.repositoryId) fail("ORPHAN_JOB_REPOSITORY_MISMATCH", "the evidence is not bound to this Job Repo", 409);

  try {
    return await input.prisma.$transaction(async rawTx => {
      const tx = rawTx as any;
      return withWriterLeaseScopeLockInTransaction(rawTx, { ...scope, actorUserId: input.actorUserId }, async ledger => {
        const [actorMembership, jobHint] = await Promise.all([
          tx.membership.findUnique({ where: { userId_workspaceId: { userId: input.actorUserId, workspaceId: input.workspaceId } } }),
          tx.engineeringExecutionJob.findUnique({ where: { id: evidence.savedExecutorEvidence.jobId } }),
        ]);
        if (!actorMembership || actorMembership.id !== input.actorMembershipId || actorMembership.status !== "ACTIVE"
          || !["workspace_owner", "workspace_admin"].includes(actorMembership.role)) fail("MEMBERSHIP_NOT_AUTHORIZED", "active workspace administration is required", 403);
        if (!jobHint || jobHint.organizationId !== input.organizationId || jobHint.workspaceId !== input.workspaceId
          || jobHint.repositoryId !== evidence.savedExecutorEvidence.repositoryId) fail("ORPHAN_JOB_NOT_FOUND", "the target Job was not found in this workspace", 404);

        const bindingRows = await tx.goalRepoBinding.findMany({
          where: { organizationId: input.organizationId, workspaceId: input.workspaceId, repositoryId: jobHint.repositoryId },
          orderBy: { id: "asc" }, take: 257, select: { id: true },
        });
        if (!Array.isArray(bindingRows) || bindingRows.length === 0 || bindingRows.length > 256) fail("ORPHAN_BINDING_COVERAGE_UNPROVEN", "all historical repository Bindings could not be enumerated", 503);
        const bindingIds = bindingRows.map((row: any) => String(row.id)).sort();
        const unmappedWriterEvent = await tx.auditEvent.findFirst({
          where: { organizationId: input.organizationId, resourceType: "WRITER_LEASE", action: { in: [...WRITER_LEASE_LEDGER_ACTIONS] },
            metadata: { path: ["workspaceId"], equals: input.workspaceId },
            OR: [{ resourceId: null }, { resourceId: { notIn: bindingIds } }] },
          select: { id: true },
        });
        if (unmappedWriterEvent) fail("ORPHAN_WRITER_LEDGER_BINDING_UNMAPPED", "a Writer ledger event cannot be mapped to a retained Repo Binding", 503);
        await tx.$queryRaw`SELECT "id" FROM "Goal" WHERE "id" = ${jobHint.goalId}::uuid AND "organizationId" = ${input.organizationId}::uuid AND "workspaceId" = ${input.workspaceId}::uuid FOR UPDATE`;
        await tx.$queryRaw`SELECT "id" FROM "ControlSession" WHERE "id" = ${evidence.savedExecutorEvidence.sessionId}::uuid AND "organizationId" = ${input.organizationId}::uuid AND "workspaceId" = ${input.workspaceId}::uuid FOR UPDATE`;
        for (const bindingId of bindingIds) {
          await tx.$queryRaw`SELECT "id" FROM "GoalRepoBinding" WHERE "id" = ${bindingId}::uuid AND "organizationId" = ${input.organizationId}::uuid AND "workspaceId" = ${input.workspaceId}::uuid FOR UPDATE`;
        }
        await tx.$queryRaw`SELECT "id" FROM "Device" WHERE "id" = ${evidence.savedExecutorEvidence.deviceId}::uuid AND "organizationId" = ${input.organizationId}::uuid AND "workspaceId" = ${input.workspaceId}::uuid FOR UPDATE`;
        await tx.$queryRaw`SELECT "id" FROM "EngineeringExecutionJob" WHERE "id" = ${evidence.savedExecutorEvidence.jobId}::uuid AND "organizationId" = ${input.organizationId}::uuid AND "workspaceId" = ${input.workspaceId}::uuid FOR UPDATE`;
        await tx.$queryRaw`SELECT "id" FROM "EngineeringIntent" WHERE "id" = ${evidence.savedExecutorEvidence.intentId} AND "organizationId" = ${input.organizationId}::uuid AND "workspaceId" = ${input.workspaceId}::uuid FOR UPDATE`;

        const [job, session, binding, device, repository, goal, goalVersion, intent, revision] = await Promise.all([
          tx.engineeringExecutionJob.findUnique({ where: { id: evidence.savedExecutorEvidence.jobId } }),
          tx.controlSession.findUnique({ where: { id: evidence.savedExecutorEvidence.sessionId } }),
          tx.goalRepoBinding.findUnique({ where: { id: evidence.savedExecutorEvidence.repositoryBindingId } }),
          tx.device.findUnique({ where: { id: evidence.savedExecutorEvidence.deviceId } }),
          tx.logicalRepository.findUnique({ where: { id: evidence.savedExecutorEvidence.repositoryId } }),
          tx.goal.findUnique({ where: { id: evidence.savedExecutorEvidence.goalId } }),
          tx.goalVersion.findUnique({ where: { id: evidence.jobAuthority.goalVersionId } }),
          tx.engineeringIntent.findUnique({ where: { id: evidence.savedExecutorEvidence.intentId } }),
          tx.engineeringIntentRevision.findUnique({ where: { id: evidence.jobAuthority.intentRevisionId } }),
        ]);
        const saved = evidence.savedExecutorEvidence;
        if (!job || job.id !== saved.jobId || job.organizationId !== input.organizationId || job.workspaceId !== input.workspaceId
          || job.status !== "RUNNING" || job.terminalAt !== null || job.terminalResult !== null
          || job.executionRunId !== saved.executionRunId || job.writerLeaseId !== saved.writerLeaseId
          || job.intentId !== saved.intentId || job.intentRevisionId !== evidence.jobAuthority.intentRevisionId || job.goalId !== saved.goalId
          || job.goalVersionId !== evidence.jobAuthority.goalVersionId || job.repositoryId !== saved.repositoryId
          || job.repositoryBindingId !== saved.repositoryBindingId || job.targetDeviceId !== saved.deviceId
          || job.repositoryObservationHead !== saved.workspace.baselineHead || job.repositoryObservationBranch !== saved.workspace.branch) {
          fail("ORPHAN_JOB_IDENTITY_MISMATCH", "the persisted RUNNING Job does not match the exact executor evidence", 409);
        }
        if (job.orphanDisposition !== null && job.orphanDisposition !== undefined) {
          let current: OrphanDispositionAppliedRecordV1;
          try { current = parseOrphanDispositionAppliedRecordV1(job.orphanDisposition); }
          catch { fail("ORPHAN_DISPOSITION_PERSISTED_RECORD_INVALID", "the Job has a corrupt existing orphan disposition", 503); }
          if (current.jobId !== job.id || current.executionRunId !== job.executionRunId || current.writerLeaseId !== job.writerLeaseId
            || current.repositoryBindingId !== job.repositoryBindingId || current.dispositionDigest !== digest
            || current.dispositionId !== evidence.dispositionId) fail("ORPHAN_DISPOSITION_IDEMPOTENCY_CONFLICT", "the Job already has a different immutable disposition", 409);
          return { state: "REUSED", executionAuthority: false, jobId: job.id, executionRunId: job.executionRunId,
            repositoryBindingId: job.repositoryBindingId, dispositionId: current.dispositionId, dispositionDigest: current.dispositionDigest,
            fenceRecoveryId: current.fenceRecoveryId, currentEpoch: current.currentEpoch, currentFencingToken: current.currentFencingToken, appliedAt: current.appliedAt };
        }
        if (!session || session.id !== saved.sessionId || session.organizationId !== input.organizationId || session.workspaceId !== input.workspaceId
          || session.deviceId !== saved.deviceId || session.membershipId !== device?.membershipId
          || session.repositoryId !== saved.repositoryId || session.authorityRevision < saved.authorityRevision
          || !binding || binding.id !== saved.repositoryBindingId || binding.organizationId !== input.organizationId || binding.workspaceId !== input.workspaceId
          || binding.sessionId !== saved.sessionId || binding.goalId !== saved.goalId || binding.goalVersionId !== evidence.jobAuthority.goalVersionId
          || binding.repositoryId !== saved.repositoryId || binding.authorityRevision !== saved.authorityRevision || binding.branch !== saved.workspace.branch
          || !device || device.id !== saved.deviceId || device.organizationId !== input.organizationId || device.workspaceId !== input.workspaceId
          || device.membershipId !== session.membershipId
          || !repository || repository.organizationId !== input.organizationId || repository.workspaceId !== input.workspaceId
          || repository.normalizedRemoteIdentity !== binding.canonicalRemoteIdentity || repository.defaultBranch !== binding.branch
          || !goal || goal.id !== saved.goalId || goal.organizationId !== input.organizationId || goal.workspaceId !== input.workspaceId
          || !goalVersion || goalVersion.id !== evidence.jobAuthority.goalVersionId || goalVersion.goalId !== saved.goalId
          || goalVersion.organizationId !== input.organizationId || goalVersion.workspaceId !== input.workspaceId
          || !historicalBindingMatchesGoalVersionIdentityV1(binding, goalVersion, evidence.jobAuthority.goalVersionId)
          || !intent || intent.id !== saved.intentId || intent.goalId !== saved.goalId || intent.organizationId !== input.organizationId
          || intent.workspaceId !== input.workspaceId || !revision || revision.id !== evidence.jobAuthority.intentRevisionId || revision.intentId !== saved.intentId
        ) {
          fail("ORPHAN_AUTHORITY_IDENTITY_MISMATCH", "the original Session, Binding, Device, Goal, Version, Repo or Intent no longer matches", 409);
        }
        try {
          const goalContract = parseGoalContractPayloadByVersion(goalVersion.contractPayload, goalVersion.contractSchemaVersion);
          if (createHash("sha256").update(canonicalGoalVersionBytes(goalContract, goalVersion.contractSchemaVersion)).digest("hex")
            !== String(goalVersion.contractDigest).toLowerCase()) {
            fail("ORPHAN_GOAL_VERSION_DIGEST_INVALID", "the stored GoalVersion contract digest is invalid", 409);
          }
        } catch (error) {
          if (error instanceof CloudDomainError) throw error;
          fail("ORPHAN_GOAL_VERSION_CONTRACT_INVALID", "the original GoalVersion contract cannot be verified", 409);
        }
        const originalMembership = await tx.membership.findUnique({ where: { id: session.membershipId } });
        if (!originalMembership || originalMembership.id !== session.membershipId || originalMembership.workspaceId !== input.workspaceId
          || device.membershipId !== originalMembership.id) {
          fail("ORPHAN_ORIGINAL_MEMBERSHIP_INVALID", "the original Session membership is no longer active for its Device", 403);
        }
        const intentPayload = (() => { try { return parseEngineeringIntentByVersion(revision.payload); } catch { return null; } })();
        if (!intentPayload || intentPayload.intentId !== intent.id || engineeringIntentDigest(intentPayload) !== revision.payloadDigest
          || intentPayload.revisionIdentity.revisionId !== revision.id || intentPayload.revisionIdentity.revisionNumber !== revision.revisionNumber) {
          fail("ORPHAN_INTENT_REVISION_INVALID", "the original Intent revision digest or identity is invalid", 409);
        }
        const rootIntentId = intentPayload.version === 3
          ? intentPayload.successorV1?.rootIntentId ?? intentPayload.orphanSuccessorV2?.rootIntentId ?? intentPayload.intentId
          : intentPayload.intentId;
        if (session.projectRef !== rootIntentId) fail("ORPHAN_SESSION_ROOT_INTENT_MISMATCH", "the original Session no longer references the exact root Intent", 409);

        const devicePublicFingerprint = verifyDeviceSignature(device.publicKeyPem, evidence);
        if (devicePublicFingerprint === supervisorVerification.publicKeyFingerprint) fail("ORPHAN_TRUST_ROOTS_NOT_INDEPENDENT", "the registered Device key and Supervisor trust root must be distinct", 403);

        const openJobs = await tx.engineeringExecutionJob.findMany({
          where: { organizationId: input.organizationId, workspaceId: input.workspaceId, repositoryId: job.repositoryId,
            status: { in: ["PENDING", "CLAIMED", "RUNNING"] } },
          orderBy: [{ createdAt: "asc" }, { id: "asc" }], take: 257,
          select: { id: true, repositoryBindingId: true, status: true },
        });
        assertOrphanDispositionOpenJobCoverageV1(openJobs, job.id);

        const custodyObservedAt = input.now ?? new Date();
        const custodyRows = new Map<string, WriterLeaseCustodyReadback>();
        for (const bindingId of bindingIds) {
          const custody = await readWriterLeaseCustody(ledger, { organizationId: input.organizationId, workspaceId: input.workspaceId, repositoryBindingId: bindingId }, custodyObservedAt.getTime());
          custodyRows.set(bindingId, custody);
          if (bindingId !== saved.repositoryBindingId) assertCustodyIsClosed(custody, bindingId, saved.writerLeaseId, saved.leaseEpoch, saved.fencingToken);
        }
        const sourceCustody = custodyRows.get(saved.repositoryBindingId);
        if (!sourceCustody || sourceCustody.resolutionStatus !== "FENCED" || sourceCustody.writerAuthority !== "RELEASED"
          || !sourceCustody.lease || sourceCustody.lease.leaseId !== saved.writerLeaseId || sourceCustody.lease.executionRunId !== saved.executionRunId
          || sourceCustody.lease.epoch !== saved.leaseEpoch || sourceCustody.lease.fencingToken !== saved.fencingToken
          || sourceCustody.currentEpoch === null || sourceCustody.currentFencingToken === null
          || sourceCustody.currentEpoch <= saved.leaseEpoch || sourceCustody.currentFencingToken <= saved.fencingToken) {
          fail("ORPHAN_WRITER_FENCE_NOT_PROVEN", "the original Writer Lease must already be fenced under current custody", 409);
        }
        if (sourceCustody.renewalAfterRenewByObserved) fail("ORPHAN_WRITER_LEDGER_AMBIGUOUS", "late lease renewal makes orphan custody ambiguous", 409);
        const events = await ledger.listEvents({ organizationId: input.organizationId, workspaceId: input.workspaceId, repositoryBindingId: saved.repositoryBindingId });
        const issueCandidates = events.filter(event => event.action === "WRITER_LEASE_ISSUED" && event.lease.leaseId === saved.writerLeaseId);
        const issueCandidate = issueCandidates.length === 1 ? issueCandidates[0] : null;
        const scopeId = issueCandidate?.admission?.scopeApprovalId;
        const scope = scopeId ? await tx.executionScopeApprovalVersion.findUnique({ where: { id: scopeId } }) : null;
        if (!scope || !["ACTIVE", "SUPERSEDED"].includes(scope.status) || scope.organizationId !== input.organizationId || scope.workspaceId !== input.workspaceId
          || scope.goalId !== job.goalId || scope.goalVersionId !== job.goalVersionId || scope.repositoryBindingId !== job.repositoryBindingId
          || scope.id !== issueCandidate?.admission?.scopeApprovalId || scope.scopeDigest !== issueCandidate?.admission?.scopeDigest) fail("ORPHAN_SCOPE_APPROVAL_INVALID", "the original Scope Approval is not current and exact", 409);
        const issue = matchingIssue(events, { job, session, device, membership: originalMembership, binding, scope, evidence });
        await assertOriginalExecutorPathMatchesAdmission(tx, { job, session, device, evidence });
        const canonicalPlan = canonicalizeExecutionPlanPayload(scope.planPayload);
        const allowedPaths = canonicalizeApprovedRelativePaths(scope.allowedRelativePaths);
        if (JSON.stringify(allowedPaths) !== JSON.stringify(scope.allowedRelativePaths)
          || executionPlanDigest(canonicalPlan.bytes) !== scope.planDigest
          || executionScopeDigest({ organizationId: scope.organizationId, workspaceId: scope.workspaceId, goalId: scope.goalId,
            goalVersionId: scope.goalVersionId, repositoryBindingId: scope.repositoryBindingId, planVersionId: scope.planVersionId,
            planDigest: scope.planDigest, scopeVersion: scope.scopeVersion, allowedRelativePaths: allowedPaths }) !== scope.scopeDigest
          || JSON.stringify(issue.lease.allowedRelativePaths) !== JSON.stringify(allowedPaths)) {
          fail("ORPHAN_SCOPE_APPROVAL_DIGEST_INVALID", "the original Scope Approval digest does not match its immutable contents", 409);
        }
        const terminalEvents = events.filter(event => event.lease.executionRunId === saved.executionRunId && event.terminal !== null);
        if (terminalEvents.length > 0) fail("ORPHAN_TERMINAL_EVIDENCE_EXISTS", "the original Run already has terminal custody evidence", 409);
        const fences = events.filter(event => event.action === "WRITER_LEASE_FENCED" && event.lease.leaseId === saved.writerLeaseId
          && event.lease.executionRunId === saved.executionRunId);
        const fence = fences.at(-1);
        if (fences.length !== 1 || !fence?.recovery || fence.currentEpoch !== sourceCustody.currentEpoch
          || fence.currentFencingToken !== sourceCustody.currentFencingToken
          || Date.parse(fence.occurredAt) < Date.parse(evidence.supervisorObservation.observedAt)
          || fence.recovery.canonicalHead !== evidence.repositoryBaseline.head
          || fence.recovery.canonicalStatusDigest !== evidence.repositoryBaseline.statusDigest
          || !fence.recovery.fencedWorktreeDigests.includes(evidence.supervisorObservation.workspace.snapshotDigest ?? "")) {
          fail("ORPHAN_FENCE_EVIDENCE_MISMATCH", "the durable fence is not bound to the fresh stopped-process snapshot and Repo baseline", 409);
        }
        const appliedAt = input.now ?? new Date();
        const finalEligibility = evaluateOrphanDispositionEvidenceV1(evidence, appliedAt, OBSERVATION_MAX_AGE_MS, 120_000);
        if (finalEligibility.state !== "ELIGIBLE") {
          const status = finalEligibility.state === "INELIGIBLE" ? 409 : 503;
          fail(`ORPHAN_DISPOSITION_${finalEligibility.reason ?? "NOT_PROVEN"}`, "orphan evidence expired while waiting for authoritative custody locks", status);
        }
        const currentEvidence = {
          contractVersion: 1 as const, source: "PLANLOOP_ORPHAN_DISPOSITION_APPLIED" as const,
          dispositionId: evidence.dispositionId,
          organizationId: job.organizationId, workspaceId: job.workspaceId, intentId: job.intentId, intentRevisionId: job.intentRevisionId,
          goalId: job.goalId, goalVersionId: job.goalVersionId, jobId: job.id, executionRunId: job.executionRunId,
          repositoryId: job.repositoryId, repositoryBindingId: job.repositoryBindingId, deviceId: job.targetDeviceId,
          writerLeaseId: job.writerLeaseId, writerEpoch: saved.leaseEpoch, writerFencingToken: saved.fencingToken,
          currentEpoch: sourceCustody.currentEpoch!, currentFencingToken: sourceCustody.currentFencingToken!,
          fenceRecoveryId: fence.recovery.recoveryId, fenceEventDigest: computePayloadDigest(fence),
          dispositionDigest: digest, appliedAt: appliedAt.toISOString(), evidence,
        };
        let persisted: OrphanDispositionAppliedRecordV1;
        try { persisted = parseOrphanDispositionAppliedRecordV1(currentEvidence); }
        catch { fail("ORPHAN_DISPOSITION_RECORD_INVALID", "the verified disposition could not be bound to its fenced Job", 500); }
        const updated = await tx.engineeringExecutionJob.updateMany({
          where: { id: job.id, organizationId: input.organizationId, workspaceId: input.workspaceId, status: "RUNNING",
            executionRunId: saved.executionRunId, writerLeaseId: saved.writerLeaseId, orphanDisposition: { equals: Prisma.DbNull },
            terminalResult: { equals: Prisma.DbNull }, terminalAt: null },
          data: { orphanDisposition: persisted, updatedAt: appliedAt },
        });
        if (updated.count !== 1) fail("ORPHAN_DISPOSITION_COMPARE_AND_SET_LOST", "another writer changed the original Job before disposition persisted", 409);
        await tx.auditEvent.create({ data: {
          id: randomUUID(), organizationId: input.organizationId, actorUserId: input.actorUserId,
          action: "ENGINEERING_EXECUTION_ORPHAN_DISPOSITION_RECORDED", resourceType: "ENGINEERING_EXECUTION_JOB", resourceId: job.id,
          metadata: { workspaceId: input.workspaceId, goalId: job.goalId, jobId: job.id, executionRunId: saved.executionRunId,
            repositoryBindingId: saved.repositoryBindingId, writerLeaseId: saved.writerLeaseId, dispositionId: persisted.dispositionId,
            dispositionDigest: persisted.dispositionDigest, fenceRecoveryId: persisted.fenceRecoveryId,
            fenceEventDigest: persisted.fenceEventDigest, currentEpoch: persisted.currentEpoch,
            currentFencingToken: persisted.currentFencingToken, executionAuthority: false },
        } });
        return { state: "APPLIED", executionAuthority: false, jobId: job.id, executionRunId: saved.executionRunId,
          repositoryBindingId: saved.repositoryBindingId, dispositionId: persisted.dispositionId, dispositionDigest: persisted.dispositionDigest,
          fenceRecoveryId: persisted.fenceRecoveryId, currentEpoch: persisted.currentEpoch, currentFencingToken: persisted.currentFencingToken,
          appliedAt: persisted.appliedAt };
      });
    }, { isolationLevel: Prisma.TransactionIsolationLevel.Serializable });
  } catch (error) {
    if (error instanceof CloudDomainError) throw error;
    if (error && typeof error === "object" && "code" in error && (error as { code?: unknown }).code === "P2034") {
      fail("ORPHAN_DISPOSITION_CONCURRENT_CONFLICT", "orphan disposition raced with another custody or Job update; retry with the same attestation", 409);
    }
    if (error instanceof Error && error.message === WRITER_LEASE_LEDGER_ORDER_AMBIGUOUS) fail("ORPHAN_WRITER_LEDGER_AMBIGUOUS", "writer custody ledger order is ambiguous", 409);
    throw error;
  }
}
