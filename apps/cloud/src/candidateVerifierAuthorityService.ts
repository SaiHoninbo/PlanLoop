import { PrismaClient } from "@prisma/client";
import { parseGoalContractPayloadByVersion, canonicalGoalVersionBytes, projectGoalV2ExecutableVerification } from "@planloop/shared-contracts";
import { createHash } from "node:crypto";
import type { WriterLeaseCustodyStore } from "./writerLeaseRecoveryService.js";
import { readAuthoritativeGoalRepoBindingInTransaction } from "./goalBindingService.js";
import { CloudDomainError } from "./errors.js";

/** Read-only composition of existing binding, immutable contract, Job result,
 * and WriterLease terminal authority. No verifier or evidence authority is
 * created here; V1/V2 binding response shapes remain frozen. */
export async function readCandidateVerifierAuthority(
  prisma: PrismaClient,
  writerLeaseCustody: WriterLeaseCustodyStore,
  input: { sessionId: string; jobId: string; executionRunId: string },
) {
  return prisma.$transaction(raw => readCandidateVerifierAuthorityInTransaction(raw, writerLeaseCustody, input), { isolationLevel: "Serializable" });
}

/** Producer uses this same join inside its write transaction and ledger lock. */
export async function readCandidateVerifierAuthorityInTransaction(
  tx: any,
  writerLeaseCustody: Pick<WriterLeaseCustodyStore, "listEvents">,
  input: { sessionId: string; jobId: string; executionRunId: string },
) {
  return readTerminalAuthorityInTransaction(tx, writerLeaseCustody, input, true);
}

/** The successor planner needs terminal provenance even when the Goal has no
 * executable verifier binding. An empty verification list grants no verifier
 * capability and cannot establish that any evidence is reusable. */
export async function readGoalContinuationTerminalAuthorityInTransaction(
  tx: any,
  writerLeaseCustody: Pick<WriterLeaseCustodyStore, "listEvents">,
  input: { sessionId: string; jobId: string; executionRunId: string },
) {
  return readTerminalAuthorityInTransaction(tx, writerLeaseCustody, input, false);
}

