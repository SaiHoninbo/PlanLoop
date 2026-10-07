import { describe, expect, it } from "vitest";
import type { PrismaClient } from "@prisma/client";
import type { GoalGitCustodyObservationV1Facts } from "@planloop/shared-contracts";
import {
  expectedCommitTreeAuthorityMatchesFacts,
  persistExpectedCommitTreeAuthority,
  readExpectedCommitTreeAuthority,
} from "../src/expectedCommitTreeAuthorityService.js";

const ids = {
  organizationId: "11111111-1111-4111-8111-111111111111",
  workspaceId: "22222222-2222-4222-8222-222222222222",
  goalId: "33333333-3333-4333-8333-333333333333",
  goalVersionId: "44444444-4444-4444-8444-444444444444",
  repositoryBindingId: "55555555-5555-4555-8555-555555555555",
  repositoryId: "66666666-6666-4666-8666-666666666666",
  deviceId: "77777777-7777-4777-8777-777777777777",
  jobId: "88888888-8888-4888-8888-888888888888",
  executionRunId: "99999999-9999-4999-8999-999999999999",
  acceptedAuthorityId: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
};

function preCommitFacts(overrides: Record<string, unknown> = {}): GoalGitCustodyObservationV1Facts {
  return {
    ...ids,
    schemaVersion: 1,
    requestId: "custody-request-1",
    sessionId: "session-1",
    membershipId: "membership-1",
    engineeringExecutionJobId: ids.jobId,
    writerLeaseId: "lease-exact-1",
    terminalProofDigest: "1".repeat(64),
    custodyRevision: 3,
    baselineCommit: "5".repeat(40),
    expectedCommitTreeOid: "6".repeat(40),
    escrowDigest: "4".repeat(64),
    diffSha256: "2".repeat(64),
    changedPathsDigest: "3".repeat(64),
    observation: {
      currentCandidateBytesDigest: "a".repeat(64),
      committedSha: null,
      commitTree: null,
      expectedParent: null,
      currentHead: "5".repeat(40),
      canonicalHead: "5".repeat(40),
      indexState: "EMPTY",
      worktreeState: "DIRTY",
      uniqueCommits: [],
    },
    ...overrides,
  } as unknown as GoalGitCustodyObservationV1Facts;
}

function acceptedAuthority(overrides: Record<string, unknown> = {}) {
  return {
    id: ids.acceptedAuthorityId,
    organizationId: ids.organizationId,
    workspaceId: ids.workspaceId,
    goalId: ids.goalId,
    goalVersionId: ids.goalVersionId,
    repositoryBindingId: ids.repositoryBindingId,
    repositoryId: ids.repositoryId,
    deviceId: ids.deviceId,
    jobId: ids.jobId,
    executionRunId: ids.executionRunId,
    terminalProofDigest: "1".repeat(64),
    candidateContentDigest: "a".repeat(64),
    custodyRevision: 3,
    baselineCommit: "5".repeat(40),
    acceptedDiffSha256: "2".repeat(64),
    changedPathsDigest: "3".repeat(64),
    acceptedEscrowDigest: "4".repeat(64),
    ...overrides,
  };
}

function mockPrisma(existing: Record<string, unknown> | null = null) {
  let row = existing;
  const created: Record<string, unknown>[] = [];
  const auditEvents: Record<string, unknown>[] = [];
  const model = {
    findUnique: async () => row,
    create: async ({ data }: { data: Record<string, unknown> }) => {
      row = data;
      created.push(data);
      return data;
    },
  };
  const auditEvent = {
    create: async ({ data }: { data: Record<string, unknown> }) => {
      auditEvents.push(data);
      return data;
    },
  };
  const tx = { expectedCommitTreeAuthority: model, auditEvent };
  const prisma = {
    expectedCommitTreeAuthority: model,
    auditEvent,
    $transaction: async (callback: (value: typeof tx) => Promise<unknown>) => callback(tx),
  } as unknown as PrismaClient;
  return { prisma, created, auditEvents, read: () => row };
}

function input(overrides: Record<string, unknown> = {}) {
  return {
    facts: preCommitFacts(),
    acceptedAuthority: acceptedAuthority(),
    writerLease: { leaseId: "lease-exact-1", epoch: 2, fencingToken: 4 },
    eligibilityDecisionDigest: "b".repeat(64),
    requestDigest: "c".repeat(64),
    observedAt: new Date("2026-10-05T00:00:00.000Z"),
    ...overrides,
  };
}

