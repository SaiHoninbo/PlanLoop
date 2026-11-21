import { createHash, randomUUID } from "node:crypto";
import { Prisma, type PrismaClient } from "@prisma/client";
import {
  canonicalGoalVersionBytes,
  computePayloadDigest,
  engineeringIntentDigest,
  evaluateGoalContinuationSuccessorAuthorizationV1,
  goalContinuationSuccessorAuthorizationDigestV1,
  goalContinuationSuccessorPlanDigestV1,
  parseEngineeringIntentByVersion,
  parseGoalContractPayloadByVersion,
  parseGoalContinuationSuccessorLineageV1,
  readGoalContinuationSuccessorAuthorizationFromGoalContractV1,
  readGoalContinuationSuccessorAuthorizationV1,
} from "@planloop/shared-contracts";
import { CloudDomainError } from "./errors.js";
import { canonicalizeApprovedRelativePaths, canonicalizeExecutionPlanPayload, executionPlanDigest, executionScopeDigest } from "./executionScopeApprovalService.js";
import { createWriterLeaseLedgerReaderInTransaction, readWriterLeaseCustody, WRITER_LEASE_LEDGER_ORDER_AMBIGUOUS, type WriterLeaseCustodyStore } from "./writerLeaseRecoveryService.js";

const DIGEST = /^[a-f0-9]{64}$/u;
const HEAD = /^(?:[a-f0-9]{40}|[a-f0-9]{64})$/iu;
const TERMINAL = new Set(["COMPLETED", "FAILED", "INTERRUPTED", "CANCELLED"]);

function fail(code: string, message: string, httpStatus = 409): never {
  throw new CloudDomainError(code, message, httpStatus);
}

function sameTerminalResult(value: unknown, expected: Record<string, unknown>): boolean {
  if (!value || typeof value !== "object" || Array.isArray(value)) return false;
  const existing = value as Record<string, unknown>;
  const expectedKeys = Object.keys(expected);
  return Object.keys(existing).length === expectedKeys.length
    && expectedKeys.every(key => JSON.stringify(existing[key]) === JSON.stringify(expected[key]));
}

function canonicalRequestedPaths(value: readonly string[]): string[] {
  if (!Array.isArray(value) || value.length === 0 || value.length > 64) {
    fail("EXECUTION_JOB_REQUESTED_PATHS_REQUIRED", "an execution Job requires a bounded per-run requested path set");
  }
  const paths = value.map(path => {
    if (typeof path !== "string" || path.length === 0 || path !== path.trim() || path !== path.normalize("NFC")
      || path.includes("\\") || path.startsWith("/") || /[\u0000-\u001f\u007f]/u.test(path)
      || Buffer.byteLength(path, "utf8") > 4_096
      || path.split("/").some(segment => segment.length === 0 || segment === "." || segment === "..")) {
      fail("EXECUTION_JOB_REQUESTED_PATHS_INVALID", "an execution Job requested path is not canonical and repository-relative");
    }
    return path;
  });
  if (new Set(paths).size !== paths.length) fail("EXECUTION_JOB_REQUESTED_PATHS_INVALID", "an execution Job requested path set contains duplicates");
  return paths.sort((left, right) => left < right ? -1 : left > right ? 1 : 0);
}

function isSuccessorWriterPlanRunnableByCompanion(payload: ReturnType<typeof parseEngineeringIntentByVersion>): boolean {
  if (payload.version !== 3 || !payload.successorV1 || !payload.requestedPaths) return false;
  try {
    const lineage = parseGoalContinuationSuccessorLineageV1(payload.successorV1);
    const lanes = lineage.dispatchPlan;
    const writers = lanes.filter(lane => lane.mode === "WRITER");
    const supportedModes = lanes.every(lane => lane.mode === "READONLY" || lane.mode === "WRITER");
    const paths = canonicalRequestedPaths([...new Set(lanes.flatMap(lane => lane.scope))]);
    const requestedPaths = canonicalRequestedPaths(payload.requestedPaths);
    const writer = writers[0];
    return goalContinuationSuccessorPlanDigestV1(lanes) === lineage.dispatchPlanDigest
      && writers.length === 1 && writer?.laneId === "writer:goal"
      && supportedModes && lanes.every(lane => !lane.materialGate)
      && writer.requiredCapabilities.includes("LOCAL_SOURCE_WRITE")
      && writer.requiredCapabilities.includes("TEST_BUILD")
      && JSON.stringify(paths) === JSON.stringify(requestedPaths);
  } catch {
    return false;
  }
}

/** Materialize the one Job only when the linked Intent already has one
 * unambiguous active Desktop session and current repository binding. */
