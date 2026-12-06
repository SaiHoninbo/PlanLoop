import { Prisma, type PrismaClient } from "@prisma/client";
import { createHash } from "node:crypto";
import {
  canonicalGoalVersionBytes,
  createOrphanGoalContinuationLineageV2,
  goalContinuationOrphanAuthorizationDigestV2,
  parseEngineeringIntentByVersion,
  parseGoalContractPayloadByVersion,
  type OrphanGoalContinuationPlanLaneV2,
  readGoalContinuationOrphanAuthorizationFromGoalContractV2,
  readGoalContinuationOrphanAuthorizationFromScopeV2,
} from "@planloop/shared-contracts";
import { CloudDomainError } from "./errors.js";
import { createWriterLeaseLedgerReaderInTransaction, withWriterLeaseScopeLockInTransaction, WRITER_LEASE_LEDGER_ORDER_AMBIGUOUS } from "./writerLeaseRecoveryService.js";
import { createGoalContinuationOrphanSuccessorIntentJobInTransaction } from "./engineeringIntentService.js";
import { assertRepoWideWriterCustodyInTransaction } from "./executionAdmissionService.js";
import { readGoalClaimGraphInTransaction } from "./claimEvidenceService.js";
import { compileGoalContinuationOrphanDagCandidateV2 } from "./goalContinuationOrphanDagV2.js";
import { verifyStoredAppliedOrphanDispositionV1 } from "./orphanExecutionDispositionService.js";
import type { CandidateIntegrityApprovedRuntimeV1 } from "@planloop/shared-contracts";
import type { WriterLeaseCustodyStore } from "./writerLeaseRecoveryService.js";
import type { OrphanDispositionSupervisorVerifier } from "./orphanDispositionSupervisorVerifier.js";

export interface GoalContinuationOrphanSuccessorDispatchResultV2 {
  contractVersion: 2;
  state: "CREATED" | "REUSED" | "NO_ORPHAN_PREDECESSOR" | "NO_READY_WORK" | "BLOCKED" | "NOT_PROVEN";
  executionAuthority: false;
  jobId: string | null;
  successorIntentId: string | null;
  reason: string | null;
}

interface Input {
  prisma: PrismaClient;
  writerLeaseCustody: WriterLeaseCustodyStore;
  supervisorVerifier: OrphanDispositionSupervisorVerifier | null;
  organizationId: string; workspaceId: string; actorUserId: string; actorMembershipId: string; sessionId: string; deviceId: string;
  candidateIntegrityApprovedRuntime?: CandidateIntegrityApprovedRuntimeV1 | null;
  now?: Date;
}

function result(state: GoalContinuationOrphanSuccessorDispatchResultV2["state"], reason: string | null = null,
  jobId: string | null = null, successorIntentId: string | null = null): GoalContinuationOrphanSuccessorDispatchResultV2 {
  return { contractVersion: 2, state, executionAuthority: false, jobId, successorIntentId, reason };
}

function errorCode(error: unknown): string | null {
  return error && typeof error === "object" && "code" in error && typeof (error as { code?: unknown }).code === "string"
    ? (error as { code: string }).code : null;
}

/**
 * Tagged V2 wake-up for one exact already-dispositioned RUNNING predecessor.
 * It creates only a PENDING child Intent/Job. Standard Claim and Admission
 * verify this lineage again; this dispatch never grants a Run or Writer Lease.
 */
export async function createGoalContinuationOrphanSuccessorForCurrentSession(
  input: Input,
): Promise<GoalContinuationOrphanSuccessorDispatchResultV2> {
  return attempt(input, false);
}

