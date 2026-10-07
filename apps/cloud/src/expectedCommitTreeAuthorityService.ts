import { createHash, randomUUID } from "node:crypto";
import type { PrismaClient } from "@prisma/client";
import type { GoalGitCustodyObservationV1Facts } from "@planloop/shared-contracts";
import { CloudDomainError } from "./errors.js";

type Db = PrismaClient & Record<string, any>;
type JsonRecord = Record<string, any>;

const OID = /^(?:[a-f0-9]{40}|[a-f0-9]{64})$/i;
const SHA256 = /^[a-f0-9]{64}$/i;

function reject(code: string, message: string, status = 409): never {
  throw new CloudDomainError(code, message, status);
}

function isRecord(value: unknown): value is JsonRecord {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}

function sha256(value: Uint8Array): string {
  return createHash("sha256").update(value).digest("hex");
}

/**
 * Read the single immutable expected-tree record for an exact execution run.
 * Missing model support is treated as unavailable, never as proof.
 */
export async function readExpectedCommitTreeAuthority(
  prisma: PrismaClient,
  input: { jobId: string; executionRunId: string },
): Promise<JsonRecord | null> {
  const model = (prisma as Db).expectedCommitTreeAuthority;
  if (!model?.findUnique) return null;
  const row = await model.findUnique({ where: { jobId_executionRunId: input } });
  return isRecord(row) ? row : null;
}

/**
 * Match the persisted Cloud record to the exact signed observation. This does
 * not promote the device report into an expected value: the expected OID must
 * already exist in the immutable Cloud row before a post-commit comparison.
 */
export function expectedCommitTreeAuthorityMatchesFacts(
  authority: unknown,
  facts: GoalGitCustodyObservationV1Facts,
  writerLease: { leaseId: string; epoch: number; fencingToken: number } | undefined,
  acceptedAuthorityId: string,
): authority is JsonRecord {
  if (!isRecord(authority) || !acceptedAuthorityId) return false;
  const row = authority;
  const observation = facts.observation;
  return row.schemaVersion === 1
    && row.organizationId === facts.organizationId
    && row.workspaceId === facts.workspaceId
    && row.goalId === facts.goalId
    && row.goalVersionId === facts.goalVersionId
    && row.repositoryBindingId === facts.repositoryBindingId
    && row.repositoryId === facts.repositoryId
    && row.deviceId === facts.deviceId
    && row.acceptedCandidateEscrowAuthorityId === acceptedAuthorityId
    && row.jobId === facts.engineeringExecutionJobId
    && row.executionRunId === facts.executionRunId
    && typeof row.acceptedCandidateEscrowAuthorityId === "string"
    && row.writerLeaseId === facts.writerLeaseId
    && Number.isSafeInteger(row.writerEpoch) && row.writerEpoch > 0
    && Number.isSafeInteger(row.writerFencingToken) && row.writerFencingToken > 0
    && (!writerLease || (row.writerLeaseId === writerLease.leaseId
      && row.writerEpoch === writerLease.epoch
      && row.writerFencingToken === writerLease.fencingToken))
    && row.terminalProofDigest === facts.terminalProofDigest
    && row.candidateContentDigest === observation.currentCandidateBytesDigest
    && row.custodyRevision === facts.custodyRevision
    && row.baselineCommit === facts.baselineCommit
    && row.expectedCommitTreeOid === facts.expectedCommitTreeOid
    && row.acceptedEscrowDigest === facts.escrowDigest
    && row.acceptedDiffSha256 === facts.diffSha256
    && row.changedPathsDigest === facts.changedPathsDigest
    && typeof row.eligibilityDecisionDigest === "string" && SHA256.test(row.eligibilityDecisionDigest)
    && typeof row.requestDigest === "string" && SHA256.test(row.requestDigest)
    && typeof row.idempotencyKey === "string" && row.idempotencyKey.length > 0
    && typeof row.auditEventId === "string"
    && typeof row.expectedCommitTreeOid === "string" && OID.test(row.expectedCommitTreeOid);
}

