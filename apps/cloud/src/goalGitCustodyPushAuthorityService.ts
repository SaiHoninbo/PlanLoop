import { randomUUID } from "node:crypto";
import type { PrismaClient } from "@prisma/client";
import {
  evaluateGoalGitCustody,
  GOAL_GIT_CUSTODY_PUSH_AUTHORITY_V1_MAX_TTL_MS,
  normalizeRepositoryRemoteIdentity,
  parseGoalGitCustodyPushAuthorityV1,
  type GoalGitCustodyPushAuthorityV1,
  goalGitCustodyIdentityDigest,
  computeWriterLeaseDigest,
  type GoalGitCustodyIdentity,
  type GoalGitCustodyObservationV1Facts,
} from "@planloop/shared-contracts";
import { readGoalGitCustodyHistoricalRevision, type GoalGitCustodyReadback } from "./goalGitCustodyService.js";
import { CloudDomainError } from "./errors.js";
import { readWriterLeaseCustody, withWriterLeaseScopeLockInTransaction } from "./writerLeaseRecoveryService.js";

const MAX_REMOTE_OBSERVATION_AGE_MS = 5 * 60_000;
const COMMIT = /^(?:[a-f0-9]{40}|[a-f0-9]{64})$/i;
const DIGEST = /^[a-f0-9]{64}$/i;
const PUSH_GRANT_ACTION = "GOAL_GIT_CUSTODY_PUSH_AUTHORITY_ISSUED";
const PUSH_GRANT_RESOURCE = "GOAL_GIT_CUSTODY_PUSH_AUTHORITY";

function reject(code: string, message: string, status = 409): never {
  throw new CloudDomainError(code, message, status);
}

function parseIssuedGrant(row: any, custodyId: string): GoalGitCustodyPushAuthorityV1 {
  let grant: GoalGitCustodyPushAuthorityV1;
  try { grant = parseGoalGitCustodyPushAuthorityV1(row.metadata?.grant); }
  catch { return reject("GOAL_GIT_CUSTODY_PUSH_AUTHORITY_AUDIT_INVALID", "the persisted push grant is invalid", 500); }
  if (row.id !== grant.authorityId || row.organizationId !== grant.organizationId
    || row.resourceType !== PUSH_GRANT_RESOURCE || row.resourceId !== custodyId
    || row.action !== PUSH_GRANT_ACTION || grant.goalGitCustodyId !== custodyId
    || new Date(row.createdAt).getTime() !== Date.parse(grant.issuedAt)) {
    reject("GOAL_GIT_CUSTODY_PUSH_AUTHORITY_AUDIT_INVALID", "the persisted push grant audit binding is invalid", 500);
  }
  return grant;
}

/** Persist the authenticated route's exact grant under the same Goal and
 * custody locks used by custody writers. Repeated requests reuse a live grant. */
