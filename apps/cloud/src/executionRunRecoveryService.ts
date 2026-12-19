import { createHash } from "node:crypto";
import {
  engineeringIntentDigest,
  isRelativePathWithinAllowedPath,
  parseEngineeringIntentByVersion,
  type DispatchedRunReconciliationReadbackV1,
} from "@planloop/shared-contracts";
import { canonicalRequestedPaths } from "./engineeringExecutionJobService.js";
import type { WriterLeaseAdmissionReceipt, WriterLeaseAdmissionRepositoryObservation } from "./writerLeaseRecoveryService.js";

export interface RecoveryWriterLease {
  contractVersion: 1;
  messageType: "writer.lease";
  leaseId: string;
  ownerId: string;
  repositoryBindingId: string;
  executionRunId: string;
  scopeDigest: string;
  expectedHead: string;
  allowedRelativePaths: readonly string[];
  issuedAt: string;
  expiresAt: string;
  renewBy: string;
  epoch: number;
  fencingToken: number;
}

export interface ExecutionRunRecoverySnapshot {
  now: number;
  actor: { organizationId: string; workspaceId: string; userId: string; membershipId: string; active: boolean };
  session: {
    id: string; organizationId: string; workspaceId: string; deviceId: string; membershipId: string; projectRef: string | null;
    status: string; authorityRevision: number; currentGoalRepoBindingId: string | null;
  };
  device: { id: string; organizationId: string; workspaceId: string; membershipId: string; status: string };
  desktopLeaseActive: boolean;
  job: {
    id: string; organizationId: string; workspaceId: string; intentId: string; intentRevisionId: string;
    goalId: string; goalVersionId: string; repositoryBindingId: string; repositoryId: string;
    targetDeviceId: string; executionRunId: string | null; status: string;
    repositoryObservationId: string | null; repositoryObservationDigest: string | null;
    repositoryObservationHead: string | null; repositoryObservationBranch: string | null;
    writerLeaseId: string | null;
  };
  binding: {
    id: string; organizationId: string; workspaceId: string; sessionId: string; repositoryId: string;
    goalId: string; goalVersionId: string; goalVersion: number; branch: string; authorityRevision: number;
  };
  intent: { id: string; organizationId: string; workspaceId: string; goalId: string | null; currentRevision: number; currentState: string };
  intentRevision: { id: string; intentId: string; revisionNumber: number; payload?: unknown; payloadDigest?: string };
  goal: { id: string; organizationId: string; workspaceId: string; status: string };
  goalVersion: { id: string; organizationId: string; workspaceId: string; goalId: string; version: number; status: string };
  scopeApproval: {
    id: string; organizationId: string; workspaceId: string; goalId: string; goalVersionId: string;
    repositoryBindingId: string; planVersionId: string; planDigest: string; scopeVersion: number;
    allowedRelativePaths: readonly string[]; scopeDigest: string; status: string; approvedByUserId: string;
  };
  latestActiveScopeId: string | null;
  scopeDigestIntegrityVerified: boolean;
  /** Supplied only after Cloud verifies the successor lineage against its current Session. */
  verifiedSuccessorRootIntentId?: string | null;
  admissionEvent: {
    action: string; organizationId: string; workspaceId: string; repositoryBindingId: string; actorUserId: string | null;
    lease: RecoveryWriterLease;
    admission?: WriterLeaseAdmissionReceipt;
  } | null;
  custody: {
    resolutionStatus: string; writerAuthority: string; lease: RecoveryWriterLease | null;
    currentEpoch: number; currentFencingToken: number;
    reason?: string;
    recovery?: { recoveryId: string } | null;
  };
  dispatchedRunEvidenceClear?: boolean;
}

