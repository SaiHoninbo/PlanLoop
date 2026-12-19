import { describe, expect, it, vi } from "vitest";
import {
  recordEngineeringExecutionPmAcceptance,
  readEngineeringExecutionPmAcceptance,
} from "../src/engineeringExecutionPmAcceptanceService.js";

const organizationId = "11111111-1111-4111-8111-111111111111";
const workspaceId = "22222222-2222-4222-8222-222222222222";
const goalId = "33333333-3333-4333-8333-333333333333";
const goalVersionId = "44444444-4444-4444-8444-444444444444";
const repositoryBindingId = "55555555-5555-4555-8555-555555555555";
const repositoryId = "66666666-6666-4666-8666-666666666666";
const deviceId = "77777777-7777-4777-8777-777777777777";
const jobId = "88888888-8888-4888-8888-888888888888";
const executionRunId = "99999999-9999-4999-8999-999999999999";
const actorUserId = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const verificationId = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
const evidenceId = "cccccccc-cccc-4ccc-8ccc-cccccccccccc";
const terminalProofDigest = "d".repeat(64);
const now = new Date("2026-10-02T12:00:00.000Z");
const candidate = {
  custodyRevision: 3,
  baselineCommit: "a".repeat(40),
  escrowDigest: "e".repeat(64),
  diffSha256: "f".repeat(64),
  changedPathsDigest: "1".repeat(64),
};

function makeFixture(options: {
  verificationAgeMs?: number;
  claimClassificationReason?: string;
  evidenceAgeMs?: number;
  existingAcceptance?: Record<string, unknown> | null;
  candidateContentDigest?: string;
} = {}) {
  const reviewedCandidate = options.candidateContentDigest
    ? {
        custodyRevision: candidate.custodyRevision,
        baselineCommit: candidate.baselineCommit,
        candidateContentDigest: options.candidateContentDigest,
        diffSha256: candidate.diffSha256,
        changedPathsDigest: candidate.changedPathsDigest,
      }
    : candidate;
  const job = {
    id: jobId,
    organizationId,
    workspaceId,
    goalId,
    goalVersionId,
    repositoryBindingId,
    repositoryId,
    targetDeviceId: deviceId,
    executionRunId,
    status: "COMPLETED",
    terminalResult: {
      executionRunId,
      terminalProofDigest,
      ...(options.candidateContentDigest ? { candidateContentDigest: options.candidateContentDigest } : {}),
    },
  };
  const verification = {
    id: verificationId,
    organizationId,
    workspaceId,
    goalId,
    claimId: "dddddddd-dddd-4ddd-8ddd-dddddddddddd",
    epistemicState: "SUPPORTED",
    classificationReason: "NONE",
    independent: true,
    complete: true,
    fresh: true,
    verifierId: "planloop.independent-verifier",
    verifierVersion: "1",
    evaluatedAt: new Date(now.getTime() - (options.verificationAgeMs ?? 60_000)),
    evidenceItemIds: [evidenceId],
    claim: {
      id: "dddddddd-dddd-4ddd-8ddd-dddddddddddd",
      organizationId,
      workspaceId,
      goalId,
      epistemicState: "SUPPORTED",
      classificationReason: options.claimClassificationReason ?? "NONE",
      applicability: "APPLICABLE",
    },
  };
  const evidence = {
    id: evidenceId,
    evidenceClass: "EXECUTION_TERMINAL",
    payloadDigest: "2".repeat(64),
    observedAt: new Date(now.getTime() - (options.evidenceAgeMs ?? 60_000)),
    freshnessExpiresAt: new Date(now.getTime() + 60 * 60_000),
    scope: {
      goalId,
      goalVersionId,
      repositoryBindingId,
      executionRunId,
      engineeringExecutionJobId: jobId,
      terminalProofDigest,
      custodyRevision: candidate.custodyRevision,
      baselineCommit: candidate.baselineCommit,
      ...(options.candidateContentDigest
        ? { candidateContentDigest: options.candidateContentDigest }
        : { escrowDigest: candidate.escrowDigest }),
      diffSha256: candidate.diffSha256,
      changedPathsDigest: candidate.changedPathsDigest,
    },
  };
  let persisted: Record<string, unknown> | null = options.existingAcceptance ?? null;
  const tx = {
    $queryRaw: vi.fn(async () => []),
    engineeringExecutionPmAcceptance: {
      findFirst: vi.fn(async () => persisted),
      create: vi.fn(async ({ data }: { data: Record<string, unknown> }) => {
        persisted = { ...data, createdAt: data.createdAt ?? now };
        return persisted;
      }),
      update: vi.fn(),
      delete: vi.fn(),
    },
    engineeringExecutionJob: { findUnique: vi.fn(async () => job) },
    verification: { findUnique: vi.fn(async () => verification) },
    evidenceItem: { findMany: vi.fn(async () => [evidence]) },
    auditEvent: { create: vi.fn(async ({ data }: { data: Record<string, unknown> }) => data) },
  };
  const prisma = {
    $transaction: async (callback: (value: typeof tx) => unknown) => callback(tx),
    engineeringExecutionPmAcceptance: { findFirst: vi.fn(async () => persisted) },
    verification: { findUnique: vi.fn(async () => verification) },
  };
  return { prisma, tx, reviewedCandidate, seedAcceptance: (row: Record<string, unknown>) => { persisted = row; } };
}

