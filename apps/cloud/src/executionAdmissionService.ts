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
import { assertEngineeringExecutionJobAdmissionEligible, bindEngineeringExecutionJobToAdmission } from "./engineeringExecutionJobService.js";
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
  organizationId: string;
  actorUserId: string;
  request: unknown;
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
): Promise<ExecutionAdmissionResult> {
  const { facts } = request;
  const proof = facts.unstartedRecovery;
  if (!proof || proof.companionObservationDigest !== unstartedExecutionRunObservationDigestV1({ ...proof, goalId: facts.goalId, head: facts.head })) {
    fail("RECOVERY_COMPANION_OBSERVATION_INVALID", "the signed Companion observation does not match the requested Run and baseline", 403);
  }
  const scope = { organizationId: facts.organizationId, workspaceId: facts.workspaceId, repositoryBindingId: facts.repositoryBindingId };
  await tx.$queryRaw`SELECT "id" FROM "EngineeringExecutionJob" WHERE "id" = ${proof.jobId}::uuid FOR UPDATE`;
  const job = await tx.engineeringExecutionJob.findUnique({ where: { id: proof.jobId } });
  if (!job || job.status !== "RUNNING" || job.terminalResult !== null || job.terminalAt !== null
    || job.executionRunId !== proof.executionRunId || job.organizationId !== facts.organizationId || job.workspaceId !== facts.workspaceId
    || job.intentId !== facts.intentId || job.repositoryId !== facts.repositoryId || job.repositoryBindingId !== facts.repositoryBindingId
    || job.goalId !== facts.goalId || job.goalVersionId !== facts.goalVersionId || job.targetDeviceId !== facts.deviceId
    || job.repositoryObservationBranch !== facts.branch || job.repositoryObservationHead !== facts.head) {
    fail("RECOVERY_JOB_BINDING_MISMATCH", "the recovery request does not match the original running Job");
  }

  const events = await ledger.listEvents(scope);
  const prior = events.find(event => event.replacement?.jobId === job.id);
  if (prior) {
    if (prior.admission?.requestId === facts.requestId && prior.admission.requestDigest === requestDigest
      && prior.actorUserId === actorUserId && prior.replacement?.predecessorLeaseId === proof.predecessorLeaseId
      && prior.lease.leaseId === job.writerLeaseId) {
      return {
        requestId: facts.requestId, executionRunId: proof.executionRunId, executionJobId: job.id,
        writerLease: prior.lease, scopeApprovalId: prior.admission.scopeApprovalId, scopeDigest: prior.admission.scopeDigest, reused: true,
      };
    }
    fail("RECOVERY_WRITER_LEASE_ALREADY_REPLACED", "this Job already received its one replacement Writer lease");
  }
  if (job.writerLeaseId !== proof.predecessorLeaseId) fail("RECOVERY_JOB_BINDING_MISMATCH", "the original Writer lease does not match the Job");

  const oldIssue = events.find(event => event.action === "WRITER_LEASE_ISSUED" && event.lease.leaseId === proof.predecessorLeaseId);
  const original = oldIssue?.admission;
  const oldLease = oldIssue?.lease;
  if (!oldIssue || !oldLease || !original || oldIssue.replacement || oldIssue.actorUserId !== actorUserId
    || original.sessionId !== facts.sessionId || original.requestId !== job.repositoryObservationId
    || original.requestDigest !== job.repositoryObservationDigest || facts.requestId === original.requestId
    || oldLease.executionRunId !== proof.executionRunId || oldLease.ownerId !== facts.deviceId
    || oldLease.expectedHead !== facts.head || Date.parse(oldLease.expiresAt) > now
    || events.some(event => event !== oldIssue
      && (event.lease.executionRunId === proof.executionRunId || event.lease.leaseId === proof.predecessorLeaseId)
      && (event.action !== "WRITER_LEASE_FENCED" || event.lease.leaseId !== proof.predecessorLeaseId))) {
    fail("RECOVERY_PREDECESSOR_NOT_UNSTARTED", "the predecessor must be expired with no renewal, terminal work, or prior replacement");
  }

  const [session, device, binding, location, repository, intent, revision, goal, version, activeScopes, policy] = await Promise.all([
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
    tx.workspaceCapabilityPolicy.findUnique({
      where: { workspaceId_organizationId: { workspaceId: facts.workspaceId, organizationId: facts.organizationId } },
      include: { overrides: { where: { capabilityId: "LOCAL_SOURCE_WRITE" } } },
    }),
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
    || (payload.version === 3 && payload.successorV1)) {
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

  if (policy?.overrides[0]?.effect !== "ALLOW") {
    fail("EXECUTION_SOURCE_WRITE_NOT_ALLOWED", "workspace policy must allow source mutation before Writer recovery", 403);
  }
  // Older issues did not persist a dispatch receipt. Require positive evidence
  // that this workspace was default-deny for the entire predecessor lifetime.
  const firstPolicyAudit = await tx.auditEvent.findFirst({
    where: { organizationId: scope.organizationId, resourceType: "WORKSPACE_CAPABILITY_POLICY", resourceId: policy.id, action: "WORKSPACE_CAPABILITY_POLICY_UPDATED" },
    orderBy: [{ createdAt: "asc" }, { id: "asc" }],
  });
  const history = firstPolicyAudit?.metadata;
  if (policy.createdAt.getTime() <= Date.parse(oldLease.expiresAt) || !firstPolicyAudit
    || firstPolicyAudit.createdAt.getTime() <= Date.parse(oldLease.expiresAt)
    || !history || typeof history !== "object" || Array.isArray(history) || history.previousRevision !== 0 || history.nextRevision !== 1) {
    fail("RECOVERY_PREDECESSOR_DISPATCH_UNPROVEN", "Cloud cannot prove the predecessor was denied source mutation for its entire lifetime");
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
  const fence = custody.resolutionStatus === "FENCED" ? custody.recovery : (await recoverOrphanedWriterWithinLockedTransaction(ledger, {
    ...scope, actorUserId, now, leaseId: oldLease.leaseId, expectedEpoch: oldLease.epoch,
    expectedFencingToken: oldLease.fencingToken, expectedLeaseDigest: computeWriterLeaseDigest(oldLease),
    idempotencyKey: facts.requestId, canonicalHead: facts.head, canonicalStatusDigest: facts.statusDigest,
    fencedWorktreeDigests: [], overlappingPaths: [],
  })).recovery;
  if (!fence) fail("RECOVERY_PREDECESSOR_FENCE_REQUIRED", "a durable fence is required before replacing the predecessor");
  const issued = await issueWriterLeaseWithinLockedTransaction(ledger, {
    ...scope, actorUserId, deviceId: facts.deviceId, executionRunId: proof.executionRunId, expectedHead: facts.head,
    allowedRelativePaths: approval.allowedRelativePaths, scopeApprovalId: approval.id, scopeDigest: approval.scopeDigest,
    requestId: facts.requestId, requestDigest, sessionId: facts.sessionId, now, leaseTtlMs: ADMISSION_LEASE_TTL_MS,
    replacement: { jobId: job.id, predecessorLeaseId: oldLease.leaseId, fenceRecoveryId: fence.recoveryId, companionObservationDigest: proof.companionObservationDigest },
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
) {
  const active = await prisma.controlSession.findUnique({ where: { id: input.sessionId } });
  if (!active?.projectRef || !active.currentGoalRepoBindingId || active.status !== "ACTIVE"
    || active.organizationId !== input.organizationId || active.workspaceId !== input.workspaceId || active.deviceId !== input.deviceId) return null;
  const job = await prisma.engineeringExecutionJob.findUnique({ where: { intentId: active.projectRef } });
  if (!job || job.status !== "RUNNING" || !job.claimedAt || !job.writerLeaseId || !job.executionRunId || !job.repositoryObservationId
    || job.organizationId !== input.organizationId || job.workspaceId !== input.workspaceId
    || job.targetDeviceId !== input.deviceId || job.repositoryBindingId !== active.currentGoalRepoBindingId) return null;
  const predecessor = await ledger.findAdmissionIssue?.({ organizationId: input.organizationId, requestId: job.repositoryObservationId });
  if (!predecessor?.admission || predecessor.replacement || predecessor.actorUserId !== input.userId
    || predecessor.admission.sessionId !== input.sessionId || predecessor.lease.leaseId !== job.writerLeaseId
    || predecessor.lease.executionRunId !== job.executionRunId || Date.parse(predecessor.lease.expiresAt) > now) return null;
  const workspacePolicy = await prisma.workspaceCapabilityPolicy.findUnique({
    where: { workspaceId_organizationId: { workspaceId: input.workspaceId, organizationId: input.organizationId } },
    select: { createdAt: true, overrides: { where: { capabilityId: "LOCAL_SOURCE_WRITE" }, select: { effect: true } } },
  });
  if (workspacePolicy?.overrides[0]?.effect !== "ALLOW" || workspacePolicy.createdAt.getTime() <= Date.parse(predecessor.lease.expiresAt)) return null;
  return { ...job, requestedPaths: predecessor.lease.allowedRelativePaths, unstartedRecoveryLeaseId: predecessor.lease.leaseId };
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
    if (facts.unstartedRecovery) {
      const policyLock = `workspace-capability-policy:${facts.organizationId}:${facts.workspaceId}`;
      await tx.$queryRaw`SELECT pg_advisory_xact_lock(hashtext(${policyLock}))::text`;
    }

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
        return replaceUnstartedWriterLease(rawTx, ledger, request, requestDigest, input.actorUserId, membership.id, now);
      }

      const rootJobRequestedPaths = await assertEngineeringExecutionJobAdmissionEligible(tx, {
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
        now: new Date(now),
      });

      const prior = await ledger.findAdmissionIssue?.({ organizationId: input.organizationId, requestId: facts.requestId });
      if (prior) {
        if (prior.actorUserId !== input.actorUserId || prior.admission?.requestDigest !== requestDigest) {
          fail("ADMISSION_IDEMPOTENCY_CONFLICT", "execution admission requestId was reused with different signed content or actor", 409);
        }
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
      if (!facts.unstartedRecovery || !conflict || attempt >= 2) throw error;
    }
  }
}
