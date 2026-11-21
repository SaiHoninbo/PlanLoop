import { createHash } from "node:crypto";
import type { ControlSession, EngineeringExecutionJob, Prisma, PrismaClient } from "@prisma/client";
import { parseControlAuthoritySnapshotV2, type ControlAuthoritySnapshotV2 } from "@planloop/shared-contracts";
import { CloudDomainError } from "./errors.js";
import { canonicalizeApprovedRelativePaths } from "./executionScopeApprovalService.js";
import {
  issueMaterialAuthorization, MATERIAL_AUTHORIZATION_ACTIONS, MATERIAL_AUTHORIZATION_RESOURCE_TYPE,
  readMaterialAuthorization, type MaterialAuthorizationGrant,
} from "./materialAuthorizationService.js";
import {
  withWriterLeaseScopeLockInTransaction, type WriterLeaseAdmissionReceipt, type WriterLeaseCustodyStore,
  type WriterLeaseLedgerEvent,
} from "./writerLeaseRecoveryService.js";

export const UNSTARTED_WRITER_RECOVERY_AUTHORIZATION_PREFIX = "unstarted-writer-recovery:";
const RECOVERY_OPERATION = "NEW_CAPABILITY_AUTHORITY";
export const MIN_RECOVERY_LEASE_WINDOW_MS = 60_000;
const MAX_RECOVERY_AUTHORIZATION_WINDOW_MS = 15 * 60_000;

interface RecoveryOwner {
  organizationId: string;
  workspaceId: string;
  sessionId: string;
  deviceId: string;
  userId: string;
}

interface RecoveryAuthorizationInput extends RecoveryOwner {
  jobId: string;
  executionRunId: string;
  repositoryBindingId: string;
  predecessorLeaseId: string;
  scopeApprovalId: string;
  scopeDigest: string;
  expectedHead: string;
  allowedRelativePaths: readonly string[];
  expectedPolicyRevision: number;
  expiresAt: Date;
}

export async function lockRecoveryWorkspacePolicy(
  tx: Prisma.TransactionClient,
  scope: Pick<RecoveryOwner, "organizationId" | "workspaceId">,
): Promise<void> {
  const key = `workspace-capability-policy:${scope.organizationId}:${scope.workspaceId}`;
  await tx.$queryRaw`SELECT pg_advisory_xact_lock(hashtext(${key}))::text`;
}

/** The permanent workspace policy must have denied source writes for the whole predecessor lifetime. */
export async function readRecoveryWorkspacePolicyRevision(
  db: Prisma.TransactionClient,
  scope: Pick<RecoveryOwner, "organizationId" | "workspaceId">,
  predecessorExpiresAt: number,
): Promise<number | null> {
  const policy = await db.workspaceCapabilityPolicy.findUnique({
    where: { workspaceId_organizationId: { workspaceId: scope.workspaceId, organizationId: scope.organizationId } },
    include: { overrides: { where: { capabilityId: "LOCAL_SOURCE_WRITE" }, select: { effect: true } } },
  });
  if (!policy) return 0;
  if (policy.overrides.length > 0 || policy.createdAt.getTime() <= predecessorExpiresAt) return null;
  const firstChange = await db.auditEvent.findFirst({
    where: {
      organizationId: scope.organizationId, resourceType: "WORKSPACE_CAPABILITY_POLICY", resourceId: policy.id,
      action: "WORKSPACE_CAPABILITY_POLICY_UPDATED",
    },
    orderBy: [{ createdAt: "asc" }, { id: "asc" }],
  });
  const history = firstChange?.metadata;
  if (!firstChange || firstChange.createdAt.getTime() <= predecessorExpiresAt
    || !history || typeof history !== "object" || Array.isArray(history)
    || history.previousRevision !== 0 || history.nextRevision !== 1) return null;
  return policy.revision;
}

export function unstartedWriterRecoveryAuthorizationTarget(
  job: EngineeringExecutionJob,
  session: ControlSession,
  actorUserId: string,
  predecessorLeaseId: string,
  admission: WriterLeaseAdmissionReceipt,
  policyRevision: number,
) {
  const targetDigest = createHash("sha256").update(JSON.stringify({
    purpose: "UNSTARTED_WRITER_RECOVERY",
    actorUserId,
    workspaceId: job.workspaceId,
    goalId: job.goalId,
    goalVersionId: job.goalVersionId,
    intentRevisionId: job.intentRevisionId,
    jobId: job.id,
    runId: job.executionRunId,
    predecessorLeaseId,
    expectedHead: job.repositoryObservationHead,
    repositoryBindingId: job.repositoryBindingId,
    repositoryId: job.repositoryId,
    deviceId: job.targetDeviceId,
    sessionId: session.id,
    scopeApprovalId: admission.scopeApprovalId,
    scopeDigest: admission.scopeDigest,
    policyRevision,
  })).digest("hex");
  return {
    prefix: `${UNSTARTED_WRITER_RECOVERY_AUTHORIZATION_PREFIX}${job.id}:${predecessorLeaseId}:`,
    organizationId: job.organizationId,
    goalId: job.goalId,
    operation: RECOVERY_OPERATION,
    scopeDigest: admission.scopeDigest,
    targetDigest,
    authorityRevision: session.authorityRevision,
  };
}

