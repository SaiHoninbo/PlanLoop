import { Prisma, type PrismaClient } from "@prisma/client";
import {
  goalContinuationSuccessorAuthorizationDigestV1,
  engineeringIntentDigest,
  parseEngineeringIntentByVersion,
  type CandidateIntegrityApprovedRuntimeV1,
} from "@planloop/shared-contracts";
import { readGoalContinuationTerminalAuthorityInTransaction } from "./candidateVerifierAuthorityService.js";
import { readGoalClaimGraphInTransaction } from "./claimEvidenceService.js";
import { compileGoalContinuationSuccessorCandidateV1 } from "./goalContinuationDagReevaluationV1.js";
import { createGoalContinuationSuccessorIntentJobInTransaction } from "./engineeringIntentService.js";
import { verifyGoalContinuationOrphanSuccessorJobLineageV2 } from "./engineeringExecutionJobService.js";
import type { OrphanDispositionSupervisorVerifier } from "./orphanDispositionSupervisorVerifier.js";
import { readWriterLeaseCustody, withWriterLeaseScopeLockInTransaction, WRITER_LEASE_LEDGER_ORDER_AMBIGUOUS, type WriterLeaseCustodyStore } from "./writerLeaseRecoveryService.js";
import { CloudDomainError } from "./errors.js";

type SuccessorDispatchState = "CREATED" | "REUSED" | "NO_PREDECESSOR" | "NO_READY_WORK" | "BLOCKED" | "NOT_PROVEN";

export interface GoalContinuationSuccessorDispatchResultV1 {
  contractVersion: 1;
  state: SuccessorDispatchState;
  executionAuthority: false;
  jobId: string | null;
  successorIntentId: string | null;
  reason: string | null;
}

type GoalContinuationSuccessorDispatchInput = {
  prisma: PrismaClient;
  writerLeaseCustody: WriterLeaseCustodyStore;
  organizationId: string;
  workspaceId: string;
  actorUserId: string;
  actorMembershipId: string;
  sessionId: string;
  deviceId: string;
  candidateIntegrityApprovedRuntime?: CandidateIntegrityApprovedRuntimeV1 | null;
  supervisorVerifier?: OrphanDispositionSupervisorVerifier | null;
  now?: Date;
};

function result(state: SuccessorDispatchState, reason: string | null = null, jobId: string | null = null, successorIntentId: string | null = null): GoalContinuationSuccessorDispatchResultV1 {
  return { contractVersion: 1, state, executionAuthority: false, jobId, successorIntentId, reason };
}

function rootIntentIdFor(payload: ReturnType<typeof parseEngineeringIntentByVersion>): string {
  return payload.version === 3 ? payload.successorV1?.rootIntentId ?? payload.orphanSuccessorV2?.rootIntentId ?? payload.intentId : payload.intentId;
}

/**
 * Durable wakeup path for the currently bound root Intent. It first claims
 * pre-existing work at the caller; this service runs only when no pending job
 * was found. All successor facts and candidate lanes are re-read in one
 * serializable Cloud transaction, then the existing unique Intent/Job keys
 * materialize one deterministic successor. No Lease or execution authority
 * is copied from the predecessor.
 */
export async function createGoalContinuationSuccessorForCurrentSession(input: GoalContinuationSuccessorDispatchInput): Promise<GoalContinuationSuccessorDispatchResultV1> {
  return createGoalContinuationSuccessorForCurrentSessionAttempt(input, false);
}

