import { createHash } from "node:crypto";
import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  computePayloadDigest,
  createAcceptedCandidateEscrowManifestV2,
  candidateContentIdentityV1DigestFromManifest,
  computeWriterLeaseDigest,
  sha256Hex,
  type ExternalDurableEscrowAdmissionV1Evidence,
  type ExternalDurableEscrowAdmissionV1Expected,
} from "@planloop/shared-contracts";

const mocks = vi.hoisted(() => ({ readAuthority: vi.fn() }));
vi.mock("../src/acceptedCandidateEscrowAuthorityService.js", () => ({
  readAcceptedCandidateEscrowAuthority: mocks.readAuthority,
}));

import {
  composeExternalDurableEscrowAdmission,
  readExternalDurableEscrowAdmission,
} from "../src/externalDurableEscrowAdmissionService.js";
import { InMemoryWriterLeaseCustodyStore, recordWriterLeaseTerminal } from "../src/writerLeaseRecoveryService.js";

const organizationId = "11111111-1111-4111-8111-111111111111";
const workspaceId = "22222222-2222-4222-8222-222222222222";
const goalId = "33333333-3333-4333-8333-333333333333";
const goalVersionId = "44444444-4444-4444-8444-444444444444";
const repositoryBindingId = "55555555-5555-4555-8555-555555555555";
const repositoryId = "66666666-6666-4666-8666-666666666666";
const deviceId = "77777777-7777-4777-8777-777777777777";
const jobId = "88888888-8888-4888-8888-888888888888";
const executionRunId = "99999999-9999-4999-8999-999999999999";
const authorityId = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const actorUserId = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
const leaseId = "cccccccc-cccc-4ccc-8ccc-cccccccccccc";
const terminalProofDigest = "d".repeat(64);
const baselineCommit = "a".repeat(40);
const now = new Date("2026-10-03T12:00:00.000Z");
const binaryPatch = new TextEncoder().encode("accepted binary patch");
const fileBytes = new TextEncoder().encode("candidate source bytes\n");
const files = [{ path: "src/change.ts", byteLength: fileBytes.byteLength, sha256: sha256Hex(fileBytes) }];
const changedPaths = ["src/change.ts"];
const changedPathsDigest = computePayloadDigest({ changedPaths });
const acceptedDiffSha256 = sha256Hex(binaryPatch);
const candidateContentDigest = candidateContentIdentityV1DigestFromManifest({
  baselineCommit,
  binaryPatchSha256: acceptedDiffSha256,
  files,
});
const manifest = createAcceptedCandidateEscrowManifestV2({
  organizationId,
  workspaceId,
  goalId,
  goalVersionId,
  repositoryBindingId,
  repositoryId,
  deviceId,
  jobId,
  executionRunId,
  terminalProofDigest,
  candidateContentDigest,
  custodyRevision: 3,
  baselineCommit,
  acceptedDiffSha256,
  changedPathsDigest,
  changedPaths,
  files,
  evidence: {
    reviewEvidenceSet: new TextEncoder().encode("review evidence set v1"),
    verifier: new TextEncoder().encode("verifier evidence v1"),
    pmAcceptance: new TextEncoder().encode("PM acceptance v2"),
  },
});

const authority = {
  id: authorityId,
  organizationId,
  workspaceId,
  goalId,
  goalVersionId,
  repositoryBindingId,
  repositoryId,
  deviceId,
  jobId,
  executionRunId,
  terminalProofDigest,
  candidateContentDigest,
  custodyRevision: 3,
  baselineCommit,
  acceptedDiffSha256,
  changedPathsDigest,
  acceptedEscrowDigest: manifest.escrowDigest,
  durableEscrowProven: false,
  manifest,
};

