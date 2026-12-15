import { describe, expect, it, vi } from "vitest";
import { generateKeyPairSync, sign } from "node:crypto";
import {
  canonicalWriterLeaseNoChangeObservationV1Bytes,
  computePayloadDigest,
  computeWriterLeaseDigest,
  parseWriterLeaseNoChangeObservationV1,
  parseWriterLeaseRecoveryReadback,
  writerLeaseNoChangeObservationStatusDigest,
  writerLeaseNoChangeObservationV1EnvelopeDigest,
  writerLeaseNoChangePathDigest,
  writerLeaseNoChangeTerminalWorkspaceObservationDigest,
  type WriterLeaseNoChangeObservationV1Facts,
} from "@planloop/shared-contracts";
import {
  closeNoChangeWriterLease,
  InMemoryWriterLeaseCustodyStore,
  recordWriterLeaseTerminal,
  readWriterLeaseCustody,
  type WriterLeaseNoChangeTerminalBinding,
} from "../src/writerLeaseRecoveryService.js";
import {
  verifySignedRepositoryObservationV2,
  WRITER_LEASE_NO_CHANGE_OBSERVATION_V1_PROFILE,
} from "../src/repositoryObservationV2.js";
import { publicKeyHashFromPem } from "../src/deviceService.js";

const ids = {
  organizationId: "11111111-1111-4111-8111-111111111111",
  workspaceId: "22222222-2222-4222-8222-222222222222",
  sessionId: "33333333-3333-4333-8333-333333333333",
  deviceId: "44444444-4444-4444-8444-444444444444",
  intentId: "55555555-5555-4555-8555-555555555555",
  repositoryId: "66666666-6666-4666-8666-666666666666",
  goalId: "77777777-7777-4777-8777-777777777777",
  goalVersionId: "88888888-8888-4888-8888-888888888888",
  repositoryBindingId: "99999999-9999-4999-8999-999999999999",
  jobId: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
  executionRunId: "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb",
};

const issuedAt = "2026-11-04T01:00:00.000Z";
const terminalAt = "2026-11-04T01:30:00.000Z";
const observationAt = "2026-11-04T01:31:00.000Z";
const closeAt = Date.parse("2026-11-04T01:32:00.000Z");
const emptyChangedPathsDigest = writerLeaseNoChangePathDigest("changedPaths", []);
const terminalProofDigest = "d".repeat(64);
const terminalWorkspaceObservation = {
  branchRef: "main",
  worktreeStatusDigest: "b".repeat(64),
  worktreeState: "CLEAN" as const,
  indexState: "EMPTY" as const,
  currentHead: "a1".repeat(20),
  workspaceIdentity: { pathDigest: "c".repeat(64), device: "7", inode: "991" },
};
const terminalWorkspaceObservationDigest = writerLeaseNoChangeTerminalWorkspaceObservationDigest(terminalWorkspaceObservation);
const signingKeyPair = generateKeyPairSync("ed25519");
const publicKeyPem = signingKeyPair.publicKey.export({ type: "spki", format: "pem" }).toString();
const session = { id: ids.sessionId, organizationId: ids.organizationId, workspaceId: ids.workspaceId, deviceId: ids.deviceId };
const device = { id: ids.deviceId, organizationId: ids.organizationId, workspaceId: ids.workspaceId, publicKeyPem, publicKeyHash: publicKeyHashFromPem(publicKeyPem), status: "ACTIVE" };

const lease = {
  contractVersion: 1 as const,
  messageType: "writer.lease" as const,
  leaseId: "writer-lease-nochange-1",
  ownerId: ids.deviceId,
  repositoryBindingId: ids.repositoryBindingId,
  executionRunId: ids.executionRunId,
  scopeDigest: "a".repeat(64),
  expectedHead: "a1".repeat(20),
  allowedRelativePaths: ["src"],
  issuedAt,
  expiresAt: "2026-11-04T03:00:00.000Z",
  renewBy: "2026-11-04T02:50:00.000Z",
  epoch: 5,
  fencingToken: 8,
};