function request(overrides: Record<string, unknown> = {}) {
  return {
    organizationId,
    workspaceId,
    goalId,
    jobId,
    executionRunId,
    terminalProofDigest,
    reviewedCandidate: candidate,
    decision: "ACCEPTED" as const,
    acceptedClaimCeiling: "EXECUTION_EVIDENCE" as const,
    verificationId,
    evidenceItemIds: [evidenceId],
    actorUserId,
    idempotencyKey: "pm-acceptance-request-1",
    now,
    ...overrides,
  };
}

describe("EngineeringExecution PM acceptance persistence", () => {
  it("rejects legacy self-asserted independent verification for positive PM acceptance", async () => {
    const { prisma, tx } = makeFixture();
    await expect(recordEngineeringExecutionPmAcceptance(prisma as any, request()))
      .rejects.toMatchObject({ code: "EXECUTION_PM_ACCEPTANCE_VERIFICATION_NOT_QUALIFIED" });
    expect(tx.engineeringExecutionPmAcceptance.create).not.toHaveBeenCalled();
    expect(tx.engineeringExecutionPmAcceptance.update).not.toHaveBeenCalled();
    expect(tx.engineeringExecutionPmAcceptance.delete).not.toHaveBeenCalled();
    expect(tx.auditEvent.create).not.toHaveBeenCalled();
  });

  it("also rejects legacy self-asserted independence for limited positive PM acceptance", async () => {
    const { prisma } = makeFixture();
    await expect(recordEngineeringExecutionPmAcceptance(prisma as any, request({ decision: "ACCEPTED_WITH_DECLARED_LIMITS" })))
      .rejects.toMatchObject({ code: "EXECUTION_PM_ACCEPTANCE_VERIFICATION_NOT_QUALIFIED" });
  });

  it("persists NOT_ACCEPTED against the reviewed identity with a null ceiling and immutable idempotent readback", async () => {
    const { prisma, tx } = makeFixture();
    const rejected = await recordEngineeringExecutionPmAcceptance(prisma as any, request({ decision: "NOT_ACCEPTED", acceptedClaimCeiling: null }));
    const exactRetry = await recordEngineeringExecutionPmAcceptance(prisma as any, request({ decision: "NOT_ACCEPTED", acceptedClaimCeiling: null }));

    expect(rejected).toMatchObject({
      decision: "NOT_ACCEPTED",
      acceptedClaimCeiling: null,
      reviewedCandidate: candidate,
      executionRunId,
      terminalProofDigest,
      verificationId,
      evidenceItemIds: [evidenceId],
    });
    expect(exactRetry.id).toBe(rejected.id);
    expect(tx.engineeringExecutionPmAcceptance.create).toHaveBeenCalledOnce();
    expect(tx.engineeringExecutionPmAcceptance.update).not.toHaveBeenCalled();
    expect(tx.engineeringExecutionPmAcceptance.delete).not.toHaveBeenCalled();
    expect(tx.auditEvent.create).toHaveBeenCalledWith(expect.objectContaining({
      data: expect.objectContaining({
        action: "ENGINEERING_EXECUTION_PM_DECISION_RECORDED",
        metadata: expect.objectContaining({ decision: "NOT_ACCEPTED", acceptedClaimCeiling: null, reviewedCandidate: candidate }),
      }),
    }));

    await expect(recordEngineeringExecutionPmAcceptance(prisma as any, request({ decision: "ACCEPTED", acceptedClaimCeiling: "EXECUTION_EVIDENCE" })))
      .rejects.toMatchObject({ code: "EXECUTION_PM_ACCEPTANCE_IDEMPOTENCY_CONFLICT" });
  });

  it("rejects a NOT_ACCEPTED decision that fabricates an accepted claim ceiling", async () => {
    const { prisma } = makeFixture();
    await expect(recordEngineeringExecutionPmAcceptance(prisma as any, request({ decision: "NOT_ACCEPTED" })))
      .rejects.toMatchObject({ code: "EXECUTION_PM_ACCEPTANCE_REQUEST_INVALID" });
  });

  it("does not read back an existing positive acceptance backed by a legacy self-asserted row", async () => {
    const { prisma, seedAcceptance } = makeFixture();
    seedAcceptance({ id: "persisted-acceptance", decision: "ACCEPTED", verificationId });
    await expect(readEngineeringExecutionPmAcceptance(prisma as any, { organizationId, workspaceId, jobId, executionRunId }))
      .rejects.toMatchObject({ code: "EXECUTION_PM_ACCEPTANCE_VERIFICATION_NOT_QUALIFIED" });
  });

  it("rejects caller-asserted independence before accepting stale or classified evidence", async () => {
    const stale = makeFixture({ verificationAgeMs: 25 * 60 * 60 * 1_000 });
    await expect(recordEngineeringExecutionPmAcceptance(stale.prisma as any, request()))
      .rejects.toMatchObject({ code: "EXECUTION_PM_ACCEPTANCE_VERIFICATION_NOT_QUALIFIED" });

    const classified = makeFixture({ claimClassificationReason: "CONTRADICTED" });
    await expect(recordEngineeringExecutionPmAcceptance(classified.prisma as any, request()))
      .rejects.toMatchObject({ code: "EXECUTION_PM_ACCEPTANCE_VERIFICATION_NOT_QUALIFIED" });
  });

  it("does not reach evidence freshness acceptance from an unattested independent row", async () => {
    const stale = makeFixture({ evidenceAgeMs: 25 * 60 * 60 * 1_000 });
    await expect(recordEngineeringExecutionPmAcceptance(stale.prisma as any, request()))
      .rejects.toMatchObject({ code: "EXECUTION_PM_ACCEPTANCE_VERIFICATION_NOT_QUALIFIED" });
  });

  it("rejects V2 PM acceptance when the only independence evidence is a legacy boolean", async () => {
    const candidateContentDigest = "4".repeat(64);
    const { prisma, tx, reviewedCandidate } = makeFixture({ candidateContentDigest });
    await expect(recordEngineeringExecutionPmAcceptance(prisma as any, request({ reviewedCandidate })))
      .rejects.toMatchObject({ code: "EXECUTION_PM_ACCEPTANCE_VERIFICATION_NOT_QUALIFIED" });
    expect(tx.engineeringExecutionPmAcceptance.create).not.toHaveBeenCalled();
  });

  it("rejects V2 acceptance when terminal candidate identity is absent or different", async () => {
    const candidateContentDigest = "4".repeat(64);
    const wrong = makeFixture({ candidateContentDigest: "5".repeat(64) });
    await expect(recordEngineeringExecutionPmAcceptance(wrong.prisma as any, request({ reviewedCandidate: {
      custodyRevision: candidate.custodyRevision,
      baselineCommit: candidate.baselineCommit,
      candidateContentDigest,
      diffSha256: candidate.diffSha256,
      changedPathsDigest: candidate.changedPathsDigest,
    } }))).rejects.toMatchObject({ code: "EXECUTION_PM_ACCEPTANCE_TERMINAL_MISMATCH" });
  });
});