export async function createEngineeringExecutionJobForLinkedIntent(
  txValue: unknown,
  input: {
    organizationId: string;
    workspaceId: string;
    actorMembershipId: string;
    intentId: string;
    intentRevisionId: string;
    requestedPaths: readonly string[];
    goalId: string;
    /** Same-Goal Cloud-authored child Intent; the immutable Session projectRef remains the root Intent. */
    continuationRootIntentId?: string;
  },
): Promise<Record<string, unknown> | null> {
  const tx = txValue as any;
  const requestedPaths = canonicalRequestedPaths(input.requestedPaths);
  if (!tx.controlSession?.findMany || !tx.device?.findUnique || !tx.goalRepoBinding?.findUnique || !tx.goalVersion?.findFirst || !tx.engineeringExecutionJob?.findUnique || !tx.engineeringExecutionJob?.create) {
    fail("EXECUTION_JOB_PERSISTENCE_UNAVAILABLE", "authoritative EngineeringExecutionJob persistence is not available", 503);
  }
  if (typeof input.actorMembershipId !== "string" || input.actorMembershipId.trim().length === 0) {
    fail("EXECUTION_JOB_ACTOR_MEMBERSHIP_REQUIRED", "an authenticated workspace membership is required to select an execution target", 403);
  }
  const sessionProjectRef = input.continuationRootIntentId ?? input.intentId;
  if (input.continuationRootIntentId) {
    if (input.continuationRootIntentId === input.intentId || !tx.engineeringIntentRevision?.findUnique) {
      fail("SUCCESSOR_INTENT_LINEAGE_UNAVAILABLE", "a successor Job requires a distinct, verifiable root Intent lineage", 409);
    }
    const revision = await tx.engineeringIntentRevision.findUnique({ where: { id: input.intentRevisionId } });
    if (!revision || revision.id !== input.intentRevisionId || revision.intentId !== input.intentId) {
      fail("SUCCESSOR_INTENT_LINEAGE_UNAVAILABLE", "the successor Intent revision is unavailable", 409);
    }
    const successorIntent = (() => {
      try { return parseEngineeringIntentByVersion(revision.payload); }
      catch { return fail("SUCCESSOR_INTENT_LINEAGE_INVALID", "the successor Intent payload is invalid", 409); }
    })();
    if (successorIntent.version !== 3) fail("SUCCESSOR_INTENT_LINEAGE_INVALID", "the successor Intent must use the V3 lineage contract", 409);
    const successorLineage = successorIntent.successorV1;
    if (!successorLineage
      || successorIntent.intentId !== input.intentId
      || successorLineage.successorIntentId !== input.intentId
      || successorLineage.rootIntentId !== input.continuationRootIntentId
      || successorLineage.goalId !== input.goalId) {
      fail("SUCCESSOR_INTENT_LINEAGE_INVALID", "the child Intent does not belong to the exact root Goal", 409);
    }
  }

  const existing = await tx.engineeringExecutionJob.findUnique({ where: { intentId: input.intentId } });
  if (existing) {
    if (existing.organizationId !== input.organizationId || existing.workspaceId !== input.workspaceId || existing.intentRevisionId !== input.intentRevisionId || existing.goalId !== input.goalId) {
      fail("EXECUTION_JOB_IDENTITY_CONFLICT", "the Engineering Intent already has a job bound to a different identity", 409);
    }
    return existing;
  }

  const activeVersion = await tx.goalVersion.findFirst({
    where: { goalId: input.goalId, organizationId: input.organizationId, workspaceId: input.workspaceId, status: "ACTIVE" },
    orderBy: { version: "desc" },
    select: { id: true },
  });
  if (!activeVersion) fail("EXECUTION_JOB_TARGET_UNAVAILABLE", "the linked Goal has no active version for a device-addressable execution job", 409);

  const sessions = await tx.controlSession.findMany({
    where: {
      organizationId: input.organizationId,
      workspaceId: input.workspaceId,
      membershipId: input.actorMembershipId,
        projectRef: sessionProjectRef,
      status: "ACTIVE",
      currentGoalRepoBindingId: { not: null },
    },
    select: { id: true, organizationId: true, workspaceId: true, membershipId: true, projectRef: true, status: true, deviceId: true, repositoryId: true, authorityRevision: true, currentGoalRepoBindingId: true },
  });
  const targets: Array<{ session: any; binding: any }> = [];
  for (const session of sessions) {
    if (
      session.organizationId !== input.organizationId ||
      session.workspaceId !== input.workspaceId ||
      session.membershipId !== input.actorMembershipId ||
      session.projectRef !== sessionProjectRef ||
      session.status !== "ACTIVE" ||
      !session.currentGoalRepoBindingId
    ) continue;
    const device = await tx.device.findUnique({
      where: { id: session.deviceId },
      select: { id: true, organizationId: true, workspaceId: true, membershipId: true, status: true },
    });
    if (
      !device ||
      device.id !== session.deviceId ||
      device.organizationId !== input.organizationId ||
      device.workspaceId !== input.workspaceId ||
      device.membershipId !== input.actorMembershipId ||
      device.status !== "ACTIVE"
    ) continue;
    const binding = await tx.goalRepoBinding.findUnique({ where: { id: session.currentGoalRepoBindingId } });
    if (binding && binding.organizationId === input.organizationId && binding.workspaceId === input.workspaceId && binding.sessionId === session.id && binding.goalId === input.goalId && binding.goalVersionId === activeVersion.id && binding.repositoryId === session.repositoryId && binding.authorityRevision === session.authorityRevision) {
      targets.push({ session, binding });
    }
  }
  // Do not acknowledge Workify without exactly one active, actor-owned device target.
  if (targets.length === 0) fail("EXECUTION_JOB_TARGET_UNAVAILABLE", "no active Desktop session with the current actor membership and repository binding is available", 409);
  if (targets.length > 1) fail("EXECUTION_JOB_TARGET_AMBIGUOUS", "Workify requires exactly one active Desktop session with the current actor membership and repository binding", 409);

  const { session, binding } = targets[0];
  return tx.engineeringExecutionJob.create({
    data: {
      id: randomUUID(),
      organizationId: input.organizationId,
      workspaceId: input.workspaceId,
      intentId: input.intentId,
      intentRevisionId: input.intentRevisionId,
      goalId: input.goalId,
      goalVersionId: binding.goalVersionId,
      repositoryBindingId: binding.id,
      repositoryId: binding.repositoryId,
      targetDeviceId: session.deviceId,
      executionRunId: null,
      status: "PENDING",
    },
  });
}

