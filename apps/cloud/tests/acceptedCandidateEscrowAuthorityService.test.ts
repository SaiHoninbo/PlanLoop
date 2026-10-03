import { createHash } from "node:crypto";
import { describe, expect, it, vi } from "vitest";
import {
  canonicalContractBytes,
  candidateContentIdentityV1DigestFromManifest,
  computePayloadDigest,
  sha256Hex,
} from "@planloop/shared-contracts";
import {
  canonicalEngineeringExecutionPmAcceptanceDecisionV2Bytes,
} from "../src/engineeringExecutionPmAcceptanceService.js";
import {
  composeAcceptedCandidateEscrowAuthority,
  readAcceptedCandidateEscrowAuthority,
} from "../src/acceptedCandidateEscrowAuthorityService.js";

const organizationId = "11111111-1111-4111-8111-111111111111";
const workspaceId = "22222222-2222-4222-8222-222222222222";
const goalId = "33333333-3333-4333-8333-333333333333";
const goalVersionId = "44444444-4444-4444-8444-444444444444";
const repositoryBindingId = "55555555-5555-4555-8555-555555555555";
const repositoryId = "66666666-6666-4666-8666-666666666666";
const deviceId = "77777777-7777-4777-8777-777777777777";
const jobId = "88888888-8888-4888-8888-888888888888";
const executionRunId = "99999999-9999-4999-8999-999999999999";
const acceptanceId = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const actorUserId = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
const verificationId = "cccccccc-cccc-4ccc-8ccc-cccccccccccc";
const evidenceId = "dddddddd-dddd-4ddd-8ddd-dddddddddddd";
const terminalProofDigest = "e".repeat(64);
const now = new Date("2026-10-03T12:00:00.000Z");
const baselineCommit = "a".repeat(40);
const binaryPatch = new TextEncoder().encode("binary patch identity");
const sourceBytes = new TextEncoder().encode("candidate source bytes\n");
const files = [{ path: "src/change.ts", byteLength: sourceBytes.byteLength, sha256: sha256Hex(sourceBytes) }];
const changedPaths = ["src/change.ts"];
const changedPathsDigest = computePayloadDigest({ changedPaths });
const acceptedDiffSha256 = sha256Hex(binaryPatch);
const candidateContentDigest = candidateContentIdentityV1DigestFromManifest({
  baselineCommit,
  binaryPatchSha256: acceptedDiffSha256,
  files,
});