export interface ExecutionRunRecoveryReadback {
  contractVersion: 1;
  messageType: "execution.run.recovery.readback";
  status: "RECOVERABLE";
  observedAt: string;
  identity: {
    organizationId: string; workspaceId: string; sessionId: string; deviceId: string;
    membershipId: string; authorityRevision: number; sessionStatus: "ACTIVE";
  };
  binding: {
    goalId: string; goalVersionId: string; repositoryId: string; repositoryBindingId: string;
    authorityRevision: number;
  };
  rootIntentId: string;
  job: {
    jobId: string; intentId: string; intentRevisionId: string; executionRunId: string;
    repositoryId: string; repositoryBindingId: string; deviceId: string; status: "RUNNING";
    repositoryObservationId: string; repositoryObservationDigest: string;
    repositoryObservationHead: string; repositoryObservationBranch: string; writerLeaseId: string;
  };
  scopeApproval: {
    id: string; planVersionId: string; planDigest: string; scopeVersion: number;
    scopeDigest: string; allowedRelativePaths: readonly string[]; status: "ACTIVE";
  };
  admission: {
    contractVersion: 1;
    messageType: "execution.admission.result";
    requestId: string;
    executionRunId: string;
    engineeringExecutionJobId: string;
    writerLease: RecoveryWriterLease;
    scopeApprovalId: string;
    scopeDigest: string;
    reused: true;
  };
  /** Recorded at admission. The caller must compare it with a fresh local observation. */
  originalRepositoryObservation?: WriterLeaseAdmissionRepositoryObservation;
  /** The current automatic dispatch projection. Match it against the prior local dispatch before resuming. */
  automaticDispatchPaths?: readonly string[];
  executionAuthority: false;
  automaticContinuation: false;
  noRunOrLeaseCreated: true;
}

export type ExecutionRunRecoveryResult =
  | { ok: true; readback: ExecutionRunRecoveryReadback }
  | { ok: false; code: string };

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/iu;
const SHA256 = /^[a-f0-9]{64}$/iu;
const HEAD = /^(?:[a-f0-9]{40}|[a-f0-9]{64})$/iu;

function samePaths(left: readonly string[], right: readonly string[]): boolean {
  return left.length > 0 && JSON.stringify(left) === JSON.stringify(right);
}

function validTimestamp(value: unknown): value is string {
  return typeof value === "string" && Number.isFinite(Date.parse(value));
}

/**
 * Pure, read-only reconstruction gate. The caller supplies a snapshot from the
 * authenticated Cloud session, current Goal/Repo/Intent rows, persisted Scope,
 * append-only admission receipt, and current lease custody readback.
 */