export async function verifyGoalContinuationSuccessorJobLineageV1(input: {
  tx: any;
  organizationId: string;
  workspaceId: string;
  session: any;
  binding: any;
  job: any;
  revision: any;
  writerLeaseCustody?: Pick<WriterLeaseCustodyStore, "listEvents">;
  now: Date;
}): Promise<string | null> {
  try {
    if (!input.writerLeaseCustody || !input.session.projectRef || !input.revision) return null;
    const payload = parseEngineeringIntentByVersion(input.revision.payload);
    if (payload.version !== 3 || !payload.successorV1
      || payload.intentId !== input.job.intentId
      || payload.revisionIdentity.revisionId !== input.job.intentRevisionId
      || engineeringIntentDigest(payload) !== input.revision.payloadDigest) return null;
    const lineage = parseGoalContinuationSuccessorLineageV1(payload.successorV1);
    const rootIntentId = input.session.projectRef as string;
    if (lineage.rootIntentId !== rootIntentId || lineage.successorIntentId !== input.job.intentId
      || lineage.goalId !== input.binding.goalId || lineage.goalVersionId !== input.binding.goalVersionId
      || lineage.repositoryId !== input.binding.repositoryId || lineage.repositoryBindingId !== input.binding.id
      || lineage.authorityRevision !== input.binding.authorityRevision || input.job.goalId !== input.binding.goalId
      || input.job.goalVersionId !== input.binding.goalVersionId || input.job.repositoryBindingId !== input.binding.id
      || input.job.targetDeviceId !== input.session.deviceId) return null;

    const [intent, root, goal, goalVersion, scope] = await Promise.all([
      input.tx.engineeringIntent.findUnique({ where: { id: input.job.intentId } }),
      input.tx.engineeringIntent.findUnique({ where: { id: rootIntentId } }),
      input.tx.goal.findUnique({ where: { id: input.binding.goalId } }),
      input.tx.goalVersion.findUnique({ where: { id: input.job.goalVersionId } }),
      input.tx.executionScopeApprovalVersion.findUnique({ where: { id: lineage.executionScopeApprovalId } }),
    ]);
    if (!intent || intent.id !== input.job.intentId || intent.goalId !== input.binding.goalId
      || intent.organizationId !== input.organizationId || intent.workspaceId !== input.workspaceId
      || intent.currentState !== "INTENT_READY" || intent.currentRevision !== payload.revisionIdentity.revisionNumber
      || !root || root.id !== rootIntentId || root.goalId !== input.binding.goalId
      || root.organizationId !== input.organizationId || root.workspaceId !== input.workspaceId
      || root.currentState !== "INTENT_READY"
      || !goal || goal.id !== input.binding.goalId || goal.organizationId !== input.organizationId
      || goal.workspaceId !== input.workspaceId || goal.status !== "ACTIVE" || goal.runtimeDisposition != null
      || !goalVersion || goalVersion.id !== input.binding.goalVersionId
      || goalVersion.status !== "ACTIVE" || goalVersion.contractSchemaVersion !== 2
      || typeof goalVersion.contractDigest !== "string" || goalVersion.contractDigest.toLowerCase() !== lineage.goalVersionDigest.toLowerCase()
      || !scope || scope.status !== "ACTIVE" || scope.goalVersionId !== goalVersion.id
      || scope.goalId !== input.binding.goalId || scope.organizationId !== input.organizationId || scope.workspaceId !== input.workspaceId
      || scope.repositoryBindingId !== input.binding.id || scope.scopeDigest !== lineage.scopeDigest) return null;

    const [rootRevision, predecessorJob] = await Promise.all([
      input.tx.engineeringIntentRevision.findUnique({ where: { intentId_revisionNumber: { intentId: rootIntentId, revisionNumber: root.currentRevision } } }),
      input.tx.engineeringExecutionJob.findUnique({ where: { id: lineage.predecessorJobId } }),
    ]);
    if (!rootRevision || rootRevision.id !== lineage.rootIntentRevisionId || rootRevision.payloadDigest !== lineage.rootIntentPayloadDigest
      || !predecessorJob || predecessorJob.status !== "COMPLETED" || predecessorJob.goalId !== input.binding.goalId
      || predecessorJob.organizationId !== input.organizationId || predecessorJob.workspaceId !== input.workspaceId
      || predecessorJob.goalVersionId !== input.binding.goalVersionId || predecessorJob.repositoryBindingId !== input.binding.id
      || predecessorJob.repositoryId !== input.binding.repositoryId || predecessorJob.targetDeviceId !== input.session.deviceId
      || predecessorJob.executionRunId !== lineage.predecessorRunId || predecessorJob.terminalResult?.terminalProofDigest !== lineage.predecessorTerminalProofDigest
      || predecessorJob.terminalResult?.jobId !== predecessorJob.id
      || predecessorJob.terminalResult?.executionRunId !== lineage.predecessorRunId
      || predecessorJob.terminalResult?.deviceId !== input.session.deviceId
      || predecessorJob.terminalResult?.repositoryId !== input.binding.repositoryId
      || predecessorJob.terminalResult?.repositoryBindingId !== input.binding.id
      || predecessorJob.terminalResult?.status !== "COMPLETED"
      || typeof predecessorJob.terminalResult?.candidateContentDigest !== "string" || !DIGEST.test(predecessorJob.terminalResult.candidateContentDigest)
      || typeof predecessorJob.terminalResult?.changedPathsDigest !== "string" || !DIGEST.test(predecessorJob.terminalResult.changedPathsDigest)
      || typeof predecessorJob.terminalResult?.finalHead !== "string" || !HEAD.test(predecessorJob.terminalResult.finalHead)) return null;
    const [predecessorIntent, predecessorRevision] = await Promise.all([
      input.tx.engineeringIntent.findUnique({ where: { id: predecessorJob.intentId } }),
      input.tx.engineeringIntentRevision.findUnique({ where: { id: predecessorJob.intentRevisionId } }),
    ]);
    if (!predecessorIntent || !predecessorRevision || predecessorIntent.goalId !== lineage.goalId
      || predecessorRevision.id !== predecessorJob.intentRevisionId || predecessorRevision.intentId !== predecessorIntent.id) return null;
    const predecessorPayload = parseEngineeringIntentByVersion(predecessorRevision.payload);
    const predecessorRootIntentId = predecessorPayload.version === 3
      ? predecessorPayload.successorV1?.rootIntentId ?? predecessorPayload.intentId
      : predecessorPayload.intentId;
    if (predecessorRootIntentId !== rootIntentId
      || engineeringIntentDigest(predecessorPayload) !== predecessorRevision.payloadDigest) return null;
    const rootPayload = parseEngineeringIntentByVersion(rootRevision.payload);
    if (rootPayload.version !== 3 || rootPayload.successorV1 || rootPayload.intentId !== rootIntentId
      || rootPayload.revisionIdentity.revisionId !== rootRevision.id
      || engineeringIntentDigest(rootPayload) !== lineage.rootIntentPayloadDigest) return null;

    const goalContract = parseGoalContractPayloadByVersion(goalVersion.contractPayload, goalVersion.contractSchemaVersion);
    if (createHash("sha256").update(canonicalGoalVersionBytes(goalContract, goalVersion.contractSchemaVersion)).digest("hex") !== goalVersion.contractDigest.toLowerCase()
      || goalContract.verificationPolicy.source !== "planloop.engineering-intent"
      || goalContract.verificationPolicy.intentId !== rootIntentId
      || goalContract.verificationPolicy.intentRevisionId !== rootRevision.id) return null;
    const rootAuthorization = readGoalContinuationSuccessorAuthorizationFromGoalContractV1(goalContract, goalVersion.contractSchemaVersion);
    const scopeAuthorization = readGoalContinuationSuccessorAuthorizationV1(scope.planPayload);
    if (rootAuthorization.mode !== "SAME_GOAL_BOUNDED" || scopeAuthorization.mode !== "SAME_GOAL_BOUNDED"
      || goalContinuationSuccessorAuthorizationDigestV1(rootAuthorization) !== lineage.authorizationDigest
      || goalContinuationSuccessorAuthorizationDigestV1(scopeAuthorization) !== lineage.authorizationDigest
      || goalContinuationSuccessorAuthorizationDigestV1(rootPayload.successorExecutionV1) !== lineage.authorizationDigest) return null;

    const approvedPaths = canonicalizeApprovedRelativePaths(scope.allowedRelativePaths);
    const canonicalPlan = canonicalizeExecutionPlanPayload(scope.planPayload);
    if (JSON.stringify(approvedPaths) !== JSON.stringify(scope.allowedRelativePaths)
      || executionPlanDigest(canonicalPlan.bytes) !== scope.planDigest
      || executionScopeDigest({ organizationId: scope.organizationId, workspaceId: scope.workspaceId,
        goalId: scope.goalId, goalVersionId: scope.goalVersionId, repositoryBindingId: scope.repositoryBindingId,
        planVersionId: scope.planVersionId, planDigest: scope.planDigest, scopeVersion: scope.scopeVersion,
        allowedRelativePaths: approvedPaths }) !== scope.scopeDigest) return null;
    const requestedPaths = canonicalRequestedPaths(payload.requestedPaths ?? []);
    const lineagePaths = canonicalRequestedPaths([...new Set(lineage.dispatchPlan.flatMap(lane => lane.scope))]);
    if (JSON.stringify(requestedPaths) !== JSON.stringify(lineagePaths)
      || requestedPaths.some(path => !approvedPaths.some(allowed => path === allowed || path.startsWith(`${allowed}/`)))) return null;

    const countRows = await input.tx.$queryRaw`
      SELECT COUNT(*)::bigint AS "successorCount"
      FROM "EngineeringIntentRevision" AS revision
      JOIN "EngineeringIntent" AS child ON child."id" = revision."intentId"
      WHERE child."goalId" = ${lineage.goalId}::uuid
        AND revision."payload"->'successorV1'->>'rootIntentId' = ${rootIntentId}
        AND revision."payload"->'successorV1'->>'authorizationDigest' = ${lineage.authorizationDigest}
    ` as Array<{ successorCount: number | bigint }>;
    const successorCount = Number(countRows[0]?.successorCount ?? -1);
    if (!Number.isSafeInteger(successorCount) || successorCount < 1 || successorCount > rootAuthorization.maxSuccessorJobs!) return null;

    const custodyScope = {
      organizationId: input.organizationId,
      workspaceId: input.workspaceId,
      repositoryBindingId: input.binding.id,
    };
    const custody = await readWriterLeaseCustody(input.writerLeaseCustody, custodyScope, input.now.getTime());
    const terminalEvents = await input.writerLeaseCustody.listEvents(custodyScope);
    if (!terminalEvents.some(event => event.action === "WRITER_LEASE_RELEASED"
      && event.organizationId === input.organizationId && event.workspaceId === input.workspaceId
      && event.repositoryBindingId === input.binding.id
      && event.lease.leaseId === predecessorJob.writerLeaseId && event.lease.executionRunId === predecessorJob.executionRunId
      && event.lease.ownerId === input.session.deviceId
      && event.terminal?.terminalProofDigest === lineage.predecessorTerminalProofDigest
      && event.terminal?.candidateContentDigest === predecessorJob.terminalResult.candidateContentDigest
      && event.terminal?.changedPathsDigest === predecessorJob.terminalResult.changedPathsDigest
      && event.terminal?.canonicalHead === predecessorJob.terminalResult.finalHead
      && event.terminal?.executionStatus === "completed")) return null;
    const predecessorLeaseClosed = custody.resolutionStatus === "FENCED" && custody.writerAuthority === "RELEASED" && custody.reason === "LEASE_RELEASED"
      && custody.lease?.leaseId === predecessorJob.writerLeaseId
      && custody.lease?.executionRunId === predecessorJob.executionRunId;
    const currentSuccessorLeaseMatches = Boolean((input.job.status === "RUNNING" || TERMINAL.has(input.job.status)) && input.job.writerLeaseId && input.job.executionRunId
      && custody.lease?.leaseId === input.job.writerLeaseId && custody.lease?.executionRunId === input.job.executionRunId
      && ((custody.resolutionStatus === "ACTIVE" && custody.writerAuthority === "ACTIVE")
        || (custody.resolutionStatus === "FENCED" && custody.writerAuthority === "RELEASED" && custody.reason === "LEASE_RELEASED")));
    if (!predecessorLeaseClosed && !currentSuccessorLeaseMatches) return null;

    const decision = evaluateGoalContinuationSuccessorAuthorizationV1({
      authorization: rootAuthorization,
      now: input.now,
      existingSuccessorJobs: successorCount - 1,
      approvedRelativePaths: approvedPaths,
      requestedRelativePaths: requestedPaths,
      requiredCapabilities: [...new Set(lineage.dispatchPlan.flatMap(lane => lane.requiredCapabilities))],
      materialGate: lineage.dispatchPlan.some(lane => lane.materialGate),
      predecessorLeaseStatus: "RELEASED",
    });
    return decision.state === "AUTHORIZED" ? rootIntentId : null;
  } catch (error) {
    // Preserve this explicit non-retryable compatibility reason across the
    // successor verifier; do not disguise it as an identity mismatch.
    if (error instanceof CloudDomainError && error.code === WRITER_LEASE_LEDGER_ORDER_AMBIGUOUS) throw error;
    return null;
  }
}

