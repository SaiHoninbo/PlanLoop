import { describe, expect, it } from "vitest";
import {
  assertGoalGitCustodyPushAuthorityV1Current,
  GOAL_GIT_CUSTODY_PUSH_AUTHORITY_V1_MAX_TTL_MS,
  GOAL_GIT_CUSTODY_PUSH_AUTHORITY_V1_PURPOSE,
  GOAL_GIT_CUSTODY_PUSH_AUTHORITY_V1_SCHEMA_VERSION,
  parseGoalGitCustodyPushAuthorityV1,
  type GoalGitCustodyPushAuthorityV1,
} from "../src/goalGitCustodyPushAuthorityV1.js";

const HASH_A = "a".repeat(64);
const HASH_B = "b".repeat(64);
const COMMIT_A = "c".repeat(40);
const COMMIT_B = "d".repeat(40);
const TREE_A = "e".repeat(40);
const ISSUED_AT = "2026-10-03T10:00:00.000Z";
const EXPIRES_AT = "2026-10-03T10:00:15.000Z";

function authority(overrides: Partial<GoalGitCustodyPushAuthorityV1> = {}): GoalGitCustodyPushAuthorityV1 {
  return {
    schemaVersion: GOAL_GIT_CUSTODY_PUSH_AUTHORITY_V1_SCHEMA_VERSION,
    purpose: GOAL_GIT_CUSTODY_PUSH_AUTHORITY_V1_PURPOSE,
    authorityId: "10000000-0000-4000-8000-000000000001",
    organizationId: "10000000-0000-4000-8000-000000000002",
    workspaceId: "10000000-0000-4000-8000-000000000003",
    repositoryId: "10000000-0000-4000-8000-000000000004",
    goalGitCustodyId: "10000000-0000-4000-8000-000000000005",
    deviceId: "10000000-0000-4000-8000-000000000008",
    sessionId: "10000000-0000-4000-8000-000000000009",
    custodyIdentity: {
      repositoryBindingId: "binding-1",
      goalId: "goal-1",
      goalVersionId: "goal-version-1",
      custodyRevision: 8,
      writerLease: { leaseId: "lease-1", epoch: 4, fencingToken: 9, leaseDigest: HASH_A },
      acceptedCandidate: {
        baselineCommit: COMMIT_A,
        escrowDigest: HASH_B,
        diffSha256: HASH_A,
        changedPathsDigest: HASH_B,
      },
    },
    committedReadback: {
      revisionId: "10000000-0000-4000-8000-000000000010",
      revision: 9,
      decisionDigest: HASH_A,
    },
    jobId: "10000000-0000-4000-8000-000000000006",
    executionRunId: "10000000-0000-4000-8000-000000000007",
    terminalProofDigest: HASH_A,
    candidateContentDigest: HASH_B,
    commit: { sha: COMMIT_B, tree: TREE_A, expectedParent: COMMIT_A },
    remoteObservation: {
      requestId: "10000000-0000-4000-8000-000000000011",
      observedAt: ISSUED_AT,
      bindingDigest: HASH_B,
    },
    target: {
      remoteIdentity: "https://github.com/saihoninbo/planloop",
      ref: "refs/heads/main",
      expectedRemoteHead: COMMIT_B,
    },
    pushPolicy: { updateMode: "FAST_FORWARD_ONLY", forcePushAllowed: false },
    requestId: "request-1",
    idempotencyKey: "push-auth-1",
    issuedAt: ISSUED_AT,
    expiresAt: EXPIRES_AT,
    ...overrides,
  };
}