export function buildExecutionRunRecoveryReadback(snapshot: ExecutionRunRecoverySnapshot): ExecutionRunRecoveryResult;
export function buildExecutionRunRecoveryReadback(
  snapshot: ExecutionRunRecoverySnapshot,
  mode: "dispatched-reconciliation",
): { ok: true; readback: DispatchedRunReconciliationReadbackV1 } | { ok: false; code: string };
export function buildExecutionRunRecoveryReadback(
  snapshot: ExecutionRunRecoverySnapshot,
  mode?: "dispatched-reconciliation",
): ExecutionRunRecoveryResult | { ok: true; readback: DispatchedRunReconciliationReadbackV1 } {
  const fail = (code: string): { ok: false; code: string } => ({ ok: false, code });
  const { actor, session, device, job, binding, intent, intentRevision, goal, goalVersion, scopeApproval, admissionEvent, custody } = snapshot;
  if (!actor.active || !actor.userId || !actor.membershipId || actor.organizationId !== session.organizationId || actor.workspaceId !== session.workspaceId) return fail("RECOVERY_ACTOR_NOT_AUTHORIZED");
  if (!snapshot.desktopLeaseActive) return fail("RECOVERY_DESKTOP_LEASE_NOT_ACTIVE");
  const intentMatchesSession = session.projectRef === job.intentId
    || (typeof session.projectRef === "string" && session.projectRef.length > 0
      && snapshot.verifiedSuccessorRootIntentId === session.projectRef);
  if (session.status !== "ACTIVE" || session.id.length === 0 || session.organizationId !== actor.organizationId || session.workspaceId !== actor.workspaceId
    || session.membershipId !== actor.membershipId || session.currentGoalRepoBindingId !== job.repositoryBindingId
    || !intentMatchesSession) return fail("RECOVERY_SESSION_BINDING_MISMATCH");
  if (device.status !== "ACTIVE" || device.id !== session.deviceId || device.organizationId !== session.organizationId || device.workspaceId !== session.workspaceId
    || device.membershipId !== session.membershipId || job.targetDeviceId !== device.id) return fail("RECOVERY_DEVICE_BINDING_MISMATCH");
  if (job.organizationId !== actor.organizationId || job.workspaceId !== actor.workspaceId || job.status !== "RUNNING"
    || !job.executionRunId || !UUID.test(job.id) || !UUID.test(job.executionRunId) || job.writerLeaseId === null || !UUID.test(job.writerLeaseId)) return fail("RECOVERY_JOB_NOT_RUNNING_OR_UNBOUND");
  if (!job.repositoryObservationId || !UUID.test(job.repositoryObservationId) || !job.repositoryObservationDigest || !SHA256.test(job.repositoryObservationDigest)
    || !job.repositoryObservationHead || !HEAD.test(job.repositoryObservationHead) || !job.repositoryObservationBranch) return fail("RECOVERY_JOB_OBSERVATION_INCOMPLETE");
  if (binding.id !== job.repositoryBindingId || binding.organizationId !== job.organizationId || binding.workspaceId !== job.workspaceId
    || binding.sessionId !== session.id || binding.repositoryId !== job.repositoryId || binding.goalId !== job.goalId
    || binding.goalVersionId !== job.goalVersionId || binding.authorityRevision !== session.authorityRevision
    || session.currentGoalRepoBindingId !== binding.id || binding.branch !== job.repositoryObservationBranch) return fail("RECOVERY_REPOSITORY_BINDING_MISMATCH");
  if (intent.id !== job.intentId || intent.organizationId !== job.organizationId || intent.workspaceId !== job.workspaceId
    || intent.goalId !== job.goalId || intent.currentState !== "INTENT_READY" || intentRevision.id !== job.intentRevisionId
    || intentRevision.intentId !== intent.id || intentRevision.revisionNumber !== intent.currentRevision) return fail("RECOVERY_INTENT_REVISION_STALE");
  if (goal.id !== job.goalId || goal.organizationId !== job.organizationId || goal.workspaceId !== job.workspaceId || goal.status !== "ACTIVE"
    || goalVersion.id !== job.goalVersionId || goalVersion.goalId !== goal.id || goalVersion.organizationId !== goal.organizationId
    || goalVersion.workspaceId !== goal.workspaceId || goalVersion.status !== "ACTIVE" || goalVersion.version !== binding.goalVersion) {
    return fail("RECOVERY_GOAL_VERSION_MISMATCH");
  }
  if (scopeApproval.status !== "ACTIVE" || snapshot.latestActiveScopeId !== scopeApproval.id || !snapshot.scopeDigestIntegrityVerified
    || scopeApproval.organizationId !== job.organizationId || scopeApproval.workspaceId !== job.workspaceId
    || scopeApproval.goalId !== job.goalId || scopeApproval.goalVersionId !== job.goalVersionId
    || scopeApproval.repositoryBindingId !== job.repositoryBindingId || scopeApproval.scopeVersion < 1
    || !UUID.test(scopeApproval.id) || !UUID.test(scopeApproval.planVersionId) || !SHA256.test(scopeApproval.planDigest)
    || !SHA256.test(scopeApproval.scopeDigest)) return fail("RECOVERY_SCOPE_NOT_CURRENT_OR_INVALID");
  if (!admissionEvent || admissionEvent.action !== "WRITER_LEASE_ISSUED" || admissionEvent.organizationId !== job.organizationId
    || admissionEvent.workspaceId !== job.workspaceId || admissionEvent.repositoryBindingId !== job.repositoryBindingId
    || admissionEvent.actorUserId !== actor.userId || !admissionEvent.admission) return fail("RECOVERY_ADMISSION_RECEIPT_NOT_FOUND");
  const receipt = admissionEvent.admission;
  if (!receipt.sessionId || receipt.sessionId !== session.id) return fail("RECOVERY_ADMISSION_SESSION_BINDING_UNAVAILABLE");
  if (receipt.requestId !== job.repositoryObservationId || receipt.requestDigest !== job.repositoryObservationDigest
    || receipt.scopeApprovalId !== scopeApproval.id || receipt.scopeDigest !== scopeApproval.scopeDigest) return fail("RECOVERY_ADMISSION_RECEIPT_MISMATCH");
  const issuedLease = admissionEvent.lease;
  if (issuedLease.leaseId !== job.writerLeaseId || issuedLease.executionRunId !== job.executionRunId
    || issuedLease.ownerId !== job.targetDeviceId || issuedLease.repositoryBindingId !== job.repositoryBindingId
    || issuedLease.expectedHead.toLowerCase() !== job.repositoryObservationHead.toLowerCase()
    || issuedLease.scopeDigest !== scopeApproval.scopeDigest || !samePaths(issuedLease.allowedRelativePaths, scopeApproval.allowedRelativePaths)) {
    return fail("RECOVERY_ISSUED_LEASE_MISMATCH");
  }
  if (mode === "dispatched-reconciliation") {
    const lease = custody.lease;
    const [approvedRelativePath] = scopeApproval.allowedRelativePaths;
    if (scopeApproval.allowedRelativePaths.length !== 1 || !approvedRelativePath) {
      return fail("DISPATCHED_RECONCILIATION_SINGLE_PATH_REQUIRED");
    }
    if (snapshot.dispatchedRunEvidenceClear !== true) {
      return fail("DISPATCHED_RECONCILIATION_CONFLICTING_EVIDENCE");
    }
    if (!lease || lease.leaseId !== issuedLease.leaseId || lease.executionRunId !== issuedLease.executionRunId
      || lease.ownerId !== issuedLease.ownerId || lease.repositoryBindingId !== issuedLease.repositoryBindingId
      || lease.scopeDigest !== issuedLease.scopeDigest || lease.expectedHead !== issuedLease.expectedHead
      || !samePaths(lease.allowedRelativePaths, issuedLease.allowedRelativePaths)
      || lease.epoch !== issuedLease.epoch || lease.fencingToken !== issuedLease.fencingToken
      || !validTimestamp(lease.expiresAt) || Date.parse(lease.expiresAt) > snapshot.now) {
      return fail("DISPATCHED_RECONCILIATION_LEASE_MISMATCH");
    }
    const recoveryId = custody.recovery?.recoveryId ?? null;
    const fenced = custody.resolutionStatus === "FENCED" && custody.writerAuthority === "RELEASED"
      && custody.reason === "LEASE_EXPIRED_AND_FENCED" && recoveryId !== null && UUID.test(recoveryId)
      && custody.currentEpoch > issuedLease.epoch && custody.currentFencingToken > issuedLease.fencingToken;
    const fenceRequired = custody.resolutionStatus === "EXPIRED" && custody.writerAuthority === "UNPROVEN"
      && custody.reason === "LEASE_EXPIRED_REQUIRES_FENCING" && recoveryId === null
      && custody.currentEpoch === issuedLease.epoch && custody.currentFencingToken === issuedLease.fencingToken;
    if (!fenced && !fenceRequired) return fail("DISPATCHED_RECONCILIATION_CUSTODY_UNPROVEN");
    return {
      ok: true,
      readback: {
        contractVersion: 1,
        messageType: "execution.run.dispatched-reconciliation.readback",
        observedAt: new Date(snapshot.now).toISOString(),
        jobId: job.id,
        executionRunId: job.executionRunId,
        goalId: job.goalId,
        goalVersionId: job.goalVersionId,
        repositoryId: job.repositoryId,
        repositoryBindingId: binding.id,
        deviceId: device.id,
        sessionId: session.id,
        authorityRevision: session.authorityRevision,
        leaseId: lease.leaseId,
        leaseEpoch: lease.epoch,
        leaseFencingToken: lease.fencingToken,
        approvedRelativePath,
        expectedHead: issuedLease.expectedHead,
        scopeDigest: scopeApproval.scopeDigest,
        custody: {
          status: fenced ? "FENCED" : "FENCE_REQUIRED",
          currentEpoch: custody.currentEpoch,
          currentFencingToken: custody.currentFencingToken,
          recoveryId,
        },
        executionAuthority: false,
      },
    };
  }

  if (custody.resolutionStatus !== "ACTIVE" || custody.writerAuthority !== "ACTIVE" || !custody.lease) return fail("RECOVERY_LEASE_NOT_ACTIVE");
  const original = receipt.repositoryObservation;
  if (original && (original.branch !== job.repositoryObservationBranch
    || original.head.toLowerCase() !== job.repositoryObservationHead.toLowerCase())) {
    return fail("RECOVERY_ORIGINAL_REPOSITORY_OBSERVATION_MISMATCH");
  }
  let automaticDispatchPaths: string[] | undefined;
  if (original) {
    try {
      const payload = parseEngineeringIntentByVersion(intentRevision.payload);
      if (payload.intentId !== job.intentId || payload.revisionIdentity.revisionId !== intentRevision.id
        || payload.revisionIdentity.revisionNumber !== intentRevision.revisionNumber
        || engineeringIntentDigest(payload) !== intentRevision.payloadDigest || !payload.requestedPaths) {
        return fail("RECOVERY_AUTOMATIC_DISPATCH_PATHS_UNPROVEN");
      }
      const requestedPaths = canonicalRequestedPaths(payload.requestedPaths);
      // Match Desktop's automatic admission policy for root and successor Jobs.
      if (snapshot.verifiedSuccessorRootIntentId) {
        if (!requestedPaths.every(path => issuedLease.allowedRelativePaths.some(allowed => isRelativePathWithinAllowedPath(path, allowed)))) {
          return fail("RECOVERY_AUTOMATIC_DISPATCH_PATHS_UNPROVEN");
        }
        automaticDispatchPaths = requestedPaths;
      } else {
        if (!issuedLease.allowedRelativePaths.every(path => requestedPaths.includes(path))) {
          return fail("RECOVERY_AUTOMATIC_DISPATCH_PATHS_UNPROVEN");
        }
        automaticDispatchPaths = [...issuedLease.allowedRelativePaths];
      }
    } catch {
      return fail("RECOVERY_AUTOMATIC_DISPATCH_PATHS_UNPROVEN");
    }
  }
  const currentLease = custody.lease;
  if (currentLease.leaseId !== issuedLease.leaseId || currentLease.executionRunId !== issuedLease.executionRunId
    || currentLease.ownerId !== issuedLease.ownerId || currentLease.repositoryBindingId !== issuedLease.repositoryBindingId
    || currentLease.expectedHead.toLowerCase() !== issuedLease.expectedHead.toLowerCase()
    || currentLease.scopeDigest !== issuedLease.scopeDigest || !samePaths(currentLease.allowedRelativePaths, issuedLease.allowedRelativePaths)
    || currentLease.epoch !== custody.currentEpoch || currentLease.fencingToken !== custody.currentFencingToken
    || currentLease.epoch !== issuedLease.epoch || currentLease.fencingToken !== issuedLease.fencingToken
    || !validTimestamp(currentLease.expiresAt) || Date.parse(currentLease.expiresAt) <= snapshot.now) return fail("RECOVERY_LEASE_FENCED_EXPIRED_OR_DRIFTED");
  const leaseSnapshot: RecoveryWriterLease = { ...currentLease, allowedRelativePaths: [...currentLease.allowedRelativePaths] };

  return {
    ok: true,
    readback: {
      contractVersion: 1,
      messageType: "execution.run.recovery.readback",
      status: "RECOVERABLE",
      observedAt: new Date(snapshot.now).toISOString(),
      identity: {
        organizationId: session.organizationId,
        workspaceId: session.workspaceId,
        sessionId: session.id,
        deviceId: session.deviceId,
        membershipId: session.membershipId,
        authorityRevision: session.authorityRevision,
        sessionStatus: "ACTIVE",
      },
      binding: {
        goalId: binding.goalId,
        goalVersionId: binding.goalVersionId,
        repositoryId: binding.repositoryId,
        repositoryBindingId: binding.id,
        authorityRevision: binding.authorityRevision,
      },
      job: {
        jobId: job.id,
        intentId: job.intentId,
        intentRevisionId: job.intentRevisionId,
        executionRunId: job.executionRunId,
        repositoryId: job.repositoryId,
        repositoryBindingId: job.repositoryBindingId,
        deviceId: job.targetDeviceId,
        status: "RUNNING",
        repositoryObservationId: job.repositoryObservationId,
        repositoryObservationDigest: job.repositoryObservationDigest,
        repositoryObservationHead: job.repositoryObservationHead,
        repositoryObservationBranch: job.repositoryObservationBranch,
        writerLeaseId: job.writerLeaseId,
      },
      rootIntentId: snapshot.verifiedSuccessorRootIntentId ?? job.intentId,
      scopeApproval: {
        id: scopeApproval.id,
        planVersionId: scopeApproval.planVersionId,
        planDigest: scopeApproval.planDigest,
        scopeVersion: scopeApproval.scopeVersion,
        scopeDigest: scopeApproval.scopeDigest,
        allowedRelativePaths: [...scopeApproval.allowedRelativePaths],
        status: "ACTIVE",
      },
      admission: {
        contractVersion: 1,
        messageType: "execution.admission.result",
        requestId: receipt.requestId,
        executionRunId: currentLease.executionRunId,
        engineeringExecutionJobId: job.id,
        writerLease: leaseSnapshot,
        scopeApprovalId: receipt.scopeApprovalId,
        scopeDigest: receipt.scopeDigest,
        reused: true,
      },
      ...(original ? { originalRepositoryObservation: {
        branch: original.branch,
        head: original.head,
        statusDigest: original.statusDigest,
        worktreeIdentity: { ...original.worktreeIdentity },
      } } : {}),
      ...(automaticDispatchPaths ? { automaticDispatchPaths } : {}),
      executionAuthority: false,
      automaticContinuation: false,
      noRunOrLeaseCreated: true,
    },
  };
}
