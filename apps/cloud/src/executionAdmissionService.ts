import { createHash, randomUUID } from "node:crypto";
import { Prisma, type PrismaClient } from "@prisma/client";
import {
  canonicalExecutionAdmissionObservationV1Bytes,
  computeWriterLeaseDigest,
  engineeringIntentDigest,
  goalContinuationSuccessorAuthorizationDigestV1,
  parseExecutionAdmissionRequestV1,
  parseEngineeringIntentByVersion,
  readGoalContinuationSuccessorAuthorizationFromGoalContractV1,
  readGoalContinuationSuccessorAuthorizationV1,
  unstartedExecutionRunObservationDigestV1,
  type ExecutionAdmissionRequestV1,
  type WriterLease,
} from "@planloop/shared-contracts";
import { CloudDomainError } from "./errors.js";
import { consumeMaterialAuthorization } from "./materialAuthorizationService.js";
import {
  isSecondStageWriterRecoveryEligible, lockRecoveryWorkspacePolicy, MIN_RECOVERY_LEASE_WINDOW_MS,
  readActiveUnstartedWriterRecoveryAuthorization,
  readRecoveryWorkspacePolicyRevision, readUnstartedWriterRecoveryTarget, unstartedWriterRecoveryAuthorizationTarget,
} from "./unstartedWriterRecoveryAuthorization.js";
import { assertEngineeringExecutionJobAdmissionEligible, bindEngineeringExecutionJobToAdmission,
  verifyGoalContinuationOrphanSuccessorJobLineageV2, verifyGoalContinuationSuccessorJobLineageV1 } from "./engineeringExecutionJobService.js";
import type { OrphanDispositionSupervisorVerifier } from "./orphanDispositionSupervisorVerifier.js";
import type { DeviceRecord, DeviceStore } from "./deviceService.js";
import {
  canonicalizeApprovedRelativePaths,
  canonicalizeExecutionPlanPayload,
  executionPlanDigest,
  executionScopeDigest,
} from "./executionScopeApprovalService.js";
import {
  EXECUTION_ADMISSION_OBSERVATION_V1_PROFILE,
  verifySignedRepositoryObservationV2,
  type RepositoryObservationV2Facts,
} from "./repositoryObservationV2.js";
import {
  issueWriterLeaseWithinLockedTransaction,
  readWriterLeaseCustody,
  recoverOrphanedWriterWithinLockedTransaction,
  WRITER_LEASE_LEDGER_ACTIONS,
  withWriterLeaseScopeLockInTransaction,
  type WriterLeaseCustodyStore,
  type WriterLeaseLedgerStore,
} from "./writerLeaseRecoveryService.js";

const OBSERVATION_CLOCK_WINDOW_MS = 5 * 60_000;
const OBSERVATION_NONCE_RETENTION_MS = 15 * 60_000;
const ADMISSION_LEASE_TTL_MS = 15 * 60_000;

export interface ExecutionAdmissionResult {
  requestId: string;
  executionRunId: string;
  executionJobId: string | null;
  writerLease: WriterLease;
  scopeApprovalId: string;
  scopeDigest: string;
  reused: boolean;
}

export interface AdmitExecutionInput {
  prisma: PrismaClient;
  writerLeaseCustody?: WriterLeaseCustodyStore;
  orphanDispositionSupervisorVerifier?: import("./orphanDispositionSupervisorVerifier.js").OrphanDispositionSupervisorVerifier | null;
  organizationId: string;
  actorUserId: string;
  request: unknown;
  allowedSecondStageTargetDigest?: string | null;
  now?: number;
}

function fail(code: string, message: string, status = 409): never {
  throw new CloudDomainError(code, message, status);
}

function isUniqueViolation(error: unknown): boolean {
  return error instanceof Prisma.PrismaClientKnownRequestError && error.code === "P2002";
}

function stableRequestDigest(request: ExecutionAdmissionRequestV1): string {
  const canonical = canonicalExecutionAdmissionObservationV1Bytes(request.facts);
  return createHash("sha256")
    .update("PLANLOOP_EXECUTION_ADMISSION_REQUEST_V1\n", "utf8")
    .update(canonical)
    .update(`${Buffer.byteLength(request.signature, "utf8")}:${request.signature}`, "utf8")
    .digest("hex");
}

function deviceFromPrismaRow(row: any): DeviceRecord | null {
  if (!row) return null;
  return {
    id: row.id,
    organizationId: row.organizationId,
    workspaceId: row.workspaceId,
    publicKeyPem: row.publicKeyPem,
    publicKeyHash: row.publicKeyHash,
    status: row.status,
    membershipId: row.membershipId,
    lastHeartbeatAt: row.lastHeartbeatAt instanceof Date ? row.lastHeartbeatAt.getTime() : null,
    desktopLeaseExpiresAt: row.desktopLeaseExpiresAt instanceof Date ? row.desktopLeaseExpiresAt.getTime() : null,
    revokedAt: row.revokedAt instanceof Date ? row.revokedAt.getTime() : null,
    revokedByUserId: row.revokedByUserId,
  };
}