function sourceStatus() {
  return {
    policyVersion: "PLANLOOP_WRITER_LEASE_NO_CHANGE_SOURCE_STATUS_V1" as const,
    gitStatusOutputDigest: "1".repeat(64),
    indexState: "EMPTY" as const,
    worktreeState: "CLEAN" as const,
    changedPaths: [] as string[],
    changedPathsDigest: emptyChangedPathsDigest,
    generatedMetadataPaths: [] as string[],
    generatedMetadataPathsDigest: writerLeaseNoChangePathDigest("generatedMetadataPaths", []),
    untrackedState: "NONE" as const,
    untrackedPaths: [] as string[],
    untrackedPathsDigest: writerLeaseNoChangePathDigest("untrackedPaths", []),
    ignoredPaths: [] as string[],
    ignoredPathsDigest: writerLeaseNoChangePathDigest("ignoredPaths", []),
    submoduleState: "CLEAN" as const,
    submoduleStatusDigest: "2".repeat(64),
  };
}

function observationFacts(overrides: Partial<WriterLeaseNoChangeObservationV1Facts> = {}): WriterLeaseNoChangeObservationV1Facts {
  const status = sourceStatus();
  return {
    organizationId: ids.organizationId,
    workspaceId: ids.workspaceId,
    sessionId: ids.sessionId,
    deviceId: ids.deviceId,
    intentId: ids.intentId,
    repositoryId: ids.repositoryId,
    goalId: ids.goalId,
    goalVersionId: ids.goalVersionId,
    repositoryBindingId: ids.repositoryBindingId,
    branch: "main",
    head: lease.expectedHead,
    statusDigest: writerLeaseNoChangeObservationStatusDigest(status),
    worktreeIdentity: { pathDigest: "3".repeat(64), device: "1", inode: "42", locationRevision: 2 },
    requestId: "no-change-close-request-1",
    nonce: "nonce_1234567890",
    issuedAt: observationAt,
    engineeringExecutionJobId: ids.jobId,
    executionRunId: ids.executionRunId,
    writerLeaseId: lease.leaseId,
    writerEpoch: lease.epoch,
    writerFencingToken: lease.fencingToken,
    writerLeaseDigest: computeWriterLeaseDigest(lease),
    expectedHead: lease.expectedHead,
    terminalProofDigest,
    terminalStatus: "completed",
    terminalChangedPathsDigest: emptyChangedPathsDigest,
    terminalWorkspaceObservationDigest,
    sourceStatus: status,
    ...overrides,
  };
}

function observation(facts = observationFacts()) {
  return parseWriterLeaseNoChangeObservationV1({
    requestVersion: 1,
    purpose: "WRITER_LEASE_NO_CHANGE_OBSERVATION",
    facts,
    signature: sign(null, Buffer.from(canonicalWriterLeaseNoChangeObservationV1Bytes(facts)), signingKeyPair.privateKey).toString("base64url"),
  });
}

function verifyObservation(envelope: ReturnType<typeof observation>, now: number) {
  return verifySignedRepositoryObservationV2({
    profile: WRITER_LEASE_NO_CHANGE_OBSERVATION_V1_PROFILE,
    envelope,
    session,
    deviceStore: { getDevice: async () => device } as any,
    consumeNonce: false,
    enforceFreshness: false,
    now,
  });
}

async function closeWithVerifiedObservation(store: InMemoryWriterLeaseCustodyStore, envelope: ReturnType<typeof observation>, now: number) {
  await verifyObservation(envelope, now);
  return closeNoChangeWriterLease(store, {
    observation: envelope,
    verifiedObservationDigest: writerLeaseNoChangeObservationV1EnvelopeDigest(envelope),
    verifiedDevicePublicKeyHash: device.publicKeyHash,
    now,
  });
}

