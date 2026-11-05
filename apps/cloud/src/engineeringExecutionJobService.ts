import { randomUUID } from "node:crypto";
import { Prisma, type PrismaClient } from "@prisma/client";
import { engineeringIntentDigest, parseEngineeringIntentByVersion } from "@planloop/shared-contracts";
import { CloudDomainError } from "./errors.js";
import { readWriterLeaseCustody, type WriterLeaseCustodyStore } from "./writerLeaseRecoveryService.js";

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
    && expectedKeys.every(key => canonicalJson(existing[key]) === canonicalJson(expected[key]));
}

/** PostgreSQL jsonb preserves values but not object-key order. */
function canonicalJson(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(",")}]`;
  if (value && typeof value === "object") {
    const entries = Object.entries(value as Record<string, unknown>)
      .filter(([, item]) => item !== undefined)
      .sort(([left], [right]) => left.localeCompare(right));
    return `{${entries.map(([key, item]) => `${JSON.stringify(key)}:${canonicalJson(item)}`).join(",")}}`;
  }
  return JSON.stringify(value) ?? "null";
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
      projectRef: input.intentId,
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
      session.projectRef !== input.intentId ||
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

/** Claim one pending job only for its exact active session, device, Intent and
 * current repository binding. The status update is a compare-and-set. */
export async function claimPendingEngineeringExecutionJob(input: {
  prisma: PrismaClient;
  organizationId: string;
  workspaceId: string;
  sessionId: string;
  deviceId: string;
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
    await tx.$queryRaw`SELECT "id" FROM "EngineeringExecutionJob" WHERE "targetDeviceId" = ${input.deviceId}::uuid AND "intentId" = ${session.projectRef} AND "repositoryBindingId" = ${session.currentGoalRepoBindingId}::uuid AND "status" IN ('PENDING', 'CLAIMED') ORDER BY "createdAt" ASC LIMIT 1 FOR UPDATE SKIP LOCKED`;
    const job = await tx.engineeringExecutionJob.findFirst({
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
    if (job.status === "CLAIMED") return { ...job, requestedPaths: persistedRequestedPaths };
    const claimed = await tx.engineeringExecutionJob.updateMany({
      where: { id: job.id, targetDeviceId: input.deviceId, status: "PENDING" },
      data: { status: "CLAIMED", claimedAt: now, updatedAt: now },
    });
    if (claimed.count !== 1) return null;
    return { ...job, status: "CLAIMED", claimedAt: now, requestedPaths: persistedRequestedPaths };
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

/** Reserve the Job identity before the existing admission issues a lease or
 * executionRunId, so a second request cannot create a parallel Run. */
export async function assertEngineeringExecutionJobAdmissionEligible(
  txValue: unknown,
  input: Pick<ExecutionJobAdmissionBindingInput, "organizationId" | "workspaceId" | "intentId" | "goalId" | "repositoryBindingId" | "deviceId" | "requestId" | "requestDigest">,
): Promise<void> {
  const tx = txValue as any;
  if (!tx.engineeringExecutionJob?.findUnique) return;
  await tx.$queryRaw`SELECT "id" FROM "EngineeringExecutionJob" WHERE "intentId" = ${input.intentId} AND "organizationId" = ${input.organizationId}::uuid AND "workspaceId" = ${input.workspaceId}::uuid FOR UPDATE`;
  const job = await tx.engineeringExecutionJob.findUnique({ where: { intentId: input.intentId } });
  if (!job) return;
  if (job.organizationId !== input.organizationId || job.workspaceId !== input.workspaceId || job.goalId !== input.goalId || job.repositoryBindingId !== input.repositoryBindingId || job.targetDeviceId !== input.deviceId) {
    fail("EXECUTION_JOB_ADMISSION_BINDING_MISMATCH", "the claimed job does not match the signed admission identity", 409);
  }
  if (job.executionRunId !== null) {
    if (job.status === "RUNNING" && job.repositoryObservationId === input.requestId && job.repositoryObservationDigest === input.requestDigest) return;
    fail("EXECUTION_JOB_RUN_REBIND_REJECTED", "an execution job already has its one Run identity", 409);
  }
  if (job.status !== "CLAIMED") fail("EXECUTION_JOB_NOT_CLAIMED", "Execution Admission requires the target job to be claimed by its Desktop", 409);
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
  workspaceObservation?: {
    branchRef?: string | null;
    worktreeStatusDigest?: string | null;
    worktreeState: "CLEAN" | "DIRTY" | "UNKNOWN";
    indexState: "EMPTY" | "CONTAMINATED" | "UNKNOWN";
    currentHead: string;
    workspaceIdentity?: { pathDigest: string; device: string; inode: string } | null;
  };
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
  if (result.workspaceObservation !== undefined) {
    const observation = result.workspaceObservation;
    const identity = observation.workspaceIdentity;
    if (observation.branchRef !== undefined && observation.branchRef !== null && (typeof observation.branchRef !== "string" || !/^[A-Za-z0-9._/-]{1,255}$/u.test(observation.branchRef))
      || observation.worktreeStatusDigest !== undefined && observation.worktreeStatusDigest !== null && !DIGEST.test(observation.worktreeStatusDigest)
      || !HEAD.test(observation.currentHead) || observation.currentHead.toLowerCase() !== result.finalHead.toLowerCase()
      || identity !== undefined && identity !== null && (!DIGEST.test(identity.pathDigest) || !/^\d{1,32}$/u.test(identity.device) || !/^[1-9]\d{0,31}$/u.test(identity.inode))) {
      fail("EXECUTION_JOB_TERMINAL_PROOF_INVALID", "the terminal workspace observation is malformed or does not match final HEAD", 400);
    }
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
      ...(result.workspaceObservation !== undefined ? { workspaceObservation: result.workspaceObservation } : {}),
      ...(result.candidateContentDigest !== undefined ? { candidateContentDigest: result.candidateContentDigest.toLowerCase() } : {}),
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
      where: {
        id: job.id,
        executionRunId: result.executionRunId,
        writerLeaseId: result.writerLeaseId,
        status: "RUNNING",
        terminalResult: { equals: Prisma.DbNull },
      },
      data: { status: result.status, terminalAt, terminalResult, updatedAt: input.now ?? new Date() },
    });
    if (updated.count !== 1) fail("EXECUTION_JOB_TERMINAL_RESULT_CONFLICT", "the Job changed before the terminal result could be stored", 409);
    return { ...job, status: result.status, terminalAt, terminalResult };
  }, { isolationLevel: Prisma.TransactionIsolationLevel.Serializable });
}