export async function assertRepoWideWriterCustodyInTransaction(input: {
  tx: any; ledger: Pick<WriterLeaseLedgerStore, "listEvents">; organizationId: string; workspaceId: string; repositoryId: string;
  now: number; allowExpiredBindingId?: string; allowAppliedOrphanBindingId?: string;
  allowExistingAdmission?: { bindingId: string; leaseId: string; executionRunId: string };
}): Promise<void> {
  if (!input.tx.goalRepoBinding?.findMany || !input.tx.$queryRaw) {
    fail("REPOSITORY_WRITER_CUSTODY_COVERAGE_UNAVAILABLE", "all historical Repo Bindings and Writer ledgers must be enumerable before Admission", 503);
  }
  const allBindings = await input.tx.goalRepoBinding.findMany({
    where: { organizationId: input.organizationId, workspaceId: input.workspaceId },
    orderBy: { id: "asc" }, take: 4097, select: { id: true, repositoryId: true },
  });
  if (!Array.isArray(allBindings) || allBindings.length > 4096) {
    fail("REPOSITORY_WRITER_CUSTODY_COVERAGE_UNAVAILABLE", "workspace Repo Binding mapping exceeds the bounded Writer ledger scan", 503);
  }
  const allBindingIds = new Set(allBindings.map((row: any) => String(row.id)));
  const bindingRepositoryById = new Map(allBindings.map((row: any) => [String(row.id), String(row.repositoryId)] as const));
  const bindingIds = allBindings.filter((row: any) => row.repositoryId === input.repositoryId).map((row: any) => String(row.id)).sort();
  if (bindingIds.length === 0 || bindingIds.length > 256) {
    fail("REPOSITORY_WRITER_CUSTODY_COVERAGE_UNAVAILABLE", "all historical Bindings for the target Repo could not be enumerated", 503);
  }
  const writerAuditRows = await input.tx.$queryRaw`
    SELECT "id", "resourceId", "action", "metadata"
    FROM "AuditEvent"
    WHERE "organizationId" = ${input.organizationId}::uuid
      AND "resourceType" = 'WRITER_LEASE'
      AND (
        "resourceId" IN (${Prisma.join(bindingIds)})
        OR "metadata"->>'workspaceId' IS NULL
        OR "metadata"->>'workspaceId' = ${input.workspaceId}
      )
    ORDER BY "createdAt" ASC, "id" ASC
    LIMIT 4097
  ` as Array<{ id: string; resourceId: string | null; action: string; metadata: unknown }>;
  if (!Array.isArray(writerAuditRows) || writerAuditRows.length > 4096) {
    fail("REPOSITORY_WRITER_CUSTODY_AUDIT_COVERAGE_UNAVAILABLE", "Writer ledger audit coverage exceeds the bounded cross-Binding scan", 503);
  }
  const knownActions = new Set<string>(WRITER_LEASE_LEDGER_ACTIONS);
  for (const row of writerAuditRows) {
    const metadata = row.metadata && typeof row.metadata === "object" && !Array.isArray(row.metadata)
      ? row.metadata as Record<string, unknown> : null;
    const mappedRepositoryId = row.resourceId ? bindingRepositoryById.get(row.resourceId) : undefined;
    const targetRepoRow = mappedRepositoryId === input.repositoryId;
    const rowWorkspaceId = typeof metadata?.workspaceId === "string" ? metadata.workspaceId : null;
    if (rowWorkspaceId !== input.workspaceId) {
      if (targetRepoRow) fail("REPOSITORY_WRITER_CUSTODY_UNMAPPED_LEDGER", "a target Repo Writer event is recorded in a different workspace", 503);
      if (rowWorkspaceId === null && !mappedRepositoryId) fail("REPOSITORY_WRITER_CUSTODY_UNMAPPED_LEDGER", "an unscoped Writer event cannot be assigned to a retained Repo Binding", 503);
      continue;
    }
    if (!row.resourceId || !mappedRepositoryId) fail("REPOSITORY_WRITER_CUSTODY_UNMAPPED_LEDGER", "a Writer ledger event cannot be mapped to a retained Repo Binding", 503);
    if (mappedRepositoryId !== input.repositoryId) continue;
    if (!knownActions.has(row.action) || !metadata || metadata.organizationId !== input.organizationId
      || metadata.workspaceId !== input.workspaceId || metadata.repositoryBindingId !== row.resourceId
      || metadata.action !== row.action || !allBindingIds.has(row.resourceId)) {
      fail("REPOSITORY_WRITER_CUSTODY_UNMAPPED_LEDGER", "a target Repo Writer ledger event has an unknown action or malformed scope metadata", 503);
    }
  }
  for (const repositoryBindingId of bindingIds) {
    if (repositoryBindingId === input.allowExpiredBindingId) continue;
    const custody = await readWriterLeaseCustody(input.ledger, { organizationId: input.organizationId,
      workspaceId: input.workspaceId, repositoryBindingId }, input.now);
    if (custody.resolutionStatus === "NOT_FOUND") continue;
    if (custody.resolutionStatus === "FENCED" && custody.writerAuthority === "RELEASED" && custody.reason === "LEASE_RELEASED") continue;
    if (input.allowExistingAdmission?.bindingId === repositoryBindingId && custody.resolutionStatus === "ACTIVE"
      && custody.writerAuthority === "ACTIVE" && custody.lease?.leaseId === input.allowExistingAdmission.leaseId
      && custody.lease.executionRunId === input.allowExistingAdmission.executionRunId) continue;
    if (repositoryBindingId === input.allowAppliedOrphanBindingId
      && custody.resolutionStatus === "FENCED" && custody.writerAuthority === "RELEASED" && custody.lease) continue;
    fail("REPOSITORY_WRITER_CUSTODY_UNRESOLVED", "another Repo Binding has active, expired, or unresolved Writer custody", 409);
  }
}

