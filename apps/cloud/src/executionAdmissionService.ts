import { createHash, randomUUID } from "node:crypto";
import { Prisma, type PrismaClient } from "@prisma/client";
import {
  canonicalExecutionAdmissionObservationV1Bytes,
  goalContinuationSuccessorAuthorizationDigestV1,
  parseExecutionAdmissionRequestV1,
  readGoalContinuationSuccessorAuthorizationFromGoalContractV1,
  readGoalContinuationSuccessorAuthorizationV1,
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
  withWriterLeaseScopeLockInTransaction,
  type WriterLeaseCustodyStore,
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

  return input.prisma.$transaction(async rawTx => {
    const tx = rawTx as any;
    // Serialize a requestId across bindings so an altered retry cannot evade
    // the prior receipt lookup by changing the request's repository locator.
    // PostgreSQL's lock function returns void, which Prisma cannot decode.
    await tx.$queryRaw`SELECT pg_advisory_xact_lock(hashtextextended(${requestIdLockKey}, 0))::text`;

    const custodyScope = {
      organizationId: input.organizationId,
      workspaceId: facts.workspaceId,
      repositoryBindingId: facts.repositoryBindingId,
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

      const issuedAtMs = Date.parse(facts.issuedAt);
      if (!Number.isFinite(issuedAtMs) || issuedAtMs > now || now - issuedAtMs > OBSERVATION_CLOCK_WINDOW_MS) {
        fail("STALE_DEVICE_PROOF", "execution admission observation is outside the bounded clock window", 401);
      }

      try {
        await tx.authoritySnapshotNonce.create({
          data: {
            id: randomUUID(),
            deviceId: facts.deviceId,
            sessionId: facts.sessionId,
            nonce: facts.nonce,
            requestId: facts.requestId,
            runId: facts.requestId,
            purpose: request.purpose,
            expectedAuthorityRevision: null,
            issuedAt: new Date(issuedAtMs),
            retentionExpiresAt: new Date(now + OBSERVATION_NONCE_RETENTION_MS),
            consumedAt: new Date(now),
          },
        });
      } catch (error) {
        if (isUniqueViolation(error)) fail("REPOSITORY_OBSERVATION_PROOF_REPLAY", "execution admission observation nonce was already consumed", 409);
        throw error;
      }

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
}
