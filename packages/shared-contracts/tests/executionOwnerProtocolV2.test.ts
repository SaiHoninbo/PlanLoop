import { describe, expect, it } from "vitest";
import { parseExecutionOwnerV2Request } from "../src/executionOwnerProtocolV2.js";

const now = Date.parse("2026-10-03T00:00:10.000Z");
const candidateContentDigest = "f".repeat(64);

function releaseRequest(candidateDigest?: string, includeWorkspaceObservation = false) {
  const terminalProof = {
    threadId: "thread-1",
    turnId: "turn-1",
    status: "completed",
    expectedLeaseDigest: "a".repeat(64),
    terminalProofDigest: "b".repeat(64),
    canonicalHead: "c".repeat(40),
    changedPathsDigest: "d".repeat(64),
    testSummary: null,
    buildSummary: null,
    ...(candidateDigest !== undefined ? { candidateContentDigest: candidateDigest } : {}),
    ...(includeWorkspaceObservation ? {
      workspaceObservation: {
        branchRef: "goal/run-1",
        worktreeStatusDigest: "1".repeat(64),
        worktreeState: "DIRTY",
        indexState: "EMPTY",
        currentHead: "c".repeat(40),
        workspaceIdentity: { pathDigest: "2".repeat(64), device: "1", inode: "42" },
      },
    } : {}),
  };
  return {
    protocolVersion: 2,
    requestId: "11111111-1111-4111-8111-111111111111",
    operation: "execution.authority.release",
    requestedAt: "2026-10-03T00:00:00.000Z",
    requestExpiresAt: "2026-10-03T00:00:30.000Z",
    identity: {
      bindingId: "binding-1",
      admissionRequestId: "22222222-2222-4222-8222-222222222222",
      workspaceId: "33333333-3333-4333-8333-333333333333",
      sessionId: "44444444-4444-4444-8444-444444444444",
      deviceId: "55555555-5555-4555-8555-555555555555",
      repositoryId: "66666666-6666-4666-8666-666666666666",
      goalId: "77777777-7777-4777-8777-777777777777",
      authorityRevision: 3,
      executionRunId: "run-1",
      goalVersionId: "88888888-8888-4888-8888-888888888888",
      planVersionId: "99999999-9999-4999-8999-999999999999",
      repositoryBindingId: "repository-binding-1",
      leaseId: "lease-1",
      scopeDigest: "e".repeat(64),
      expectedHead: "c".repeat(40),
      epoch: 4,
      fencingToken: 5,
    },
    terminalProof,
  };
}

describe("Execution Owner Protocol V2 candidate identity handoff", () => {
  it("preserves the exact candidate content digest on the terminal release proof", () => {
    const request = parseExecutionOwnerV2Request(releaseRequest(candidateContentDigest), now);
    expect(request.operation).toBe("execution.authority.release");
    if (request.operation !== "execution.authority.release") throw new Error("unexpected operation");
    expect(request.terminalProof.candidateContentDigest).toBe(candidateContentDigest);
  });

  it("rejects a Companion-supplied integration custody revision on release", () => {
    const request = releaseRequest(candidateContentDigest);
    Object.assign(request.terminalProof, { integrationCustodyRevision: 9 });
    expect(() => parseExecutionOwnerV2Request(request, now)).toThrow("EXECUTION_OWNER_V2_INVALID_REQUEST");
  });

  it("rejects a malformed candidate digest", () => {
    expect(() => parseExecutionOwnerV2Request(releaseRequest("not-a-sha256"), now)).toThrow("EXECUTION_OWNER_V2_INVALID_REQUEST");
  });

  it("keeps the candidate digest optional for legacy terminal proofs", () => {
    const request = parseExecutionOwnerV2Request(releaseRequest(), now);
    expect(request.operation).toBe("execution.authority.release");
    if (request.operation !== "execution.authority.release") throw new Error("unexpected operation");
    expect(request.terminalProof.candidateContentDigest).toBeUndefined();
  });

  it("preserves exact isolated workspace metadata on the terminal proof", () => {
    const request = parseExecutionOwnerV2Request(releaseRequest(candidateContentDigest, true), now);
    expect(request.operation).toBe("execution.authority.release");
    if (request.operation !== "execution.authority.release") throw new Error("unexpected operation");
    expect(request.terminalProof.workspaceObservation?.branchRef).toBe("goal/run-1");
    expect(request.terminalProof.workspaceObservation?.workspaceIdentity?.inode).toBe("42");
  });

  it("rejects isolated workspace evidence that does not bind to terminal HEAD", () => {
    const malformed = releaseRequest(candidateContentDigest, true);
    if (malformed.terminalProof.workspaceObservation) malformed.terminalProof.workspaceObservation.currentHead = "9".repeat(40);
    expect(() => parseExecutionOwnerV2Request(malformed, now)).toThrow("EXECUTION_OWNER_V2_INVALID_REQUEST");
  });
});
