import { describe, expect, it } from "vitest";
import { canonicalWriterLeaseRenewalProofV1Bytes, type WriterLeaseRenewalProofFactsV1 } from "../src/writerLeaseRenewalV1.js";

const facts: WriterLeaseRenewalProofFactsV1 = {
  organizationId: "11111111-1111-4111-8111-111111111111",
  workspaceId: "22222222-2222-4222-8222-222222222222",
  sessionId: "33333333-3333-4333-8333-333333333333",
  deviceId: "44444444-4444-4444-8444-444444444444",
  goalId: "55555555-5555-4555-8555-555555555555",
  goalVersionId: "66666666-6666-4666-8666-666666666666",
  repositoryId: "77777777-7777-4777-8777-777777777777",
  repositoryBindingId: "88888888-8888-4888-8888-888888888888",
  jobId: "99999999-9999-4999-8999-999999999999",
  executionRunId: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
  leaseId: "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb",
  expectedEpoch: 3,
  expectedFencingToken: 7,
  expectedExpiresAt: "2026-12-10T12:00:00.000Z",
  expectedRenewBy: "2026-12-10T11:50:00.000Z",
  requestId: "cccccccc-cccc-4ccc-8ccc-cccccccccccc",
  nonce: "test-renewal-nonce-01",
  issuedAt: "2026-12-10T11:49:00.000Z",
  locationRevision: 9,
  locationPathDigest: "d".repeat(64),
};

describe("WriterLease Renewal V1 device proof", () => {
  it("is deterministic and binds the renewal endpoint, previous deadline, run identity, and location", () => {
    const bytes = canonicalWriterLeaseRenewalProofV1Bytes(facts);
    expect(Buffer.from(bytes).toString("utf8")).toContain("PLANLOOP_WRITER_LEASE_RENEWAL_PROOF_V1.1");
    expect(Buffer.from(bytes).toString("utf8")).toContain("/v1/writer-leases/renew");
    expect(canonicalWriterLeaseRenewalProofV1Bytes(facts)).toEqual(bytes);
    for (const changed of [
      { ...facts, executionRunId: "eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee" },
      { ...facts, expectedRenewBy: "2026-12-10T11:51:00.000Z" },
      { ...facts, locationRevision: 10 },
      { ...facts, locationPathDigest: "e".repeat(64) },
    ]) expect(canonicalWriterLeaseRenewalProofV1Bytes(changed)).not.toEqual(bytes);
  });
});