/** Claim one pending job only for its exact active session, device, Intent and
 * current repository binding. The status update is a compare-and-set. */
export async function claimPendingEngineeringExecutionJob(input: {
  prisma: PrismaClient;
  organizationId: string;
  workspaceId: string;
  sessionId: string;
  deviceId: string;
  writerLeaseCustody?: WriterLeaseCustodyStore;
  now?: Date;
}): Promise<Record<string, unknown> | null> {
  const now = input.now ?? new Date();
  return input.prisma.$transaction(async rawTx => {
    const tx = rawTx as any;
    const session = await tx.controlSession.findUnique({ where: { id: input.sessionId } });
    if (!session || session.status !== "ACTIVE" || session.organizationId !== input.organizationId || session.workspaceId !== input.workspaceId || session.deviceId !== input.deviceId) {
      fail("EXECUTION_JOB_SESSION_MISMATCH", "the active Desktop session does not match the requested job claim", 403);
    }
    if (!session.projectRef || !session.currentGoalRepoBindingId) return null;
    if (!tx.goalRepoBinding?.findUnique) {
      fail("EXECUTION_JOB_BINDING_UNAVAILABLE", "the authoritative repository binding cannot be revalidated for this claim", 503);
    }
    const binding = await tx.goalRepoBinding.findUnique({ where: { id: session.currentGoalRepoBindingId } });
    if (!binding
      || binding.id !== session.currentGoalRepoBindingId
      || binding.organizationId !== input.organizationId
      || binding.workspaceId !== input.workspaceId
      || binding.sessionId !== session.id
      || binding.repositoryId !== session.repositoryId
      || binding.authorityRevision !== session.authorityRevision) return null;
    let job = await tx.engineeringExecutionJob.findFirst({
      where: {
        organizationId: input.organizationId,
        workspaceId: input.workspaceId,
        intentId: session.projectRef,
        targetDeviceId: input.deviceId,
        repositoryBindingId: session.currentGoalRepoBindingId,
        status: { in: ["PENDING", "CLAIMED"] },
      },
      orderBy: { createdAt: "asc" },
      include: { intentRevision: { select: { id: true, intentId: true, payload: true, payloadDigest: true } } },
    });
    if (job) {
      // Lock the exact row selected above. SKIP LOCKED may return no row if
      // another claimant owns it; never substitute a different unlocked Job.
      const locked = await tx.$queryRaw`SELECT "id" FROM "EngineeringExecutionJob" WHERE "id" = ${job.id}::uuid AND "organizationId" = ${input.organizationId}::uuid AND "workspaceId" = ${input.workspaceId}::uuid AND "targetDeviceId" = ${input.deviceId}::uuid AND "intentId" = ${session.projectRef} AND "repositoryBindingId" = ${session.currentGoalRepoBindingId}::uuid AND "status" IN ('PENDING', 'CLAIMED') FOR UPDATE SKIP LOCKED` as Array<{ id: string }>;
      if (locked.length !== 1 || locked[0]?.id !== job.id) return null;
      job = await tx.engineeringExecutionJob.findFirst({
        where: { id: job.id, organizationId: input.organizationId, workspaceId: input.workspaceId,
          intentId: session.projectRef, targetDeviceId: input.deviceId,
          repositoryBindingId: session.currentGoalRepoBindingId, status: { in: ["PENDING", "CLAIMED"] } },
        include: { intentRevision: { select: { id: true, intentId: true, payload: true, payloadDigest: true } } },
      });
      if (!job || job.id !== locked[0].id) return null;
    }
    let successorRootIntentId: string | null = null;
    if (!job && input.writerLeaseCustody && tx.engineeringExecutionJob?.findMany) {
      const successorCandidates = await tx.engineeringExecutionJob.findMany({
        where: {
          organizationId: input.organizationId,
          workspaceId: input.workspaceId,
          goalId: binding.goalId,
          goalVersionId: binding.goalVersionId,
          intentId: { not: session.projectRef },
          targetDeviceId: input.deviceId,
          repositoryBindingId: session.currentGoalRepoBindingId,
          status: { in: ["PENDING", "CLAIMED"] },
        },
        orderBy: { createdAt: "asc" },
        take: 64,
        include: { intentRevision: { select: { id: true, intentId: true, payload: true, payloadDigest: true } } },
      });
      for (const selected of successorCandidates) {
        const locked = await tx.$queryRaw`SELECT "id" FROM "EngineeringExecutionJob" WHERE "id" = ${selected.id}::uuid AND "organizationId" = ${input.organizationId}::uuid AND "workspaceId" = ${input.workspaceId}::uuid AND "goalId" = ${binding.goalId}::uuid AND "goalVersionId" = ${binding.goalVersionId}::uuid AND "targetDeviceId" = ${input.deviceId}::uuid AND "intentId" <> ${session.projectRef} AND "repositoryBindingId" = ${session.currentGoalRepoBindingId}::uuid AND "status" IN ('PENDING', 'CLAIMED') FOR UPDATE SKIP LOCKED` as Array<{ id: string }>;
        if (locked.length !== 1 || locked[0]?.id !== selected.id) continue;
        const candidate = await tx.engineeringExecutionJob.findFirst({
          where: { id: selected.id, organizationId: input.organizationId, workspaceId: input.workspaceId,
            goalId: binding.goalId, goalVersionId: binding.goalVersionId, intentId: { not: session.projectRef },
            targetDeviceId: input.deviceId, repositoryBindingId: session.currentGoalRepoBindingId,
            status: { in: ["PENDING", "CLAIMED"] } },
          include: { intentRevision: { select: { id: true, intentId: true, payload: true, payloadDigest: true } } },
        });
        if (!candidate || candidate.id !== locked[0].id) continue;
        if (candidate.repositoryId !== binding.repositoryId || candidate.goalId !== binding.goalId
          || candidate.goalVersionId !== binding.goalVersionId || !candidate.intentRevision
          || candidate.intentRevision.id !== candidate.intentRevisionId || candidate.intentRevision.intentId !== candidate.intentId) continue;
        const verifiedRoot = await verifyGoalContinuationSuccessorJobLineageV1({
          tx,
          organizationId: input.organizationId,
          workspaceId: input.workspaceId,
          session,
          binding,
          job: candidate,
          revision: candidate.intentRevision,
          writerLeaseCustody: createWriterLeaseLedgerReaderInTransaction(rawTx),
          now,
        });
        if (verifiedRoot === session.projectRef) {
          const payload = parseEngineeringIntentByVersion(candidate.intentRevision.payload);
          if (!isSuccessorWriterPlanRunnableByCompanion(payload)) return null;
          job = candidate;
          successorRootIntentId = verifiedRoot;
          break;
        }
      }
    }
    if (!job) return null;
    if (job.repositoryId !== binding.repositoryId
      || job.goalId !== binding.goalId
      || job.goalVersionId !== binding.goalVersionId) return null;
    const revision = job.intentRevision;
    if (!revision || revision.id !== job.intentRevisionId || revision.intentId !== job.intentId) return null;
    let persistedRequestedPaths: string[];
    try {
      const payload = parseEngineeringIntentByVersion(revision.payload);
      if (payload.intentId !== job.intentId
        || payload.revisionIdentity.revisionId !== job.intentRevisionId
        || engineeringIntentDigest(payload) !== revision.payloadDigest
        || !payload.requestedPaths) return null;
      persistedRequestedPaths = canonicalRequestedPaths(payload.requestedPaths);
    } catch {
      return null;
    }
    if (job.status === "CLAIMED") return { ...job, requestedPaths: persistedRequestedPaths, ...(successorRootIntentId ? { successorRootIntentId } : {}) };
    const claimed = await tx.engineeringExecutionJob.updateMany({
      where: { id: job.id, targetDeviceId: input.deviceId, status: "PENDING" },
      data: { status: "CLAIMED", claimedAt: now, updatedAt: now },
    });
    if (claimed.count !== 1) return null;
    return { ...job, status: "CLAIMED", claimedAt: now, requestedPaths: persistedRequestedPaths, ...(successorRootIntentId ? { successorRootIntentId } : {}) };
  }, { isolationLevel: Prisma.TransactionIsolationLevel.Serializable });
}