type RecoveryTarget = ReturnType<typeof unstartedWriterRecoveryAuthorizationTarget>;

function matchesRecoveryGrant(grant: MaterialAuthorizationGrant, target: RecoveryTarget, now: number): boolean {
  return grant.goalId === target.goalId && grant.operation === target.operation
    && grant.authorityRevision === target.authorityRevision && grant.scopeDigest === target.scopeDigest
    && grant.targetDigest === target.targetDigest && grant.planDigest === null
    && grant.replayPolicy === "SINGLE_USE" && Date.parse(grant.approvedAt) <= now
    && grant.expiresAt !== null && Date.parse(grant.expiresAt) > now;
}

export async function readActiveUnstartedWriterRecoveryAuthorization(
  db: Prisma.TransactionClient,
  target: RecoveryTarget,
  now: number,
): Promise<MaterialAuthorizationGrant | null> {
  const issue = await db.auditEvent.findFirst({
    where: {
      organizationId: target.organizationId,
      resourceType: MATERIAL_AUTHORIZATION_RESOURCE_TYPE,
      resourceId: { startsWith: target.prefix },
      action: MATERIAL_AUTHORIZATION_ACTIONS.issued,
    },
    orderBy: [{ createdAt: "desc" }, { id: "desc" }],
    select: { resourceId: true },
  });
  if (!issue?.resourceId) return null;
  const grant = await readMaterialAuthorization(db, target.organizationId, issue.resourceId, new Date(now));
  return grant.status === "ACTIVE" && matchesRecoveryGrant(grant, target, now) ? grant : null;
}

export async function readUnstartedWriterRecoveryTarget(
  db: Prisma.TransactionClient,
  ledger: WriterLeaseCustodyStore,
  owner: RecoveryOwner,
  now: number,
) {
  const session = await db.controlSession.findUnique({ where: { id: owner.sessionId } });
  if (!session?.projectRef || !session.currentGoalRepoBindingId || session.status !== "ACTIVE"
    || session.organizationId !== owner.organizationId || session.workspaceId !== owner.workspaceId || session.deviceId !== owner.deviceId) return null;
  const job = await db.engineeringExecutionJob.findUnique({ where: { intentId: session.projectRef } });
  if (!job || job.status !== "RUNNING" || !job.claimedAt || job.terminalAt || job.terminalResult !== null
    || !job.writerLeaseId || !job.executionRunId || !job.repositoryObservationId
    || job.organizationId !== owner.organizationId || job.workspaceId !== owner.workspaceId || job.targetDeviceId !== owner.deviceId
    || job.repositoryBindingId !== session.currentGoalRepoBindingId || job.repositoryId !== session.repositoryId) return null;
  const issue = await ledger.findAdmissionIssue?.({ organizationId: owner.organizationId, requestId: job.repositoryObservationId });
  if (!issue?.admission || issue.replacement || issue.actorUserId !== owner.userId
    || issue.workspaceId !== job.workspaceId || issue.repositoryBindingId !== job.repositoryBindingId
    || issue.admission.requestDigest !== job.repositoryObservationDigest || issue.admission.sessionId !== owner.sessionId
    || issue.lease.leaseId !== job.writerLeaseId || issue.lease.executionRunId !== job.executionRunId
    || issue.lease.ownerId !== job.targetDeviceId || issue.lease.expectedHead !== job.repositoryObservationHead
    || Date.parse(issue.lease.expiresAt) > now) return null;

  const [approval, policyRevision] = await Promise.all([
    db.executionScopeApprovalVersion.findUnique({ where: { id: issue.admission.scopeApprovalId } }),
    readRecoveryWorkspacePolicyRevision(db, owner, Date.parse(issue.lease.expiresAt)),
  ]);
  if (policyRevision === null || !approval || approval.status !== "ACTIVE"
    || approval.organizationId !== job.organizationId || approval.workspaceId !== job.workspaceId
    || approval.goalId !== job.goalId || approval.goalVersionId !== job.goalVersionId
    || approval.repositoryBindingId !== job.repositoryBindingId || approval.approvedByUserId !== owner.userId
    || approval.scopeDigest !== issue.admission.scopeDigest || approval.scopeDigest !== issue.lease.scopeDigest
    || JSON.stringify(approval.allowedRelativePaths) !== JSON.stringify(issue.lease.allowedRelativePaths)) return null;

  return {
    job, issue, approval, policyRevision,
    target: unstartedWriterRecoveryAuthorizationTarget(job, session, owner.userId, issue.lease.leaseId, issue.admission, policyRevision),
  };
}

