import { randomUUID } from "node:crypto";
import {
  evaluateGoalGitCustody,
  normalizeRepositoryRemoteIdentity,
  parseGoalGitCustodyPushAuthorityV1,
  type GoalGitCustodyPushAuthorityV1,
} from "@planloop/shared-contracts";
import type { GoalGitCustodyReadback } from "./goalGitCustodyService.js";
import { CloudDomainError } from "./errors.js";

const MAX_REMOTE_OBSERVATION_AGE_MS = 5 * 60_000;
const AUTHORITY_TTL_MS = 15_000;
const COMMIT = /^(?:[a-f0-9]{40}|[a-f0-9]{64})$/i;
const DIGEST = /^[a-f0-9]{64}$/i;

function reject(code: string, message: string, status = 409): never {
  throw new CloudDomainError(code, message, status);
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

  const evaluation = readback.evaluation;
  if (evaluation.mode !== "SOURCE_CHANGE") reject("GOAL_GIT_CUSTODY_PUSH_AUTHORITY_NOT_READY", "source-change custody is required");
  const attestation = evaluation.deviceAttestation;
  const facts = readback.signedObservationBinding.signedObservation.facts;
  const observation = facts.observation;
  const remoteObservedAt = observation.remoteObservedAt === null ? Number.NaN : Date.parse(observation.remoteObservedAt);
  const expectedRef = `refs/heads/${input.registeredDefaultBranch}`;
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
    || facts.branch !== input.registeredDefaultBranch || observation.branchRef !== expectedRef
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
  const expiresAt = new Date(now + AUTHORITY_TTL_MS).toISOString();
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