export interface ExecutionJobAdmissionBindingInput {
  organizationId: string;
  workspaceId: string;
  intentId: string;
  goalId: string;
  repositoryBindingId: string;
  deviceId: string;
  requestId: string;
  requestDigest: string;
  head: string;
  branch: string;
  executionRunId: string;
  writerLeaseId: string;
  now: Date;
}

function requireAdmissionIntentRevision(revision: any, input: {
  organizationId: string; workspaceId: string; intentId: string; revisionId?: string;
}): ReturnType<typeof parseEngineeringIntentByVersion> {
  if (!revision || revision.intentId !== input.intentId || revision.organizationId !== input.organizationId
    || revision.workspaceId !== input.workspaceId || (input.revisionId !== undefined && revision.id !== input.revisionId)) {
    fail("EXECUTION_JOB_INTENT_REVISION_MISMATCH", "the exact Intent revision is unavailable for Admission", 409);
  }
  let payload: ReturnType<typeof parseEngineeringIntentByVersion>;
  try { payload = parseEngineeringIntentByVersion(revision.payload); }
  catch { return fail("EXECUTION_JOB_INTENT_REVISION_MISMATCH", "the Intent revision payload is invalid", 409); }
  if (payload.intentId !== input.intentId || payload.revisionIdentity.revisionId !== revision.id
    || payload.revisionIdentity.revisionNumber !== revision.revisionNumber
    || engineeringIntentDigest(payload) !== revision.payloadDigest) {
    fail("EXECUTION_JOB_INTENT_REVISION_MISMATCH", "the Intent revision does not match its immutable payload digest", 409);
  }
  return payload;
}