describe("GoalGitCustodyPushAuthorityV1", () => {
  it("parses an exact Goal/repository/custody/job/run/lease/candidate-bound push authority", () => {
    const parsed = parseGoalGitCustodyPushAuthorityV1(authority());

    expect(parsed).toMatchObject({
      goalGitCustodyId: "10000000-0000-4000-8000-000000000005",
      custodyIdentity: {
        repositoryBindingId: "binding-1",
        goalId: "goal-1",
        goalVersionId: "goal-version-1",
        custodyRevision: 8,
        writerLease: { leaseId: "lease-1", epoch: 4, fencingToken: 9, leaseDigest: HASH_A },
        acceptedCandidate: { baselineCommit: COMMIT_A, escrowDigest: HASH_B, diffSha256: HASH_A, changedPathsDigest: HASH_B },
      },
      jobId: "10000000-0000-4000-8000-000000000006",
      executionRunId: "10000000-0000-4000-8000-000000000007",
      candidateContentDigest: HASH_B,
      committedReadback: {
        revisionId: "10000000-0000-4000-8000-000000000010",
        revision: 9,
        decisionDigest: HASH_A,
      },
      commit: { sha: COMMIT_B, tree: TREE_A, expectedParent: COMMIT_A },
      target: { remoteIdentity: "https://github.com/saihoninbo/planloop", ref: "refs/heads/main", expectedRemoteHead: COMMIT_B },
      pushPolicy: { updateMode: "FAST_FORWARD_ONLY", forcePushAllowed: false },
      requestId: "request-1",
      idempotencyKey: "push-auth-1",
    });
  });

  it("normalizes remote and custody digest/commit fields using existing canonical custody rules", () => {
    const value = authority({
      target: { remoteIdentity: "HTTPS://GitHub.com/saihoninbo/planloop.git/", ref: "refs/heads/main", expectedRemoteHead: COMMIT_B.toUpperCase() },
      custodyIdentity: {
        ...authority().custodyIdentity,
        writerLease: { ...authority().custodyIdentity.writerLease, leaseDigest: HASH_A.toUpperCase() },
        acceptedCandidate: { ...authority().custodyIdentity.acceptedCandidate, baselineCommit: COMMIT_A.toUpperCase() },
      },
    });

    const parsed = parseGoalGitCustodyPushAuthorityV1(value);
    expect(parsed.target.remoteIdentity).toBe("https://github.com/saihoninbo/planloop");
    expect(parsed.target.expectedRemoteHead).toBe(COMMIT_B);
    expect(parsed.custodyIdentity.writerLease.leaseDigest).toBe(HASH_A);
    expect(parsed.custodyIdentity.acceptedCandidate.baselineCommit).toBe(COMMIT_A);
  });

  it("rejects unknown fields and missing request/idempotency identity", () => {
    expect(() => parseGoalGitCustodyPushAuthorityV1({ ...authority(), canForce: true })).toThrow(/authority\.keys/);
    const { idempotencyKey: _removed, ...withoutIdempotency } = authority();
    expect(() => parseGoalGitCustodyPushAuthorityV1(withoutIdempotency)).toThrow(/authority\.keys/);
    const { candidateContentDigest: _removedCandidate, ...withoutCandidateIdentity } = authority();
    expect(() => parseGoalGitCustodyPushAuthorityV1(withoutCandidateIdentity)).toThrow(/authority\.keys/);
  });

  it("binds the authority to one exact committed readback, device, commit tree, and signed remote observation", () => {
    const parsed = parseGoalGitCustodyPushAuthorityV1(authority());
    expect(parsed.deviceId).toBe("10000000-0000-4000-8000-000000000008");
    expect(parsed.sessionId).toBe("10000000-0000-4000-8000-000000000009");
    expect(parsed.committedReadback.revision).toBe(9);
    expect(parsed.commit).toEqual({ sha: COMMIT_B, tree: TREE_A, expectedParent: COMMIT_A });
    expect(parsed.remoteObservation).toMatchObject({ requestId: "10000000-0000-4000-8000-000000000011", bindingDigest: HASH_B });
    expect(() => parseGoalGitCustodyPushAuthorityV1(authority({
      committedReadback: { ...authority().committedReadback, revision: 0 },
    }))).toThrow(/committedReadback\.revision/);
    expect(() => parseGoalGitCustodyPushAuthorityV1(authority({
      commit: { ...authority().commit, tree: "not-a-tree" },
    }))).toThrow(/commit\.tree/);
  });

  it("requires a valid exact candidate content digest", () => {
    expect(parseGoalGitCustodyPushAuthorityV1(authority({ candidateContentDigest: HASH_A.toUpperCase() })).candidateContentDigest).toBe(HASH_A);
    expect(() => parseGoalGitCustodyPushAuthorityV1(authority({ candidateContentDigest: "not-a-digest" }))).toThrow(/candidateContentDigest/);
  });

  it("rejects any policy that is not fast-forward-only with force push disabled", () => {
    expect(() => parseGoalGitCustodyPushAuthorityV1(authority({
      pushPolicy: { updateMode: "FAST_FORWARD_ONLY", forcePushAllowed: true } as unknown as GoalGitCustodyPushAuthorityV1["pushPolicy"],
    }))).toThrow(/pushPolicy/);
    expect(() => parseGoalGitCustodyPushAuthorityV1(authority({
      pushPolicy: { updateMode: "ALLOW_REWRITE", forcePushAllowed: false } as unknown as GoalGitCustodyPushAuthorityV1["pushPolicy"],
    }))).toThrow(/pushPolicy/);
  });

  it("requires a canonical repository remote, full branch ref, and expected remote head", () => {
    for (const ref of ["main", "refs/tags/v1", "refs/heads/../main", "refs/heads/topic//x", "refs/heads/.hidden", "refs/heads/x.lock"]) {
      expect(() => parseGoalGitCustodyPushAuthorityV1(authority({
        target: { ...authority().target, ref },
      }))).toThrow(/target\.ref/);
    }
    expect(() => parseGoalGitCustodyPushAuthorityV1(authority({
      target: { ...authority().target, remoteIdentity: "https://user:secret@example.com/repo" },
    }))).toThrow(/target\.remoteIdentity/);
    expect(() => parseGoalGitCustodyPushAuthorityV1(authority({
      target: { ...authority().target, expectedRemoteHead: "" },
    }))).toThrow(/target\.expectedRemoteHead/);
  });

  it("bounds authority lifetime to the remote readback freshness window", () => {
    expect(GOAL_GIT_CUSTODY_PUSH_AUTHORITY_V1_MAX_TTL_MS).toBe(15_000);
    expect(() => parseGoalGitCustodyPushAuthorityV1(authority({ expiresAt: "2026-10-03T10:00:15.001Z" }))).toThrow(/expiry_window/);
    expect(() => parseGoalGitCustodyPushAuthorityV1(authority({ expiresAt: ISSUED_AT }))).toThrow(/expiry_window/);
  });

  it("requires the caller to reject not-yet-issued and expired authority before use", () => {
    const parsed = assertGoalGitCustodyPushAuthorityV1Current(authority(), Date.parse("2026-10-03T10:00:08.000Z"));
    expect(parsed.idempotencyKey).toBe("push-auth-1");
    expect(() => assertGoalGitCustodyPushAuthorityV1Current(authority(), Date.parse(EXPIRES_AT))).toThrow(/expired/);
    expect(() => assertGoalGitCustodyPushAuthorityV1Current(authority(), Date.parse("2026-10-03T09:59:59.999Z"))).toThrow(/not_yet_issued/);
  });
});