async function readTerminalAuthorityInTransaction(
  tx: any,
  writerLeaseCustody: Pick<WriterLeaseCustodyStore, "listEvents">,
  input: { sessionId: string; jobId: string; executionRunId: string },
  requireExecutableVerifier: boolean,
) {
    const readback = await readAuthoritativeGoalRepoBindingInTransaction(tx, input.sessionId, 2);
    if (!("status" in readback.goal) || readback.goal.status !== "ACTIVE" || readback.goal.planloopDisposition !== null) reject();
    const [session, version, job] = await Promise.all([
      tx.controlSession.findUnique({ where: { id: input.sessionId } }),
      tx.goalVersion.findUnique({ where: { id: readback.goalVersion.goalVersionId } }),
      tx.engineeringExecutionJob.findUnique({ where: { id: input.jobId } }),
    ]);
    if (!session || !job || job.id !== input.jobId || job.status !== "COMPLETED"
      || job.organizationId !== readback.goal.organizationId || job.workspaceId !== readback.goal.workspaceId
      || job.goalId !== readback.goal.goalId || job.goalVersionId !== readback.goalVersion.goalVersionId
      || job.repositoryId !== readback.binding.repositoryId
      || job.repositoryBindingId !== readback.binding.bindingId || job.targetDeviceId !== session.deviceId
      || job.executionRunId !== input.executionRunId || !job.writerLeaseId
      || session.currentGoalRepoBindingId !== readback.binding.bindingId
      || session.authorityRevision !== readback.binding.authorityRevision) reject();
    const contractSchemaVersion = version?.contractSchemaVersion;
    if (contractSchemaVersion !== 1 && contractSchemaVersion !== 2) unavailable();
    const payload = parseGoalContractPayloadByVersion(version.contractPayload, contractSchemaVersion);
    if (createHash("sha256").update(canonicalGoalVersionBytes(payload, contractSchemaVersion)).digest("hex") !== readback.goalVersion.contractDigest) reject();
    // An obligation or TEST class alone never selects a verifier. V2 must
    // carry an explicit binding inside the immutable, digest-bound contract.
    const executable = "acceptanceCriteria" in payload
      ? { verificationCriteria: payload.acceptanceCriteria }
      : projectGoalV2ExecutableVerification(payload);
    if (!executable && requireExecutableVerifier) unavailable();
    const terminal = job.terminalResult;
    if (!terminal || terminal.status !== "COMPLETED" || terminal.jobId !== job.id
      || terminal.executionRunId !== job.executionRunId || terminal.deviceId !== session.deviceId
      || terminal.repositoryId !== job.repositoryId || terminal.repositoryBindingId !== job.repositoryBindingId
      || !digest(terminal.candidateContentDigest) || !digest(terminal.terminalProofDigest) || !digest(terminal.changedPathsDigest)
      || typeof terminal.finalHead !== "string" || !/^(?:[a-f0-9]{40}|[a-f0-9]{64})$/i.test(terminal.finalHead)) reject();
    const events = await writerLeaseCustody.listEvents({
      organizationId: job.organizationId, workspaceId: job.workspaceId, repositoryBindingId: job.repositoryBindingId,
    });
    const event = events.find(e => e.lease && e.terminal
      && ["WRITER_LEASE_TERMINAL_RECORDED", "WRITER_LEASE_RELEASED"].includes(e.action)
      && e.organizationId === job.organizationId && e.workspaceId === job.workspaceId
      && e.repositoryBindingId === job.repositoryBindingId
      && e.lease?.leaseId === job.writerLeaseId && e.lease.executionRunId === job.executionRunId
      && e.lease.repositoryBindingId === job.repositoryBindingId && e.lease.ownerId === session.deviceId
      && e.terminal?.terminalProofDigest === terminal.terminalProofDigest
      && e.terminal.candidateContentDigest === terminal.candidateContentDigest
      && e.terminal.changedPathsDigest === terminal.changedPathsDigest
      && e.terminal.canonicalHead?.toLowerCase() === terminal.finalHead?.toLowerCase()
      && e.terminal.executionStatus?.toUpperCase() === "COMPLETED");
    if (!event?.lease || event.lease.expectedHead.toLowerCase() !== terminal.finalHead.toLowerCase()) reject();
    return {
      schemaVersion: 1, organizationId: job.organizationId, workspaceId: job.workspaceId,
      sessionId: session.id, membershipId: session.membershipId, deviceId: session.deviceId,
      goalId: readback.goal.goalId, goalVersionId: readback.goalVersion.goalVersionId,
      repositoryId: job.repositoryId, repositoryBindingId: job.repositoryBindingId,
      authorityRevision: readback.binding.authorityRevision,
      canonicalRemoteIdentity: readback.binding.canonicalRemoteIdentity, branch: readback.binding.branch,
      baselineCommit: event.lease.expectedHead.toLowerCase(), jobId: job.id, executionRunId: job.executionRunId,
      writerLeaseId: event.lease.leaseId, writerEpoch: event.lease.epoch, writerFencingToken: event.lease.fencingToken,
      allowedRelativePaths: event.lease.allowedRelativePaths,
      terminalProofDigest: terminal.terminalProofDigest, changedPathsDigest: terminal.changedPathsDigest,
      candidateContentDigest: terminal.candidateContentDigest,
      contractDigest: readback.goalVersion.contractDigest, contractSchemaVersion,
      // Internal route input for the same post-write observation/compiler path.
      // buildCloudApp removes this before serializing the authority response.
      goalContractPayload: payload,
      ...(executable ?? { verificationCriteria: [] }),
    };
}

function digest(value: unknown): value is string { return typeof value === "string" && /^[a-f0-9]{64}$/.test(value); }
function unavailable(): never { throw new CloudDomainError("CANDIDATE_VERIFIER_CONTRACT_UNAVAILABLE", "this GoalVersion has no explicit supported executable verification binding", 409); }
function reject(): never { throw new CloudDomainError("CANDIDATE_VERIFIER_AUTHORITY_MISMATCH", "the candidate does not match the current Goal, binding, Job and immutable WriterLease terminal authority", 409); }