export async function reviewUnstartedWriterRecoveryAuthorization(
  db: Prisma.TransactionClient,
  ledger: WriterLeaseCustodyStore,
  owner: RecoveryOwner,
  now = Date.now(),
) {
  const candidate = await readUnstartedWriterRecoveryTarget(db, ledger, owner, now);
  if (!candidate) return null;
  const { job, issue, approval, policyRevision } = candidate;
  const active = await readActiveUnstartedWriterRecoveryAuthorization(db, candidate.target, now);
  return {
    jobId: job.id,
    goalId: job.goalId,
    intentId: job.intentId,
    activeAuthorizationExpiresAt: active?.expiresAt ?? null,
    approval: {
      workspaceId: owner.workspaceId,
      sessionId: owner.sessionId,
      deviceId: owner.deviceId,
      repositoryBindingId: job.repositoryBindingId,
      executionRunId: issue.lease.executionRunId,
      predecessorLeaseId: issue.lease.leaseId,
      scopeApprovalId: approval.id,
      scopeDigest: approval.scopeDigest,
      expectedHead: issue.lease.expectedHead,
      allowedRelativePaths: approval.allowedRelativePaths,
      expectedPolicyRevision: policyRevision,
      expiresAt: new Date(now + MAX_RECOVERY_AUTHORIZATION_WINDOW_MS).toISOString(),
    },
  };
}

export async function issueUnstartedWriterRecoveryAuthorization(prisma: PrismaClient, input: RecoveryAuthorizationInput) {
  return prisma.$transaction(async tx => {
    await lockRecoveryWorkspacePolicy(tx, input);
    return withWriterLeaseScopeLockInTransaction(tx, { ...input, actorUserId: input.userId }, async ledger => {
      const now = Date.now();
      const expiresAt = input.expiresAt.getTime();
      if (!Number.isSafeInteger(expiresAt) || expiresAt < now + MIN_RECOVERY_LEASE_WINDOW_MS
        || expiresAt > now + MAX_RECOVERY_AUTHORIZATION_WINDOW_MS) {
        throw new CloudDomainError("RECOVERY_AUTHORIZATION_EXPIRY_INVALID", "recovery must expire within the bounded Writer lease window", 400);
      }
      const candidate = await readUnstartedWriterRecoveryTarget(tx, ledger, input, now);
      const paths = canonicalizeApprovedRelativePaths(input.allowedRelativePaths);
      if (!candidate || candidate.job.id !== input.jobId || candidate.job.executionRunId !== input.executionRunId
        || candidate.job.repositoryBindingId !== input.repositoryBindingId || candidate.issue.lease.leaseId !== input.predecessorLeaseId
        || candidate.approval.id !== input.scopeApprovalId || candidate.approval.scopeDigest !== input.scopeDigest
        || candidate.job.repositoryObservationHead !== input.expectedHead || candidate.policyRevision !== input.expectedPolicyRevision
        || paths.length !== input.allowedRelativePaths.length || JSON.stringify(paths) !== JSON.stringify(candidate.approval.allowedRelativePaths)) {
        throw new CloudDomainError("RECOVERY_AUTHORIZATION_SCOPE_MISMATCH", "the recovery authorization must match the original Run, baseline, scope and workspace policy", 409);
      }

      const { prefix, ...expectation } = candidate.target;
      const approvalRef = prefix + expiresAt;
      const active = await readActiveUnstartedWriterRecoveryAuthorization(tx, candidate.target, now);
      if (active && active.approvalRef !== approvalRef) {
        throw new CloudDomainError("RECOVERY_AUTHORIZATION_ALREADY_ACTIVE", "this Run already has a current recovery authorization", 409);
      }
      const grant = await issueMaterialAuthorization(tx, {
        ...expectation, approvalRef, actorUserId: input.userId,
        approvedAt: new Date(now), expiresAt: input.expiresAt, replayPolicy: "SINGLE_USE",
      });
      if (grant.status !== "ACTIVE" || !matchesRecoveryGrant(grant, candidate.target, now)) {
        throw new CloudDomainError("RECOVERY_AUTHORIZATION_NOT_ACTIVE", "the recovery authorization is no longer active", 409);
      }
      return grant;
    });
  });
}