async function createGoalContinuationSuccessorForCurrentSessionAttempt(
  input: GoalContinuationSuccessorDispatchInput,
  retriedConcurrencyConflict: boolean,
): Promise<GoalContinuationSuccessorDispatchResultV1> {
  try {
    return await input.prisma.$transaction(async rawTx => {
      const tx = rawTx as any;
      const now = input.now ?? new Date();
      const sessionHint = await tx.controlSession.findUnique({ where: { id: input.sessionId } });
      if (!sessionHint?.currentGoalRepoBindingId || sessionHint.organizationId !== input.organizationId
        || sessionHint.workspaceId !== input.workspaceId) return result("BLOCKED", "SUCCESSOR_SESSION_NOT_CURRENT");
      return withWriterLeaseScopeLockInTransaction(rawTx, {
        organizationId: input.organizationId,
        workspaceId: input.workspaceId,
        repositoryBindingId: sessionHint.currentGoalRepoBindingId,
      }, async transactionLedger => {
      await tx.$queryRaw`SELECT "id" FROM "ControlSession" WHERE "id" = ${input.sessionId}::uuid FOR UPDATE`;
      const session = await tx.controlSession.findUnique({ where: { id: input.sessionId } });
      if (!session || session.status !== "ACTIVE" || session.organizationId !== input.organizationId
        || session.workspaceId !== input.workspaceId || session.deviceId !== input.deviceId
        || session.membershipId !== input.actorMembershipId || !session.projectRef || !session.currentGoalRepoBindingId) {
        return result("BLOCKED", "SUCCESSOR_SESSION_NOT_CURRENT");
      }
      const rootIntentId = session.projectRef as string;
      await tx.$queryRaw`SELECT "id" FROM "EngineeringIntent" WHERE "id" = ${rootIntentId} AND "organizationId" = ${input.organizationId}::uuid AND "workspaceId" = ${input.workspaceId}::uuid FOR UPDATE`;
      const rootHead = await tx.engineeringIntent.findUnique({ where: { id: rootIntentId } });
      if (!rootHead || rootHead.organizationId !== input.organizationId || rootHead.workspaceId !== input.workspaceId
        || rootHead.currentState !== "INTENT_READY" || !rootHead.goalId) return result("BLOCKED", "ROOT_INTENT_NOT_READY");
      const rootRevision = await tx.engineeringIntentRevision.findUnique({ where: { intentId_revisionNumber: { intentId: rootHead.id, revisionNumber: rootHead.currentRevision } } });
      if (!rootRevision) return result("NOT_PROVEN", "ROOT_INTENT_REVISION_UNAVAILABLE");
      const rootIntent = parseEngineeringIntentByVersion(rootRevision.payload);
      if (rootIntent.version !== 3 || rootIntent.successorV1 || rootIntent.intentId !== rootHead.id
        || rootHead.currentRevision !== rootRevision.revisionNumber
        || rootIntent.revisionIdentity.revisionId !== rootRevision.id
        || engineeringIntentDigest(rootIntent) !== rootRevision.payloadDigest) return result("BLOCKED", "ROOT_INTENT_SUCCESSOR_AUTHORITY_NOT_ENABLED");
      if (rootIntent.successorExecutionV1.mode !== "SAME_GOAL_BOUNDED") {
        return result("BLOCKED", "SUCCESSOR_AUTHORIZATION_NOT_ACTIVE");
      }
      const membership = await tx.membership.findFirst({ where: { userId: input.actorUserId, workspaceId: input.workspaceId } });
      if (!membership || membership.status !== "ACTIVE" || membership.id !== input.actorMembershipId) return result("BLOCKED", "SUCCESSOR_ACTOR_MEMBERSHIP_NOT_ACTIVE");

      const binding = await tx.goalRepoBinding.findUnique({ where: { id: session.currentGoalRepoBindingId } });
      if (!binding || binding.organizationId !== input.organizationId || binding.workspaceId !== input.workspaceId
        || binding.sessionId !== session.id || binding.goalId !== rootHead.goalId || binding.repositoryId !== session.repositoryId
        || binding.authorityRevision !== session.authorityRevision) return result("BLOCKED", "ROOT_REPOSITORY_BINDING_NOT_CURRENT");
      const openJobs = await tx.engineeringExecutionJob.findMany({
        where: { organizationId: input.organizationId, workspaceId: input.workspaceId, goalId: rootHead.goalId,
          repositoryBindingId: binding.id, status: { in: ["PENDING", "CLAIMED", "RUNNING"] } },
        select: { id: true, intentId: true },
        take: 256,
      });
      if (openJobs.length > 0) return result("BLOCKED", "SUCCESSOR_OR_PREDECESSOR_JOB_ALREADY_OPEN");

      const terminalJobs = await tx.engineeringExecutionJob.findMany({
        where: { organizationId: input.organizationId, workspaceId: input.workspaceId, goalId: rootHead.goalId,
          repositoryBindingId: binding.id, targetDeviceId: input.deviceId, status: "COMPLETED" },
        orderBy: [{ terminalAt: "desc" }, { createdAt: "desc" }],
        take: 64,
        include: { intentRevision: { select: { id: true, intentId: true, payload: true, payloadDigest: true } } },
      });
      let predecessor: any = null;
      for (const candidate of terminalJobs) {
        const revision = candidate.intentRevision;
        if (!candidate.terminalResult || !candidate.executionRunId || !revision
          || revision.id !== candidate.intentRevisionId || revision.intentId !== candidate.intentId) continue;
        try {
          const payload = parseEngineeringIntentByVersion(revision.payload);
          if (payload.version === 3 && payload.orphanSuccessorV2) {
            if (!input.supervisorVerifier) return result("NOT_PROVEN", "ORPHAN_SUPERVISOR_TRUST_ROOT_UNAVAILABLE");
            const verifiedRoot = await verifyGoalContinuationOrphanSuccessorJobLineageV2({
              tx, organizationId: input.organizationId, workspaceId: input.workspaceId, session, binding,
              job: candidate, revision, writerLeaseCustody: transactionLedger,
              supervisorVerifier: input.supervisorVerifier, now,
            });
            if (verifiedRoot !== rootIntentId) return result("NOT_PROVEN", "V2_ORPHAN_PREDECESSOR_LINEAGE_NOT_VERIFIED");
          }
          if (rootIntentIdFor(payload) === rootIntentId && engineeringIntentDigest(payload) === revision.payloadDigest) {
            predecessor = candidate;
            break;
          }
        } catch {
          continue;
        }
      }
      if (!predecessor) return result("NO_PREDECESSOR");

      const authority = await readGoalContinuationTerminalAuthorityInTransaction(tx, transactionLedger, {
        sessionId: session.id,
        jobId: predecessor.id,
        executionRunId: predecessor.executionRunId,
      });
      const graph = await readGoalClaimGraphInTransaction(tx, {
        organizationId: input.organizationId,
        workspaceId: input.workspaceId,
        goalId: authority.goalId,
        sessionId: session.id,
        actorMembershipId: input.actorMembershipId,
        goalVersionId: authority.goalVersionId,
        jobId: authority.jobId,
        executionRunId: authority.executionRunId,
        candidateIntegrityApprovedRuntime: input.candidateIntegrityApprovedRuntime ?? null,
        now: input.now ?? new Date(),
      }, { goalVersionId: authority.goalVersionId, repositoryBindingId: authority.repositoryBindingId });
      const scopeApproval = await tx.executionScopeApprovalVersion.findFirst({
        where: { repositoryBindingId: binding.id, status: "ACTIVE" },
        orderBy: { scopeVersion: "desc" },
      });
      if (!scopeApproval) return result("BLOCKED", "SUCCESSOR_SCOPE_APPROVAL_NOT_ACTIVE");
      const countRows = await tx.$queryRaw`
        SELECT COUNT(*)::bigint AS "successorCount"
        FROM "EngineeringIntentRevision" AS revision
        JOIN "EngineeringIntent" AS intent
          ON intent."id" = revision."intentId"
          AND intent."organizationId" = revision."organizationId"
          AND intent."workspaceId" = revision."workspaceId"
        WHERE intent."goalId" = ${rootHead.goalId}::uuid
          AND revision."payload"->'successorV1'->>'rootIntentId' = ${rootIntentId}
          AND revision."payload"->'successorV1'->>'authorizationDigest' = ${goalContinuationSuccessorAuthorizationDigestV1(rootIntent.successorExecutionV1)}
      ` as Array<{ successorCount: number | bigint }>;
      const existingSuccessorJobs = Number(countRows[0]?.successorCount ?? -1);
      if (!Number.isSafeInteger(existingSuccessorJobs) || existingSuccessorJobs < 0) {
        return result("NOT_PROVEN", "SUCCESSOR_COUNT_READBACK_INVALID");
      }
      const predecessorCustody = await readWriterLeaseCustody(transactionLedger, {
        organizationId: input.organizationId,
        workspaceId: input.workspaceId,
        repositoryBindingId: binding.id,
      }, now.getTime());
      const predecessorLeaseStatus = predecessorCustody.resolutionStatus === "FENCED" && predecessorCustody.writerAuthority === "RELEASED"
        && predecessorCustody.reason === "LEASE_RELEASED"
        && predecessorCustody.lease?.leaseId === authority.writerLeaseId
        && predecessorCustody.lease?.executionRunId === authority.executionRunId
        && predecessorCustody.lease?.epoch === authority.writerEpoch
        && predecessorCustody.lease?.fencingToken === authority.writerFencingToken
        ? "RELEASED" as const
        : predecessorCustody.resolutionStatus === "ACTIVE" ? "ACTIVE" as const : "UNKNOWN" as const;
      const candidate = compileGoalContinuationSuccessorCandidateV1({
        authority,
        contractPayload: authority.goalContractPayload,
        graph,
        rootIntent,
        rootIntentId: rootHead.id,
        rootIntentRevisionId: rootRevision.id,
        rootIntentPayloadDigest: rootRevision.payloadDigest,
        scopeApproval: {
          id: scopeApproval.id,
          goalVersionId: scopeApproval.goalVersionId,
          repositoryBindingId: scopeApproval.repositoryBindingId,
          scopeDigest: scopeApproval.scopeDigest,
          allowedRelativePaths: scopeApproval.allowedRelativePaths,
          planPayload: scopeApproval.planPayload,
        },
        existingSuccessorJobs,
        predecessorLeaseStatus,
        now: now.getTime(),
      });
      if (candidate.state === "NO_READY_WORK") return result("NO_READY_WORK");
      if (candidate.state !== "READY" || !candidate.lineage) return result(candidate.state === "BLOCKED" ? "BLOCKED" : "NOT_PROVEN", candidate.blockers[0] ?? null);
      const plannedLanes = candidate.lineage.dispatchPlan;
      const writerLanes = plannedLanes.filter(lane => lane.mode === "WRITER");
      const planIsSupported = writerLanes.length === 1 && writerLanes[0]?.laneId === "writer:goal"
        && plannedLanes.every(lane => lane.mode === "READONLY" || lane.mode === "WRITER")
        && plannedLanes.every(lane => !lane.materialGate);
      if (!planIsSupported) return result("BLOCKED", "SUCCESSOR_NON_WRITER_JOB_LIFECYCLE_NOT_CONNECTED");
      const created = await createGoalContinuationSuccessorIntentJobInTransaction(tx, {
        organizationId: input.organizationId,
        workspaceId: input.workspaceId,
        actorUserId: input.actorUserId,
        actorMembershipId: input.actorMembershipId,
        sessionId: session.id,
        deviceId: input.deviceId,
        rootIntentId: rootHead.id,
        candidate,
        writerLeaseCustody: transactionLedger,
        now,
      });
      return result(created.state, null, String(created.job.id), created.intent.intent.id);
      });
    }, { isolationLevel: Prisma.TransactionIsolationLevel.Serializable });
  } catch (error) {
    // This is a persistent, unsafe ledger conflict, not a transient inability
    // to find a successor. Preserve its typed 409 for the polling client.
    if (error instanceof CloudDomainError && error.code === WRITER_LEASE_LEDGER_ORDER_AMBIGUOUS) throw error;
    const code = error && typeof error === "object" && "code" in error
      ? (error as { code?: unknown }).code
      : null;
    // A concurrent caller may win the deterministic successor insert while
    // this serializable snapshot is waiting on the same Session/Intent locks.
    // Retry only known uniqueness/serialization races once; the fresh
    // transaction then reads the committed open Job and returns BLOCKED.
    if (!retriedConcurrencyConflict && (code === "P2002" || code === "P2034")) {
      return createGoalContinuationSuccessorForCurrentSessionAttempt(input, true);
    }
    return result("NOT_PROVEN", error instanceof Error ? error.message : "SUCCESSOR_DISPATCH_NOT_PROVEN");
  }
}