/** Reserve the Job identity before the existing admission issues a lease or
 * Run. For a new root Job, return the immutable path ceiling for issuance. */
export async function assertEngineeringExecutionJobAdmissionEligible(
  txValue: unknown,
  input: Pick<ExecutionJobAdmissionBindingInput, "organizationId" | "workspaceId" | "intentId" | "goalId" | "repositoryBindingId" | "deviceId" | "requestId" | "requestDigest">
    & { sessionId: string; writerLeaseCustody: Pick<WriterLeaseCustodyStore, "listEvents">; now: Date },
): Promise<ReadonlySet<string> | undefined> {
  const tx = txValue as any;
  const session = await tx.controlSession?.findUnique?.({ where: { id: input.sessionId } });
  if (!session || session.status !== "ACTIVE" || session.organizationId !== input.organizationId || session.workspaceId !== input.workspaceId
    || session.deviceId !== input.deviceId || session.currentGoalRepoBindingId !== input.repositoryBindingId) {
    fail("EXECUTION_JOB_SESSION_MISMATCH", "the current Session no longer matches Admission", 409);
  }
  if (!tx.engineeringExecutionJob?.findUnique) {
    fail("EXECUTION_JOB_PERSISTENCE_UNAVAILABLE", "authoritative Job readback is required for Admission", 503);
  }
  await tx.$queryRaw`SELECT "id" FROM "EngineeringExecutionJob" WHERE "intentId" = ${input.intentId} AND "organizationId" = ${input.organizationId}::uuid AND "workspaceId" = ${input.workspaceId}::uuid FOR UPDATE`;
  const job = await tx.engineeringExecutionJob.findUnique({ where: { intentId: input.intentId } });
  if (!job) {
    // Legacy admission can exist without a Job, but a child Intent may never
    // use that compatibility path to bypass successor lineage verification.
    if (session?.projectRef && session.projectRef !== input.intentId) {
      fail("EXECUTION_JOB_SUCCESSOR_LINEAGE_REJECTED", "a non-root Intent requires its exact authorized successor Job", 403);
    }
    if (!tx.engineeringIntent?.findUnique || !tx.engineeringIntentRevision?.findUnique) {
      fail("EXECUTION_JOB_INTENT_REVISION_UNAVAILABLE", "the legacy admission Intent cannot be verified", 503);
    }
    await tx.$queryRaw`SELECT "id" FROM "EngineeringIntent" WHERE "id" = ${input.intentId} AND "organizationId" = ${input.organizationId}::uuid AND "workspaceId" = ${input.workspaceId}::uuid FOR UPDATE`;
    const intent = await tx.engineeringIntent.findUnique({ where: { id: input.intentId } });
    if (!intent || intent.id !== input.intentId || intent.organizationId !== input.organizationId || intent.workspaceId !== input.workspaceId
      || intent.goalId !== input.goalId || intent.currentState !== "INTENT_READY" || !Number.isSafeInteger(intent.currentRevision)) {
      fail("EXECUTION_JOB_INTENT_REVISION_MISMATCH", "the legacy admission Intent is not the current ready Goal Intent", 409);
    }
    const revision = await tx.engineeringIntentRevision.findUnique({ where: { intentId_revisionNumber: { intentId: input.intentId, revisionNumber: intent.currentRevision } } });
    const payload = requireAdmissionIntentRevision(revision, input);
    if (payload.revisionIdentity.revisionNumber !== intent.currentRevision) {
      fail("EXECUTION_JOB_INTENT_REVISION_MISMATCH", "the legacy admission Intent revision is stale", 409);
    }
    if (payload.version === 3 && payload.successorV1) {
      fail("EXECUTION_JOB_SUCCESSOR_LINEAGE_REJECTED", "a successor Intent requires its exact authorized Job", 403);
    }
    return;
  }
  if (job.organizationId !== input.organizationId || job.workspaceId !== input.workspaceId || job.goalId !== input.goalId || job.repositoryBindingId !== input.repositoryBindingId || job.targetDeviceId !== input.deviceId) {
    fail("EXECUTION_JOB_ADMISSION_BINDING_MISMATCH", "the claimed job does not match the signed admission identity", 409);
  }
  if (!tx.engineeringIntentRevision?.findUnique) {
    fail("EXECUTION_JOB_INTENT_REVISION_UNAVAILABLE", "the admitted Job Intent revision cannot be verified", 503);
  }
  const revision = await tx.engineeringIntentRevision.findUnique({ where: { id: job.intentRevisionId } });
  const payload = requireAdmissionIntentRevision(revision, { ...input, revisionId: job.intentRevisionId });
  const isSuccessorIntent = payload.version === 3 && payload.successorV1 !== undefined;
  if (isSuccessorIntent && !isSuccessorWriterPlanRunnableByCompanion(payload)) {
    fail("SUCCESSOR_EXECUTION_PLAN_UNSUPPORTED", "the successor plan includes work outside the currently verified Companion Writer slice", 409);
  }
  if (job.executionRunId !== null) {
    if (job.status === "RUNNING" && job.repositoryObservationId === input.requestId && job.repositoryObservationDigest === input.requestDigest) {
      if (isSuccessorIntent) {
        const binding = await tx.goalRepoBinding.findUnique({ where: { id: input.repositoryBindingId } });
        const rootIntentId = await verifyGoalContinuationSuccessorJobLineageV1({ tx, organizationId: input.organizationId,
          workspaceId: input.workspaceId, session, binding, job, revision, writerLeaseCustody: input.writerLeaseCustody, now: input.now });
        if (rootIntentId !== session.projectRef) fail("EXECUTION_JOB_SUCCESSOR_LINEAGE_REJECTED", "the running successor Job no longer matches the authorized root Goal", 403);
      }
      return;
    }
    fail("EXECUTION_JOB_RUN_REBIND_REJECTED", "an execution job already has its one Run identity", 409);
  }
  // The claim is bound to an immutable Intent revision. Recheck that it is
  // still the current READY revision inside the Admission transaction so a
  // stale Job cannot acquire a new Run/WriterLease after the Intent changes.
  if (!tx.engineeringIntent?.findUnique || !tx.engineeringIntentRevision?.findUnique) {
    fail("EXECUTION_JOB_INTENT_REVISION_UNAVAILABLE", "authoritative Intent revision readback is required for Admission", 503);
  }
  await tx.$queryRaw`SELECT "id" FROM "EngineeringIntent" WHERE "id" = ${job.intentId} AND "organizationId" = ${input.organizationId}::uuid AND "workspaceId" = ${input.workspaceId}::uuid FOR UPDATE`;
  const intent = await tx.engineeringIntent.findUnique({ where: { id: job.intentId } });
  if (!intent || intent.id !== input.intentId || intent.organizationId !== input.organizationId || intent.workspaceId !== input.workspaceId
    || intent.goalId !== input.goalId || intent.currentState !== "INTENT_READY" || !revision
    || revision.id !== job.intentRevisionId || revision.intentId !== job.intentId
    || revision.organizationId !== input.organizationId || revision.workspaceId !== input.workspaceId
    || revision.revisionNumber !== intent.currentRevision) {
    fail("EXECUTION_JOB_INTENT_REVISION_MISMATCH", "the claimed Job must reference the current READY Intent revision", 409);
  }
  if (isSuccessorIntent || session.projectRef !== input.intentId) {
    const binding = await tx.goalRepoBinding.findUnique({ where: { id: input.repositoryBindingId } });
    const successorRootIntentId = await verifyGoalContinuationSuccessorJobLineageV1({
      tx,
      organizationId: input.organizationId,
      workspaceId: input.workspaceId,
      session,
      binding,
      job,
      revision,
      writerLeaseCustody: input.writerLeaseCustody,
      now: input.now,
    });
    if (!successorRootIntentId || successorRootIntentId !== session.projectRef) {
      fail("EXECUTION_JOB_SUCCESSOR_LINEAGE_REJECTED", "the claimed Intent is not authorized under this Session projectRef", 403);
    }
  }
  if (job.status !== "CLAIMED") fail("EXECUTION_JOB_NOT_CLAIMED", "Execution Admission requires the target job to be claimed by its Desktop", 409);
  return session.projectRef === input.intentId && !isSuccessorIntent
    ? new Set(canonicalRequestedPaths(payload.requestedPaths ?? []))
    : undefined;
}