export async function persistGoalGitCustodyPushAuthority(input: {
  prisma: PrismaClient;
  readback: GoalGitCustodyReadback;
  registeredRemoteIdentity: string;
  registeredDefaultBranch: string;
  actorUserId: string;
  writerLeaseExpiresAt: string;
  desktopLeaseExpiresAt: number;
}): Promise<GoalGitCustodyPushAuthorityV1> {
  return input.prisma.$transaction(async raw => {
    const tx = raw as any;
    const read = input.readback;
    return withWriterLeaseScopeLockInTransaction(raw, {
      organizationId: read.organizationId, workspaceId: read.workspaceId, repositoryBindingId: read.repositoryBindingId,
    }, async store => {
    await tx.$queryRaw`SELECT "id" FROM "Goal" WHERE "id" = ${read.goalId}::uuid FOR UPDATE`;
    await tx.$queryRaw`SELECT "id" FROM "GoalGitCustody" WHERE "id" = ${read.custodyId}::uuid FOR UPDATE`;
    const aggregate = await tx.goalGitCustody.findUnique({ where: { id: read.custodyId } });
    const revision = await tx.goalGitCustodyRevision.findUnique({ where: { id: read.revisionId } });
    if (!aggregate || !revision || aggregate.organizationId !== read.organizationId
      || aggregate.workspaceId !== read.workspaceId || aggregate.goalId !== read.goalId
      || aggregate.currentRevision !== read.revision || aggregate.currentState !== "COMMITTED"
      || aggregate.currentDecisionDigest !== read.currentDecisionDigest
      || revision.custodyId !== aggregate.id || revision.revision !== read.revision
      || revision.decisionDigest !== read.currentDecisionDigest) {
      reject("GOAL_GIT_CUSTODY_PUSH_AUTHORITY_NOT_READY", "the committed custody revision changed before grant issuance");
    }
    const verified = await readGoalGitCustodyHistoricalRevision(tx, aggregate, revision);
    if (verified.evaluation.mode !== "SOURCE_CHANGE" || !verified.signedObservationBinding) {
      reject("GOAL_GIT_CUSTODY_PUSH_AUTHORITY_NOT_READY", "the exact signed custody identity is unavailable");
    }
    const binding = await tx.goalRepoBinding.findUnique({ where: { id: read.repositoryBindingId } });
    if (!binding || binding.organizationId !== read.organizationId || binding.workspaceId !== read.workspaceId
      || binding.goalId !== read.goalId || binding.goalVersionId !== read.goalVersionId
      || binding.repositoryId !== read.repositoryId
      || binding.sessionId !== verified.signedObservationBinding.signedObservation.facts.sessionId
      || binding.canonicalRemoteIdentity !== input.registeredRemoteIdentity
      || binding.branch !== input.registeredDefaultBranch) {
      reject("GOAL_GIT_CUSTODY_PUSH_AUTHORITY_NOT_READY", "the registered push target or session changed");
    }
    const lease = await readWriterLeaseCustody(store, {
      organizationId: read.organizationId, workspaceId: read.workspaceId, repositoryBindingId: read.repositoryBindingId,
    });
    const acceptedLease = verified.evaluation.acceptedIdentity.writerLease;
    if (lease.resolutionStatus !== "ACTIVE" || lease.writerAuthority !== "ACTIVE"
      || lease.lease?.leaseId !== acceptedLease.leaseId || !lease.lease
      || lease.lease.expiresAt !== input.writerLeaseExpiresAt
      || computeWriterLeaseDigest(lease.lease) !== acceptedLease.leaseDigest
      || lease.lease.ownerId !== verified.signedObservationBinding.signedObservation.facts.deviceId
      || lease.currentEpoch !== acceptedLease.epoch
      || lease.currentFencingToken !== acceptedLease.fencingToken) {
      reject("GOAL_GIT_CUSTODY_PUSH_AUTHORITY_NOT_READY", "the exact writer lease is no longer active");
    }
    const now = Date.now();
    const rows = await tx.auditEvent.findMany({ where: {
      organizationId: read.organizationId, resourceType: PUSH_GRANT_RESOURCE,
      resourceId: read.custodyId, action: PUSH_GRANT_ACTION,
    }, take: 129 });
    if (rows.length > 128) reject("GOAL_GIT_CUSTODY_PUSH_AUTHORITY_AUDIT_INVALID", "too many push grant events require reconciliation", 500);
    const live = rows.map((row: any) => parseIssuedGrant(row, read.custodyId)).filter((grant: GoalGitCustodyPushAuthorityV1) =>
      grant.committedReadback.revisionId === read.revisionId && Date.parse(grant.issuedAt) <= now && now < Date.parse(grant.expiresAt));
    if (live.length > 1) reject("GOAL_GIT_CUSTODY_PUSH_AUTHORITY_AUDIT_INVALID", "multiple live push grants are ambiguous", 500);
    if (live.length === 1) {
      const expectedRemote = normalizeRepositoryRemoteIdentity(input.registeredRemoteIdentity);
      if (live[0].target.remoteIdentity !== expectedRemote || live[0].target.ref !== `refs/heads/${input.registeredDefaultBranch}`
        || live[0].committedReadback.decisionDigest !== read.currentDecisionDigest
        || goalGitCustodyIdentityDigest(live[0].custodyIdentity) !== read.identityDigest) {
        reject("GOAL_GIT_CUSTODY_PUSH_AUTHORITY_AUDIT_INVALID", "the live push grant does not match the committed revision", 500);
      }
      return live[0];
    }
    const grant = issueGoalGitCustodyPushAuthorityV1({
      readback: verified, registeredRemoteIdentity: input.registeredRemoteIdentity,
      registeredDefaultBranch: input.registeredDefaultBranch,
      writerLeaseExpiresAt: input.writerLeaseExpiresAt,
      desktopLeaseExpiresAt: input.desktopLeaseExpiresAt,
      now,
    });
    await tx.auditEvent.create({ data: {
      id: grant.authorityId, organizationId: grant.organizationId, actorUserId: input.actorUserId,
      action: PUSH_GRANT_ACTION, resourceType: PUSH_GRANT_RESOURCE, resourceId: grant.goalGitCustodyId,
      metadata: { grant }, createdAt: new Date(grant.issuedAt),
    } });
    return grant;
    });
  }, { isolationLevel: "Serializable" });
}

