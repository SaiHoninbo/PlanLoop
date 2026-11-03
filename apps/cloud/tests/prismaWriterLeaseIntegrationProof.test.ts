import { describe, expect, it, vi } from "vitest";
import type { PrismaClient } from "@prisma/client";
import { computePayloadDigest, computeWriterLeaseDigest } from "@planloop/shared-contracts";
import { persistEngineeringExecutionTerminalResult } from "../src/engineeringExecutionJobService.js";
import {
  PrismaWriterLeaseCustodyStore,
  recordWriterLease,
  recordWriterLeaseTerminal,
  releaseWriterLease,
} from "../src/writerLeaseRecoveryService.js";

async function fixture() {
  const now = Date.now();
  const scope = {
    organizationId: "11111111-1111-4111-8111-111111111111",
    workspaceId: "22222222-2222-4222-8222-222222222222",
    repositoryBindingId: "33333333-3333-4333-8333-333333333333",
  };
  const goalId = "44444444-4444-4444-8444-444444444444";
  const jobId = "55555555-5555-4555-8555-555555555555";
  const deviceId = "66666666-6666-4666-8666-666666666666";
  const executionRunId = "77777777-7777-4777-8777-777777777777";
  const lease = {
    contractVersion: 1 as const,
    messageType: "writer.lease" as const,
    leaseId: "lease-integration-proof",
    ownerId: deviceId,
    repositoryBindingId: scope.repositoryBindingId,
    executionRunId,
    scopeDigest: "a".repeat(64),
    expectedHead: "596d4c567197159cf66e525292a3c659f05e0871",
    allowedRelativePaths: ["src"],
    issuedAt: new Date(now - 10_000).toISOString(),
    expiresAt: new Date(now + 60_000).toISOString(),
    renewBy: new Date(now + 50_000).toISOString(),
    epoch: 3,
    fencingToken: 7,
  };
  const terminalAt = new Date(now - 1_000).toISOString();
  const terminalProofDigest = "d".repeat(64);
  const changedPaths = ["src/feature.ts"];
  const changedPathsDigest = computePayloadDigest({ changedPaths });
  const candidateContentDigest = "f".repeat(64);
  const job: {
    id: string; organizationId: string; workspaceId: string; goalId: string; goalVersionId: string;
    repositoryId: string; repositoryBindingId: string; targetDeviceId: string; executionRunId: string;
    writerLeaseId: string; status: string; startedAt: Date; terminalResult: Record<string, unknown> | null;
  } = {
    id: jobId, ...scope, goalId, goalVersionId: "88888888-8888-4888-8888-888888888888",
    repositoryId: "99999999-9999-4999-8999-999999999999", targetDeviceId: deviceId,
    executionRunId, writerLeaseId: lease.leaseId, status: "RUNNING",
    startedAt: new Date(now - 5_000), terminalResult: null,
  };
  const rows: Record<string, any>[] = [];
  const custodyReads = vi.fn(async () => []);
  const tx = {
    $queryRaw: async () => [],
    organization: { findUnique: async () => ({ id: scope.organizationId, active: true }) },
    workspace: { findUnique: async () => ({ id: scope.workspaceId, organizationId: scope.organizationId, active: true }) },
    engineeringExecutionJob: {
      findUnique: async () => job,
      updateMany: async ({ data }: { data: Record<string, unknown> }) => {
        Object.assign(job, data);
        return { count: 1 };
      },
    },
    goalGitCustody: { findMany: custodyReads },
    goalGitCustodyRevision: { findUnique: async () => null },
    auditEvent: {
      findMany: async ({ where }: { where: { organizationId: string; resourceType: string; resourceId: string; action: { in: string[] } } }) =>
        rows.filter(row => row.organizationId === where.organizationId && row.resourceType === where.resourceType
          && row.resourceId === where.resourceId && where.action.in.includes(row.action)),
      create: async ({ data }: { data: Record<string, unknown> }) => {
        const row = { id: String(rows.length + 1), createdAt: new Date(now + rows.length), ...data };
        rows.push(row);
        return row;
      },
    },
  };
  const prisma = {
    ...tx,
    $transaction: async (work: (transaction: typeof tx) => Promise<unknown>) => work(tx),
  } as unknown as PrismaClient;
  const store = new PrismaWriterLeaseCustodyStore(prisma);
  await recordWriterLease(store, { ...scope, lease, occurredAt: lease.issuedAt });
  const terminalInput = {
    ...scope, leaseId: lease.leaseId, expectedEpoch: lease.epoch, expectedFencingToken: lease.fencingToken,
    expectedLeaseDigest: computeWriterLeaseDigest(lease), terminalProofDigest, canonicalHead: lease.expectedHead,
    changedPathsDigest, candidateContentDigest, executionStatus: "completed" as const,
    terminalAt, occurredAt: terminalAt, now: now - 1_000,
  };
  await recordWriterLeaseTerminal(store, terminalInput);
  const produced = await persistEngineeringExecutionTerminalResult({
    prisma, writerLeaseCustody: store, now: new Date(now),
    result: {
      ...scope, jobId, deviceId, executionRunId, writerLeaseId: lease.leaseId, status: "COMPLETED",
      finalHead: lease.expectedHead, changedPaths, changedPathsDigest, terminalProofDigest, candidateContentDigest,
      testSummary: null, buildSummary: null, failureReason: null,
    },
  });
  const request = {
    ...scope, goalId, jobId, executionRunId, leaseId: lease.leaseId,
    expectedEpoch: lease.epoch, expectedFencingToken: lease.fencingToken,
    expectedLeaseDigest: computeWriterLeaseDigest(lease), terminalProofDigest, candidateContentDigest,
    integrationCustodyRevision: 1,
  };
  return { scope, lease, job, produced, store, request, terminalInput, now, custodyReads, rows };
}