/** Bind the existing admission's Run, repository observation and WriterLease
 * to the claimed Job exactly once, inside the admission database transaction. */
export async function bindEngineeringExecutionJobToAdmission(txValue: unknown, input: ExecutionJobAdmissionBindingInput): Promise<string | null> {
  const tx = txValue as any;
  if (!tx.engineeringExecutionJob?.findUnique) return null;
  await tx.$queryRaw`SELECT "id" FROM "EngineeringExecutionJob" WHERE "intentId" = ${input.intentId} AND "organizationId" = ${input.organizationId}::uuid AND "workspaceId" = ${input.workspaceId}::uuid FOR UPDATE`;
  const job = await tx.engineeringExecutionJob.findUnique({ where: { intentId: input.intentId } });
  if (!job) return null; // Existing direct admissions without a Workify Job remain supported.
  if (job.organizationId !== input.organizationId || job.workspaceId !== input.workspaceId || job.goalId !== input.goalId || job.repositoryBindingId !== input.repositoryBindingId || job.targetDeviceId !== input.deviceId) {
    fail("EXECUTION_JOB_ADMISSION_BINDING_MISMATCH", "the claimed job does not match the signed admission identity", 409);
  }
  if (job.executionRunId !== null) {
    if (job.executionRunId === input.executionRunId && job.status === "RUNNING" && job.repositoryObservationId === input.requestId && job.repositoryObservationDigest === input.requestDigest && job.writerLeaseId === input.writerLeaseId) return job.id;
    fail("EXECUTION_JOB_RUN_REBIND_REJECTED", "an execution job's Run identity has already been issued and cannot be changed", 409);
  }
  if (job.status !== "CLAIMED") fail("EXECUTION_JOB_NOT_CLAIMED", "Execution Admission requires the target job to be claimed by its Desktop", 409);
  const updated = await tx.engineeringExecutionJob.updateMany({
    where: { id: job.id, status: "CLAIMED", executionRunId: null, targetDeviceId: input.deviceId },
    data: {
      executionRunId: input.executionRunId,
      status: "RUNNING",
      repositoryObservationId: input.requestId,
      repositoryObservationDigest: input.requestDigest,
      repositoryObservationHead: input.head.toLowerCase(),
      repositoryObservationBranch: input.branch,
      writerLeaseId: input.writerLeaseId,
      startedAt: input.now,
      updatedAt: input.now,
    },
  });
  if (updated.count !== 1) fail("EXECUTION_JOB_RUN_REBIND_REJECTED", "the claimed job changed before its first Run identity could be bound", 409);
  return job.id;
}

export interface EngineeringExecutionTerminalResultInput {
  jobId: string;
  organizationId: string;
  workspaceId: string;
  deviceId: string;
  repositoryBindingId: string;
  executionRunId: string;
  writerLeaseId: string;
  status: "COMPLETED" | "FAILED" | "INTERRUPTED" | "CANCELLED";
  finalHead: string;
  changedPaths?: readonly string[];
  changedPathsDigest: string;
  terminalProofDigest: string;
  candidateContentDigest?: string;
  testSummary: string | null;
  buildSummary: string | null;
  failureReason: string | null;
}

/** Persist terminal Job facts only after matching the exact verified
 * WriterLease terminal record. A terminal record preserves the active lease
 * for candidate commit/push/integration; release is a later transition. */