function makeEvidence(expected: ExternalDurableEscrowAdmissionV1Expected): ExternalDurableEscrowAdmissionV1Evidence {
  const objectBytesSha256 = createHash("sha256").update("immutable external object bytes").digest("hex");
  const scope = { ...expected.scope };
  const candidate = {
    ...expected.candidate,
    files: expected.candidate.files.map(file => ({ path: file.path, sha256: file.sha256, byteLength: file.byteLength })),
  };
  return {
    schemaVersion: 1,
    purpose: "EXTERNAL_DURABLE_ESCROW_ADMISSION",
    scope,
    candidate,
    object: {
      providerId: "provider.example",
      providerAccountScopeDigest: "1".repeat(64),
      objectIdentityDigest: "2".repeat(64),
      objectVersion: "immutable-version-7",
      objectBytesSha256,
    },
    writeAcknowledgement: {
      receiptDigest: "3".repeat(64),
      objectIdentityDigest: "2".repeat(64),
      objectVersion: "immutable-version-7",
      objectBytesSha256,
      acknowledgedAt: "2026-10-03T11:59:40.000Z",
    },
    independentReadback: {
      readbackDigest: "4".repeat(64),
      objectIdentityDigest: "2".repeat(64),
      objectVersion: "immutable-version-7",
      objectBytesSha256,
      manifestDigest: expected.candidate.acceptedEscrowDigest,
      candidateContentDigest: expected.candidate.candidateContentDigest,
      acceptedDiffSha256: expected.candidate.acceptedDiffSha256,
      changedPathsDigest: expected.candidate.changedPathsDigest,
      files: candidate.files.map(file => ({ ...file })),
      observedAt: "2026-10-03T11:59:50.000Z",
    },
    durabilityProvenance: {
      authorityId: "provider.retention-policy.v1",
      evidenceDigest: "5".repeat(64),
      immutabilityMode: "VERSIONED_IMMUTABLE",
      retainUntil: "2027-10-03T12:00:00.000Z",
    },
  };
}

async function fixture() {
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
    writerLeaseId: leaseId,
    status: "COMPLETED",
    terminalResult: { jobId, executionRunId, terminalProofDigest, candidateContentDigest, changedPathsDigest },
  };
  const lease = {
    contractVersion: 1 as const,
    messageType: "writer.lease" as const,
    leaseId,
    ownerId: "dddddddd-dddd-4ddd-8ddd-dddddddddddd",
    repositoryBindingId,
    executionRunId,
    scopeDigest: "e".repeat(64),
    expectedHead: baselineCommit,
    allowedRelativePaths: changedPaths,
    issuedAt: "2026-10-03T00:00:00.000Z",
    expiresAt: "2099-10-03T13:00:00.000Z",
    renewBy: "2099-10-03T12:50:00.000Z",
    epoch: 3,
    fencingToken: 9,
  };
  const writerLeaseCustody = new InMemoryWriterLeaseCustodyStore();
  writerLeaseCustody.seedLease({ organizationId, workspaceId, lease });
  await recordWriterLeaseTerminal(writerLeaseCustody, {
    organizationId,
    workspaceId,
    repositoryBindingId,
    leaseId,
    expectedEpoch: lease.epoch,
    expectedFencingToken: lease.fencingToken,
    expectedLeaseDigest: computeWriterLeaseDigest(lease),
    terminalProofDigest,
    canonicalHead: baselineCommit,
    changedPathsDigest,
    executionStatus: "completed",
    testSummary: null,
    buildSummary: null,
    candidateContentDigest,
    occurredAt: now.toISOString(),
    terminalAt: now.toISOString(),
    now: now.getTime(),
  });
  let persisted: Record<string, any> | null = null;
  const tx = {
    externalDurableEscrowAdmission: {
      findFirst: vi.fn(async () => persisted),
      create: vi.fn(async ({ data }: { data: Record<string, any> }) => {
        persisted = { ...data };
        return persisted;
      }),
    },
    acceptedCandidateEscrowAuthority: { findFirst: vi.fn(async () => authority) },
    auditEvent: { create: vi.fn(async ({ data }: { data: Record<string, unknown> }) => data) },
  };
  const prisma = {
    engineeringExecutionJob: { findFirst: vi.fn(async () => job) },
    externalDurableEscrowAdmission: { findFirst: vi.fn(async () => persisted) },
    $transaction: vi.fn(async (callback: (value: typeof tx) => unknown) => callback(tx)),
  };
  const exactEvidence = makeEvidence({
    scope: {
      organizationId, workspaceId, goalId, goalVersionId, repositoryBindingId, repositoryId, jobId, executionRunId,
      writerLeaseId: leaseId, writerEpoch: lease.epoch, writerFencingToken: lease.fencingToken,
      terminalProofDigest, custodyRevision: authority.custodyRevision, baselineCommit,
    },
    candidate: {
      candidateContentDigest,
      acceptedEscrowDigest: manifest.escrowDigest,
      acceptedDiffSha256,
      changedPathsDigest,
      files: manifest.files.map(file => ({ path: file.path, sha256: file.sha256, byteLength: file.byteLength })),
    },
  });
  const providerVerifier = {
    verifyIndependentReadback: vi.fn(async () => ({
      evidence: exactEvidence,
      objectByteLength: 512,
      recomputedCandidateContentDigest: candidateContentDigest,
    })),
  };
  return { prisma, tx, writerLeaseCustody, providerVerifier, getPersisted: () => persisted };
}