describe("Prisma WriterLease integration proof terminal identity", () => {
  it("accepts the real producer identity at the first boundary but does not release without custody", async () => {
    const context = await fixture();
    expect(context.produced.terminalResult).toBe(context.job.terminalResult);
    expect(context.job.terminalResult).toMatchObject({
      evidenceReference: `writer-lease-terminal:${context.lease.leaseId}:${context.request.terminalProofDigest}`,
      candidateContentDigest: context.request.candidateContentDigest,
    });
    expect(context.job.terminalResult).not.toHaveProperty("writerLeaseId");

    await expect(context.store.withScopeLock(context.scope, locked => locked.readIntegrationProof!(context.request)))
      .resolves.toBeNull();
    expect(context.custodyReads).toHaveBeenCalledTimes(1);
    await expect(releaseWriterLease(context.store, {
      ...context.terminalInput, occurredAt: new Date(context.now).toISOString(), now: context.now,
      integrationProofRequest: context.request,
    })).rejects.toMatchObject({ code: "WRITER_LEASE_INTEGRATION_CUSTODY_NOT_PROVEN" });
    expect(context.custodyReads).toHaveBeenCalledTimes(2);
    expect(context.rows.map(row => row.action)).toEqual(["WRITER_LEASE_ISSUED", "WRITER_LEASE_TERMINAL_RECORDED"]);
  });

  it("allows a matching optional terminal lease identity", async () => {
    const context = await fixture();
    context.job.terminalResult!.writerLeaseId = context.lease.leaseId;
    await expect(context.store.withScopeLock(context.scope, locked => locked.readIntegrationProof!(context.request)))
      .resolves.toBeNull();
    expect(context.custodyReads).toHaveBeenCalledTimes(1);
  });

  it.each([
    { name: "wrong reference", mutate: (context: Awaited<ReturnType<typeof fixture>>) => { context.job.terminalResult!.evidenceReference = "wrong"; } },
    { name: "wrong reference with matching terminal lease", mutate: (context: Awaited<ReturnType<typeof fixture>>) => { context.job.terminalResult!.writerLeaseId = context.lease.leaseId; context.job.terminalResult!.evidenceReference = "wrong"; } },
    { name: "missing reference with matching terminal lease", mutate: (context: Awaited<ReturnType<typeof fixture>>) => { context.job.terminalResult!.writerLeaseId = context.lease.leaseId; delete context.job.terminalResult!.evidenceReference; } },
    { name: "wrong job lease", mutate: (context: Awaited<ReturnType<typeof fixture>>) => { context.job.writerLeaseId = "wrong"; } },
    { name: "wrong job run", mutate: (context: Awaited<ReturnType<typeof fixture>>) => { context.job.executionRunId = "wrong"; } },
    { name: "wrong terminal run", mutate: (context: Awaited<ReturnType<typeof fixture>>) => { context.job.terminalResult!.executionRunId = "wrong"; } },
    { name: "wrong terminal proof", mutate: (context: Awaited<ReturnType<typeof fixture>>) => { context.job.terminalResult!.terminalProofDigest = "0".repeat(64); } },
    { name: "wrong candidate", mutate: (context: Awaited<ReturnType<typeof fixture>>) => { context.job.terminalResult!.candidateContentDigest = "0".repeat(64); } },
    { name: "contradictory terminal lease", mutate: (context: Awaited<ReturnType<typeof fixture>>) => { context.job.terminalResult!.writerLeaseId = "wrong"; } },
    { name: "null terminal lease", mutate: (context: Awaited<ReturnType<typeof fixture>>) => { context.job.terminalResult!.writerLeaseId = null; } },
  ])("rejects $name before reading custody", async ({ mutate }) => {
    const context = await fixture();
    mutate(context);
    await expect(context.store.withScopeLock(context.scope, locked => locked.readIntegrationProof!(context.request)))
      .resolves.toBeNull();
    expect(context.custodyReads).not.toHaveBeenCalled();
  });
});
