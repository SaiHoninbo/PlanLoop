import { describe, expect, it } from "vitest";
import { computeWriterLeaseDigest } from "@planloop/shared-contracts";
import {
  InMemoryWriterLeaseCustodyStore,
  PrismaWriterLeaseCustodyStore,
  issueWriterLeaseWithinLockedTransaction,
  recoverOrphanedWriter,
  recordWriterLease,
  recordWriterLeaseTerminal,
  recordWriterLeaseWithinLockedTransaction,
  releaseWriterLease,
  readWriterLeaseCustody,
} from "../src/writerLeaseRecoveryService.js";

const organizationId = "11111111-1111-4111-8111-111111111111";
const workspaceId = "22222222-2222-4222-8222-222222222222";
const repositoryBindingId = "binding-0809";
const lease = {
  contractVersion: 1 as const,
  messageType: "writer.lease" as const,
  leaseId: "lease-0809",
  ownerId: "writer-0809",
  repositoryBindingId,
  executionRunId: "99999999-9999-4999-8999-999999999999",
  scopeDigest: "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
  expectedHead: "596d4c567197159cf66e525292a3c659f05e0871",
  allowedRelativePaths: ["apps/browser-extension/src", "apps/cloud/src", "packages/shared-contracts"],
  issuedAt: "2026-08-27T00:00:00.000Z",
  expiresAt: "2026-08-27T01:00:00.000Z",
  renewBy: "2026-08-27T00:50:00.000Z",
  epoch: 3,
  fencingToken: 7,
};
const baseRequest = {
  organizationId,
  workspaceId,
  repositoryBindingId,
  leaseId: lease.leaseId,
  expectedEpoch: lease.epoch,
  expectedFencingToken: lease.fencingToken,
  expectedLeaseDigest: computeWriterLeaseDigest(lease),
  canonicalHead: lease.expectedHead,
  canonicalStatusDigest: "bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb",
  fencedWorktreeDigests: ["cccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccc"],
  overlappingPaths: ["apps/browser-extension/src/content/chatgpt/quickActionBar.ts"],
  idempotencyKey: "recovery-idempotency-0809",
};

const terminalFacts = {
  terminalProofDigest: "dddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddd",
  canonicalHead: lease.expectedHead,
  changedPathsDigest: "eeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeee",
  candidateContentDigest: "ffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffff",
  executionStatus: "completed" as const,
};

function integrationProofRequest(forLease = lease) {
  return {
    organizationId,
    workspaceId,
    repositoryBindingId,
    goalId: "33333333-3333-4333-8333-333333333333",
    jobId: "44444444-4444-4444-8444-444444444444",
    executionRunId: forLease.executionRunId,
    leaseId: forLease.leaseId,
    expectedEpoch: forLease.epoch,
    expectedFencingToken: forLease.fencingToken,
    expectedLeaseDigest: computeWriterLeaseDigest(forLease),
    terminalProofDigest: terminalFacts.terminalProofDigest,
    candidateContentDigest: terminalFacts.candidateContentDigest,
    integrationCustodyRevision: 1,
  };
}

function setIntegrationProof(store: InMemoryWriterLeaseCustodyStore, request = integrationProofRequest(), now = Date.parse("2026-08-27T00:30:00.000Z")) {
  store.setIntegrationProofForTests({
    organizationId: request.organizationId,
    workspaceId: request.workspaceId,
    repositoryBindingId: request.repositoryBindingId,
    goalId: request.goalId,
    jobId: request.jobId,
    executionRunId: request.executionRunId,
    writerLeaseId: request.leaseId,
    writerEpoch: request.expectedEpoch,
    writerFencingToken: request.expectedFencingToken,
    terminalProofDigest: request.terminalProofDigest,
    candidateContentDigest: request.candidateContentDigest,
    custodyId: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
    revision: request.integrationCustodyRevision,
    decisionDigest: "bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb",
    observedAt: new Date(now - 1_000).toISOString(),
  });
}

async function recordTerminal(store: InMemoryWriterLeaseCustodyStore, now = Date.parse("2026-08-27T00:29:00.000Z")) {
  return recordWriterLeaseTerminal(store, {
    organizationId,
    workspaceId,
    repositoryBindingId,
    leaseId: lease.leaseId,
    expectedEpoch: lease.epoch,
    expectedFencingToken: lease.fencingToken,
    expectedLeaseDigest: computeWriterLeaseDigest(lease),
    ...terminalFacts,
    now,
  });
}