export async function persistExpectedCommitTreeAuthority(
  prisma: PrismaClient,
  input: {
    facts: GoalGitCustodyObservationV1Facts;
    acceptedAuthority: JsonRecord;
    writerLease: { leaseId: string; epoch: number; fencingToken: number };
    eligibilityDecisionDigest: string;
    requestDigest: string;
    observedAt: Date;
  },
): Promise<void> {
  const facts = input.facts;
  const observation = facts.observation;
  const db = prisma as Db;
  if (!OID.test(facts.expectedCommitTreeOid)
    || !SHA256.test(input.eligibilityDecisionDigest)
    || !SHA256.test(input.requestDigest)
    || !Number.isSafeInteger(input.writerLease.epoch) || input.writerLease.epoch < 1
    || !Number.isSafeInteger(input.writerLease.fencingToken) || input.writerLease.fencingToken < 1
    || observation.committedSha !== null || observation.commitTree !== null || observation.expectedParent !== null
    || observation.currentHead !== facts.baselineCommit || observation.canonicalHead !== facts.baselineCommit
    || observation.indexState !== "EMPTY" || observation.worktreeState !== "DIRTY"
    || observation.uniqueCommits.length !== 0
    || input.acceptedAuthority.jobId !== facts.engineeringExecutionJobId
    || input.acceptedAuthority.executionRunId !== facts.executionRunId
    || input.acceptedAuthority.id === undefined
    || input.acceptedAuthority.organizationId !== facts.organizationId
    || input.acceptedAuthority.workspaceId !== facts.workspaceId
    || input.acceptedAuthority.goalId !== facts.goalId
    || input.acceptedAuthority.goalVersionId !== facts.goalVersionId
    || input.acceptedAuthority.repositoryBindingId !== facts.repositoryBindingId
    || input.acceptedAuthority.repositoryId !== facts.repositoryId
    || input.acceptedAuthority.deviceId !== facts.deviceId
    || input.acceptedAuthority.terminalProofDigest !== facts.terminalProofDigest
    || input.acceptedAuthority.custodyRevision !== facts.custodyRevision
    || input.acceptedAuthority.baselineCommit !== facts.baselineCommit
    || input.acceptedAuthority.acceptedDiffSha256 !== facts.diffSha256
    || input.acceptedAuthority.changedPathsDigest !== facts.changedPathsDigest
    || input.acceptedAuthority.acceptedEscrowDigest !== facts.escrowDigest
    || input.acceptedAuthority.candidateContentDigest !== observation.currentCandidateBytesDigest) {
    reject("EXPECTED_COMMIT_TREE_AUTHORITY_INVALID", "only the exact pre-commit candidate observation can establish expected tree authority", 409);
  }
  if (!db.expectedCommitTreeAuthority?.findUnique || !db.auditEvent?.create || !db.$transaction) {
    reject("EXPECTED_COMMIT_TREE_AUTHORITY_UNAVAILABLE", "expected commit tree persistence is not configured", 503);
  }

  const rowData = {
    schemaVersion: 1,
    organizationId: facts.organizationId,
    workspaceId: facts.workspaceId,
    goalId: facts.goalId,
    goalVersionId: facts.goalVersionId,
    repositoryBindingId: facts.repositoryBindingId,
    repositoryId: facts.repositoryId,
    deviceId: facts.deviceId,
    jobId: facts.engineeringExecutionJobId,
    executionRunId: facts.executionRunId,
    acceptedCandidateEscrowAuthorityId: String(input.acceptedAuthority.id),
    writerLeaseId: input.writerLease.leaseId,
    writerEpoch: input.writerLease.epoch,
    writerFencingToken: input.writerLease.fencingToken,
    terminalProofDigest: facts.terminalProofDigest,
    candidateContentDigest: observation.currentCandidateBytesDigest,
    custodyRevision: facts.custodyRevision,
    baselineCommit: facts.baselineCommit,
    expectedCommitTreeOid: facts.expectedCommitTreeOid,
    acceptedEscrowDigest: facts.escrowDigest,
    acceptedDiffSha256: facts.diffSha256,
    changedPathsDigest: facts.changedPathsDigest,
    eligibilityDecisionDigest: input.eligibilityDecisionDigest,
    requestDigest: input.requestDigest,
    idempotencyKey: facts.requestId,
    observedAt: input.observedAt,
  };
  const existing = await db.expectedCommitTreeAuthority.findUnique({
    where: { jobId_executionRunId: { jobId: rowData.jobId, executionRunId: rowData.executionRunId } },
  });
  if (existing) {
    if (sameAuthority(existing, rowData)) return;
    reject("EXPECTED_COMMIT_TREE_AUTHORITY_CONFLICT", "a different expected tree is already authoritative for this execution run", 409);
  }

  const id = randomUUID();
  const auditEventId = randomUUID();
  const metadata = {
    schemaVersion: 1,
    authorityId: id,
    organizationId: rowData.organizationId,
    workspaceId: rowData.workspaceId,
    goalId: rowData.goalId,
    goalVersionId: rowData.goalVersionId,
    repositoryBindingId: rowData.repositoryBindingId,
    repositoryId: rowData.repositoryId,
    deviceId: rowData.deviceId,
    jobId: rowData.jobId,
    executionRunId: rowData.executionRunId,
    writerLeaseId: rowData.writerLeaseId,
    writerEpoch: rowData.writerEpoch,
    writerFencingToken: rowData.writerFencingToken,
    terminalProofDigest: rowData.terminalProofDigest,
    candidateContentDigest: rowData.candidateContentDigest,
    custodyRevision: rowData.custodyRevision,
    baselineCommit: rowData.baselineCommit,
    expectedCommitTreeOid: rowData.expectedCommitTreeOid,
    acceptedEscrowDigest: rowData.acceptedEscrowDigest,
    acceptedDiffSha256: rowData.acceptedDiffSha256,
    changedPathsDigest: rowData.changedPathsDigest,
    eligibilityDecisionDigest: rowData.eligibilityDecisionDigest,
    requestDigest: rowData.requestDigest,
    idempotencyKey: rowData.idempotencyKey,
  };
  try {
    await prisma.$transaction(async (tx) => {
      const txDb = tx as Db;
      const raced = await txDb.expectedCommitTreeAuthority.findUnique({
        where: { jobId_executionRunId: { jobId: rowData.jobId, executionRunId: rowData.executionRunId } },
      });
      if (raced) {
        if (sameAuthority(raced, rowData)) return;
        reject("EXPECTED_COMMIT_TREE_AUTHORITY_CONFLICT", "a different expected tree is already authoritative for this execution run", 409);
      }
      await txDb.auditEvent.create({ data: {
        id: auditEventId,
        organizationId: rowData.organizationId,
        actorUserId: null,
        action: "EXPECTED_COMMIT_TREE_AUTHORITY_ACCEPTED",
        resourceType: "EXPECTED_COMMIT_TREE_AUTHORITY",
        resourceId: id,
        metadata,
        createdAt: input.observedAt,
      } });
      await txDb.expectedCommitTreeAuthority.create({ data: {
        id,
        ...rowData,
        auditEventId,
        createdAt: input.observedAt,
      } });
    }, { isolationLevel: "Serializable" });
  } catch (error) {
    const afterRace = await readExpectedCommitTreeAuthority(prisma, {
      jobId: rowData.jobId,
      executionRunId: rowData.executionRunId,
    }).catch(() => null);
    if (afterRace && sameAuthority(afterRace, rowData)) return;
    throw error;
  }
}

function sameAuthority(left: JsonRecord, right: JsonRecord): boolean {
  return Object.entries(right)
    .filter(([key]) => key !== "observedAt")
    .every(([key, value]) => left[key] === value);
}