function assertScopeIntegrity(scope: any, facts: ExecutionAdmissionRequestV1["facts"]): void {
  let paths: string[];
  let plan: ReturnType<typeof canonicalizeExecutionPlanPayload>;
  try {
    paths = canonicalizeApprovedRelativePaths(scope.allowedRelativePaths);
    plan = canonicalizeExecutionPlanPayload(scope.planPayload);
    readGoalContinuationSuccessorAuthorizationV1(plan.payload);
  } catch {
    fail("EXECUTION_SCOPE_INTEGRITY_FAILURE", "approved execution scope could not be canonicalized", 500);
  }
  if (JSON.stringify(paths) !== JSON.stringify(scope.allowedRelativePaths)) {
    fail("EXECUTION_SCOPE_INTEGRITY_FAILURE", "approved execution paths are not in canonical order", 500);
  }
  const calculatedPlanDigest = executionPlanDigest(plan.bytes);
  const calculatedScopeDigest = executionScopeDigest({
    organizationId: scope.organizationId,
    workspaceId: scope.workspaceId,
    goalId: scope.goalId,
    goalVersionId: scope.goalVersionId,
    repositoryBindingId: scope.repositoryBindingId,
    planVersionId: scope.planVersionId,
    planDigest: scope.planDigest,
    scopeVersion: scope.scopeVersion,
    allowedRelativePaths: paths,
  });
  if (calculatedPlanDigest !== scope.planDigest || calculatedScopeDigest !== scope.scopeDigest) {
    fail("EXECUTION_SCOPE_INTEGRITY_FAILURE", "approved execution scope digest does not match its immutable contents", 500);
  }
  if (
    facts.goalId !== scope.goalId
    || facts.goalVersionId !== scope.goalVersionId
    || facts.repositoryBindingId !== scope.repositoryBindingId
  ) fail("EXECUTION_ADMISSION_BINDING_MISMATCH", "signed repository observation does not match the approved execution scope", 409);
}

async function consumeAdmissionObservation(
  tx: Prisma.TransactionClient, request: ExecutionAdmissionRequestV1, now: number,
): Promise<void> {
  const { facts } = request;
  const issuedAtMs = Date.parse(facts.issuedAt);
  if (!Number.isFinite(issuedAtMs) || issuedAtMs > now || now - issuedAtMs > OBSERVATION_CLOCK_WINDOW_MS) {
    fail("STALE_DEVICE_PROOF", "execution admission observation is outside the bounded clock window", 401);
  }
  try {
    await tx.authoritySnapshotNonce.create({
      data: {
        id: randomUUID(), deviceId: facts.deviceId, sessionId: facts.sessionId, nonce: facts.nonce,
        requestId: facts.requestId, runId: facts.requestId, purpose: request.purpose, expectedAuthorityRevision: null,
        issuedAt: new Date(issuedAtMs), retentionExpiresAt: new Date(now + OBSERVATION_NONCE_RETENTION_MS), consumedAt: new Date(now),
      },
    });
  } catch (error) {
    if (isUniqueViolation(error)) fail("REPOSITORY_OBSERVATION_PROOF_REPLAY", "execution admission observation nonce was already consumed", 409);
    throw error;
  }
}