function fixture(options: { candidateDigest?: string; v1Pm?: boolean } = {}) {
  const candidateDigest = options.candidateDigest ?? candidateContentDigest;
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
    writerLeaseId: "eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee",
    status: "COMPLETED",
    terminalResult: {
      jobId,
      executionRunId,
      deviceId,
      repositoryBindingId,
      terminalProofDigest,
      status: "COMPLETED",
      candidateContentDigest: candidateDigest,
      changedPathsDigest,
    },
  };
  const evidenceObservedAt = new Date(now.getTime() - 60_000);
  const evidenceExpiresAt = new Date(now.getTime() + 60 * 60_000);
  const evidence = {
    id: evidenceId,
    evidenceClass: "EXECUTION_TERMINAL",
    payloadDigest: "f".repeat(64),
    observedAt: evidenceObservedAt,
    freshnessExpiresAt: evidenceExpiresAt,
    scope: {
      goalId,
      goalVersionId,
      repositoryBindingId,
      executionRunId,
      engineeringExecutionJobId: jobId,
      terminalProofDigest,
      candidateContentDigest,
      custodyRevision: 2,
      baselineCommit,
      diffSha256: acceptedDiffSha256,
      changedPathsDigest,
    },
  };
  const evidenceDigest = createHash("sha256").update(canonicalContractBytes(
    "ENGINEERING_EXECUTION_PM_ACCEPTANCE_EVIDENCE_V1",
    [[evidenceId, `${evidence.evidenceClass}:${evidence.payloadDigest}:${evidenceObservedAt.toISOString()}:${evidenceExpiresAt.toISOString()}`]],
  )).digest("hex");
  const pmRow: Record<string, any> = {
    id: acceptanceId,
    jobId,
    organizationId,
    workspaceId,
    goalId,
    goalVersionId,
    repositoryBindingId,
    repositoryId,
    deviceId,
    executionRunId,
    terminalProofDigest,
    reviewedCandidateSchemaVersion: options.v1Pm ? 1 : 2,
    reviewedCustodyRevision: 2,
    reviewedBaselineCommit: baselineCommit,
    reviewedEscrowDigest: options.v1Pm ? "9".repeat(64) : null,
    reviewedCandidateContentDigest: options.v1Pm ? null : candidateContentDigest,
    reviewedDiffSha256: acceptedDiffSha256,
    reviewedChangedPathsDigest: changedPathsDigest,
    decision: "ACCEPTED",
    acceptedClaimCeiling: "EXECUTION_EVIDENCE",
    verificationId,
    verifierId: "planloop.independent-verifier",
    verifierVersion: "1",
    evidenceItemIds: [evidenceId],
    evidenceDigest,
    actorUserId,
    requestDigest: "1".repeat(64),
    decisionDigest: "0".repeat(64),
    decidedAt: now,
  };
  if (!options.v1Pm) {
    pmRow.decisionDigest = createHash("sha256").update(canonicalEngineeringExecutionPmAcceptanceDecisionV2Bytes({
      acceptanceId,
      jobId,
      executionRunId,
      terminalProofDigest,
      decision: pmRow.decision,
      reviewedCustodyRevision: pmRow.reviewedCustodyRevision,
      reviewedBaselineCommit: baselineCommit,
      reviewedCandidateContentDigest: candidateContentDigest,
      reviewedDiffSha256: acceptedDiffSha256,
      reviewedChangedPathsDigest: changedPathsDigest,
      acceptedClaimCeiling: pmRow.acceptedClaimCeiling,
      verificationId,
      evidenceDigest,
      actorUserId,
      decidedAt: now.toISOString(),
    })).digest("hex");
  }
  const verification = {
    id: verificationId,
    organizationId,
    workspaceId,
    goalId,
    claimId: "ffffffff-ffff-4fff-8fff-ffffffffffff",
    epistemicState: "SUPPORTED",
    classificationReason: "NONE",
    independent: true,
    complete: true,
    fresh: true,
    verifierId: "planloop.independent-verifier",
    verifierVersion: "1",
    evaluatedAt: new Date(now.getTime() - 60_000),
    evidenceItemIds: [evidenceId],
    claim: {
      id: "ffffffff-ffff-4fff-8fff-ffffffffffff",
      organizationId,
      workspaceId,
      goalId,
      epistemicState: "SUPPORTED",
      classificationReason: "NONE",
      applicability: "APPLICABLE",
    },
  };
  const lease = {
    leaseId: job.writerLeaseId,
    executionRunId,
    expectedHead: baselineCommit,
    epoch: 1,
    fencingToken: 1,
    allowedRelativePaths: changedPaths,
  };
  const leaseEvents = [
    { action: "WRITER_LEASE_ISSUED", lease, admission: { scopeDigest: "2".repeat(64) }, occurredAt: now.toISOString() },
    {
      action: "WRITER_LEASE_RELEASED",
      lease,
      terminal: {
        executionStatus: "completed",
        terminalProofDigest,
        candidateContentDigest,
        changedPathsDigest,
      },
      occurredAt: now.toISOString(),
    },
  ];
  let persisted: Record<string, any> | null = null;
  const tx = {
    $queryRaw: vi.fn(async () => []),
    engineeringExecutionJob: { findUnique: vi.fn(async () => job) },
    engineeringExecutionPmAcceptance: { findFirst: vi.fn(async () => pmRow) },
    verification: { findUnique: vi.fn(async () => verification) },
    evidenceItem: { findMany: vi.fn(async () => [evidence]) },
    acceptedCandidateEscrowAuthority: {
      findFirst: vi.fn(async () => persisted),
      create: vi.fn(async ({ data }: { data: Record<string, any> }) => {
        persisted = { ...data };
        return persisted;
      }),
    },
    auditEvent: { create: vi.fn(async ({ data }: { data: Record<string, unknown> }) => data) },
  };
  const prisma = {
    $transaction: async (callback: (value: typeof tx) => unknown) => callback(tx),
    acceptedCandidateEscrowAuthority: { findFirst: vi.fn(async () => persisted) },
  };
  const writerLeaseCustody = { listEvents: vi.fn(async () => leaseEvents) };
  return { prisma, tx, writerLeaseCustody, pmRow, job, verification, evidence, getPersisted: () => persisted, candidateDigest };
}