export async function persistEngineeringExecutionTerminalResult(input: {
  prisma: PrismaClient;
  writerLeaseCustody: WriterLeaseCustodyStore;
  result: EngineeringExecutionTerminalResultInput;
  now?: Date;
}): Promise<Record<string, unknown>> {
  const { result } = input;
  if (!DIGEST.test(result.changedPathsDigest) || !DIGEST.test(result.terminalProofDigest) || !HEAD.test(result.finalHead)
    || (result.candidateContentDigest !== undefined && !DIGEST.test(result.candidateContentDigest))) fail("EXECUTION_JOB_TERMINAL_PROOF_INVALID", "the terminal result does not contain valid proof digests and final HEAD", 400);
  if (result.changedPaths && result.changedPaths.some(path => typeof path !== "string" || path.length < 1 || path.length > 512 || path.startsWith("/") || path.split("/").some(part => part === ".." || part === "."))) fail("EXECUTION_JOB_TERMINAL_PROOF_INVALID", "changed paths are invalid", 400);
  if (result.changedPaths !== undefined
    && computePayloadDigest({ changedPaths: [...result.changedPaths].sort() }) !== result.changedPathsDigest) {
    fail("EXECUTION_JOB_TERMINAL_PROOF_INVALID", "changed paths do not match their terminal digest", 400);
  }

  const scope = { organizationId: result.organizationId, workspaceId: result.workspaceId, repositoryBindingId: result.repositoryBindingId };
  const events = await input.writerLeaseCustody.listEvents(scope);
  const terminalEvent = events.find(event => (event.action === "WRITER_LEASE_TERMINAL_RECORDED" || event.action === "WRITER_LEASE_RELEASED")
    && event.lease?.leaseId === result.writerLeaseId
    && event.lease?.executionRunId === result.executionRunId
    && event.terminal?.terminalProofDigest === result.terminalProofDigest
    && event.terminal?.canonicalHead?.toLowerCase() === result.finalHead.toLowerCase()
    && event.terminal?.changedPathsDigest === result.changedPathsDigest
    && event.terminal?.executionStatus?.toUpperCase() === result.status
    && (event.terminal?.testSummary ?? null) === result.testSummary
    && (event.terminal?.buildSummary ?? null) === result.buildSummary
    && (event.terminal?.candidateContentDigest ?? null) === (result.candidateContentDigest ?? null));
  if (!terminalEvent) fail("EXECUTION_JOB_TERMINAL_PROOF_UNPROVEN", "the requested result has no matching immutable WriterLease terminal record", 409);
  if (terminalEvent.action === "WRITER_LEASE_TERMINAL_RECORDED") {
    const custody = await readWriterLeaseCustody(input.writerLeaseCustody, scope, (input.now ?? new Date()).getTime());
    if (custody.resolutionStatus !== "ACTIVE" || custody.writerAuthority !== "ACTIVE"
      || !custody.lease || custody.lease.leaseId !== result.writerLeaseId
      || custody.lease.executionRunId !== result.executionRunId
      || custody.lease.repositoryBindingId !== result.repositoryBindingId
      || custody.lease.ownerId !== result.deviceId
      || custody.lease.epoch !== terminalEvent.lease.epoch
      || custody.lease.fencingToken !== terminalEvent.lease.fencingToken
      || custody.currentEpoch !== terminalEvent.lease.epoch
      || custody.currentFencingToken !== terminalEvent.lease.fencingToken) {
      fail("EXECUTION_JOB_TERMINAL_WRITER_NOT_ACTIVE", "terminal result persistence requires the exact unexpired active WriterLease", 409);
    }
  }
  const terminalAt = new Date(terminalEvent.terminal!.terminalAt);

  return input.prisma.$transaction(async rawTx => {
    const tx = rawTx as any;
    await tx.$queryRaw`SELECT "id" FROM "EngineeringExecutionJob" WHERE "id" = ${result.jobId}::uuid FOR UPDATE`;
    const job = await tx.engineeringExecutionJob.findUnique({ where: { id: result.jobId } });
    if (!job || job.organizationId !== result.organizationId || job.workspaceId !== result.workspaceId || job.targetDeviceId !== result.deviceId || job.repositoryBindingId !== result.repositoryBindingId || job.writerLeaseId !== result.writerLeaseId || job.executionRunId !== result.executionRunId) {
      fail("EXECUTION_JOB_RESULT_IDENTITY_MISMATCH", "the terminal result does not match one authoritative Job, Run, Device and WriterLease", 409);
    }
    const terminalResult = {
      jobId: job.id,
      executionRunId: result.executionRunId,
      deviceId: result.deviceId,
      repositoryId: job.repositoryId,
      repositoryBindingId: result.repositoryBindingId,
      status: result.status,
      finalHead: result.finalHead.toLowerCase(),
      changedPaths: result.changedPaths ?? null,
      changedPathsDigest: result.changedPathsDigest,
      testSummary: result.testSummary,
      buildSummary: result.buildSummary,
      failureReason: result.failureReason,
      terminalProofDigest: result.terminalProofDigest,
      ...(result.candidateContentDigest !== undefined ? { candidateContentDigest: result.candidateContentDigest.toLowerCase() } : {}),
      // The durable Job constraint reserves this reference namespace for the
      // terminal/release proof pair; terminalAt may be recorded before the
      // later release event, but the identity remains stable across both.
      evidenceReference: `writer-lease-release:${result.writerLeaseId}:${result.terminalProofDigest}`,
      terminalAt: terminalAt.toISOString(),
    };
    if (job.terminalResult !== null) {
      if (sameTerminalResult(job.terminalResult, terminalResult) && job.status === result.status) return job;
      fail("EXECUTION_JOB_TERMINAL_RESULT_CONFLICT", "the authoritative terminal result is immutable", 409);
    }
    if (job.status !== "RUNNING" || !TERMINAL.has(result.status)) fail("EXECUTION_JOB_TERMINAL_STATE_INVALID", "only the active Run may receive its first terminal result", 409);
    if (terminalAt.getTime() < new Date(job.startedAt).getTime() || terminalAt.getTime() > (input.now ?? new Date()).getTime()) fail("EXECUTION_JOB_TERMINAL_PROOF_INVALID", "terminalAt is outside the admitted execution interval", 409);
    const updated = await tx.engineeringExecutionJob.updateMany({
      where: { id: job.id, executionRunId: result.executionRunId, writerLeaseId: result.writerLeaseId, status: "RUNNING", terminalResult: { equals: Prisma.DbNull } },
      data: { status: result.status, terminalAt, terminalResult, updatedAt: input.now ?? new Date() },
    });
    if (updated.count !== 1) fail("EXECUTION_JOB_TERMINAL_RESULT_CONFLICT", "the Job changed before the terminal result could be stored", 409);
    return { ...job, status: result.status, terminalAt, terminalResult };
  }, { isolationLevel: Prisma.TransactionIsolationLevel.Serializable });
}