function jobBinding(overrides: Partial<WriterLeaseNoChangeTerminalBinding> = {}): WriterLeaseNoChangeTerminalBinding {
  return {
    organizationId: ids.organizationId,
    workspaceId: ids.workspaceId,
    repositoryId: ids.repositoryId,
    intentId: ids.intentId,
    repositoryBindingId: ids.repositoryBindingId,
    goalId: ids.goalId,
    goalVersionId: ids.goalVersionId,
    branch: "main",
    repositoryObservationId: "admission-request-1",
    repositoryObservationDigest: "c".repeat(64),
    repositoryObservationHead: lease.expectedHead,
    repositoryObservationBranch: "main",
    jobId: ids.jobId,
    sessionId: ids.sessionId,
    observationIssuedAt: observationAt,
    worktreePathDigest: "3".repeat(64),
    worktreeLocationRevision: 2,
    verifiedDevicePublicKeyHash: device.publicKeyHash,
    executionRunId: ids.executionRunId,
    deviceId: ids.deviceId,
    writerLeaseId: lease.leaseId,
    terminalAt,
    terminalProofDigest,
    terminalWorkspaceObservationDigest,
    terminalWorkspaceObservation,
    finalHead: lease.expectedHead,
    changedPaths: [],
    changedPathsDigest: emptyChangedPathsDigest,
    executionStatus: "COMPLETED",
    evidenceReference: `writer-lease-release:${lease.leaseId}:${terminalProofDigest}`,
    candidateContentDigestPresent: false,
    terminalResultPresent: true,
    sessionActive: true,
    sessionBindingValid: true,
    deviceActive: true,
    desktopLeaseActive: true,
    devicePublicKeyHash: device.publicKeyHash,
    repositoryLocationValid: true,
    ...overrides,
  };
}

async function preparedStore(binding = jobBinding()) {
  const store = new InMemoryWriterLeaseCustodyStore();
  store.seedLease({ organizationId: ids.organizationId, workspaceId: ids.workspaceId, lease });
  await recordWriterLeaseTerminal(store, {
    organizationId: ids.organizationId,
    workspaceId: ids.workspaceId,
    repositoryBindingId: ids.repositoryBindingId,
    leaseId: lease.leaseId,
    expectedEpoch: lease.epoch,
    expectedFencingToken: lease.fencingToken,
    expectedLeaseDigest: computeWriterLeaseDigest(lease),
    terminalProofDigest,
    canonicalHead: lease.expectedHead,
    changedPathsDigest: emptyChangedPathsDigest,
    terminalAt,
    occurredAt: terminalAt,
    executionStatus: "completed",
    now: Date.parse(terminalAt),
  });
  store.setNoChangeTerminalBindingForTests(binding);
  return store;
}

