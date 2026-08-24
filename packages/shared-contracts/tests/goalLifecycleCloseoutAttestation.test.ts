import { describe, expect, it } from "vitest";
import {
  canonicalGoalLifecycleCloseoutAttestationBytes,
  parseGoalLifecycleCloseoutAttestationRequest,
} from "../src/goalLifecycleCloseout.js";

const base = {
  organizationId: "11111111-1111-4111-8111-111111111111",
  workspaceId: "22222222-2222-4222-8222-222222222222",
  goalId: "33333333-3333-4333-8333-333333333333",
  codexGoalId: "provider-goal",
  providerGoalId: "provider-goal",
  providerThreadId: "provider-thread",
  providerAttestationId: "cccccccc-cccc-4ccc-8ccc-cccccccccccc",
  providerEvidenceDigest: "9".repeat(64),
  finalObservedProviderState: "BLOCKED" as const,
  rewritten: false as const,
  planloopClosed: true as const,
  closeoutMode: "ADMINISTRATIVE_EXTERNAL_LIFECYCLE_RECOVERY" as const,
  acceptedCandidateDiffSha256: "a".repeat(64),
  acceptedCandidateEscrowDigest: null,
  candidateIdentityPreserved: true as const,
  candidateBytesPreserved: "NOT_PROVEN" as const,
  custodyVerificationMethod: "ENROLLED_DEVICE_ESCROW_ATTESTATION_V1" as const,
  baselineCommit: "b".repeat(40),
  changedPathsDigest: "c".repeat(64),
  sessionId: "44444444-4444-4444-8444-444444444444",
  deviceId: "55555555-5555-4555-8555-555555555555",
  membershipId: "66666666-6666-4666-8666-666666666666",
  repositoryId: "77777777-7777-4777-8777-777777777777",
  goalRepoBindingId: "88888888-8888-4888-8888-888888888888",
  goalVersionId: "99999999-9999-4999-8999-999999999999",
  goalVersion: 1,
  goalContractDigest: "d".repeat(64),
  authorityRevision: 7,
  canonicalRemoteIdentity: "https://example.test/repo",
  branch: "main",
  inheritedHead: "e".repeat(40),
  inheritedStatusDigest: "f".repeat(64),
  deviceRepositoryLocationId: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
  deviceRepositoryLocationRevision: 2,
  deviceRepositoryPathDigest: "1".repeat(64),
  deviceRepositoryObservedAt: "2026-08-24T00:00:00.000Z",
  proofRequestId: "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb",
  proofNonce: "nonce-1",
  issuedAt: "2026-08-24T00:00:00.000Z",
  expiresAt: "2026-08-24T00:04:00.000Z",
  idempotencyKey: "closeout-once",
  deviceKeySignature: "A".repeat(86),
};

describe("Goal lifecycle closeout attestation contract", () => {
  it("rejects unknown fields and preserves the blocked/non-rewrite invariants", () => {
    expect(() => parseGoalLifecycleCloseoutAttestationRequest({ ...base, unexpected: true })).toThrow(/unknown field/);
    const parsed = parseGoalLifecycleCloseoutAttestationRequest(base);
    expect(parsed.finalObservedProviderState).toBe("BLOCKED");
    expect(parsed.rewritten).toBe(false);
    expect(parsed.planloopClosed).toBe(true);
    expect(parsed.candidateBytesPreserved).toBe("NOT_PROVEN");
  });

  it("requires a digest exactly when custody is VERIFIED", () => {
    expect(() => parseGoalLifecycleCloseoutAttestationRequest({ ...base, candidateBytesPreserved: "VERIFIED" })).toThrow(/acceptedCandidateEscrowDigest/);
    expect(() => parseGoalLifecycleCloseoutAttestationRequest({ ...base, candidateBytesPreserved: "VERIFIED", acceptedCandidateEscrowDigest: "2".repeat(64) })).not.toThrow();
    expect(() => parseGoalLifecycleCloseoutAttestationRequest({ ...base, acceptedCandidateEscrowDigest: "2".repeat(64) })).toThrow(/NOT_PROVEN/);
  });

  it("binds the signature material to the method, route, Goal and authority snapshot", () => {
    const { deviceKeySignature: _signature, ...unsigned } = parseGoalLifecycleCloseoutAttestationRequest(base);
    const original = canonicalGoalLifecycleCloseoutAttestationBytes(base.goalId, unsigned);
    const differentGoal = canonicalGoalLifecycleCloseoutAttestationBytes("aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa", unsigned);
    expect(Buffer.from(original).equals(Buffer.from(differentGoal))).toBe(false);
  });
});