describe("ExpectedCommitTreeAuthority", () => {
  it("persists only exact pre-commit tree identity as immutable metadata", async () => {
    const db = mockPrisma();
    await persistExpectedCommitTreeAuthority(db.prisma, input());

    const row = db.read() as Record<string, unknown>;
    expect(row.expectedCommitTreeOid).toBe("6".repeat(40));
    expect(row.acceptedCandidateEscrowAuthorityId).toBe(ids.acceptedAuthorityId);
    expect(row.jobId).toBe(ids.jobId);
    expect(row.executionRunId).toBe(ids.executionRunId);
    expect(db.created).toHaveLength(1);
    expect(db.auditEvents).toHaveLength(1);
    expect(Object.keys(row).sort()).toEqual([
      "acceptedCandidateEscrowAuthorityId", "acceptedDiffSha256", "acceptedEscrowDigest", "auditEventId",
      "baselineCommit", "candidateContentDigest", "changedPathsDigest", "custodyRevision",
      "createdAt", "deviceId", "eligibilityDecisionDigest", "executionRunId", "expectedCommitTreeOid",
      "goalId", "goalVersionId", "id", "idempotencyKey", "jobId", "observedAt",
      "organizationId", "repositoryBindingId", "repositoryId", "requestDigest", "schemaVersion",
      "terminalProofDigest", "writerEpoch", "writerFencingToken", "writerLeaseId", "workspaceId",
    ].sort());
  });

  it("allows an exact retry but rejects a conflicting tree for the same job and run", async () => {
    const db = mockPrisma();
    const original = input();
    await persistExpectedCommitTreeAuthority(db.prisma, original);
    await persistExpectedCommitTreeAuthority(db.prisma, {
      ...original,
      observedAt: new Date("2026-10-05T00:01:00.000Z"),
    });
    expect(db.created).toHaveLength(1);

    await expect(persistExpectedCommitTreeAuthority(db.prisma, {
      ...original,
      facts: preCommitFacts({ expectedCommitTreeOid: "7".repeat(40) }),
    })).rejects.toMatchObject({ code: "EXPECTED_COMMIT_TREE_AUTHORITY_CONFLICT" });
    expect(db.created).toHaveLength(1);
  });

  it("rejects facts that are not the exact pre-commit candidate or accepted authority", async () => {
    const db = mockPrisma();
    await expect(persistExpectedCommitTreeAuthority(db.prisma, {
      ...input(),
      facts: preCommitFacts({ observation: {
        ...preCommitFacts().observation,
        committedSha: "8".repeat(40),
      } }),
    })).rejects.toMatchObject({ code: "EXPECTED_COMMIT_TREE_AUTHORITY_INVALID" });

    await expect(persistExpectedCommitTreeAuthority(db.prisma, {
      ...input(),
      acceptedAuthority: acceptedAuthority({ goalVersionId: "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb" }),
    })).rejects.toMatchObject({ code: "EXPECTED_COMMIT_TREE_AUTHORITY_INVALID" });
    expect(db.created).toHaveLength(0);
  });

  it("matches post-commit facts only against the exact accepted authority and writer fence", async () => {
    const facts = preCommitFacts();
    const authority = {
      schemaVersion: 1,
      organizationId: ids.organizationId,
      workspaceId: ids.workspaceId,
      goalId: ids.goalId,
      goalVersionId: ids.goalVersionId,
      repositoryBindingId: ids.repositoryBindingId,
      repositoryId: ids.repositoryId,
      deviceId: ids.deviceId,
      acceptedCandidateEscrowAuthorityId: ids.acceptedAuthorityId,
      jobId: ids.jobId,
      executionRunId: ids.executionRunId,
      writerLeaseId: "lease-exact-1",
      writerEpoch: 2,
      writerFencingToken: 4,
      terminalProofDigest: "1".repeat(64),
      candidateContentDigest: "a".repeat(64),
      custodyRevision: 3,
      baselineCommit: "5".repeat(40),
      expectedCommitTreeOid: "6".repeat(40),
      acceptedEscrowDigest: "4".repeat(64),
      acceptedDiffSha256: "2".repeat(64),
      changedPathsDigest: "3".repeat(64),
      eligibilityDecisionDigest: "b".repeat(64),
      requestDigest: "c".repeat(64),
      idempotencyKey: "custody-request-1",
      auditEventId: "audit-1",
    };
    expect(expectedCommitTreeAuthorityMatchesFacts(authority, facts, {
      leaseId: "lease-exact-1", epoch: 2, fencingToken: 4,
    }, ids.acceptedAuthorityId)).toBe(true);
    expect(expectedCommitTreeAuthorityMatchesFacts(authority, facts, {
      leaseId: "lease-exact-1", epoch: 3, fencingToken: 4,
    }, ids.acceptedAuthorityId)).toBe(false);
    expect(expectedCommitTreeAuthorityMatchesFacts(authority, facts, {
      leaseId: "lease-exact-1", epoch: 2, fencingToken: 4,
    }, "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb")).toBe(false);
  });

  it("treats absent persistence support as unavailable and absent readback as no proof", async () => {
    const missing = {} as PrismaClient;
    expect(await readExpectedCommitTreeAuthority(missing, {
      jobId: ids.jobId, executionRunId: ids.executionRunId,
    })).toBeNull();
    await expect(persistExpectedCommitTreeAuthority(missing, input()))
      .rejects.toMatchObject({ code: "EXPECTED_COMMIT_TREE_AUTHORITY_UNAVAILABLE" });
  });
});
