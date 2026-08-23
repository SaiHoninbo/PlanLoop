import { describe, expect, it } from "vitest";
import { bindVerifiedCandidateEscrow, parseGoalLifecycleCloseoutRequest } from "../src/goalLifecycle.js";

const request = {
  workspaceId: "11111111-1111-4111-8111-111111111111",
  codexGoalId: "01a022e3-2fe9-79d2-a86e-3d4b624631c1",
  providerGoalId: "provider-goal",
  finalObservedProviderState: "BLOCKED" as const,
  rewritten: false as const,
  planloopClosed: true as const,
  closeoutMode: "ADMINISTRATIVE_EXTERNAL_LIFECYCLE_RECOVERY" as const,
  acceptedCandidateDiffSha256: "07d1bb70f50b06302ccc3814a920e1e90b1aab09805e4680eb058f9c4ee4cea2",
  acceptedCandidateEscrowDigest: null,
  candidateIdentityPreserved: true as const,
  candidateBytesPreserved: "NOT_PROVEN" as const,
  idempotencyKey: "closeout-once",
};

describe("Goal lifecycle closeout contract", () => {
  it("records administrative closeout without rewriting a blocked provider Goal", () => {
    const parsed = parseGoalLifecycleCloseoutRequest(request);
    expect(parsed.finalObservedProviderState).toBe("BLOCKED");
    expect(parsed.rewritten).toBe(false);
    expect(parsed.planloopClosed).toBe(true);
    expect(parsed.candidateBytesPreserved).toBe("NOT_PROVEN");
  });

  it("requires escrow evidence before bytes can be marked VERIFIED", () => {
    expect(() => parseGoalLifecycleCloseoutRequest({ ...request, finalObservedProviderState: "COMPLETE" })).toThrow();
    expect(() => parseGoalLifecycleCloseoutRequest({ ...request, rewritten: true })).toThrow();
    expect(() => parseGoalLifecycleCloseoutRequest({ ...request, closeoutMode: "replacement-goal" })).toThrow();
    expect(() => parseGoalLifecycleCloseoutRequest({ ...request, candidateBytesPreserved: "VERIFIED" })).toThrow(/escrow digest/);
    expect(() => parseGoalLifecycleCloseoutRequest({ ...request, candidateBytesPreserved: "VERIFIED", acceptedCandidateEscrowDigest: "d".repeat(64) })).not.toThrow();
    expect(() => parseGoalLifecycleCloseoutRequest({ ...request, acceptedCandidateEscrowDigest: "d".repeat(64) })).toThrow(/NOT_PROVEN/);
  });

  it("requires the resolver to re-read and verify persisted escrow before closeout binding", async () => {
    const closeout = parseGoalLifecycleCloseoutRequest({
      ...request,
      candidateBytesPreserved: "VERIFIED",
      acceptedCandidateEscrowDigest: "d".repeat(64),
    });
    let resolved = false;
    await expect(bindVerifiedCandidateEscrow(closeout, {
      rootDir: "/tmp/accepted-candidate-escrow",
      escrowDigest: "d".repeat(64),
    }, {
      read: async () => {
        resolved = true;
        return {} as never;
      },
    })).rejects.toThrow(/CANDIDATE_ESCROW_INVALID/);
    expect(resolved).toBe(true);
  });
});