function request(overrides: Record<string, unknown> = {}) {
  return { organizationId, workspaceId, jobId, executionRunId, evidence: { providerRequest: "opaque" }, idempotencyKey: "durable-admission-1", actorUserId, now, ...overrides };
}

describe("external durable escrow admission Cloud authority", () => {
  beforeEach(() => {
    mocks.readAuthority.mockReset();
    mocks.readAuthority.mockResolvedValue(authority);
  });

  it("persists only Cloud-verified identity metadata and returns the strict Desktop readback", async () => {
    const value = await fixture();
    const result = await composeExternalDurableEscrowAdmission(
      value.prisma as any,
      value.writerLeaseCustody as any,
      value.providerVerifier as any,
      request(),
    );

    expect(result).toMatchObject({
      schemaVersion: 1,
      purpose: "EXTERNAL_DURABLE_ESCROW_ADMISSION",
      organizationId, workspaceId, goalId, goalVersionId, repositoryBindingId, repositoryId, deviceId, jobId, executionRunId,
      writerLeaseId: leaseId,
      writerEpoch: 3,
      writerFencingToken: 9,
      candidateContentDigest,
      acceptedEscrowDigest: manifest.escrowDigest,
      durableEscrowProven: true,
    });
    expect(value.tx.externalDurableEscrowAdmission.create).toHaveBeenCalledOnce();
    const persisted = value.getPersisted()!;
    expect(persisted).not.toHaveProperty("candidateBytes");
    expect(persisted).not.toHaveProperty("providerCredential");
    expect(persisted).not.toHaveProperty("accessToken");
    expect(value.tx.auditEvent.create).toHaveBeenCalledWith(expect.objectContaining({
      data: expect.objectContaining({ action: "EXTERNAL_DURABLE_ESCROW_ADMISSION_VERIFIED" }),
    }));

    await expect(readExternalDurableEscrowAdmission(value.prisma as any, { organizationId, workspaceId, jobId, executionRunId }))
      .resolves.toMatchObject({ candidateContentDigest, durableEscrowProven: true });
  });

  it("fails closed without a configured Cloud verifier and creates no authority row", async () => {
    const value = await fixture();
    await expect(composeExternalDurableEscrowAdmission(value.prisma as any, value.writerLeaseCustody as any, undefined, request()))
      .rejects.toMatchObject({ code: "EXTERNAL_DURABLE_ESCROW_PROVIDER_NOT_CONFIGURED", httpStatus: 503 });
    expect(value.prisma.$transaction).not.toHaveBeenCalled();
    expect(value.tx.externalDurableEscrowAdmission.create).not.toHaveBeenCalled();
  });

  it("rejects a provider verifier that does not reproduce exact candidate bytes", async () => {
    const value = await fixture();
    value.providerVerifier.verifyIndependentReadback.mockResolvedValue({
      evidence: makeEvidence({
        scope: {
          organizationId, workspaceId, goalId, goalVersionId, repositoryBindingId, repositoryId, jobId, executionRunId,
          writerLeaseId: leaseId, writerEpoch: 3, writerFencingToken: 9, terminalProofDigest, custodyRevision: 3, baselineCommit,
        },
        candidate: {
          candidateContentDigest,
          acceptedEscrowDigest: manifest.escrowDigest,
          acceptedDiffSha256,
          changedPathsDigest,
          files: manifest.files.map(file => ({ path: file.path, sha256: file.sha256, byteLength: file.byteLength })),
        },
      }),
      objectByteLength: 512,
      recomputedCandidateContentDigest: "9".repeat(64),
    });

    await expect(composeExternalDurableEscrowAdmission(
      value.prisma as any, value.writerLeaseCustody as any, value.providerVerifier as any, request(),
    )).rejects.toMatchObject({ code: "EXTERNAL_DURABLE_ESCROW_READBACK_MISMATCH" });
    expect(value.prisma.$transaction).not.toHaveBeenCalled();
  });

  it("returns the same immutable record for an exact idempotent replay and rejects request conflicts", async () => {
    const value = await fixture();
    const first = await composeExternalDurableEscrowAdmission(value.prisma as any, value.writerLeaseCustody as any, value.providerVerifier as any, request());
    const exactRetry = await composeExternalDurableEscrowAdmission(value.prisma as any, value.writerLeaseCustody as any, value.providerVerifier as any, request({
      now: new Date(now.getTime() + 30_000),
    }));
    expect(exactRetry).toEqual(first);
    expect(value.tx.externalDurableEscrowAdmission.create).toHaveBeenCalledOnce();

    const conflicting = { ...value.providerVerifier, verifyIndependentReadback: vi.fn(async () => {
      const evidence = makeEvidence({
        scope: {
          organizationId, workspaceId, goalId, goalVersionId, repositoryBindingId, repositoryId, jobId, executionRunId,
          writerLeaseId: leaseId, writerEpoch: 3, writerFencingToken: 9, terminalProofDigest, custodyRevision: 3, baselineCommit,
        },
        candidate: {
          candidateContentDigest,
          acceptedEscrowDigest: manifest.escrowDigest,
          acceptedDiffSha256,
          changedPathsDigest,
          files: manifest.files.map(file => ({ path: file.path, sha256: file.sha256, byteLength: file.byteLength })),
        },
      });
      evidence.durabilityProvenance.evidenceDigest = "8".repeat(64);
      return { evidence, objectByteLength: 512, recomputedCandidateContentDigest: candidateContentDigest };
    }) };
    await expect(composeExternalDurableEscrowAdmission(value.prisma as any, value.writerLeaseCustody as any, conflicting as any, request()))
      .rejects.toMatchObject({ code: "EXTERNAL_DURABLE_ESCROW_ADMISSION_CONFLICT" });
    expect(value.tx.externalDurableEscrowAdmission.create).toHaveBeenCalledOnce();
  });

  it("detects persisted admission mutation during readback", async () => {
    const value = await fixture();
    await composeExternalDurableEscrowAdmission(value.prisma as any, value.writerLeaseCustody as any, value.providerVerifier as any, request());
    value.getPersisted()!.readbackContentDigest = "9".repeat(64);
    await expect(readExternalDurableEscrowAdmission(value.prisma as any, { organizationId, workspaceId, jobId, executionRunId }))
      .rejects.toMatchObject({ code: "EXTERNAL_DURABLE_ESCROW_ADMISSION_INTEGRITY_FAILURE" });
  });
});