/** Recover the exact previously issued grant for a later signed integration
 * observation. No grant is minted or extended by this read. */
export async function hasGoalGitCustodyIssuedPushAuthority(input: {
  prisma: PrismaClient;
  facts: GoalGitCustodyObservationV1Facts;
  acceptedIdentity: GoalGitCustodyIdentity;
  registeredRemoteIdentity: string;
  registeredDefaultBranch: string;
  committedRevision?: number;
}): Promise<boolean> {
  const db = input.prisma as any;
  const { facts, acceptedIdentity } = input;
  const identityDigest = goalGitCustodyIdentityDigest(acceptedIdentity);
  const aggregates = await db.goalGitCustody.findMany({ where: {
    organizationId: facts.organizationId, workspaceId: facts.workspaceId,
    goalId: facts.goalId, identityDigest,
  }, take: 2 });
  if (!Array.isArray(aggregates) || aggregates.length !== 1) return false;
  const aggregate = aggregates[0];
  if ((input.committedRevision === undefined
    ? aggregate.currentState !== "COMMITTED"
    : aggregate.currentState !== "INTEGRATION_PROVEN" || aggregate.currentRevision !== input.committedRevision + 1)
    || aggregate.repositoryId !== facts.repositoryId
    || aggregate.repositoryBindingId !== facts.repositoryBindingId || aggregate.goalVersionId !== facts.goalVersionId) return false;
  const revision = await db.goalGitCustodyRevision.findUnique({
    where: { custodyId_revision: { custodyId: aggregate.id, revision: input.committedRevision ?? aggregate.currentRevision } },
  });
  if (!revision || revision.state !== "COMMITTED") return false;
  const committed = await readGoalGitCustodyHistoricalRevision(db, aggregate, revision);
  if (!committed.signedObservationBinding || committed.evaluation.mode !== "SOURCE_CHANGE") return false;
  const previous = committed.signedObservationBinding.signedObservation.facts;
  const observation = facts.observation;
  const remoteAt = observation.remoteObservedAt === null ? Number.NaN : Date.parse(observation.remoteObservedAt);
  if (!Number.isFinite(remoteAt) || Date.parse(facts.issuedAt) < remoteAt
    || previous.organizationId !== facts.organizationId || previous.workspaceId !== facts.workspaceId
    || previous.sessionId !== facts.sessionId || previous.deviceId !== facts.deviceId
    || previous.repositoryId !== facts.repositoryId || previous.goalId !== facts.goalId
    || previous.goalVersionId !== facts.goalVersionId || previous.repositoryBindingId !== facts.repositoryBindingId
    || previous.engineeringExecutionJobId !== facts.engineeringExecutionJobId
    || previous.executionRunId !== facts.executionRunId || previous.writerLeaseId !== facts.writerLeaseId
    || previous.terminalProofDigest !== facts.terminalProofDigest || previous.custodyRevision !== facts.custodyRevision
    || previous.baselineCommit !== facts.baselineCommit || previous.escrowDigest !== facts.escrowDigest
    || previous.diffSha256 !== facts.diffSha256 || previous.changedPathsDigest !== facts.changedPathsDigest
    || previous.expectedCommitTreeOid !== facts.expectedCommitTreeOid
    || previous.observation.currentCandidateBytesDigest !== observation.currentCandidateBytesDigest
    || previous.observation.committedSha !== observation.committedSha
    || previous.observation.commitTree !== observation.commitTree
    || previous.observation.expectedParent !== observation.expectedParent
    || previous.observation.currentHead !== observation.currentHead
    || previous.observation.canonicalHead !== observation.canonicalHead
    || facts.branch !== input.registeredDefaultBranch
    || ![facts.branch, `refs/heads/${facts.branch}`].includes(observation.branchRef ?? "")) return false;
  const remote = normalizeRepositoryRemoteIdentity(input.registeredRemoteIdentity);
  const rows = await db.auditEvent.findMany({ where: {
    organizationId: facts.organizationId, resourceType: PUSH_GRANT_RESOURCE,
    resourceId: aggregate.id, action: PUSH_GRANT_ACTION,
  }, take: 129 });
  if (!Array.isArray(rows) || rows.length > 128) return false;
  const matching = rows.map((row: any) => parseIssuedGrant(row, aggregate.id)).filter((grant: GoalGitCustodyPushAuthorityV1) =>
    grant.organizationId === facts.organizationId && grant.workspaceId === facts.workspaceId
    && grant.repositoryId === facts.repositoryId && grant.deviceId === facts.deviceId && grant.sessionId === facts.sessionId
    && goalGitCustodyIdentityDigest(grant.custodyIdentity) === identityDigest
    && grant.committedReadback.revisionId === committed.revisionId
    && grant.committedReadback.revision === committed.revision
    && grant.committedReadback.decisionDigest === revision.decisionDigest
    && grant.jobId === facts.engineeringExecutionJobId && grant.executionRunId === facts.executionRunId
    && grant.terminalProofDigest === facts.terminalProofDigest
    && grant.candidateContentDigest === observation.currentCandidateBytesDigest
    && grant.commit.sha === observation.committedSha && grant.commit.tree === observation.commitTree
    && grant.commit.expectedParent === observation.expectedParent
    && grant.remoteObservation.requestId === previous.requestId
    && grant.remoteObservation.bindingDigest === committed.signedObservationBinding!.bindingDigest
    && grant.remoteObservation.observedAt === previous.observation.remoteObservedAt
    && grant.target.remoteIdentity === remote && grant.target.ref === `refs/heads/${facts.branch}`
    && grant.target.expectedRemoteHead === previous.observation.remoteHead
    && Date.parse(grant.issuedAt) <= remoteAt && remoteAt <= Date.parse(grant.expiresAt));
  if (matching.length > 1) reject("GOAL_GIT_CUSTODY_PUSH_AUTHORITY_AUDIT_INVALID", "multiple push grants match the signed integration", 500);
  return matching.length === 1;
}