async function replaceUnstartedWriterLease(
  tx: Prisma.TransactionClient,
  ledger: WriterLeaseLedgerStore,
  request: ExecutionAdmissionRequestV1,
  requestDigest: string,
  actorUserId: string,
  membershipId: string,
  now: number,
  allowedSecondStageTargetDigest?: string | null,
): Promise<ExecutionAdmissionResult> {
  const { facts } = request;
  const proof = facts.unstartedRecovery;
  if (!proof || proof.companionObservationDigest !== unstartedExecutionRunObservationDigestV1({ ...proof, goalId: facts.goalId, head: facts.head })) {
    fail("RECOVERY_COMPANION_OBSERVATION_INVALID", "the signed Companion observation does not match the requested Run and baseline", 403);
  }
  const scope = { organizationId: facts.organizationId, workspaceId: facts.workspaceId, repositoryBindingId: facts.repositoryBindingId };
  await tx.$queryRaw`SELECT "id" FROM "EngineeringExecutionJob" WHERE "id" = ${proof.jobId}::uuid FOR UPDATE`;
  const job = await tx.engineeringExecutionJob.findUnique({ where: { id: proof.jobId } });
  if (!job || job.status !== "RUNNING" || job.orphanDisposition != null || job.terminalResult !== null || job.terminalAt !== null
    || job.executionRunId !== proof.executionRunId || job.organizationId !== facts.organizationId || job.workspaceId !== facts.workspaceId
    || job.intentId !== facts.intentId || job.repositoryId !== facts.repositoryId || job.repositoryBindingId !== facts.repositoryBindingId
    || job.goalId !== facts.goalId || job.goalVersionId !== facts.goalVersionId || job.targetDeviceId !== facts.deviceId
    || job.repositoryObservationBranch !== facts.branch || job.repositoryObservationHead !== facts.head) {
    fail("RECOVERY_JOB_BINDING_MISMATCH", "the recovery request does not match the original running Job");
  }

  const events = await ledger.listEvents(scope);
  const replacements = events.filter(event => event.replacement?.jobId === job.id);
  const prior = replacements.at(-1);
  if (prior?.admission?.requestId === facts.requestId && prior.admission.requestDigest === requestDigest
    && prior.actorUserId === actorUserId && prior.replacement?.predecessorLeaseId === proof.predecessorLeaseId
    && prior.lease.leaseId === job.writerLeaseId) {
    return {
      requestId: facts.requestId, executionRunId: proof.executionRunId, executionJobId: job.id,
      writerLease: prior.lease, scopeApprovalId: prior.admission.scopeApprovalId, scopeDigest: prior.admission.scopeDigest, reused: true,
    };
  }
  if (replacements.length > 1 || (prior && (!allowedSecondStageTargetDigest || prior.lease.leaseId !== proof.predecessorLeaseId))) {
    fail("RECOVERY_WRITER_LEASE_ALREADY_REPLACED", "the Job has no remaining recovery stage for this predecessor");
  }
  const recoveryStage = prior ? 2 : 1;
  if (job.writerLeaseId !== proof.predecessorLeaseId) fail("RECOVERY_JOB_BINDING_MISMATCH", "the predecessor Writer lease does not match the Job");

  const oldIssue = events.find(event => event.action === "WRITER_LEASE_ISSUED" && event.lease.leaseId === proof.predecessorLeaseId);
  const original = oldIssue?.admission;
  const oldLease = oldIssue?.lease;
  if (!oldIssue || !oldLease || !original || oldIssue.actorUserId !== actorUserId
    || original.sessionId !== facts.sessionId || original.requestId !== job.repositoryObservationId
    || original.requestDigest !== job.repositoryObservationDigest || facts.requestId === original.requestId
    || oldLease.executionRunId !== proof.executionRunId || oldLease.ownerId !== facts.deviceId
    || oldLease.expectedHead !== facts.head || Date.parse(oldLease.expiresAt) > now
    || (recoveryStage === 1 && (oldIssue.replacement || events.some(event => event !== oldIssue
      && event.lease.executionRunId === proof.executionRunId
      && (event.action !== "WRITER_LEASE_FENCED" || event.lease.leaseId !== proof.predecessorLeaseId))))) {
    fail("RECOVERY_PREDECESSOR_NOT_UNSTARTED", "the predecessor must be expired with no renewal, terminal work, or prior replacement");
  }

  const [session, device, binding, location, repository, intent, revision, goal, version, activeScopes, policyRevision] = await Promise.all([
    tx.controlSession.findUnique({ where: { id: facts.sessionId } }),
    tx.device.findUnique({ where: { id: facts.deviceId } }),
    tx.goalRepoBinding.findUnique({ where: { id: facts.repositoryBindingId } }),
    tx.deviceRepositoryLocation.findUnique({ where: { deviceId_repositoryId: { deviceId: facts.deviceId, repositoryId: facts.repositoryId } } }),
    tx.logicalRepository.findUnique({ where: { id: facts.repositoryId } }),
    tx.engineeringIntent.findUnique({ where: { id: facts.intentId } }),
    tx.engineeringIntentRevision.findUnique({ where: { id: job.intentRevisionId } }),
    tx.goal.findUnique({ where: { id: facts.goalId } }),
    tx.goalVersion.findUnique({ where: { id: facts.goalVersionId } }),
    tx.executionScopeApprovalVersion.findMany({ where: { repositoryBindingId: facts.repositoryBindingId, status: "ACTIVE" }, take: 2 }),
    readRecoveryWorkspacePolicyRevision(tx, scope, Date.parse(oldLease.expiresAt)),
  ]);
  if (!session || session.projectRef !== job.intentId || session.currentGoalRepoBindingId !== job.repositoryBindingId
    || session.repositoryId !== job.repositoryId || !device?.desktopLeaseExpiresAt || device.desktopLeaseExpiresAt.getTime() <= now
    || !binding || binding.sessionId !== session.id || binding.authorityRevision !== session.authorityRevision
    || binding.organizationId !== scope.organizationId || binding.workspaceId !== scope.workspaceId
    || binding.goalId !== job.goalId || binding.goalVersionId !== job.goalVersionId || binding.repositoryId !== job.repositoryId
    || binding.branch !== facts.branch || binding.inheritedHead !== facts.head || binding.inheritedStatusDigest !== facts.statusDigest
    || !location || location.organizationId !== scope.organizationId || location.workspaceId !== scope.workspaceId || location.membershipId !== membershipId
    || location.canonicalRepoPathHash !== facts.worktreeIdentity.pathDigest || location.locationRevision !== facts.worktreeIdentity.locationRevision
    || !repository || repository.status !== "ACTIVE" || repository.organizationId !== scope.organizationId || repository.workspaceId !== scope.workspaceId
    || repository.normalizedRemoteIdentity !== binding.canonicalRemoteIdentity || repository.defaultBranch !== facts.branch
    || !intent || intent.currentState !== "INTENT_READY" || intent.goalId !== job.goalId
    || intent.organizationId !== scope.organizationId || intent.workspaceId !== scope.workspaceId
    || !revision || revision.intentId !== intent.id || revision.revisionNumber !== intent.currentRevision
    || revision.organizationId !== scope.organizationId || revision.workspaceId !== scope.workspaceId
    || !goal || goal.status !== "ACTIVE" || goal.runtimeDisposition !== null
    || goal.organizationId !== scope.organizationId || goal.workspaceId !== scope.workspaceId
    || !version || version.status !== "ACTIVE" || version.goalId !== job.goalId || version.version !== binding.goalVersion
    || version.organizationId !== scope.organizationId || version.workspaceId !== scope.workspaceId) {
    fail("RECOVERY_CURRENT_AUTHORITY_MISMATCH", "the device, repository baseline, Intent revision or Goal no longer matches the original Run");
  }
  const payload = parseEngineeringIntentByVersion(revision.payload);
  if (engineeringIntentDigest(payload) !== revision.payloadDigest || payload.intentId !== job.intentId
    || payload.revisionIdentity.revisionId !== job.intentRevisionId || payload.revisionIdentity.revisionNumber !== intent.currentRevision
    || (payload.version === 3 && (payload.successorV1 || payload.orphanSuccessorV2))) {
    fail("RECOVERY_INTENT_REVISION_MISMATCH", "only the unchanged root Intent revision can be recovered");
  }
  const approval = activeScopes.length === 1 ? activeScopes[0] : undefined;
  if (!approval || approval.id !== original.scopeApprovalId || approval.scopeDigest !== original.scopeDigest
    || approval.scopeDigest !== oldLease.scopeDigest || approval.approvedByUserId !== actorUserId
    || approval.approvedAt.getTime() > Date.parse(oldLease.issuedAt)
    || approval.organizationId !== scope.organizationId || approval.workspaceId !== scope.workspaceId
    || JSON.stringify(approval.allowedRelativePaths) !== JSON.stringify(oldLease.allowedRelativePaths)
    || approval.allowedRelativePaths.some(path => !payload.requestedPaths?.includes(path))) {
    fail("RECOVERY_SCOPE_NOT_ACTIVE", "the original approved paths must still be the active scope");
  }
  assertScopeIntegrity(approval, facts);

  if (policyRevision === null) {
    fail("RECOVERY_PREDECESSOR_DISPATCH_UNPROVEN", "the workspace policy cannot prove source mutation was denied for the predecessor");
  }
  const target = unstartedWriterRecoveryAuthorizationTarget(
    job, session, actorUserId, oldLease.leaseId, original, policyRevision, recoveryStage,
  );
  if (recoveryStage === 2 && !await isSecondStageWriterRecoveryEligible(tx, {
    job, session, actorUserId, issue: oldIssue, events, policyRevision, target,
    allowedTargetDigest: allowedSecondStageTargetDigest, now,
  })) fail("SECOND_STAGE_WRITER_RECOVERY_NOT_ELIGIBLE", "the selected unstarted Run is no longer eligible for a second recovery stage", 409);

  const grant = await readActiveUnstartedWriterRecoveryAuthorization(tx, target, now);
  const leaseTtlMs = grant?.expiresAt ? Date.parse(grant.expiresAt) - now : 0;
  if (!grant || leaseTtlMs < MIN_RECOVERY_LEASE_WINDOW_MS) {
    fail("RECOVERY_AUTHORIZATION_NOT_ACTIVE", "an exact, unexpired owner authorization is required for Writer recovery", 403);
  }
  if (recoveryStage === 2 && Date.parse(facts.issuedAt) < Date.parse(grant.approvedAt)) {
    fail("SECOND_STAGE_WRITER_OBSERVATION_STALE", "the second stage requires a new device-signed Companion observation", 403);
  }

  const custody = await readWriterLeaseCustody(ledger, scope, now);
  if (custody.lease?.leaseId !== oldLease.leaseId
    || (custody.resolutionStatus !== "EXPIRED" && custody.resolutionStatus !== "FENCED")) {
    fail("RECOVERY_PREDECESSOR_CUSTODY_MISMATCH", "the expired predecessor is not the current custody target");
  }
  if (custody.resolutionStatus === "FENCED" && !events.some(event =>
    event.action === "WRITER_LEASE_FENCED" && event.lease.leaseId === oldLease.leaseId
      && event.recovery?.recoveryId === custody.recovery?.recoveryId && event.recovery?.canonicalStatusDigest === facts.statusDigest)) {
    fail("RECOVERY_PREDECESSOR_FENCE_MISMATCH", "the existing predecessor fence has a different repository observation");
  }
  await consumeAdmissionObservation(tx, request, now);
  await consumeMaterialAuthorization(tx, {
    ...target, planDigest: null, approvalRef: grant.approvalRef, actorUserId,
    consumedBy: facts.deviceId, consumptionRef: facts.requestId, consumedAt: new Date(now),
  });
  const fence = custody.resolutionStatus === "FENCED" ? custody.recovery : (await recoverOrphanedWriterWithinLockedTransaction(ledger, {
    ...scope, actorUserId, now, leaseId: oldLease.leaseId, expectedEpoch: oldLease.epoch,
    expectedFencingToken: oldLease.fencingToken, expectedLeaseDigest: computeWriterLeaseDigest(oldLease),
    idempotencyKey: facts.requestId, canonicalHead: facts.head, canonicalStatusDigest: facts.statusDigest,
    fencedWorktreeDigests: [], overlappingPaths: [],
  })).recovery;
  if (!fence) fail("RECOVERY_PREDECESSOR_FENCE_REQUIRED", "a durable fence is required before replacing the predecessor");
  const replacement = {
    jobId: job.id, predecessorLeaseId: oldLease.leaseId, fenceRecoveryId: fence.recoveryId,
    companionObservationDigest: proof.companionObservationDigest,
  };
  const issued = await issueWriterLeaseWithinLockedTransaction(ledger, {
    ...scope, actorUserId, deviceId: facts.deviceId, executionRunId: proof.executionRunId, expectedHead: facts.head,
    allowedRelativePaths: approval.allowedRelativePaths, scopeApprovalId: approval.id, scopeDigest: approval.scopeDigest,
    requestId: facts.requestId, requestDigest, sessionId: facts.sessionId, now, leaseTtlMs,
    replacement: recoveryStage === 2 ? { ...replacement, recoveryStage: 2, authorizationRef: grant.approvalRef } : replacement,
  });
  if (issued.reused) fail("RECOVERY_ADMISSION_REQUEST_CONFLICT", "the replacement request identity was already used");
  const updated = await tx.engineeringExecutionJob.updateMany({
    where: { id: job.id, status: "RUNNING", executionRunId: proof.executionRunId, writerLeaseId: oldLease.leaseId, terminalResult: { equals: Prisma.DbNull } },
    data: { writerLeaseId: issued.lease.leaseId, repositoryObservationId: facts.requestId, repositoryObservationDigest: requestDigest },
  });
  if (updated.count !== 1) fail("RECOVERY_JOB_BINDING_MISMATCH", "the original Job changed before replacement could commit");
  return {
    requestId: facts.requestId, executionRunId: proof.executionRunId, executionJobId: job.id, writerLease: issued.lease,
    scopeApprovalId: approval.id, scopeDigest: approval.scopeDigest, reused: false,
  };
}