describe("WriterLease no-change closure", () => {
  it("verifies, consumes, appends one closure, and advances both fencing counters", async () => {
    const store = await preparedStore();
    const envelope = observation();
    const verifier = vi.fn(() => verifyObservation(envelope, closeAt));
    await verifier();
    const result = await closeNoChangeWriterLease(store, {
      observation: envelope,
      verifiedObservationDigest: writerLeaseNoChangeObservationV1EnvelopeDigest(envelope),
      verifiedDevicePublicKeyHash: device.publicKeyHash,
      now: closeAt,
    });

    expect(verifier).toHaveBeenCalledTimes(1);
    expect(result).toMatchObject({
      resolutionStatus: "FENCED",
      reason: "NO_CHANGE_CLOSED",
      writerAuthority: "RELEASED",
      nextGoalAdmission: "ALLOWED_AFTER_FRESH_BASELINE",
      currentEpoch: lease.epoch + 1,
      currentFencingToken: lease.fencingToken + 1,
      noChangeClosure: {
        requestId: "no-change-close-request-1",
        terminalProofDigest,
      },
    });
    expect(parseWriterLeaseRecoveryReadback(result).reason).toBe("NO_CHANGE_CLOSED");
    const events = await store.listEvents({
      organizationId: ids.organizationId,
      workspaceId: ids.workspaceId,
      repositoryBindingId: ids.repositoryBindingId,
    });
    expect(events.map(event => event.action)).toEqual([
      "WRITER_LEASE_ISSUED",
      "WRITER_LEASE_TERMINAL_RECORDED",
      "WRITER_LEASE_NO_CHANGE_CLOSED",
    ]);
    expect(events[2]?.noChangeClosure?.closureEventId).toBe(events[2]?.auditEventId);
    expect(events[2]?.terminal?.candidateContentDigest).toBeUndefined();
    expect(events[2]?.noChangeClosure?.observation.facts).not.toHaveProperty("candidateContentDigest");
  });

  it("rejects a signed managed-worktree observation that differs from the terminal Job", async () => {
    const store = await preparedStore();
    const facts = observationFacts({ terminalWorkspaceObservationDigest: "9".repeat(64) });
    const envelope = observation(facts);
    await expect(closeWithVerifiedObservation(store, envelope, closeAt)).rejects.toMatchObject({
      code: "WRITER_LEASE_NO_CHANGE_JOB_MISMATCH",
    });
    expect((await readWriterLeaseCustody(store, { organizationId: ids.organizationId, workspaceId: ids.workspaceId, repositoryBindingId: ids.repositoryBindingId }, closeAt)).resolutionStatus).toBe("ACTIVE");
  });

  it("accepts an exact request retry without a duplicate event and rejects conflicting replay", async () => {
    const store = await preparedStore();
    const envelope = observation();
    const first = await closeWithVerifiedObservation(store, envelope, closeAt);
    const retry = await closeWithVerifiedObservation(store, envelope, closeAt + 1000);
    expect(retry.noChangeClosure?.eventId).toBe(first.noChangeClosure?.eventId);
    expect((await store.listEvents({
      organizationId: ids.organizationId,
      workspaceId: ids.workspaceId,
      repositoryBindingId: ids.repositoryBindingId,
    })).filter(event => event.action === "WRITER_LEASE_NO_CHANGE_CLOSED")).toHaveLength(1);

    const conflictingFacts = observationFacts({
      worktreeIdentity: { ...observationFacts().worktreeIdentity, inode: "43" },
    });
    const conflictingEnvelope = observation(conflictingFacts);
    await expect(closeWithVerifiedObservation(store, conflictingEnvelope, closeAt + 2000))
      .rejects.toMatchObject({ code: "WRITER_LEASE_NO_CHANGE_REQUEST_CONFLICT" });
  });

  it("fails closed for expired leases and mismatched persisted terminal Jobs", async () => {
    const expiredStore = await preparedStore();
    const expiredAt = Date.parse("2026-11-04T03:01:00.000Z");
    const expiredEnvelope = observation(observationFacts({ issuedAt: new Date(expiredAt - 60_000).toISOString() }));
    await expect(closeWithVerifiedObservation(expiredStore, expiredEnvelope, expiredAt))
      .rejects.toMatchObject({ code: "WRITER_LEASE_EXPIRED" });

    const jobMismatchStore = await preparedStore(jobBinding({ changedPaths: ["src/changed.ts"] }));
    const mismatchEnvelope = observation();
    await expect(closeWithVerifiedObservation(jobMismatchStore, mismatchEnvelope, closeAt))
      .rejects.toMatchObject({ code: "WRITER_LEASE_NO_CHANGE_JOB_MISMATCH" });
    const ignoredPaths = ["src/ignored.ts"];
    const ignoredStatus = {
      ...sourceStatus(),
      ignoredPaths,
      ignoredPathsDigest: writerLeaseNoChangePathDigest("ignoredPaths", ignoredPaths),
    };
    const ignoredFacts = observationFacts({
      sourceStatus: ignoredStatus,
      statusDigest: writerLeaseNoChangeObservationStatusDigest(ignoredStatus),
    });
    const ignoredEnvelope = observation(ignoredFacts);
    const ignoredStore = await preparedStore();
    await expect(closeWithVerifiedObservation(ignoredStore, ignoredEnvelope, closeAt))
      .rejects.toMatchObject({ code: "WRITER_LEASE_NO_CHANGE_IGNORED_SOURCE" });
    const readback = await readWriterLeaseCustody(jobMismatchStore, {
      organizationId: ids.organizationId,
      workspaceId: ids.workspaceId,
      repositoryBindingId: ids.repositoryBindingId,
    }, closeAt);
    expect(readback.resolutionStatus).toBe("ACTIVE");
  });
});