/**
 * Issues an ephemeral, exact-scope push grant from a current Cloud COMMITTED
 * readback. This function is deliberately read-only: it does not persist the
 * grant, alter custody evaluation, or execute Git. The authenticated route is
 * the issuer; Desktop can only mint its opaque verified wrapper from that
 * route's no-store response.
 */
export function issueGoalGitCustodyPushAuthorityV1(input: {
  readback: GoalGitCustodyReadback;
  registeredRemoteIdentity: string;
  registeredDefaultBranch: string;
  writerLeaseExpiresAt: string;
  desktopLeaseExpiresAt: number;
  now?: number;
  makeId?: () => string;
}): GoalGitCustodyPushAuthorityV1 {
  const now = input.now ?? Date.now();
  const makeId = input.makeId ?? randomUUID;
  const readback = input.readback;
  if (!Number.isSafeInteger(now) || readback.currentState !== "COMMITTED" || readback.decision.state !== "COMMITTED"
    || readback.mode !== "SOURCE_CHANGE" || !readback.signedObservationBinding) {
    reject("GOAL_GIT_CUSTODY_PUSH_AUTHORITY_NOT_READY", "a current signed COMMITTED custody readback is required");
  }
  const writerLeaseExpiresAt = Date.parse(input.writerLeaseExpiresAt);
  if (!Number.isSafeInteger(writerLeaseExpiresAt) || writerLeaseExpiresAt <= now) {
    reject("GOAL_GIT_CUSTODY_PUSH_AUTHORITY_WRITER_INVALID", "the exact WriterLease has expired or has no valid deadline");
  }
  if (!Number.isSafeInteger(input.desktopLeaseExpiresAt) || input.desktopLeaseExpiresAt <= now) {
    reject("DESKTOP_LEASE_REQUIRED", "an active desktop lease is required");
  }

  const evaluation = readback.evaluation;
  if (evaluation.mode !== "SOURCE_CHANGE") reject("GOAL_GIT_CUSTODY_PUSH_AUTHORITY_NOT_READY", "source-change custody is required");
  const attestation = evaluation.deviceAttestation;
  const facts = readback.signedObservationBinding.signedObservation.facts;
  const observation = facts.observation;
  const remoteObservedAt = observation.remoteObservedAt === null ? Number.NaN : Date.parse(observation.remoteObservedAt);
  const expectedRef = `refs/heads/${input.registeredDefaultBranch}`;
  const managedWorktreeBranch = `codex/planloop-run-${facts.executionRunId}`;
  const worktreeBranchMatches = observation.branchRef === managedWorktreeBranch
    || observation.branchRef === `refs/heads/${managedWorktreeBranch}`
    || observation.branchRef === expectedRef;
  let remoteIdentity: string;
  try {
    remoteIdentity = normalizeRepositoryRemoteIdentity(input.registeredRemoteIdentity);
  } catch {
    return reject("GOAL_GIT_CUSTODY_PUSH_AUTHORITY_TARGET_INVALID", "the repository registry remote is invalid");
  }

  if (!attestation || !DIGEST.test(readback.signedObservationBinding.bindingDigest)
    || readback.signedObservationBinding.custody.custodyId !== readback.custodyId
    || readback.signedObservationBinding.custody.revisionId !== readback.revisionId
    || readback.signedObservationBinding.custody.revision !== readback.revision
    || facts.organizationId !== readback.organizationId || facts.workspaceId !== readback.workspaceId
    || facts.goalId !== readback.goalId || facts.goalVersionId !== readback.goalVersionId
    || facts.repositoryId !== readback.repositoryId || facts.repositoryBindingId !== readback.repositoryBindingId
    || facts.engineeringExecutionJobId !== attestation.facts.engineeringExecutionJobId
    || facts.executionRunId !== attestation.facts.executionRunId
    || facts.terminalProofDigest !== attestation.facts.terminalProofDigest
    || facts.branch !== input.registeredDefaultBranch
    || (observation.branchRef !== expectedRef && observation.branchRef !== input.registeredDefaultBranch)
    || !worktreeBranchMatches
    || !COMMIT.test(observation.committedSha ?? "") || !COMMIT.test(observation.commitTree ?? "")
    || !COMMIT.test(observation.expectedParent ?? "") || !COMMIT.test(observation.remoteHead ?? "")
    || !COMMIT.test(observation.currentHead ?? "") || !COMMIT.test(observation.canonicalHead ?? "")
    || observation.committedSha !== observation.currentHead || observation.committedSha !== observation.canonicalHead
    || observation.expectedParent !== evaluation.acceptedIdentity.acceptedCandidate.baselineCommit.toLowerCase()
    || !DIGEST.test(observation.currentCandidateBytesDigest)
    || observation.remoteObservedAt === null || !Number.isFinite(remoteObservedAt) || remoteObservedAt > now
    || now - remoteObservedAt > MAX_REMOTE_OBSERVATION_AGE_MS
    || Date.parse(facts.issuedAt) < remoteObservedAt || Date.parse(facts.issuedAt) > now
    || observation.remoteHead !== evaluation.observation.remoteHead
    || observation.committedSha !== evaluation.observation.committedSha
    || observation.commitTree !== attestation.facts.observation.commitTree
    || observation.remoteAncestors.length > 256
    || new Set(observation.remoteAncestors).size !== observation.remoteAncestors.length) {
    reject("GOAL_GIT_CUSTODY_PUSH_AUTHORITY_BINDING_INVALID", "the signed committed and remote observation facts do not match the exact current custody readback");
  }

  // Re-run Cloud composition with only the Cloud-owned explicit authority fact
  // supplied. If the prospective result is not PUSH_ELIGIBLE, no grant exists.
  // In particular, the independent expected-tree proof remains mandatory.
  let prospective;
  try {
    prospective = evaluateGoalGitCustody({
      ...evaluation,
      proofs: { ...evaluation.proofs, explicitPushAuthority: true },
    });
  } catch {
    reject("GOAL_GIT_CUSTODY_PUSH_AUTHORITY_BINDING_INVALID", "the current Cloud custody evaluation is invalid");
  }
  if (!prospective.pushEligible || prospective.state !== "PUSH_ELIGIBLE") {
    reject("GOAL_GIT_CUSTODY_PUSH_AUTHORITY_NOT_READY", "Cloud custody prerequisites do not authorize a bounded fast-forward push");
  }

  const authorityId = makeId();
  const requestId = makeId();
  const expiresAt = new Date(Math.min(now + GOAL_GIT_CUSTODY_PUSH_AUTHORITY_V1_MAX_TTL_MS,
    writerLeaseExpiresAt, input.desktopLeaseExpiresAt)).toISOString();
  try {
    return parseGoalGitCustodyPushAuthorityV1({
      schemaVersion: 1,
      purpose: "GOAL_GIT_CUSTODY_PUSH_AUTHORITY",
      authorityId,
      organizationId: readback.organizationId,
      workspaceId: readback.workspaceId,
      repositoryId: readback.repositoryId,
      goalGitCustodyId: readback.custodyId,
      deviceId: facts.deviceId,
      sessionId: facts.sessionId,
      custodyIdentity: evaluation.acceptedIdentity,
      committedReadback: {
        revisionId: readback.revisionId,
        revision: readback.revision,
        decisionDigest: readback.currentDecisionDigest,
      },
      jobId: facts.engineeringExecutionJobId,
      executionRunId: facts.executionRunId,
      terminalProofDigest: facts.terminalProofDigest,
      candidateContentDigest: observation.currentCandidateBytesDigest,
      commit: {
        sha: observation.committedSha,
        tree: observation.commitTree,
        expectedParent: observation.expectedParent,
      },
      remoteObservation: {
        requestId: facts.requestId,
        observedAt: observation.remoteObservedAt,
        bindingDigest: readback.signedObservationBinding.bindingDigest,
      },
      target: {
        remoteIdentity,
        ref: expectedRef,
        expectedRemoteHead: observation.remoteHead,
      },
      pushPolicy: { updateMode: "FAST_FORWARD_ONLY", forcePushAllowed: false },
      requestId,
      idempotencyKey: authorityId,
      issuedAt: new Date(now).toISOString(),
      expiresAt,
    });
  } catch {
    reject("GOAL_GIT_CUSTODY_PUSH_AUTHORITY_BINDING_INVALID", "the Cloud-generated push authority failed its strict contract");
  }
}