export async function projectUnstartedWriterRecoveryCapability(
  db: Prisma.TransactionClient,
  issue: WriterLeaseLedgerEvent,
  base: ControlAuthoritySnapshotV2,
  now: number,
): Promise<ControlAuthoritySnapshotV2> {
  if (!issue.replacement) return base;
  const { replacement, admission, lease, actorUserId } = issue;
  const reject = () => new CloudDomainError(
    "RECOVERY_AUTHORIZATION_NOT_ACTIVE", "the exact recovery authorization or replacement lease is no longer effective", 403,
  );
  if (!admission?.sessionId || !actorUserId || admission.sessionId !== base.sessionId || issue.workspaceId !== base.workspaceId
    || lease.ownerId !== base.deviceId || base.capabilities.some(entry => entry.capabilityId === "LOCAL_SOURCE_WRITE")) throw reject();
  const [job, session, approval, policyRevision, terminal] = await Promise.all([
    db.engineeringExecutionJob.findUnique({ where: { id: replacement.jobId } }),
    db.controlSession.findUnique({ where: { id: admission.sessionId } }),
    db.executionScopeApprovalVersion.findUnique({ where: { id: admission.scopeApprovalId } }),
    readRecoveryWorkspacePolicyRevision(db, issue, Date.parse(lease.issuedAt)),
    db.auditEvent.findFirst({
      where: {
        organizationId: issue.organizationId, resourceType: "WRITER_LEASE", resourceId: issue.repositoryBindingId,
        action: "WRITER_LEASE_TERMINAL_RECORDED", metadata: { path: ["lease", "leaseId"], equals: lease.leaseId },
      },
      select: { id: true },
    }),
  ]);
  if (terminal || !job || !session || !approval || policyRevision === null || approval.status !== "ACTIVE"
    || job.status !== "RUNNING" || job.terminalAt || job.terminalResult !== null
    || job.organizationId !== issue.organizationId || job.workspaceId !== issue.workspaceId
    || job.writerLeaseId !== lease.leaseId || job.executionRunId !== lease.executionRunId
    || job.repositoryObservationId !== admission.requestId || job.repositoryObservationDigest !== admission.requestDigest
    || job.repositoryObservationHead !== lease.expectedHead || job.targetDeviceId !== lease.ownerId
    || job.repositoryBindingId !== issue.repositoryBindingId || job.repositoryId !== base.repositoryId
    || session.status !== "ACTIVE" || session.authorityRevision !== base.authorityRevision
    || session.projectRef !== job.intentId || session.currentGoalRepoBindingId !== job.repositoryBindingId
    || session.organizationId !== job.organizationId || session.workspaceId !== job.workspaceId
    || session.deviceId !== job.targetDeviceId || session.repositoryId !== job.repositoryId || session.activeGoalRef !== base.activeGoalRef
    || approval.scopeDigest !== admission.scopeDigest || approval.scopeDigest !== lease.scopeDigest) throw reject();

  const target = unstartedWriterRecoveryAuthorizationTarget(job, session, actorUserId, replacement.predecessorLeaseId, admission, policyRevision);
  const leaseExpiresAt = Date.parse(lease.expiresAt);
  const expiresAt = Math.min(leaseExpiresAt, Date.parse(base.expiresAt));
  if (expiresAt <= now) throw reject();
  const grant = await readMaterialAuthorization(db, target.organizationId, target.prefix + leaseExpiresAt, new Date(now));
  if (!matchesRecoveryGrant(grant, target, now) || grant.status !== "CONSUMED" || grant.expiresAt !== lease.expiresAt
    || grant.consumedBy !== lease.ownerId || grant.consumptionRef !== admission.requestId
    || Date.parse(grant.approvedAt) > Date.parse(lease.issuedAt)) throw reject();

  // This entry exists only in the trusted intent for this exact live replacement.
  return parseControlAuthoritySnapshotV2({
    ...base,
    capabilities: [...base.capabilities, {
      capabilityId: "LOCAL_SOURCE_WRITE",
      effect: "ALLOW",
      binding: { workspaceId: base.workspaceId, sessionId: base.sessionId, deviceId: base.deviceId, repositoryId: base.repositoryId, goalRef: base.activeGoalRef },
      authorityRevision: base.authorityRevision,
      issuedAt: base.issuedAt,
      expiresAt: new Date(expiresAt).toISOString(),
    }],
  });
}
