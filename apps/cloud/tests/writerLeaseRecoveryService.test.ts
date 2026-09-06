import { describe, expect, it } from "vitest";
import { computeWriterLeaseDigest } from "@planloop/shared-contracts";
import {
  InMemoryWriterLeaseCustodyStore,
  recoverOrphanedWriter,
  recordWriterLease,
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
  executionRunId: "run-0809",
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

describe("Writer lease orphan recovery authority", () => {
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
    expect(result).toMatchObject({ status: "RECOVERED", writerAuthority: "RELEASED", reason: "LEASE_EXPIRED_AND_FENCED", currentEpoch: 4, currentFencingToken: 8, nextGoalAdmission: "ALLOWED_AFTER_FRESH_BASELINE" });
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

  it("requires fence counters to advance beyond the fenced lease", async () => {
    const store = new InMemoryWriterLeaseCustodyStore();
    store.seedLease({ organizationId, workspaceId, lease });
    await expect(store.appendEvent({ action: "WRITER_LEASE_FENCED", organizationId, workspaceId, repositoryBindingId, lease, occurredAt: "2026-08-28T00:00:00.000Z", actorUserId: null, currentEpoch: lease.epoch, currentFencingToken: lease.fencingToken, recovery: { recoveryId: "recovery-equal", idempotencyKey: "idempotency-equal", requestDigest: baseRequest.expectedLeaseDigest, reason: "LEASE_ALREADY_FENCED", canonicalHead: lease.expectedHead, canonicalStatusDigest: baseRequest.canonicalStatusDigest, fencedWorktreeDigests: baseRequest.fencedWorktreeDigests, overlappingPaths: baseRequest.overlappingPaths } })).rejects.toMatchObject({ code: "WRITER_LEASE_LEDGER_INTEGRITY_FAILURE" });
  });

  it("records a normal terminal release and admits only a higher-token successor", async () => {
    const store = new InMemoryWriterLeaseCustodyStore();
    store.seedLease({ organizationId, workspaceId, lease });
    const now = Date.parse("2026-08-27T00:30:00.000Z");
    const released = await releaseWriterLease(store, {
      organizationId,
      workspaceId,
      repositoryBindingId,
      leaseId: lease.leaseId,
      expectedEpoch: lease.epoch,
      expectedFencingToken: lease.fencingToken,
      expectedLeaseDigest: computeWriterLeaseDigest(lease),
      terminalProofDigest: "dddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddd",
      canonicalHead: lease.expectedHead,
      changedPathsDigest: "eeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeee",
      now,
    });
    expect(released).toMatchObject({ resolutionStatus: "FENCED", writerAuthority: "RELEASED", reason: "LEASE_RELEASED", nextGoalAdmission: "ALLOWED_AFTER_FRESH_BASELINE" });
    const successor = { ...lease, leaseId: "lease-successor-managed", ownerId: "writer-successor-managed", epoch: 5, fencingToken: 9, issuedAt: "2026-08-27T00:31:00.000Z", expiresAt: "2026-08-27T01:31:00.000Z", renewBy: "2026-08-27T01:21:00.000Z" };
    await store.appendEvent({ action: "WRITER_LEASE_ISSUED", organizationId, workspaceId, repositoryBindingId, lease: successor, occurredAt: successor.issuedAt, actorUserId: null, currentEpoch: 5, currentFencingToken: 9, recovery: null, terminal: null });
    await expect(readWriterLeaseCustody(store, { organizationId, workspaceId, repositoryBindingId }, now)).resolves.toMatchObject({ resolutionStatus: "ACTIVE", writerAuthority: "ACTIVE", lease: successor });
  });
});