describe("Writer lease orphan recovery authority", () => {
  it("allocates admission lease counters from the ledger and recovers the exact request receipt", async () => {
    const store = new InMemoryWriterLeaseCustodyStore();
    const now = Date.now();
    const input = {
      organizationId,
      workspaceId,
      repositoryBindingId,
      actorUserId: "55555555-5555-4555-8555-555555555555",
      deviceId: "66666666-6666-4666-8666-666666666666",
      expectedHead: "a".repeat(40),
      allowedRelativePaths: ["apps/cloud/src"],
      scopeApprovalId: "77777777-7777-4777-8777-777777777777",
      scopeDigest: "a".repeat(64),
      requestId: "admission-request-1",
      requestDigest: "b".repeat(64),
      sessionId: "88888888-8888-4888-8888-888888888888",
      now,
    };
    const scope = { organizationId, workspaceId, repositoryBindingId };
    const first = await store.withScopeLock!(scope, locked => issueWriterLeaseWithinLockedTransaction(locked, input));
    expect(first.reused).toBe(false);
    expect(first.lease).toMatchObject({
      ownerId: input.deviceId,
      repositoryBindingId,
      executionRunId: expect.any(String),
      scopeDigest: input.scopeDigest,
      expectedHead: input.expectedHead,
      allowedRelativePaths: input.allowedRelativePaths,
      epoch: 1,
      fencingToken: 1,
    });
    expect(first.admission).toEqual({
      requestId: input.requestId,
      requestDigest: input.requestDigest,
      scopeApprovalId: input.scopeApprovalId,
      scopeDigest: input.scopeDigest,
      sessionId: input.sessionId,
    });
    const retry = await store.withScopeLock!(scope, locked => issueWriterLeaseWithinLockedTransaction(locked, input));
    expect(retry).toMatchObject({ reused: true, lease: first.lease, admission: first.admission });
    await expect(store.withScopeLock!(scope, locked => issueWriterLeaseWithinLockedTransaction(locked, { ...input, requestDigest: "c".repeat(64) })))
      .rejects.toMatchObject({ code: "ADMISSION_IDEMPOTENCY_CONFLICT" });
    const events = await store.listEvents(scope);
    expect(events).toHaveLength(1);
    expect(events[0]).toMatchObject({ action: "WRITER_LEASE_ISSUED", admission: first.admission });
  });

  it("does not replace an expired unfenced predecessor during admission", async () => {
    const store = new InMemoryWriterLeaseCustodyStore();
    store.seedLease({ organizationId, workspaceId, lease });
    const input = {
      organizationId,
      workspaceId,
      repositoryBindingId,
      actorUserId: "55555555-5555-4555-8555-555555555555",
      deviceId: "66666666-6666-4666-8666-666666666666",
      expectedHead: "a".repeat(40),
      allowedRelativePaths: ["apps/cloud/src"],
      scopeApprovalId: "77777777-7777-4777-8777-777777777777",
      scopeDigest: "a".repeat(64),
      requestId: "admission-request-2",
      requestDigest: "b".repeat(64),
      now: Date.now(),
    };
    await expect(store.withScopeLock!({ organizationId, workspaceId, repositoryBindingId }, locked => issueWriterLeaseWithinLockedTransaction(locked, input)))
      .rejects.toMatchObject({ code: "WRITER_LEASE_EXPIRED_REQUIRES_FENCING" });
  });

  it("validates an admission receipt against its indexed AuditEvent row", async () => {
    const now = Date.now();
    const admittedLease = {
      ...lease,
      leaseId: "lease-admission-row",
      ownerId: "66666666-6666-4666-8666-666666666666",
      executionRunId: "77777777-7777-4777-8777-777777777777",
      expectedHead: "a".repeat(40),
      issuedAt: new Date(now).toISOString(),
      expiresAt: new Date(now + 60_000).toISOString(),
      renewBy: new Date(now + 45_000).toISOString(),
      epoch: 1,
      fencingToken: 1,
    };
    const metadata = {
      schemaVersion: 2,
      action: "WRITER_LEASE_ISSUED",
      organizationId,
      workspaceId,
      repositoryBindingId,
      lease: admittedLease,
      occurredAt: admittedLease.issuedAt,
      currentEpoch: 1,
      currentFencingToken: 1,
      recovery: null,
      terminal: null,
      admission: {
        requestId: "admission-row-request",
        requestDigest: "b".repeat(64),
        scopeApprovalId: "88888888-8888-4888-8888-888888888888",
        scopeDigest: admittedLease.scopeDigest,
      },
    };
    const row = {
      organizationId,
      actorUserId: "55555555-5555-4555-8555-555555555555",
      resourceType: "WRITER_LEASE",
      resourceId: repositoryBindingId,
      action: "WRITER_LEASE_ISSUED",
      metadata,
      createdAt: new Date(now),
    };
    const store = new PrismaWriterLeaseCustodyStore({ auditEvent: { findMany: async () => [row] } } as any);

    await expect(store.findAdmissionIssue({ organizationId, requestId: "admission-row-request" }))
      .resolves.toMatchObject({ admission: metadata.admission, lease: admittedLease });
    await expect(new PrismaWriterLeaseCustodyStore({
      auditEvent: { findMany: async () => [{ ...row, resourceId: "other-binding" }] },
    } as any).findAdmissionIssue({ organizationId, requestId: "admission-row-request" }))
      .rejects.toMatchObject({ code: "WRITER_LEASE_LEDGER_INTEGRITY_FAILURE" });
  });

  it("reads V3 admission receipts with the exact authoritative session identity", async () => {
    const now = Date.now();
    const sessionId = "88888888-8888-4888-8888-888888888888";
    const admittedLease = {
      ...lease,
      leaseId: "lease-admission-v3",
      ownerId: "66666666-6666-4666-8666-666666666666",
      executionRunId: "77777777-7777-4777-8777-777777777777",
      expectedHead: "a".repeat(40),
      issuedAt: new Date(now).toISOString(),
      expiresAt: new Date(now + 60_000).toISOString(),
      renewBy: new Date(now + 45_000).toISOString(),
      epoch: 1,
      fencingToken: 1,
    };
    const metadata = {
      schemaVersion: 3,
      action: "WRITER_LEASE_ISSUED",
      organizationId,
      workspaceId,
      repositoryBindingId,
      lease: admittedLease,
      occurredAt: admittedLease.issuedAt,
      currentEpoch: 1,
      currentFencingToken: 1,
      recovery: null,
      terminal: null,
      admission: {
        requestId: "admission-v3-request",
        requestDigest: "b".repeat(64),
        scopeApprovalId: "88888888-8888-4888-8888-888888888888",
        scopeDigest: admittedLease.scopeDigest,
        sessionId,
      },
    };
    const row = {
      organizationId,
      actorUserId: "55555555-5555-4555-8555-555555555555",
      resourceType: "WRITER_LEASE",
      resourceId: repositoryBindingId,
      action: "WRITER_LEASE_ISSUED",
      metadata,
      createdAt: new Date(now),
    };
    const store = new PrismaWriterLeaseCustodyStore({ auditEvent: { findMany: async () => [row] } } as any);

    await expect(store.findAdmissionIssue({ organizationId, requestId: "admission-v3-request" }))
      .resolves.toMatchObject({ admission: metadata.admission, lease: admittedLease });
  });

  it("reports an expired lease as unproven until an explicit fence is applied", async () => {
    const store = new InMemoryWriterLeaseCustodyStore();
    store.seedLease({ organizationId, workspaceId, lease });
    const result = await readWriterLeaseCustody(store, { organizationId, workspaceId, repositoryBindingId }, Date.parse("2026-08-28T00:00:00.000Z"));
    expect(result).toMatchObject({ resolutionStatus: "EXPIRED", writerAuthority: "UNPROVEN", nextGoalAdmission: "HOLD" });
    expect(result.predecessor).toEqual({ completion: "NOT_CLAIMED", pmPass: "NOT_CLAIMED", disposition: "INTERRUPTED_ORPHANED" });
  });

  it("fences an expired lease, increments both fences, and preserves predecessor incompleteness", async () => {
    const store = new InMemoryWriterLeaseCustodyStore();
    store.seedLease({ organizationId, workspaceId, lease });
    const result = await recoverOrphanedWriter(store, { ...baseRequest, actorUserId: "55555555-5555-4555-8555-555555555555", now: Date.parse("2026-08-28T00:00:00.000Z") });
    expect(result).toMatchObject({ status: "RECOVERED", writerAuthority: "RELEASED", reason: "LEASE_EXPIRED_AND_FENCED", currentEpoch: 4, currentFencingToken: 8, nextGoalAdmission: "HOLD" });
    expect(result.predecessor.pmPass).toBe("NOT_CLAIMED");
  });

  it("returns the exact prior readback for an idempotent retry and rejects altered retries", async () => {
    const store = new InMemoryWriterLeaseCustodyStore();
    store.seedLease({ organizationId, workspaceId, lease });
    const request = { ...baseRequest, actorUserId: "55555555-5555-4555-8555-555555555555", now: Date.parse("2026-08-28T00:00:00.000Z") };
    const first = await recoverOrphanedWriter(store, request);
    const retry = await recoverOrphanedWriter(store, request);
    expect(retry).toMatchObject({ ...first, status: "ALREADY_APPLIED" });
    expect(retry.recovery).toEqual(first.recovery);
    await expect(recoverOrphanedWriter(store, { ...request, canonicalStatusDigest: "dddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddd" })).rejects.toMatchObject({ code: "WRITER_LEASE_RECOVERY_IDEMPOTENCY_CONFLICT" });
  });

  it("fails closed for an active lease and for an unknown lease", async () => {
    const store = new InMemoryWriterLeaseCustodyStore();
    const activeLease = { ...lease, expiresAt: "2026-08-29T01:00:00.000Z", renewBy: "2026-08-29T00:50:00.000Z" };
    store.seedLease({ organizationId, workspaceId, lease: activeLease });
    await expect(recoverOrphanedWriter(store, { ...baseRequest, expectedLeaseDigest: computeWriterLeaseDigest(activeLease), actorUserId: "55555555-5555-4555-8555-555555555555", now: Date.parse("2026-08-28T00:00:00.000Z") })).rejects.toMatchObject({ code: "WRITER_LEASE_STILL_ACTIVE" });
    await expect(recoverOrphanedWriter(new InMemoryWriterLeaseCustodyStore(), { ...baseRequest, actorUserId: "55555555-5555-4555-8555-555555555555", now: Date.parse("2026-08-28T00:00:00.000Z") })).rejects.toMatchObject({ code: "WRITER_LEASE_NOT_FOUND" });
  });

  it("replays a monotonic renewal and refuses a late renewal as orphan evidence", async () => {
    const renewed = { ...lease, expiresAt: "2026-08-28T01:00:00.000Z", renewBy: "2026-08-28T00:50:00.000Z" };
    const store = new InMemoryWriterLeaseCustodyStore();
    store.seedLease({ organizationId, workspaceId, lease });
    await store.appendEvent({ action: "WRITER_LEASE_RENEWED", organizationId, workspaceId, repositoryBindingId, lease: renewed, occurredAt: "2026-08-27T00:55:00.000Z", actorUserId: "55555555-5555-4555-8555-555555555555", currentEpoch: renewed.epoch, currentFencingToken: renewed.fencingToken, recovery: null });
    await expect(readWriterLeaseCustody(store, { organizationId, workspaceId, repositoryBindingId }, Date.parse("2026-08-28T00:30:00.000Z"))).resolves.toMatchObject({ resolutionStatus: "ACTIVE", writerAuthority: "ACTIVE", lease: renewed });

    const late = { ...lease, expiresAt: "2026-08-27T02:00:00.000Z", renewBy: "2026-08-27T01:30:00.000Z" };
    const lateStore = new InMemoryWriterLeaseCustodyStore();
    lateStore.seedLease({ organizationId, workspaceId, lease });
    await lateStore.appendEvent({ action: "WRITER_LEASE_RENEWED", organizationId, workspaceId, repositoryBindingId, lease: late, occurredAt: "2026-08-27T01:45:00.000Z", actorUserId: "55555555-5555-4555-8555-555555555555", currentEpoch: late.epoch, currentFencingToken: late.fencingToken, recovery: null });
    const lateReadback = await readWriterLeaseCustody(lateStore, { organizationId, workspaceId, repositoryBindingId }, Date.parse("2026-08-28T00:00:00.000Z"));
    expect(lateReadback.renewalAfterRenewByObserved).toBe(true);
    await expect(recoverOrphanedWriter(lateStore, { ...baseRequest, expectedLeaseDigest: computeWriterLeaseDigest(late), actorUserId: "55555555-5555-4555-8555-555555555555", now: Date.parse("2026-08-28T00:00:00.000Z") })).rejects.toMatchObject({ code: "WRITER_LEASE_RENEWAL_AFTER_RENEW_BY" });

    const lateAgainstPreviousDeadline = { ...lease, expiresAt: "2026-08-28T03:00:00.000Z", renewBy: "2026-08-28T02:00:00.000Z" };
    const previousDeadlineStore = new InMemoryWriterLeaseCustodyStore();
    previousDeadlineStore.seedLease({ organizationId, workspaceId, lease });
    await previousDeadlineStore.appendEvent({ action: "WRITER_LEASE_RENEWED", organizationId, workspaceId, repositoryBindingId, lease: lateAgainstPreviousDeadline, occurredAt: "2026-08-27T00:55:00.000Z", actorUserId: "55555555-5555-4555-8555-555555555555", currentEpoch: lateAgainstPreviousDeadline.epoch, currentFencingToken: lateAgainstPreviousDeadline.fencingToken, recovery: null });
    await expect(readWriterLeaseCustody(previousDeadlineStore, { organizationId, workspaceId, repositoryBindingId }, Date.parse("2026-08-28T00:00:00.000Z"))).resolves.toMatchObject({ renewalAfterRenewByObserved: true, resolutionStatus: "ACTIVE" });
  });

  it("keeps an exact idempotent retry valid after the request TTL", async () => {
    const store = new InMemoryWriterLeaseCustodyStore();
    store.seedLease({ organizationId, workspaceId, lease });
    const request = { ...baseRequest, actorUserId: "55555555-5555-4555-8555-555555555555", requestedAt: "2026-08-28T00:00:00.000Z", expiresAt: "2026-08-28T00:05:00.000Z", now: Date.parse("2026-08-28T00:01:00.000Z") };
    const first = await recoverOrphanedWriter(store, request);
    const retry = await recoverOrphanedWriter(store, { ...request, now: Date.parse("2026-08-28T00:06:00.000Z") });
    expect(retry).toMatchObject({ status: "ALREADY_APPLIED", recovery: first.recovery });
  });

  it("keeps the recovery readback stable while V1 rejects successor issuance", async () => {
    const store = new InMemoryWriterLeaseCustodyStore();
    store.seedLease({ organizationId, workspaceId, lease });
    const request = { ...baseRequest, actorUserId: "55555555-5555-4555-8555-555555555555", now: Date.parse("2026-08-28T00:00:00.000Z") };
    const first = await recoverOrphanedWriter(store, request);
    const successor = { ...lease, leaseId: "lease-successor-after-recovery", ownerId: "writer-successor", epoch: 5, fencingToken: 9, issuedAt: "2026-08-28T00:00:02.000Z", expiresAt: "2026-08-29T01:00:00.000Z", renewBy: "2026-08-29T00:50:00.000Z" };
    await expect(store.appendEvent({ action: "WRITER_LEASE_ISSUED", organizationId, workspaceId, repositoryBindingId, lease: successor, occurredAt: "2026-08-28T00:00:02.000Z", actorUserId: null, currentEpoch: 5, currentFencingToken: 9, recovery: null })).rejects.toMatchObject({ code: "WRITER_LEASE_SUCCESSOR_OUT_OF_SCOPE" });
    const retry = await recoverOrphanedWriter(store, { ...request, now: Date.parse("2026-08-28T00:00:03.000Z") });
    expect(retry).toEqual({ ...first, status: "ALREADY_APPLIED" });
  });

  it("fails closed when a fenced predecessor coexists with any active lease", async () => {
    const store = new InMemoryWriterLeaseCustodyStore();
    store.seedLease({ organizationId, workspaceId, lease });
    await recoverOrphanedWriter(store, { ...baseRequest, actorUserId: "55555555-5555-4555-8555-555555555555", now: Date.parse("2026-08-28T00:00:00.000Z") });
    const successor = { ...lease, leaseId: "lease-successor-after-fence", ownerId: "writer-successor", epoch: 5, fencingToken: 9, issuedAt: "2026-08-28T00:00:02.000Z", expiresAt: "2026-08-29T01:00:00.000Z", renewBy: "2026-08-29T00:50:00.000Z" };
    await expect(store.appendEvent({ action: "WRITER_LEASE_ISSUED", organizationId, workspaceId, repositoryBindingId, lease: successor, occurredAt: "2026-08-28T00:00:02.000Z", actorUserId: null, currentEpoch: 5, currentFencingToken: 9, recovery: null })).rejects.toMatchObject({ code: "WRITER_LEASE_SUCCESSOR_OUT_OF_SCOPE" });
    await expect(readWriterLeaseCustody(store, { organizationId, workspaceId, repositoryBindingId }, Date.parse("2026-08-28T00:00:03.000Z"))).resolves.toMatchObject({ resolutionStatus: "FENCED", writerAuthority: "RELEASED" });
  });

  it("fences when the observed canonical head has advanced beyond the predecessor baseline", async () => {
    const store = new InMemoryWriterLeaseCustodyStore();
    store.seedLease({ organizationId, workspaceId, lease });
    const observedCanonicalHead = "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa";
    const result = await recoverOrphanedWriter(store, { ...baseRequest, canonicalHead: observedCanonicalHead, actorUserId: "55555555-5555-4555-8555-555555555555", now: Date.parse("2026-08-28T00:00:00.000Z") });
    expect(result).toMatchObject({ status: "RECOVERED", writerAuthority: "RELEASED", resolutionStatus: "FENCED" });
  });

  it("fails closed when a later issuance reuses lower fence counters", async () => {
    const store = new InMemoryWriterLeaseCustodyStore();
    store.seedLease({ organizationId, workspaceId, lease });
    await recoverOrphanedWriter(store, { ...baseRequest, actorUserId: "55555555-5555-4555-8555-555555555555", now: Date.parse("2026-08-28T00:00:00.000Z") });
    const lowerLease = { ...lease, leaseId: "lease-lower", ownerId: "writer-lower", epoch: 1, fencingToken: 1 };
    await expect(store.appendEvent({ action: "WRITER_LEASE_ISSUED", organizationId, workspaceId, repositoryBindingId, lease: lowerLease, occurredAt: "2026-08-28T00:00:02.000Z", actorUserId: null, currentEpoch: 1, currentFencingToken: 1, recovery: null })).rejects.toMatchObject({ code: "WRITER_LEASE_LEDGER_INTEGRITY_FAILURE" });
  });

  it("rejects a lower lease tuple even when its event carries forged high counters", async () => {
    const store = new InMemoryWriterLeaseCustodyStore();
    store.seedLease({ organizationId, workspaceId, lease });
    const lowerLease = { ...lease, leaseId: "lease-lower-high-event", ownerId: "writer-lower", epoch: 1, fencingToken: 1, issuedAt: "2026-08-28T00:00:02.000Z", expiresAt: "2026-08-29T01:00:00.000Z", renewBy: "2026-08-29T00:50:00.000Z" };
    await expect(store.appendEvent({ action: "WRITER_LEASE_ISSUED", organizationId, workspaceId, repositoryBindingId, lease: lowerLease, occurredAt: "2026-08-28T00:00:02.000Z", actorUserId: null, currentEpoch: 4, currentFencingToken: 8, recovery: null })).rejects.toMatchObject({ code: "WRITER_LEASE_LEDGER_INTEGRITY_FAILURE" });
  });

  it("rejects a second unfenced lease instead of hiding an expired predecessor", async () => {
    const store = new InMemoryWriterLeaseCustodyStore();
    store.seedLease({ organizationId, workspaceId, lease });
    const successor = { ...lease, leaseId: "lease-successor", ownerId: "writer-successor", epoch: 4, fencingToken: 8, issuedAt: "2026-08-28T00:00:02.000Z", expiresAt: "2026-08-29T01:00:00.000Z", renewBy: "2026-08-29T00:50:00.000Z" };
    await expect(store.appendEvent({ action: "WRITER_LEASE_ISSUED", organizationId, workspaceId, repositoryBindingId, lease: successor, occurredAt: "2026-08-28T00:00:02.000Z", actorUserId: null, currentEpoch: 4, currentFencingToken: 8, recovery: null })).rejects.toMatchObject({ code: "WRITER_LEASE_MULTIPLE_UNFENCED" });
  });

  it("rejects renewal counter jumps and duplicate issue mutations", async () => {
    const store = new InMemoryWriterLeaseCustodyStore();
    store.seedLease({ organizationId, workspaceId, lease });
    const renewed = { ...lease, expiresAt: "2026-08-27T02:00:00.000Z", renewBy: "2026-08-27T01:30:00.000Z" };
    await expect(store.appendEvent({ action: "WRITER_LEASE_RENEWED", organizationId, workspaceId, repositoryBindingId, lease: renewed, occurredAt: "2026-08-27T00:55:00.000Z", actorUserId: null, currentEpoch: 4, currentFencingToken: 8, recovery: null })).rejects.toMatchObject({ code: "WRITER_LEASE_LEDGER_INTEGRITY_FAILURE" });
    await expect(store.appendEvent({ action: "WRITER_LEASE_ISSUED", organizationId, workspaceId, repositoryBindingId, lease, occurredAt: "2026-08-27T00:00:01.000Z", actorUserId: null, currentEpoch: 4, currentFencingToken: 8, recovery: null })).rejects.toMatchObject({ code: "WRITER_LEASE_LEDGER_INTEGRITY_FAILURE" });
    await expect(store.appendEvent({ action: "WRITER_LEASE_ISSUED", organizationId, workspaceId, repositoryBindingId, lease, occurredAt: lease.issuedAt, actorUserId: null, currentEpoch: 4, currentFencingToken: 8, recovery: null })).rejects.toMatchObject({ code: "WRITER_LEASE_LEDGER_INTEGRITY_FAILURE" });
  });

  it("keeps scope counters unchanged when a terminal event is recorded", async () => {
    const store = new InMemoryWriterLeaseCustodyStore();
    store.seedLease({ organizationId, workspaceId, lease });
    const now = Date.parse("2026-08-27T00:29:00.000Z");
    await expect(recordTerminal(store, now)).resolves.toMatchObject({
      writerAuthority: "ACTIVE", currentEpoch: 3, currentFencingToken: 7,
    });
    await expect(store.listEvents({ organizationId, workspaceId, repositoryBindingId })).resolves.toHaveLength(2);
  });

  it.each([
    { currentEpoch: 4, currentFencingToken: 7 },
    { currentEpoch: 3, currentFencingToken: 8 },
    { currentEpoch: 4, currentFencingToken: 8 },
  ])("rejects terminal counter changes to $currentEpoch/$currentFencingToken on append and readback", async (counters) => {
    const scope = { organizationId, workspaceId, repositoryBindingId };
    const store = new InMemoryWriterLeaseCustodyStore();
    store.seedLease({ organizationId, workspaceId, lease });
    const terminalAt = "2026-08-27T00:29:00.000Z";
    const forged = {
      action: "WRITER_LEASE_TERMINAL_RECORDED" as const,
      ...scope,
      lease,
      occurredAt: terminalAt,
      actorUserId: null,
      ...counters,
      recovery: null,
      terminal: { ...terminalFacts, terminalAt, testSummary: null, buildSummary: null },
    };
    const priorEvents = await store.listEvents(scope);
    await expect(store.appendEvent(forged)).rejects.toMatchObject({ code: "WRITER_LEASE_LEDGER_INTEGRITY_FAILURE" });
    await expect(store.listEvents(scope)).resolves.toEqual(priorEvents);
    const corruptedStore = {
      listEvents: async () => [...priorEvents, forged],
      appendEvent: async () => undefined,
    };
    await expect(readWriterLeaseCustody(corruptedStore, scope, Date.parse(terminalAt)))
      .rejects.toMatchObject({ code: "WRITER_LEASE_LEDGER_INTEGRITY_FAILURE" });
  });

  it("rejects malformed persisted recovery metadata and impossible dates", async () => {
    const store = new InMemoryWriterLeaseCustodyStore();
    await expect(store.appendEvent({ action: "WRITER_LEASE_ISSUED", organizationId, workspaceId, repositoryBindingId, lease, occurredAt: "2026-02-30T00:00:00.000Z", actorUserId: null, currentEpoch: lease.epoch, currentFencingToken: lease.fencingToken, recovery: null })).rejects.toMatchObject({ code: "WRITER_LEASE_LEDGER_INTEGRITY_FAILURE" });
    const recoveryStore = new InMemoryWriterLeaseCustodyStore();
    recoveryStore.seedLease({ organizationId, workspaceId, lease });
    const recovery = await recoverOrphanedWriter(recoveryStore, { ...baseRequest, fencedWorktreeDigests: ["aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa", "cccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccc"], actorUserId: "55555555-5555-4555-8555-555555555555", now: Date.parse("2026-08-28T00:00:00.000Z") });
    await expect(recoveryStore.appendEvent({ action: "WRITER_LEASE_FENCED", organizationId, workspaceId, repositoryBindingId, lease, occurredAt: "2026-08-28T00:00:01.000Z", actorUserId: null, currentEpoch: 5, currentFencingToken: 9, recovery: { ...recovery.recovery, reason: "LEASE_EXPIRED_AND_FENCED", canonicalHead: lease.expectedHead, canonicalStatusDigest: baseRequest.canonicalStatusDigest, fencedWorktreeDigests: [...baseRequest.fencedWorktreeDigests].reverse(), overlappingPaths: [...baseRequest.overlappingPaths] } })).rejects.toMatchObject({ code: "WRITER_LEASE_LEDGER_INTEGRITY_FAILURE" });
  });

  it("fails closed when mutation locking is unavailable", async () => {
    const unlocked = {
      listEvents: async () => [],
      appendEvent: async () => undefined,
    };
    await expect(recoverOrphanedWriter(unlocked, { ...baseRequest, actorUserId: "55555555-5555-4555-8555-555555555555", now: Date.parse("2026-08-28T00:00:00.000Z") })).rejects.toMatchObject({ code: "WRITER_LEASE_SERIALIZATION_REQUIRED" });
    await expect(recordWriterLease(unlocked, { organizationId, workspaceId, lease })).rejects.toMatchObject({ code: "WRITER_LEASE_SERIALIZATION_REQUIRED" });
  });

  it("supports issue recording in an already locked transaction without acquiring a nested lock", async () => {
    const normalStore = new InMemoryWriterLeaseCustodyStore();
    await recordWriterLease(normalStore, { organizationId, workspaceId, lease, occurredAt: lease.issuedAt });
    await expect(normalStore.listEvents({ organizationId, workspaceId, repositoryBindingId })).resolves.toHaveLength(1);

    const transactionStore = new InMemoryWriterLeaseCustodyStore();
    const ledgerWithinTransaction = {
      listEvents: transactionStore.listEvents.bind(transactionStore),
      appendEvent: transactionStore.appendEvent.bind(transactionStore),
    };
    await recordWriterLeaseWithinLockedTransaction(ledgerWithinTransaction, { organizationId, workspaceId, lease, occurredAt: lease.issuedAt });
    await expect(transactionStore.listEvents({ organizationId, workspaceId, repositoryBindingId })).resolves.toHaveLength(1);
  });

  it("requires fence counters to advance beyond the fenced lease", async () => {
    const store = new InMemoryWriterLeaseCustodyStore();
    store.seedLease({ organizationId, workspaceId, lease });
    await expect(store.appendEvent({ action: "WRITER_LEASE_FENCED", organizationId, workspaceId, repositoryBindingId, lease, occurredAt: "2026-08-28T00:00:00.000Z", actorUserId: null, currentEpoch: lease.epoch, currentFencingToken: lease.fencingToken, recovery: { recoveryId: "recovery-equal", idempotencyKey: "idempotency-equal", requestDigest: baseRequest.expectedLeaseDigest, reason: "LEASE_ALREADY_FENCED", canonicalHead: lease.expectedHead, canonicalStatusDigest: baseRequest.canonicalStatusDigest, fencedWorktreeDigests: baseRequest.fencedWorktreeDigests, overlappingPaths: baseRequest.overlappingPaths } })).rejects.toMatchObject({ code: "WRITER_LEASE_LEDGER_INTEGRITY_FAILURE" });
  });

  it("requires exact lease identity for idempotent terminal retries", async () => {
    const store = new InMemoryWriterLeaseCustodyStore();
    store.seedLease({ organizationId, workspaceId, lease });
    const now = Date.parse("2026-08-27T00:29:00.000Z");
    await recordTerminal(store, now);
    await recordTerminal(store, now);
    const scope = { organizationId, workspaceId, repositoryBindingId };
    const originalEvents = await store.listEvents(scope);
    expect(originalEvents.filter(event => event.action === "WRITER_LEASE_TERMINAL_RECORDED")).toHaveLength(1);

    const identity = {
      organizationId,
      workspaceId,
      repositoryBindingId,
      leaseId: lease.leaseId,
      expectedEpoch: lease.epoch,
      expectedFencingToken: lease.fencingToken,
      expectedLeaseDigest: computeWriterLeaseDigest(lease),
      ...terminalFacts,
      now,
    };
    for (const changed of [
      { expectedEpoch: lease.epoch + 1 },
      { expectedFencingToken: lease.fencingToken + 1 },
      { expectedLeaseDigest: "0".repeat(64) },
    ]) {
      await expect(recordWriterLeaseTerminal(store, { ...identity, ...changed }))
        .rejects.toMatchObject({ code: "WRITER_LEASE_TARGET_CHANGED" });
    }
    await expect(recordWriterLeaseTerminal(store, { ...identity, leaseId: "different-lease" }))
      .rejects.toMatchObject({ code: "WRITER_LEASE_NOT_FOUND" });
    await expect(store.listEvents(scope)).resolves.toHaveLength(originalEvents.length);
    await expect(readWriterLeaseCustody(store, scope, now)).resolves.toMatchObject({
      writerAuthority: "ACTIVE", resolutionStatus: "ACTIVE", lease: { leaseId: lease.leaseId },
    });
    // A matching retry remains idempotent after expiry and does not restore authority.
    await expect(recordWriterLeaseTerminal(store, {
      ...identity,
      terminalAt: new Date(now).toISOString(),
      occurredAt: new Date(now).toISOString(),
      now: Date.parse(lease.expiresAt) + 1_000,
    })).resolves.toMatchObject({ writerAuthority: "UNPROVEN", resolutionStatus: "EXPIRED" });
    await expect(store.listEvents(scope)).resolves.toHaveLength(originalEvents.length);
  });

  it("enforces terminal replay identity through the Prisma custody adapter", async () => {
    const now = Date.now();
    const freshLease = {
      ...lease,
      issuedAt: new Date(now - 10_000).toISOString(),
      expiresAt: new Date(now + 60_000).toISOString(),
      renewBy: new Date(now + 50_000).toISOString(),
    };
    const rows: any[] = [];
    let transactionCount = 0;
    let lockCount = 0;
    const tx = {
      $queryRaw: async () => { lockCount += 1; return []; },
      organization: { findUnique: async () => ({ id: organizationId, active: true }) },
      workspace: { findUnique: async () => ({ id: workspaceId, organizationId, active: true }) },
      engineeringExecutionJob: { findUnique: async () => null },
      goalGitCustody: { findMany: async () => [] },
      goalGitCustodyRevision: { findUnique: async () => null },
      auditEvent: {
        findMany: async ({ where }: any) => rows.filter(row => row.organizationId === where.organizationId
          && row.resourceType === where.resourceType && row.resourceId === where.resourceId
          && where.action.in.includes(row.action)),
        create: async ({ data }: any) => {
          const row = { id: String(rows.length + 1).padStart(4, "0"), createdAt: new Date(now + rows.length), ...data };
          rows.push(row);
          return row;
        },
      },
    };
    const prisma = { ...tx, $transaction: async (work: (value: typeof tx) => Promise<unknown>) => {
      transactionCount += 1;
      return work(tx);
    } };
    const store = new PrismaWriterLeaseCustodyStore(prisma as never);
    await recordWriterLease(store, { organizationId, workspaceId, lease: freshLease, occurredAt: freshLease.issuedAt });
    const scope = { organizationId, workspaceId, repositoryBindingId };
    const terminalAt = new Date(now - 1_000).toISOString();
    const identity = {
      ...scope,
      leaseId: freshLease.leaseId,
      expectedEpoch: freshLease.epoch,
      expectedFencingToken: freshLease.fencingToken,
      expectedLeaseDigest: computeWriterLeaseDigest(freshLease),
      ...terminalFacts,
      terminalAt,
      occurredAt: terminalAt,
      now: now - 1_000,
    };
    await expect(recordWriterLeaseTerminal(store, identity)).resolves.toMatchObject({ writerAuthority: "ACTIVE" });
    await expect(recordWriterLeaseTerminal(store, identity)).resolves.toMatchObject({ writerAuthority: "ACTIVE" });
    const originalEvents = await store.listEvents(scope);
    expect(originalEvents.filter(event => event.action === "WRITER_LEASE_TERMINAL_RECORDED")).toHaveLength(1);
    for (const changed of [
      { expectedEpoch: freshLease.epoch + 1 },
      { expectedFencingToken: freshLease.fencingToken + 1 },
      { expectedLeaseDigest: "0".repeat(64) },
    ]) {
      await expect(recordWriterLeaseTerminal(store, { ...identity, ...changed }))
        .rejects.toMatchObject({ code: "WRITER_LEASE_TARGET_CHANGED" });
    }
    await expect(recordWriterLeaseTerminal(store, { ...identity, candidateContentDigest: "0".repeat(64) }))
      .rejects.toMatchObject({ code: "WRITER_LEASE_TERMINAL_CONFLICT" });
    await expect(recordWriterLeaseTerminal(store, { ...identity, leaseId: "different-lease" }))
      .rejects.toMatchObject({ code: "WRITER_LEASE_NOT_FOUND" });
    await expect(releaseWriterLease(store, { ...identity, now }))
      .rejects.toMatchObject({ code: "WRITER_LEASE_INTEGRATION_CUSTODY_REQUIRED" });
    await expect(releaseWriterLease(store, { ...identity, now, integrationProofRequest: integrationProofRequest(freshLease) }))
      .rejects.toMatchObject({ code: "WRITER_LEASE_INTEGRATION_CUSTODY_NOT_PROVEN" });
    await expect(store.listEvents(scope)).resolves.toHaveLength(originalEvents.length);
    await expect(readWriterLeaseCustody(store, scope, now)).resolves.toMatchObject({ writerAuthority: "ACTIVE", resolutionStatus: "ACTIVE" });
    expect(transactionCount).toBeGreaterThan(0);
    expect(lockCount).toBeGreaterThan(0);
  });

  it("replays legacy V1 and V2 issued ledger rows from persisted audit metadata", async () => {
    const now = Date.parse(lease.expiresAt) - 1_000;
    const scope = { organizationId, workspaceId, repositoryBindingId };
    for (const schemaVersion of [1, 2] as const) {
      const metadata: Record<string, unknown> = {
        schemaVersion,
        action: "WRITER_LEASE_ISSUED",
        organizationId,
        workspaceId,
        repositoryBindingId,
        lease,
        occurredAt: lease.issuedAt,
        actorUserId: null,
        currentEpoch: lease.epoch,
        currentFencingToken: lease.fencingToken,
        recovery: null,
        ...(schemaVersion === 2 ? {
          terminal: null,
          admission: {
            requestId: "legacy-v2-admission",
            requestDigest: "b".repeat(64),
            scopeApprovalId: "77777777-7777-4777-8777-777777777777",
            scopeDigest: lease.scopeDigest,
          },
        } : {}),
      };
      const row = {
        id: `legacy-event-v${schemaVersion}`,
        organizationId,
        actorUserId: null,
        resourceType: "WRITER_LEASE",
        resourceId: repositoryBindingId,
        action: "WRITER_LEASE_ISSUED",
        metadata,
        createdAt: new Date(lease.issuedAt),
      };
      const tx = {
        $queryRaw: async () => [],
        organization: { findUnique: async () => ({ id: organizationId, active: true }) },
        workspace: { findUnique: async () => ({ id: workspaceId, organizationId, active: true }) },
        auditEvent: { findMany: async () => [row] },
      };
      const prisma = { ...tx, $transaction: async (work: (value: typeof tx) => Promise<unknown>) => work(tx) };
      const store = new PrismaWriterLeaseCustodyStore(prisma as never);
      await expect(readWriterLeaseCustody(store, scope, now)).resolves.toMatchObject({
        lease,
        writerAuthority: "ACTIVE",
        resolutionStatus: "ACTIVE",
        currentEpoch: lease.epoch,
        currentFencingToken: lease.fencingToken,
      });
    }
  });

  it("records a normal terminal release and admits only a higher-token successor", async () => {
    const store = new InMemoryWriterLeaseCustodyStore();
    store.seedLease({ organizationId, workspaceId, lease });
    const now = Date.parse("2026-08-27T00:30:00.000Z");
    await recordTerminal(store);
    const integration = integrationProofRequest();
    setIntegrationProof(store, integration, now);
    const released = await releaseWriterLease(store, {
      organizationId,
      workspaceId,
      repositoryBindingId,
      leaseId: lease.leaseId,
      expectedEpoch: lease.epoch,
      expectedFencingToken: lease.fencingToken,
      expectedLeaseDigest: computeWriterLeaseDigest(lease),
      ...terminalFacts,
      integrationProofRequest: integration,
      now,
    });
    expect(released).toMatchObject({ resolutionStatus: "FENCED", writerAuthority: "RELEASED", reason: "LEASE_RELEASED", nextGoalAdmission: "ALLOWED_AFTER_FRESH_BASELINE" });
    await expect(store.listEvents({ organizationId, workspaceId, repositoryBindingId })).resolves.toContainEqual(expect.objectContaining({
      action: "WRITER_LEASE_RELEASED",
      terminal: expect.objectContaining({ executionStatus: "completed" }),
      integrationProof: expect.objectContaining({
        custodyId: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
        revision: 1,
        decisionDigest: "bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb",
        writerLeaseId: lease.leaseId,
        writerEpoch: lease.epoch,
        writerFencingToken: lease.fencingToken,
        terminalProofDigest: terminalFacts.terminalProofDigest,
        candidateContentDigest: terminalFacts.candidateContentDigest,
      }),
    }));
    const successor = { ...lease, leaseId: "lease-successor-managed", ownerId: "writer-successor-managed", epoch: 5, fencingToken: 9, issuedAt: "2026-08-27T00:31:00.000Z", expiresAt: "2026-08-27T01:31:00.000Z", renewBy: "2026-08-27T01:21:00.000Z" };
    await store.appendEvent({ action: "WRITER_LEASE_ISSUED", organizationId, workspaceId, repositoryBindingId, lease: successor, occurredAt: successor.issuedAt, actorUserId: null, currentEpoch: 5, currentFencingToken: 9, recovery: null, terminal: null });
    await expect(readWriterLeaseCustody(store, { organizationId, workspaceId, repositoryBindingId }, now)).resolves.toMatchObject({ resolutionStatus: "ACTIVE", writerAuthority: "ACTIVE", lease: successor });
  });

  it("keeps the exact terminal WriterLease active until Cloud proves the exact integration revision", async () => {
    const store = new InMemoryWriterLeaseCustodyStore();
    store.seedLease({ organizationId, workspaceId, lease });
    const now = Date.parse("2026-08-27T00:30:00.000Z");
    const terminal = await recordTerminal(store, now - 2_000);
    expect(terminal).toMatchObject({ resolutionStatus: "ACTIVE", writerAuthority: "ACTIVE", lease: { leaseId: lease.leaseId, epoch: lease.epoch, fencingToken: lease.fencingToken } });

    const releaseInput = {
      organizationId,
      workspaceId,
      repositoryBindingId,
      leaseId: lease.leaseId,
      expectedEpoch: lease.epoch,
      expectedFencingToken: lease.fencingToken,
      expectedLeaseDigest: computeWriterLeaseDigest(lease),
      ...terminalFacts,
      now,
    };
    await expect(releaseWriterLease(store, releaseInput))
      .rejects.toMatchObject({ code: "WRITER_LEASE_INTEGRATION_CUSTODY_REQUIRED" });
    await expect(readWriterLeaseCustody(store, { organizationId, workspaceId, repositoryBindingId }, now))
      .resolves.toMatchObject({ resolutionStatus: "ACTIVE", writerAuthority: "ACTIVE", lease: { leaseId: lease.leaseId } });

    const exactIntegrationRequest = integrationProofRequest();
    setIntegrationProof(store, {
      ...exactIntegrationRequest,
      candidateContentDigest: "0".repeat(64),
    }, now);
    await expect(releaseWriterLease(store, {
      ...releaseInput,
      integrationProofRequest: exactIntegrationRequest,
    })).rejects.toMatchObject({ code: "WRITER_LEASE_INTEGRATION_CUSTODY_NOT_PROVEN" });
    await expect(readWriterLeaseCustody(store, { organizationId, workspaceId, repositoryBindingId }, now))
      .resolves.toMatchObject({ resolutionStatus: "ACTIVE", writerAuthority: "ACTIVE", lease: { leaseId: lease.leaseId } });
    await expect(store.listEvents({ organizationId, workspaceId, repositoryBindingId }))
      .resolves.not.toContainEqual(expect.objectContaining({ action: "WRITER_LEASE_RELEASED" }));
  });

  it("does not release a lease for a different Goal, Job, or integration revision", async () => {
    const mismatches = [
      { request: { ...integrationProofRequest(), organizationId: "org-other" }, code: "WRITER_LEASE_INTEGRATION_CUSTODY_MISMATCH" },
      { request: { ...integrationProofRequest(), workspaceId: "workspace-other" }, code: "WRITER_LEASE_INTEGRATION_CUSTODY_MISMATCH" },
      { request: { ...integrationProofRequest(), repositoryBindingId: "binding-other" }, code: "WRITER_LEASE_INTEGRATION_CUSTODY_MISMATCH" },
      { request: { ...integrationProofRequest(), goalId: "33333333-3333-4333-8333-333333333334" }, code: "WRITER_LEASE_INTEGRATION_CUSTODY_NOT_PROVEN" },
      { request: { ...integrationProofRequest(), jobId: "44444444-4444-4444-8444-444444444445" }, code: "WRITER_LEASE_INTEGRATION_CUSTODY_NOT_PROVEN" },
      { request: { ...integrationProofRequest(), executionRunId: "55555555-5555-4555-8555-555555555556" }, code: "WRITER_LEASE_INTEGRATION_CUSTODY_MISMATCH" },
      { request: { ...integrationProofRequest(), leaseId: "lease-other" }, code: "WRITER_LEASE_INTEGRATION_CUSTODY_MISMATCH" },
      { request: { ...integrationProofRequest(), expectedEpoch: lease.epoch + 1 }, code: "WRITER_LEASE_INTEGRATION_CUSTODY_MISMATCH" },
      { request: { ...integrationProofRequest(), expectedFencingToken: lease.fencingToken + 1 }, code: "WRITER_LEASE_INTEGRATION_CUSTODY_MISMATCH" },
      { request: { ...integrationProofRequest(), expectedLeaseDigest: "0".repeat(64) }, code: "WRITER_LEASE_INTEGRATION_CUSTODY_MISMATCH" },
      { request: { ...integrationProofRequest(), terminalProofDigest: "0".repeat(64) }, code: "WRITER_LEASE_INTEGRATION_CUSTODY_MISMATCH" },
      { request: { ...integrationProofRequest(), candidateContentDigest: "0".repeat(64) }, code: "WRITER_LEASE_INTEGRATION_CUSTODY_MISMATCH" },
      { request: { ...integrationProofRequest(), integrationCustodyRevision: 2 }, code: "WRITER_LEASE_INTEGRATION_CUSTODY_NOT_PROVEN" },
    ];

    for (const { request: integration, code } of mismatches) {
      const store = new InMemoryWriterLeaseCustodyStore();
      store.seedLease({ organizationId, workspaceId, lease });
      const now = Date.parse("2026-08-27T00:30:00.000Z");
      await recordTerminal(store, now - 2_000);
      setIntegrationProof(store, integrationProofRequest(), now);

      await expect(releaseWriterLease(store, {
        organizationId,
        workspaceId,
        repositoryBindingId,
        leaseId: lease.leaseId,
        expectedEpoch: lease.epoch,
        expectedFencingToken: lease.fencingToken,
        expectedLeaseDigest: computeWriterLeaseDigest(lease),
        ...terminalFacts,
        integrationProofRequest: integration,
        now,
      })).rejects.toMatchObject({ code });

      await expect(readWriterLeaseCustody(store, { organizationId, workspaceId, repositoryBindingId }, now))
        .resolves.toMatchObject({ resolutionStatus: "ACTIVE", writerAuthority: "ACTIVE", lease: { leaseId: lease.leaseId } });
      await expect(store.listEvents({ organizationId, workspaceId, repositoryBindingId }))
        .resolves.not.toContainEqual(expect.objectContaining({ action: "WRITER_LEASE_RELEASED" }));
    }
  });

  it("records bounded verification summaries in the existing terminal release ledger", async () => {
    const store = new InMemoryWriterLeaseCustodyStore();
    store.seedLease({ organizationId, workspaceId, lease });
    const now = Date.parse("2026-08-27T00:30:00.000Z");
    const testSummary = "Observed 1 test command completion(s): 1 exit 0, 0 non-zero or failed, 0 without an exit code.";
    await recordWriterLeaseTerminal(store, {
      organizationId,
      workspaceId,
      repositoryBindingId,
      leaseId: lease.leaseId,
      expectedEpoch: lease.epoch,
      expectedFencingToken: lease.fencingToken,
      expectedLeaseDigest: computeWriterLeaseDigest(lease),
      ...terminalFacts,
      testSummary,
      buildSummary: null,
      now: now - 1_000,
    });
    const integration = integrationProofRequest();
    setIntegrationProof(store, integration, now);
    await releaseWriterLease(store, {
      organizationId,
      workspaceId,
      repositoryBindingId,
      leaseId: lease.leaseId,
      expectedEpoch: lease.epoch,
      expectedFencingToken: lease.fencingToken,
      expectedLeaseDigest: computeWriterLeaseDigest(lease),
      ...terminalFacts,
      integrationProofRequest: integration,
      testSummary,
      buildSummary: null,
      now,
    });
    await expect(store.listEvents({ organizationId, workspaceId, repositoryBindingId })).resolves.toContainEqual(expect.objectContaining({
      action: "WRITER_LEASE_RELEASED",
      terminal: expect.objectContaining({
        executionStatus: "completed",
        testSummary: "Observed 1 test command completion(s): 1 exit 0, 0 non-zero or failed, 0 without an exit code.",
        buildSummary: null,
      }),
    }));
  });
});