async function attempt(input: Input, retried: boolean): Promise<GoalContinuationOrphanSuccessorDispatchResultV2> {
  try {
    return await input.prisma.$transaction(async rawTx => {
      const tx = rawTx as any;
      const now = input.now ?? new Date();
      const sessionHint = await tx.controlSession.findUnique({ where: { id: input.sessionId } });
      if (!sessionHint?.currentGoalRepoBindingId || sessionHint.organizationId !== input.organizationId || sessionHint.workspaceId !== input.workspaceId) {
        return result("BLOCKED", "ORPHAN_SUCCESSOR_SESSION_NOT_CURRENT");
      }
      return withWriterLeaseScopeLockInTransaction(rawTx, { organizationId: input.organizationId,
        workspaceId: input.workspaceId, repositoryBindingId: sessionHint.currentGoalRepoBindingId }, async lockedLedger => {
      await tx.$queryRaw`SELECT "id" FROM "ControlSession" WHERE "id" = ${input.sessionId}::uuid FOR UPDATE`;
      const session = await tx.controlSession.findUnique({ where: { id: input.sessionId } });
      if (!session || session.status !== "ACTIVE" || session.organizationId !== input.organizationId
        || session.workspaceId !== input.workspaceId || session.deviceId !== input.deviceId
        || session.membershipId !== input.actorMembershipId || !session.projectRef || !session.currentGoalRepoBindingId) {
        return result("BLOCKED", "ORPHAN_SUCCESSOR_SESSION_NOT_CURRENT");
      }
      const rootIntentId = String(session.projectRef);
      await tx.$queryRaw`SELECT "id" FROM "EngineeringIntent" WHERE "id" = ${rootIntentId} AND "organizationId" = ${input.organizationId}::uuid AND "workspaceId" = ${input.workspaceId}::uuid FOR UPDATE`;
      const root = await tx.engineeringIntent.findUnique({ where: { id: rootIntentId } });
      if (!root || root.organizationId !== input.organizationId || root.workspaceId !== input.workspaceId
        || root.currentState !== "INTENT_READY" || !root.goalId) return result("BLOCKED", "ORPHAN_SUCCESSOR_ROOT_INTENT_NOT_READY");
      const rootRevision = await tx.engineeringIntentRevision.findUnique({ where: { intentId_revisionNumber: { intentId: root.id, revisionNumber: root.currentRevision } } });
      if (!rootRevision) return result("NOT_PROVEN", "ORPHAN_SUCCESSOR_ROOT_REVISION_UNAVAILABLE");
      let rootPayload: ReturnType<typeof parseEngineeringIntentByVersion>;
      try { rootPayload = parseEngineeringIntentByVersion(rootRevision.payload); }
      catch { return result("NOT_PROVEN", "ORPHAN_SUCCESSOR_ROOT_REVISION_INVALID"); }
      if (rootPayload.version !== 3 || rootPayload.successorV1 || rootPayload.orphanSuccessorV2
        || rootPayload.intentId !== root.id || rootPayload.revisionIdentity.revisionId !== rootRevision.id) {
        return result("BLOCKED", "ORPHAN_SUCCESSOR_ROOT_ALREADY_BRANCHED");
      }
      const membership = await tx.membership.findUnique({ where: { id: input.actorMembershipId } });
      if (!membership || membership.status !== "ACTIVE" || membership.userId !== input.actorUserId || membership.workspaceId !== input.workspaceId) {
        return result("BLOCKED", "ORPHAN_SUCCESSOR_ACTOR_NOT_ACTIVE");
      }
      const [binding, goal, version, device] = await Promise.all([
        tx.goalRepoBinding.findUnique({ where: { id: session.currentGoalRepoBindingId },
          include: { goalVersionRecord: { select: { id: true, version: true, contractDigest: true, contractSchemaVersion: true } } } }),
        tx.goal.findUnique({ where: { id: root.goalId } }),
        tx.goalVersion.findFirst({ where: { goalId: root.goalId, organizationId: input.organizationId, workspaceId: input.workspaceId, status: "ACTIVE" }, orderBy: { version: "desc" } }),
        tx.device.findUnique({ where: { id: input.deviceId } }),
      ]);
      if (!binding || binding.organizationId !== input.organizationId || binding.workspaceId !== input.workspaceId
        || binding.sessionId !== session.id || binding.repositoryId !== session.repositoryId || binding.goalId !== root.goalId
        || binding.authorityRevision !== session.authorityRevision) return result("BLOCKED", "ORPHAN_SUCCESSOR_CURRENT_BINDING_INVALID");
      if (!goal || goal.status !== "ACTIVE" || goal.runtimeDisposition !== null || goal.organizationId !== input.organizationId
        || goal.workspaceId !== input.workspaceId || !version || version.id !== binding.goalVersionId
        || version.contractSchemaVersion !== 2 || version.version !== 2 || version.status !== "ACTIVE"
        || typeof version.contractDigest !== "string" || !binding.goalVersionRecord
        || binding.goalVersionRecord.id !== binding.goalVersionId || binding.goalVersionRecord.version !== binding.goalVersion
        || binding.goalVersionRecord.contractSchemaVersion !== version.contractSchemaVersion
        || binding.goalVersionRecord.contractDigest?.toLowerCase() !== version.contractDigest.toLowerCase()
        || !device || device.status !== "ACTIVE" || device.organizationId !== input.organizationId || device.workspaceId !== input.workspaceId
        || device.membershipId !== input.actorMembershipId) return result("BLOCKED", "ORPHAN_SUCCESSOR_ACTIVE_AUTHORITY_UNAVAILABLE");
      const rootContractDigest = createHash("sha256").update(canonicalGoalVersionBytes(
        parseGoalContractPayloadByVersion(version.contractPayload, version.contractSchemaVersion), 2)).digest("hex");
      if (rootContractDigest !== version.contractDigest.toLowerCase()) return result("NOT_PROVEN", "ORPHAN_SUCCESSOR_GOAL_VERSION_DIGEST_INVALID");
      const goalAuthorization = readGoalContinuationOrphanAuthorizationFromGoalContractV2(version.contractPayload, version.contractSchemaVersion);
      if (goalAuthorization.mode !== "SAME_GOAL_ORPHAN_DISPOSITION") return result("BLOCKED", "ORPHAN_SUCCESSOR_GOAL_VERSION_AUTHORIZATION_DISABLED");

      const openJobs = await tx.engineeringExecutionJob.findMany({ where: { organizationId: input.organizationId, workspaceId: input.workspaceId,
        repositoryId: session.repositoryId, status: { in: ["PENDING", "CLAIMED", "RUNNING"] } },
        orderBy: [{ createdAt: "asc" }, { id: "asc" }], take: 257,
        include: { intentRevision: { select: { id: true, intentId: true, payload: true, payloadDigest: true } } } });
      if (!Array.isArray(openJobs) || openJobs.length > 256) return result("NOT_PROVEN", "ORPHAN_SUCCESSOR_OPEN_JOB_COVERAGE_INVALID");
      if (openJobs.length === 0) return result("NO_ORPHAN_PREDECESSOR");
      const orphanJobs = openJobs.filter((job: any) => job.status === "RUNNING" && job.orphanDisposition !== null && job.orphanDisposition !== undefined);
      if (orphanJobs.length !== 1) return result("BLOCKED", "ORPHAN_SUCCESSOR_COMPETING_REPO_JOB");
      const predecessor = orphanJobs[0];
      if (!predecessor.intentRevision || predecessor.intentRevision.id !== predecessor.intentRevisionId
        || predecessor.intentRevision.intentId !== predecessor.intentId || predecessor.goalId !== goal.id) return result("NOT_PROVEN", "ORPHAN_SUCCESSOR_PREDECESSOR_LINEAGE_INVALID");
      const predecessorPayload = parseEngineeringIntentByVersion(predecessor.intentRevision.payload);
      const predecessorRoot = predecessorPayload.version === 3
        ? predecessorPayload.orphanSuccessorV2?.rootIntentId ?? predecessorPayload.successorV1?.rootIntentId ?? predecessorPayload.intentId
        : predecessorPayload.intentId;
      if (predecessorRoot !== rootIntentId || predecessor.repositoryBindingId === binding.id) return result("BLOCKED", "ORPHAN_SUCCESSOR_PREDECESSOR_ROOT_OR_BINDING_MISMATCH");
      const applied = await verifyStoredAppliedOrphanDispositionV1({ tx, job: predecessor, supervisorVerifier: input.supervisorVerifier });
      if (!applied) return result("NOT_PROVEN", input.supervisorVerifier ? "ORPHAN_SUCCESSOR_DISPOSITION_UNVERIFIED" : "ORPHAN_SUCCESSOR_SUPERVISOR_TRUST_ROOT_UNAVAILABLE");
      if (predecessor.goalVersionId !== applied.goalVersionId) return result("NOT_PROVEN", "ORPHAN_SUCCESSOR_SOURCE_VERSION_MISMATCH");
      const [sourceGoalVersion, sourceBinding] = await Promise.all([
        tx.goalVersion.findUnique({ where: { id: applied.goalVersionId } }),
        tx.goalRepoBinding.findUnique({ where: { id: predecessor.repositoryBindingId } }),
      ]);
      if (!sourceGoalVersion || sourceGoalVersion.id !== applied.goalVersionId || sourceGoalVersion.goalId !== goal.id
        || sourceGoalVersion.organizationId !== input.organizationId || sourceGoalVersion.workspaceId !== input.workspaceId
        || sourceGoalVersion.version !== 1 || !["SUPERSEDED", "ARCHIVED"].includes(sourceGoalVersion.status)
        || !Number.isSafeInteger(sourceGoalVersion.contractSchemaVersion) || sourceGoalVersion.contractSchemaVersion < 1
        || typeof sourceGoalVersion.contractDigest !== "string"
        || !sourceBinding || sourceBinding.id !== predecessor.repositoryBindingId || sourceBinding.sessionId !== session.id
        || sourceBinding.goalId !== goal.id || sourceBinding.goalVersionId !== sourceGoalVersion.id
        || sourceBinding.goalVersion !== sourceGoalVersion.version || sourceBinding.repositoryId !== binding.repositoryId) {
        return result("NOT_PROVEN", "ORPHAN_SUCCESSOR_SOURCE_VERSION_BINDING_NOT_PROVEN");
      }
      let sourceGoalVersionDigest: string;
      try {
        const sourceContract = parseGoalContractPayloadByVersion(sourceGoalVersion.contractPayload, sourceGoalVersion.contractSchemaVersion);
        sourceGoalVersionDigest = createHash("sha256").update(canonicalGoalVersionBytes(sourceContract, sourceGoalVersion.contractSchemaVersion)).digest("hex");
      } catch { return result("NOT_PROVEN", "ORPHAN_SUCCESSOR_SOURCE_VERSION_CONTRACT_INVALID"); }
      if (sourceGoalVersionDigest !== sourceGoalVersion.contractDigest.toLowerCase()) return result("NOT_PROVEN", "ORPHAN_SUCCESSOR_SOURCE_VERSION_DIGEST_INVALID");
      await assertRepoWideWriterCustodyInTransaction({ tx, ledger: lockedLedger, organizationId: input.organizationId,
        workspaceId: input.workspaceId, repositoryId: session.repositoryId, now: now.getTime(),
        allowAppliedOrphanBindingId: predecessor.repositoryBindingId });
      const otherOpenJobs = openJobs.filter((job: any) => job.id !== predecessor.id);
      if (otherOpenJobs.length > 1) return result("BLOCKED", "ORPHAN_SUCCESSOR_COMPETING_REPO_JOB");
      let existingChild: any = null;
      if (otherOpenJobs.length === 1) {
        existingChild = otherOpenJobs[0];
        const childPayload = existingChild.intentRevision?.payload ? parseEngineeringIntentByVersion(existingChild.intentRevision.payload) : null;
        const childLineage = childPayload?.version === 3 ? childPayload.orphanSuccessorV2 : undefined;
        if ((existingChild.status !== "PENDING" && existingChild.status !== "CLAIMED")
          || existingChild.executionRunId !== null || existingChild.writerLeaseId !== null
          || !childLineage || childLineage.rootIntentId !== rootIntentId || childLineage.predecessorJobId !== predecessor.id
          || childLineage.dispositionId !== applied.dispositionId || childLineage.dispositionDigest !== applied.dispositionDigest
          || childLineage.successorBindingId !== binding.id || childLineage.goalVersionId !== version.id
          || childLineage.goalVersion !== version.version || childLineage.contractSchemaVersion !== version.contractSchemaVersion
          || childLineage.sourceGoalVersionId !== sourceGoalVersion.id || childLineage.sourceGoalVersion !== sourceGoalVersion.version
          || childLineage.sourceContractSchemaVersion !== sourceGoalVersion.contractSchemaVersion
          || childLineage.sourceGoalVersionDigest !== sourceGoalVersionDigest) {
          return result("BLOCKED", "ORPHAN_SUCCESSOR_COMPETING_REPO_JOB");
        }
      }

      const scope = await tx.executionScopeApprovalVersion.findFirst({ where: { repositoryBindingId: binding.id, status: "ACTIVE" }, orderBy: { scopeVersion: "desc" } });
      if (!scope || scope.goalId !== goal.id || scope.goalVersionId !== version.id || scope.repositoryBindingId !== binding.id) return result("BLOCKED", "ORPHAN_SUCCESSOR_SCOPE_NOT_ACTIVE");
      const scopeAuthorization = readGoalContinuationOrphanAuthorizationFromScopeV2(scope.planPayload);
      if (scopeAuthorization.mode !== "SAME_GOAL_ORPHAN_DISPOSITION"
        || goalContinuationOrphanAuthorizationDigestV2(scopeAuthorization) !== goalContinuationOrphanAuthorizationDigestV2(goalAuthorization)) {
        return result("BLOCKED", "ORPHAN_SUCCESSOR_SCOPE_AUTHORIZATION_MISMATCH");
      }
      const successorCountRows = await tx.$queryRaw`
        SELECT COUNT(*)::bigint AS "successorCount"
        FROM "EngineeringIntentRevision" AS revision JOIN "EngineeringIntent" AS child
          ON child."id" = revision."intentId" AND child."organizationId" = revision."organizationId" AND child."workspaceId" = revision."workspaceId"
        WHERE child."goalId" = ${goal.id}::uuid
          AND revision."payload"->'orphanSuccessorV2'->>'rootIntentId' = ${rootIntentId}
          AND revision."payload"->'orphanSuccessorV2'->>'authorizationDigest' = ${goalContinuationOrphanAuthorizationDigestV2(goalAuthorization)}
      ` as Array<{ successorCount: number | bigint }>;
      const existingSuccessorJobs = Number(successorCountRows[0]?.successorCount ?? -1);
      if (!Number.isSafeInteger(existingSuccessorJobs) || existingSuccessorJobs < 0) return result("NOT_PROVEN", "ORPHAN_SUCCESSOR_COUNT_READBACK_INVALID");
      const graph = await readGoalClaimGraphInTransaction(tx, {
        organizationId: input.organizationId,
        workspaceId: input.workspaceId,
        goalId: goal.id,
        sessionId: session.id,
        actorMembershipId: input.actorMembershipId,
        goalVersionId: version.id,
        jobId: predecessor.id,
        executionRunId: predecessor.executionRunId,
        candidateIntegrityApprovedRuntime: input.candidateIntegrityApprovedRuntime ?? null,
        now,
      }, { goalVersionId: version.id, repositoryBindingId: binding.id });
      const candidate = compileGoalContinuationOrphanDagCandidateV2({
        organizationId: input.organizationId, workspaceId: input.workspaceId, sessionId: session.id,
        membershipId: input.actorMembershipId, deviceId: device.id, goalId: goal.id, goalVersionId: version.id,
        goalVersionDigest: version.contractDigest, repositoryId: binding.repositoryId, repositoryBindingId: binding.id,
        authorityRevision: binding.authorityRevision, baselineHead: applied.evidence.repositoryBaseline.head,
        rootIntent: rootPayload, rootIntentId, rootIntentRevisionId: rootRevision.id,
        rootIntentPayloadDigest: rootRevision.payloadDigest, contractPayload: version.contractPayload, graph,
        scopeApproval: { id: scope.id, goalVersionId: scope.goalVersionId, repositoryBindingId: scope.repositoryBindingId,
          scopeDigest: scope.scopeDigest, allowedRelativePaths: scope.allowedRelativePaths, planPayload: scope.planPayload },
        existingSuccessorJobs: existingSuccessorJobs - (existingChild ? 1 : 0), now: now.getTime(),
      });
      if (candidate.state === "NO_READY_WORK") return result("NO_READY_WORK");
      if (candidate.state !== "READY" || !candidate.sourceGraphDigest || !candidate.authorizationDigest || !candidate.dispatchPlanDigest) {
        return result(candidate.state === "BLOCKED" ? "BLOCKED" : "NOT_PROVEN", candidate.blockers[0] ?? "ORPHAN_SUCCESSOR_DAG_NOT_PROVEN");
      }
      const orphanDispatchPlan: OrphanGoalContinuationPlanLaneV2[] = candidate.dispatchPlan.map(lane => {
        if (lane.mode !== "READONLY" && lane.mode !== "WRITER") throw new Error("ORPHAN_SUCCESSOR_UNSUPPORTED_LANE_MODE");
        return { laneId: lane.laneId, mode: lane.mode, strategyId: lane.strategyId, dependencies: lane.dependencies,
          scope: lane.scope, requiredCapabilities: lane.requiredCapabilities, materialGate: false };
      });
      const lineage = createOrphanGoalContinuationLineageV2({
        rootIntentId, rootIntentRevisionId: rootRevision.id, rootIntentPayloadDigest: rootRevision.payloadDigest,
        predecessorJobId: predecessor.id, predecessorRunId: predecessor.executionRunId, predecessorLeaseId: predecessor.writerLeaseId,
        predecessorBindingId: predecessor.repositoryBindingId, sourceWriterEpoch: applied.writerEpoch,
        sourceWriterFencingToken: applied.writerFencingToken, sourceCurrentEpoch: applied.currentEpoch,
        sourceCurrentFencingToken: applied.currentFencingToken, dispositionId: applied.dispositionId, dispositionDigest: applied.dispositionDigest,
        fenceRecoveryId: applied.fenceRecoveryId, fenceEventDigest: applied.fenceEventDigest,
        goalId: goal.id, sourceGoalVersionId: sourceGoalVersion.id, sourceGoalVersion: sourceGoalVersion.version,
        sourceContractSchemaVersion: sourceGoalVersion.contractSchemaVersion, sourceGoalVersionDigest,
        goalVersionId: version.id, goalVersion: version.version, contractSchemaVersion: version.contractSchemaVersion,
        goalVersionDigest: version.contractDigest,
        repositoryId: binding.repositoryId, successorBindingId: binding.id, authorityRevision: binding.authorityRevision,
        executionScopeApprovalId: scope.id, scopeDigest: scope.scopeDigest,
        authorizationDigest: candidate.authorizationDigest, sourceGraphDigest: candidate.sourceGraphDigest,
        dispatchPlan: orphanDispatchPlan,
      });
      const materialized = await createGoalContinuationOrphanSuccessorIntentJobInTransaction(tx, {
        organizationId: input.organizationId, workspaceId: input.workspaceId, actorUserId: input.actorUserId,
        actorMembershipId: input.actorMembershipId, sessionId: input.sessionId, deviceId: input.deviceId,
        rootIntentId, sourceJobId: predecessor.id, lineage, supervisorVerifier: input.supervisorVerifier,
        writerLeaseCustody: createWriterLeaseLedgerReaderInTransaction(rawTx), now,
      });
      return { contractVersion: 2, state: materialized.state, executionAuthority: false,
        jobId: String(materialized.job.id), successorIntentId: materialized.successorIntentId, reason: null };
      });
    }, { isolationLevel: Prisma.TransactionIsolationLevel.Serializable });
  } catch (error) {
    const code = errorCode(error);
    if (!retried && (code === "P2002" || code === "P2034")) return attempt(input, true);
    if (error instanceof CloudDomainError && error.code === WRITER_LEASE_LEDGER_ORDER_AMBIGUOUS) throw error;
    return result("NOT_PROVEN", error instanceof Error ? error.message : "ORPHAN_SUCCESSOR_DISPATCH_NOT_PROVEN");
  }
}
