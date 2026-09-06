import { describe, expect, it } from "vitest";
import {
  WRITER_LEASE_RECOVERY_CONTRACT_VERSION,
  computeWriterLeaseDigest,
  parseWriterLeaseRecoveryRequest,
  parseWriterLeaseRecoveryReadback,
} from "../src/writerLeaseRecovery.js";

const lease = {
  contractVersion: 1 as const,
  messageType: "writer.lease" as const,
  leaseId: "lease-0809",
  ownerId: "writer-0809",
  repositoryBindingId: "binding-0809",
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

function request(overrides: Record<string, unknown> = {}) {
  return {
    contractVersion: WRITER_LEASE_RECOVERY_CONTRACT_VERSION,
    messageType: "writer.lease.recovery.request",
    requestId: "recovery-request-0809",
    correlationId: "recovery-correlation-0809",
    idempotencyKey: "recovery-idempotency-0809",
    organizationId: "organization-0809",
    workspaceId: "workspace-0809",
    repositoryBindingId: lease.repositoryBindingId,
    leaseId: lease.leaseId,
    expectedEpoch: lease.epoch,
    expectedFencingToken: lease.fencingToken,
    expectedLeaseDigest: computeWriterLeaseDigest(lease),
    canonicalHead: lease.expectedHead,
    canonicalStatusDigest: "bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb",
    fencedWorktreeDigests: ["cccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccc"],
    overlappingPaths: ["apps/browser-extension/src/content/chatgpt/quickActionBar.ts"],
    requestedAt: "2026-08-28T00:00:00.000Z",
    expiresAt: "2026-08-28T00:05:00.000Z",
    ...overrides,
  };
}

describe("Writer lease orphan recovery contract", () => {
  it("parses a strict recovery request and rejects unknown fields", () => {
    const parsed = parseWriterLeaseRecoveryRequest(request());
    expect(parsed.leaseId).toBe(lease.leaseId);
    expect(() => parseWriterLeaseRecoveryRequest({ ...request(), unexpected: true })).toThrow(/unknown/i);
  });

  it("requires canonical lease digest and normalized sorted evidence", () => {
    expect(() => parseWriterLeaseRecoveryRequest(request({ expectedLeaseDigest: "not-a-digest" }))).toThrow(/digest/i);
    expect(() => parseWriterLeaseRecoveryRequest(request({ overlappingPaths: ["z", "a"] }))).toThrow(/sorted/i);
  });

  it("parses a readback without claiming predecessor PM success", () => {
    const readback = parseWriterLeaseRecoveryReadback({
      contractVersion: WRITER_LEASE_RECOVERY_CONTRACT_VERSION,
      messageType: "writer.lease.custody.readback",
      repositoryBindingId: lease.repositoryBindingId,
      resolutionStatus: "FENCED",
      lease,
      writerAuthority: "RELEASED",
      authorityScope: "CUSTODY_LEDGER_ONLY",
      reason: "LEASE_EXPIRED_AND_FENCED",
      currentEpoch: 4,
      currentFencingToken: 8,
      renewalAfterRenewByObserved: false,
      predecessor: { completion: "NOT_CLAIMED", pmPass: "NOT_CLAIMED", disposition: "INTERRUPTED_ORPHANED" },
      nextGoalAdmission: "ALLOWED_AFTER_FRESH_BASELINE",
      recovery: { recoveryId: "recovery-0809", idempotencyKey: "recovery-idempotency-0809", requestDigest: "eeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeee", occurredAt: "2026-08-28T00:00:01.000Z" },
    });
    expect(readback.predecessor.pmPass).toBe("NOT_CLAIMED");
  });

  it("parses a normal managed terminal release without recovery evidence", () => {
    const readback = parseWriterLeaseRecoveryReadback({
      contractVersion: WRITER_LEASE_RECOVERY_CONTRACT_VERSION,
      messageType: "writer.lease.custody.readback",
      repositoryBindingId: lease.repositoryBindingId,
      resolutionStatus: "FENCED",
      lease,
      writerAuthority: "RELEASED",
      authorityScope: "CUSTODY_LEDGER_ONLY",
      reason: "LEASE_RELEASED",
      currentEpoch: 4,
      currentFencingToken: 8,
      renewalAfterRenewByObserved: false,
      predecessor: { completion: "NOT_CLAIMED", pmPass: "NOT_CLAIMED", disposition: "INTERRUPTED_ORPHANED" },
      nextGoalAdmission: "ALLOWED_AFTER_FRESH_BASELINE",
      recovery: null,
    });
    expect(readback.reason).toBe("LEASE_RELEASED");
    expect(readback.recovery).toBeNull();
  });

  it("rejects a recovery status that is inconsistent with a released fence", () => {
    expect(() => parseWriterLeaseRecoveryReadback({
      contractVersion: WRITER_LEASE_RECOVERY_CONTRACT_VERSION,
      messageType: "writer.lease.custody.readback",
      status: "RECOVERED",
      repositoryBindingId: lease.repositoryBindingId,
      resolutionStatus: "ACTIVE",
      lease,
      writerAuthority: "ACTIVE",
      authorityScope: "CUSTODY_LEDGER_ONLY",
      reason: "LEASE_ACTIVE",
      currentEpoch: 3,
      currentFencingToken: 7,
      renewalAfterRenewByObserved: false,
      predecessor: { completion: "NOT_CLAIMED", pmPass: "NOT_CLAIMED", disposition: "INTERRUPTED_ORPHANED" },
      nextGoalAdmission: "HOLD",
      recovery: { recoveryId: "recovery-0809", idempotencyKey: "recovery-idempotency-0809", requestDigest: "eeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeee", occurredAt: "2026-08-28T00:00:01.000Z" },
    })).toThrow(/Inconsistent writer recovery result/);
    expect(() => parseWriterLeaseRecoveryReadback({
      contractVersion: WRITER_LEASE_RECOVERY_CONTRACT_VERSION,
      messageType: "writer.lease.custody.readback",
      repositoryBindingId: lease.repositoryBindingId,
      resolutionStatus: "FENCED",
      lease,
      writerAuthority: "RELEASED",
      authorityScope: "CUSTODY_LEDGER_ONLY",
      reason: "LEASE_EXPIRED_AND_FENCED",
      currentEpoch: 4,
      currentFencingToken: 8,
      renewalAfterRenewByObserved: false,
      predecessor: { completion: "NOT_CLAIMED", pmPass: "NOT_CLAIMED", disposition: "INTERRUPTED_ORPHANED", unexpected: true },
      nextGoalAdmission: "ALLOWED_AFTER_FRESH_BASELINE",
      recovery: { recoveryId: "recovery-0809", idempotencyKey: "recovery-idempotency-0809", requestDigest: "eeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeee", occurredAt: "2026-08-28T00:00:01.000Z" },
    })).toThrow(/predecessor.*unknown/i);
  });
});