/** Read-only pull hint. The signed admission transaction rechecks every condition before issuing authority. */
export async function readUnstartedWriterRecoveryCandidate(
  prisma: PrismaClient,
  ledger: WriterLeaseLedgerStore,
  input: { organizationId: string; workspaceId: string; sessionId: string; deviceId: string; userId: string },
  now = Date.now(),
  allowedSecondStageTargetDigest?: string | null,
) {
  const candidate = await readUnstartedWriterRecoveryTarget(prisma, ledger, input, now, allowedSecondStageTargetDigest);
  if (!candidate) return null;
  const grant = await readActiveUnstartedWriterRecoveryAuthorization(prisma, candidate.target, now);
  if (!grant?.expiresAt || Date.parse(grant.expiresAt) - now < MIN_RECOVERY_LEASE_WINDOW_MS) return null;
  return { ...candidate.job, requestedPaths: candidate.approval.allowedRelativePaths, unstartedRecoveryLeaseId: candidate.issue.lease.leaseId };
}

/**
 * Validates one device-signed, admission-purpose repository observation and
 * creates an executionRunId plus WriterLease in the existing WriterLease
 * custody ledger. The receipt, nonce, and lease all share one DB transaction.
 */
export async function admitExecutionAndIssueWriterLease(input: AdmitExecutionInput): Promise<ExecutionAdmissionResult> {
  const request = (() => {
    try { return parseExecutionAdmissionRequestV1(input.request); }
    catch { throw new CloudDomainError("INVALID_EXECUTION_ADMISSION_REQUEST", "execution admission request is invalid", 400); }
  })();
  const { facts } = request;
  if (facts.organizationId !== input.organizationId) fail("EXECUTION_ADMISSION_BINDING_MISMATCH", "signed observation organization does not match the authenticated identity", 403);
  if (!input.writerLeaseCustody) fail("RUNTIME_NOT_READY", "writer lease custody is not configured", 503);
  const now = input.now ?? Date.now();
  const requestDigest = stableRequestDigest(request);
  const requestIdLockKey = `${input.organizationId}:${facts.requestId}`;

  const transact = () => input.prisma.$transaction(async rawTx => {
    const tx = rawTx as any;
    // Serialize a requestId across bindings so an altered retry cannot evade
    // the prior receipt lookup by changing the request's repository locator.
    // PostgreSQL's lock function returns void, which Prisma cannot decode.
    await tx.$queryRaw`SELECT pg_advisory_xact_lock(hashtextextended(${requestIdLockKey}, 0))::text`;
    if (facts.unstartedRecovery) await lockRecoveryWorkspacePolicy(rawTx, facts);

    const custodyScope = {
      organizationId: input.organizationId,
      workspaceId: facts.workspaceId,
      repositoryBindingId: facts.repositoryBindingId,
      ...(facts.unstartedRecovery ? { actorUserId: input.actorUserId } : {}),
    };
    return withWriterLeaseScopeLockInTransaction(rawTx, custodyScope, async ledger => {
      // Continue the established row-lock order after Organization/Workspace:
      // Membership → Goal → ControlSession → GoalRepoBinding → Device.
      await tx.$queryRaw`SELECT "id" FROM "Membership" WHERE "userId" = ${input.actorUserId}::uuid AND "workspaceId" = ${facts.workspaceId}::uuid FOR UPDATE`;
      const membership = await tx.membership.findUnique({
        where: { userId_workspaceId: { userId: input.actorUserId, workspaceId: facts.workspaceId } },
        select: { id: true, userId: true, workspaceId: true, status: true },
      });
      if (!membership || membership.status !== "ACTIVE") fail("MEMBERSHIP_NOT_AUTHORIZED", "an active workspace membership is required", 403);

      await tx.$queryRaw`SELECT "id" FROM "Goal" WHERE "id" = ${facts.goalId}::uuid AND "organizationId" = ${input.organizationId}::uuid AND "workspaceId" = ${facts.workspaceId}::uuid FOR UPDATE`;
      await tx.$queryRaw`SELECT "id" FROM "ControlSession" WHERE "id" = ${facts.sessionId}::uuid FOR UPDATE`;
      await tx.$queryRaw`SELECT "id" FROM "GoalRepoBinding" WHERE "id" = ${facts.repositoryBindingId}::uuid FOR UPDATE`;
      await tx.$queryRaw`SELECT "id" FROM "Device" WHERE "id" = ${facts.deviceId}::uuid FOR UPDATE`;

      const [session, device] = await Promise.all([
        tx.controlSession.findUnique({ where: { id: facts.sessionId } }),
        tx.device.findUnique({ where: { id: facts.deviceId } }),
      ]);
      if (!session || session.status !== "ACTIVE" || session.id !== facts.sessionId || session.organizationId !== input.organizationId || session.workspaceId !== facts.workspaceId || session.deviceId !== facts.deviceId) {
        fail("EXECUTION_ADMISSION_SESSION_MISMATCH", "signed observation is not bound to a current active session", 409);
      }
      if (!device || device.status !== "ACTIVE" || device.organizationId !== input.organizationId || device.workspaceId !== facts.workspaceId || device.id !== facts.deviceId) {
        fail("DEVICE_NOT_ACTIVE", "the repository observation device is not active in this workspace", 403);
      }
      if (!membership.id || session.membershipId !== membership.id || device.membershipId !== membership.id) {
        fail("DEVICE_SESSION_BINDING_MISMATCH", "the caller, device and active session must share the same membership", 403);
      }
      const sessionBinding = {
        id: session.id,
        organizationId: session.organizationId,
        workspaceId: session.workspaceId,
        deviceId: session.deviceId,
      };
      const txDeviceStore: DeviceStore = {
        getDevice: async deviceId => deviceId === device.id ? deviceFromPrismaRow(device) : null,
      } as DeviceStore;
      const envelope = { purpose: request.purpose, facts: facts as unknown as RepositoryObservationV2Facts, signature: request.signature } as const;

      // Verify the cryptographic proof and current device/session binding before
      // consulting the idempotency receipt. Freshness is checked only for a new
      // request, so a lost HTTP response can be recovered after the proof ages.
      await verifySignedRepositoryObservationV2({
        profile: EXECUTION_ADMISSION_OBSERVATION_V1_PROFILE,
        envelope,
        session: sessionBinding,
        deviceStore: txDeviceStore,
        consumeNonce: false,
        enforceFreshness: false,
        now,
      });
      if (facts.unstartedRecovery) {
        await assertRepoWideWriterCustodyInTransaction({ tx, ledger, organizationId: input.organizationId,
          workspaceId: facts.workspaceId, repositoryId: facts.repositoryId, now,
          allowExpiredBindingId: facts.repositoryBindingId });
        return replaceUnstartedWriterLease(
          rawTx, ledger, request, requestDigest, input.actorUserId, membership.id, input.now ?? Date.now(),
          input.allowedSecondStageTargetDigest,
        );
      }

      const jobEligibility = await assertEngineeringExecutionJobAdmissionEligible(tx, {
        organizationId: input.organizationId,
        workspaceId: facts.workspaceId,
        intentId: facts.intentId,
        goalId: facts.goalId,
        repositoryBindingId: facts.repositoryBindingId,
        deviceId: facts.deviceId,
        requestId: facts.requestId,
        requestDigest,
        sessionId: facts.sessionId,
        writerLeaseCustody: ledger,
        orphanDispositionSupervisorVerifier: input.orphanDispositionSupervisorVerifier ?? null,
        now: new Date(now),
      });
      const rootJobRequestedPaths = jobEligibility?.requestedPaths;

      const prior = await ledger.findAdmissionIssue?.({ organizationId: input.organizationId, requestId: facts.requestId });
      if (prior) {
        if (prior.actorUserId !== input.actorUserId || prior.admission?.requestDigest !== requestDigest) {
          fail("ADMISSION_IDEMPOTENCY_CONFLICT", "execution admission requestId was reused with different signed content or actor", 409);
        }
        await assertRepoWideWriterCustodyInTransaction({ tx, ledger, organizationId: input.organizationId,
          workspaceId: facts.workspaceId, repositoryId: facts.repositoryId, now,
          ...(jobEligibility?.orphanDispositionPredecessorBindingId ? { allowAppliedOrphanBindingId: jobEligibility.orphanDispositionPredecessorBindingId } : {}),
          allowExistingAdmission: { bindingId: facts.repositoryBindingId, leaseId: prior.lease.leaseId, executionRunId: prior.lease.executionRunId } });
        const executionJobId = await bindEngineeringExecutionJobToAdmission(tx, {
          organizationId: input.organizationId,
          workspaceId: facts.workspaceId,
          intentId: facts.intentId,
          goalId: facts.goalId,
          repositoryBindingId: facts.repositoryBindingId,
          deviceId: facts.deviceId,
          requestId: facts.requestId,
          requestDigest,
          head: facts.head,
          branch: facts.branch,
          executionRunId: prior.lease.executionRunId,
          writerLeaseId: prior.lease.leaseId,
          now: new Date(now),
        });
        return {
          requestId: facts.requestId,
          executionRunId: prior.lease.executionRunId,
          executionJobId,
          writerLease: prior.lease,
          scopeApprovalId: prior.admission.scopeApprovalId,
          scopeDigest: prior.admission.scopeDigest,
          reused: true,
        };
      }

      await assertRepoWideWriterCustodyInTransaction({ tx, ledger, organizationId: input.organizationId,
        workspaceId: facts.workspaceId, repositoryId: facts.repositoryId, now,
        ...(jobEligibility?.orphanDispositionPredecessorBindingId ? { allowAppliedOrphanBindingId: jobEligibility.orphanDispositionPredecessorBindingId } : {}) });

      await consumeAdmissionObservation(rawTx, request, now);

      await tx.$queryRaw`SELECT "id" FROM "EngineeringIntent" WHERE "id" = ${facts.intentId} AND "organizationId" = ${input.organizationId}::uuid AND "workspaceId" = ${facts.workspaceId}::uuid FOR UPDATE`;
      await tx.$queryRaw`SELECT "id" FROM "GoalVersion" WHERE "id" = ${facts.goalVersionId}::uuid AND "organizationId" = ${input.organizationId}::uuid AND "workspaceId" = ${facts.workspaceId}::uuid FOR UPDATE`;
      await tx.$queryRaw`SELECT "id" FROM "ExecutionScopeApprovalVersion" WHERE "repositoryBindingId" = ${facts.repositoryBindingId}::uuid AND "status" = 'ACTIVE' FOR UPDATE`;

      const [intent, goal, goalVersion, binding, scope] = await Promise.all([
        tx.engineeringIntent.findUnique({ where: { id: facts.intentId } }),
        tx.goal.findUnique({ where: { id: facts.goalId } }),
        tx.goalVersion.findUnique({ where: { id: facts.goalVersionId } }),
        tx.goalRepoBinding.findUnique({ where: { id: facts.repositoryBindingId } }),
        tx.executionScopeApprovalVersion.findFirst({ where: { repositoryBindingId: facts.repositoryBindingId, status: "ACTIVE" }, orderBy: { scopeVersion: "desc" } }),
      ]);
      if (!intent || intent.organizationId !== input.organizationId || intent.workspaceId !== facts.workspaceId || intent.goalId !== facts.goalId || intent.currentState !== "INTENT_READY") {
        fail("EXECUTION_ADMISSION_INTENT_NOT_READY", "signed intent is not the active ready intent for this Goal", 409);
      }
      if (!goal || goal.organizationId !== input.organizationId || goal.workspaceId !== facts.workspaceId || goal.status !== "ACTIVE") {
        fail("GOAL_NOT_ACTIVE", "execution admission requires an active Goal", 409);
      }
      if (!goalVersion || goalVersion.goalId !== facts.goalId || goalVersion.organizationId !== input.organizationId || goalVersion.workspaceId !== facts.workspaceId || goalVersion.status !== "ACTIVE") {
        fail("GOAL_VERSION_NOT_ACTIVE", "execution admission requires the exact active GoalVersion", 409);
      }
      if (!binding || binding.organizationId !== input.organizationId || binding.workspaceId !== facts.workspaceId || binding.sessionId !== facts.sessionId || binding.repositoryId !== facts.repositoryId || binding.goalId !== facts.goalId || binding.goalVersionId !== facts.goalVersionId || binding.goalVersion !== goalVersion.version || binding.branch !== facts.branch || binding.authorityRevision !== session.authorityRevision || session.repositoryId !== facts.repositoryId || session.currentGoalRepoBindingId !== binding.id || session.currentGoalRepoBindingOrganizationId !== input.organizationId || session.currentGoalRepoBindingWorkspaceId !== facts.workspaceId) {
        fail("REPOSITORY_BINDING_MISMATCH", "signed observation does not match the current Goal repository binding", 409);
      }
      if (!scope || scope.status !== "ACTIVE" || scope.organizationId !== input.organizationId || scope.workspaceId !== facts.workspaceId || scope.goalId !== facts.goalId || scope.goalVersionId !== facts.goalVersionId || scope.repositoryBindingId !== facts.repositoryBindingId) {
        fail("EXECUTION_SCOPE_NOT_ACTIVE", "an active approved execution scope is required", 409);
      }
      const goalContinuationAuthorization = readGoalContinuationSuccessorAuthorizationFromGoalContractV1(goalVersion.contractPayload, goalVersion.contractSchemaVersion ?? 1);
      const scopeContinuationAuthorization = readGoalContinuationSuccessorAuthorizationV1(scope.planPayload);
      if (scopeContinuationAuthorization.mode === "SAME_GOAL_BOUNDED"
        && (goalContinuationAuthorization.mode !== "SAME_GOAL_BOUNDED"
          || goalContinuationSuccessorAuthorizationDigestV1(scopeContinuationAuthorization)
            !== goalContinuationSuccessorAuthorizationDigestV1(goalContinuationAuthorization))) {
        fail("SUCCESSOR_AUTHORIZATION_GOAL_VERSION_MISMATCH", "the successor authorization does not match the active GoalVersion", 409);
      }
      assertScopeIntegrity(scope, facts);
      if (rootJobRequestedPaths) {
        if (scope.allowedRelativePaths.some((path: string) => !rootJobRequestedPaths.has(path))) {
          fail("EXECUTION_SCOPE_JOB_PATHS_MISMATCH", "active approval includes a path outside the immutable Job revision");
        }
      }
      if (rootJobRequestedPaths || jobEligibility?.requiresLocalSourceWrite) {
        // Check the same workspace prerequisite used at dispatch before binding the Job's one Run.
        const policy = await rawTx.workspaceCapabilityPolicy.findUnique({
          where: { workspaceId_organizationId: { workspaceId: facts.workspaceId, organizationId: input.organizationId } },
          select: { overrides: { where: { capabilityId: "LOCAL_SOURCE_WRITE" }, select: { effect: true } } },
        });
        if (policy?.overrides[0]?.effect !== "ALLOW") {
          fail("EXECUTION_SOURCE_WRITE_NOT_ALLOWED", "workspace policy must allow source mutation before Writer admission", 403);
        }
      }

      const issued = await issueWriterLeaseWithinLockedTransaction(ledger, {
        organizationId: input.organizationId,
        workspaceId: facts.workspaceId,
        repositoryBindingId: binding.id,
        actorUserId: input.actorUserId,
        deviceId: facts.deviceId,
        executionRunId: randomUUID(),
        expectedHead: facts.head,
        allowedRelativePaths: scope.allowedRelativePaths,
        scopeApprovalId: scope.id,
        scopeDigest: scope.scopeDigest,
        requestId: facts.requestId,
        requestDigest,
        sessionId: facts.sessionId,
        now,
        leaseTtlMs: ADMISSION_LEASE_TTL_MS,
      });
      const executionJobId = await bindEngineeringExecutionJobToAdmission(tx, {
        organizationId: input.organizationId,
        workspaceId: facts.workspaceId,
        intentId: facts.intentId,
        goalId: facts.goalId,
        repositoryBindingId: facts.repositoryBindingId,
        deviceId: facts.deviceId,
        requestId: facts.requestId,
        requestDigest,
        head: facts.head,
        branch: facts.branch,
        executionRunId: issued.lease.executionRunId,
        writerLeaseId: issued.lease.leaseId,
        now: new Date(now),
      });
      return {
        requestId: facts.requestId,
        executionRunId: issued.lease.executionRunId,
        executionJobId,
        writerLease: issued.lease,
        scopeApprovalId: issued.admission.scopeApprovalId,
        scopeDigest: issued.admission.scopeDigest,
        reused: issued.reused,
      };
    });
  }, { isolationLevel: Prisma.TransactionIsolationLevel.Serializable });
  for (let attempt = 0; ; attempt++) {
    try {
      return await transact();
    } catch (error) {
      const conflict = error instanceof Prisma.PrismaClientKnownRequestError && (
        error.code === "P2034" || (error.code === "P2010" && (error.meta?.code === "40001" || error.meta?.code === "40P01"))
      );
      // A normal exact Admission retry may wait behind the same requestId
      // advisory lock, but PostgreSQL has already fixed the SERIALIZABLE
      // snapshot before that wait. Retry only bounded serialization/deadlock
      // conflicts; the new transaction then reads the committed exact receipt
      // and returns the same Run/Writer Lease or rejects a different digest.
      if (!conflict || attempt >= 2) throw error;
    }
  }
}
