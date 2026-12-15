import { readFileSync } from "node:fs";
import type {
  GoalGitCustodyObservationV2Envelope,
  GoalGitCustodyObservationV2Facts,
} from "../src/goalGitCustodyObservation.js";

const v1Fixture = JSON.parse(readFileSync(new URL("../fixtures/goalGitCustodyObservationV1.json", import.meta.url), "utf8")) as {
  payload: Record<string, any>;
  canonicalBase64: string;
};

export const V2_TEST_RAW_STATUS_DIGEST = "9".repeat(64);
export const V2_TEST_AUTHORITY_DIGEST = "e".repeat(64);
export const V2_TEST_REPOSITORY_PATH_DIGEST = "f".repeat(64);
export const V2_TEST_EMPTY_CHANGED_PATHS_DIGEST = "1".repeat(64);
export const V2_TEST_WRITER_PATH_DIGEST = "d".repeat(64);
export const V2_TEST_TERMINAL_HEAD = "e".repeat(40);

export function createCompleteV2Facts(terminalHead = V2_TEST_TERMINAL_HEAD): GoalGitCustodyObservationV2Facts {
  const v1 = structuredClone(v1Fixture.payload);
  const observedAt = new Date().toISOString();
  v1.issuedAt = observedAt;
  v1.changedPathsDigest = V2_TEST_EMPTY_CHANGED_PATHS_DIGEST;
  v1.observation = {
    ...v1.observation,
    worktreeStatusDigest: v1.statusDigest,
    worktreeState: "CLEAN",
    indexState: "EMPTY",
    currentHead: terminalHead,
    canonicalHead: terminalHead,
    remoteHead: terminalHead,
    committedSha: terminalHead,
    changedPaths: [],
    changedPathsDigest: V2_TEST_EMPTY_CHANGED_PATHS_DIGEST,
    uniqueCommits: [],
  };
  const writerWorktreeIdentity = {
    pathDigest: V2_TEST_WRITER_PATH_DIGEST,
    device: "43",
    inode: "9002",
  };
  return {
    ...v1,
    writerWorktreeIdentity,
    readObservationAnchors: {
      observedAt,
      headAnchor: terminalHead,
      statusDigest: V2_TEST_RAW_STATUS_DIGEST,
      observationId: v1.requestId,
      observationCoherence: "COHERENT",
      gitProbeStatus: "COMPLETE",
      worktreeIdentity: {
        status: "PROVEN",
        ...writerWorktreeIdentity,
      },
    },
    companionInventory: {
      contractVersion: 2,
      repositoryPathDigest: v1.worktreeIdentity.pathDigest,
      observedAt,
      status: "PASS",
      completeness: "COMPLETE",
      worktrees: [{
        head: terminalHead,
        branchRef: v1.observation.branchRef,
        detached: false,
        bare: false,
        locked: false,
        prunable: false,
        statusCompleteness: "COMPLETE",
        cleanliness: "CLEAN",
        stagedPaths: [],
        unstagedPaths: [],
        untrackedPaths: [],
        changedPaths: [],
        changedPathDigest: V2_TEST_EMPTY_CHANGED_PATHS_DIGEST,
        owner: "CURRENT_GOAL",
        bindingStatus: "MATCHED",
        goalId: v1.goalId,
        goalState: "ACTIVE",
        writerCustody: "FENCED",
        overlap: "NONE",
        retirement: "NOT_APPLICABLE",
        canonicalPathDigest: writerWorktreeIdentity.pathDigest,
        device: writerWorktreeIdentity.device,
        inode: writerWorktreeIdentity.inode,
        rawStatusDigest: V2_TEST_RAW_STATUS_DIGEST,
        identityStatus: "PROVEN",
        binding: {
          repositoryBindingId: v1.repositoryBindingId,
          goalId: v1.goalId,
          goalVersionId: v1.goalVersionId,
          custodyRevision: v1.custodyRevision,
          writerLeaseId: v1.writerLeaseId,
          writerEpoch: 3,
          writerFencingToken: 7,
          authorityDigest: V2_TEST_AUTHORITY_DIGEST,
        },
      }],
    },
  } as unknown as GoalGitCustodyObservationV2Facts;
}

export function createV2Envelope(facts = createCompleteV2Facts()): GoalGitCustodyObservationV2Envelope {
  return {
    requestVersion: 2,
    purpose: "GOAL_GIT_CUSTODY_OBSERVATION_V2",
    facts,
    signature: "A".repeat(86),
  };
}