function request(overrides: Record<string, unknown> = {}) {
  return {
    organizationId,
    workspaceId,
    jobId,
    executionRunId,
    terminalProofDigest,
    changedPaths,
    files,
    idempotencyKey: "accepted-escrow-1",
    actorUserId,
    now,
    ...overrides,
  };
}

describe("accepted candidate escrow Cloud authority", () => {
  it("materializes one immutable V2 authority from exact Cloud PM, verification, and evidence facts", async () => {
    const value = fixture();
    const result = await composeAcceptedCandidateEscrowAuthority(
      value.prisma as any,
      value.writerLeaseCustody as any,
      request(),
    );

    expect(result).toMatchObject({
      organizationId,
      workspaceId,
      goalId,
      goalVersionId,
      repositoryBindingId,
      repositoryId,
      deviceId,
      jobId,
      executionRunId,
      pmAcceptanceId: acceptanceId,
      terminalProofDigest,
      candidateContentDigest,
      durableEscrowProven: false,
    });
    expect(result.acceptedEscrowDigest).not.toBe(candidateContentDigest);
    expect(value.tx.acceptedCandidateEscrowAuthority.create).toHaveBeenCalledOnce();
    expect(value.tx.auditEvent.create).toHaveBeenCalledWith(expect.objectContaining({
      data: expect.objectContaining({
        action: "ACCEPTED_CANDIDATE_ESCROW_AUTHORITY_COMPOSED",
        metadata: expect.objectContaining({ durableEscrowProven: false }),
      }),
    }));
    await expect(readAcceptedCandidateEscrowAuthority(value.prisma as any, { organizationId, workspaceId, jobId, executionRunId }))
      .resolves.toMatchObject({ acceptedEscrowDigest: result.acceptedEscrowDigest, durableEscrowProven: false });

    const exactRetry = await composeAcceptedCandidateEscrowAuthority(
      value.prisma as any,
      value.writerLeaseCustody as any,
      request(),
    );
    expect(exactRetry.id).toBe(result.id);
  });

  it("rejects V1 PM approval and candidate identity substitution", async () => {
    const legacy = fixture({ v1Pm: true });
    await expect(composeAcceptedCandidateEscrowAuthority(legacy.prisma as any, legacy.writerLeaseCustody as any, request()))
      .rejects.toMatchObject({ code: "ACCEPTED_ESCROW_PM_ACCEPTANCE_REQUIRED" });

    const wrongTerminal = fixture({ candidateDigest: "9".repeat(64) });
    await expect(composeAcceptedCandidateEscrowAuthority(wrongTerminal.prisma as any, wrongTerminal.writerLeaseCustody as any, request()))
      .rejects.toMatchObject({ code: "ACCEPTED_ESCROW_PM_ACCEPTANCE_REQUIRED" });
  });

  it("rejects candidate scope rewritten after PM acceptance before creating authority", async () => {
    const value = fixture();
    Object.assign(value.evidence.scope, { candidateContentDigest: "9".repeat(64) });

    await expect(composeAcceptedCandidateEscrowAuthority(value.prisma as any, value.writerLeaseCustody as any, request()))
      .rejects.toMatchObject({ code: "ACCEPTED_ESCROW_EVIDENCE_SCOPE_OR_FRESHNESS_INVALID" });
    expect(value.tx.acceptedCandidateEscrowAuthority.create).not.toHaveBeenCalled();
  });

  it("rejects changed file identities that no longer reproduce the terminal candidate digest", async () => {
    const value = fixture();
    await expect(composeAcceptedCandidateEscrowAuthority(value.prisma as any, value.writerLeaseCustody as any, request({
      files: [{ ...files[0]!, sha256: "9".repeat(64) }],
    }))).rejects.toThrow(/candidateContentDigest_MISMATCH/);
    expect(value.tx.acceptedCandidateEscrowAuthority.create).not.toHaveBeenCalled();
  });

  it("detects persisted authority manifest tampering on readback", async () => {
    const value = fixture();
    const created = await composeAcceptedCandidateEscrowAuthority(value.prisma as any, value.writerLeaseCustody as any, request());
    const row = value.getPersisted()!;
    row.manifest = { ...row.manifest, durableEscrowProven: true };
    await expect(readAcceptedCandidateEscrowAuthority(value.prisma as any, { organizationId, workspaceId, jobId, executionRunId }))
      .rejects.toMatchObject({ code: "ACCEPTED_ESCROW_AUTHORITY_INTEGRITY_FAILURE" });
    expect(created.durableEscrowProven).toBe(false);
  });
});
