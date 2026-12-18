import assert from "node:assert/strict";
import { createServer, type Server, type Socket } from "node:net";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import {
  OWNER_CAPABILITY_FALLBACK_OPERATION,
  OWNER_CAPABILITY_FALLBACK_REQUEST_ID,
  computePayloadDigest,
  computeWriterLeaseDigest,
  parseOwnerCapabilityRequest,
  parseExecutionOwnerV2Request,
  parseExecutionOwnerV2Response,
  type CompanionOwnerBinding,
  type OwnerCapabilityRequest,
} from "@planloop/shared-contracts";
import type { AuthenticatedCloudMaterialAuthorizationContext } from "../src/authenticatedCloudMaterialAuthorizationAdapter.js";
import {
  OwnerCapabilitySocketClient,
  OwnerCapabilitySocketClientError,
  ExecutionOwnerV2SocketClient,
} from "../src/ownerCapabilitySocketClient.js";
import type { CompanionBridgeAuthorityIdentity } from "../src/stdioCompanionTransport.js";

const NOW = Date.parse("2026-09-28T00:00:00.000Z");
const binding: CompanionOwnerBinding = {
  contractVersion: 1,
  messageType: "owner.binding",
  bindingId: "binding-1",
  ownerRole: "DESKTOP_AUTHENTICATED_CLOUD_OWNER",
  organizationId: "organization-1",
  workspaceId: "workspace-1",
  sessionId: "session-1",
  deviceId: "device-1",
  repositoryId: "repository-1",
  goalId: "goal-1",
  goalVersionId: "goal-version-1",
  goalRepoBindingId: "goal-repo-binding-1",
  expectedHead: "a".repeat(64),
  authorityRevision: 7,
  writerLeaseId: "writer-lease-1",
  writerEpoch: 3,
  writerFencingToken: 5,
  capabilityReferences: {
    workContextReader: "cloud.work-context.reader",
    writerAdmission: "cloud.writer.admission",
    runtimeChannels: "cloud.trusted-runtime.channels",
    materialAuthorization: "cloud.material-authorization",
  },
  issuedAt: "2026-09-27T23:00:00.000Z",
  expiresAt: "2026-09-28T01:00:00.000Z",
};

const authority: CompanionBridgeAuthorityIdentity = {
  goalVersionId: binding.goalVersionId,
  repositoryBindingId: binding.goalRepoBindingId,
  executionRunId: "execution-run-1",
  expectedHead: binding.expectedHead,
  authorityRevision: binding.authorityRevision,
  leaseId: binding.writerLeaseId,
  epoch: binding.writerEpoch,
  fencingToken: binding.writerFencingToken,
};

const activeGrant = {
  contractVersion: 1 as const,
  approvalRef: "approval-1",
  goalId: binding.goalId,
  operation: "PRODUCTION_MUTATION" as const,
  scopeDigest: "b".repeat(64),
  targetDigest: null,
  planDigest: null,
  authorityRevision: binding.authorityRevision,
  approvedAt: "2026-09-27T23:30:00.000Z",
  expiresAt: "2026-09-28T00:30:00.000Z",
  status: "ACTIVE" as const,
  replayPolicy: "SINGLE_USE" as const,
  replayCount: 0,
  lastReplayedAt: null,
  consumedAt: null,
  consumedBy: null,
  consumptionRef: null,
};

const contextResponse = {
  authenticated: true as const,
  organizationId: binding.organizationId,
  workspaceId: binding.workspaceId,
  sessionId: binding.sessionId,
  deviceId: binding.deviceId,
  repositoryId: binding.repositoryId,
  goalId: binding.goalId,
  authorityRevision: binding.authorityRevision,
  contextExpiresAt: "2026-09-28T00:45:00.000Z",
  capabilityReference: "cloud.material-authorization" as const,
};

function makeExecutionOwnerV2Fixture() {
  const owner: CompanionOwnerBinding = {
    ...binding,
    bindingId: "owner-binding-terminal-v2",
    organizationId: "11111111-1111-4111-8111-111111111111",
    workspaceId: "22222222-2222-4222-8222-222222222222",
    sessionId: "33333333-3333-4333-8333-333333333333",
    deviceId: "44444444-4444-4444-8444-444444444444",
    repositoryId: "55555555-5555-4555-8555-555555555555",
    goalId: "66666666-6666-4666-8666-666666666666",
    goalVersionId: "77777777-7777-4777-8777-777777777777",
    goalRepoBindingId: "88888888-8888-4888-8888-888888888888",
    writerLeaseId: "lease-terminal-v2",
    expiresAt: "2026-09-28T01:00:00.000Z",
  };
  const executionRunId = "99999999-9999-4999-8999-999999999999";
  const lease = {
    contractVersion: 1 as const,
    messageType: "writer.lease" as const,
    leaseId: owner.writerLeaseId,
    ownerId: owner.deviceId,
    repositoryBindingId: owner.goalRepoBindingId,
    executionRunId,
    scopeDigest: "b".repeat(64),
    expectedHead: owner.expectedHead,
    allowedRelativePaths: ["src"],
    issuedAt: "2026-09-27T23:59:00.000Z",
    renewBy: "2026-09-28T00:30:00.000Z",
    expiresAt: "2026-09-28T01:00:00.000Z",
    epoch: owner.writerEpoch,
    fencingToken: owner.writerFencingToken,
  };
  const admission = {
    contractVersion: 1 as const,
    messageType: "execution.admission.binding" as const,
    requestId: "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb",
    ownerBindingId: owner.bindingId,
    organizationId: owner.organizationId,
    workspaceId: owner.workspaceId,
    sessionId: owner.sessionId,
    deviceId: owner.deviceId,
    repositoryId: owner.repositoryId,
    goalId: owner.goalId,
    goalVersionId: owner.goalVersionId,
    repositoryBindingId: owner.goalRepoBindingId,
    authorityRevision: owner.authorityRevision,
    scopeApprovalId: "cccccccc-cccc-4ccc-8ccc-cccccccccccc",
    engineeringExecutionJobId: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
    writerLease: lease,
  };
  return { owner, admission, executionRunId };
}

function makeCompanionInventoryV2(changedPaths: readonly string[] = ["src/file.ts"]) {
  return {
    contractVersion: 2 as const,
    repositoryPathDigest: "d".repeat(64),
    observedAt: "2026-09-28T00:00:05.000Z",
    status: "PASS" as const,
    completeness: "COMPLETE" as const,
    worktrees: [{
      head: "a".repeat(64),
      branchRef: "refs/heads/codex/planloop-run-terminal-v2",
      detached: false,
      bare: false,
      locked: false,
      prunable: false,
      statusCompleteness: "COMPLETE" as const,
      cleanliness: "DIRTY" as const,
      stagedPaths: [],
      unstagedPaths: [...changedPaths],
      untrackedPaths: [],
      changedPaths: [...changedPaths],
      changedPathDigest: "e".repeat(64),
      owner: "CURRENT_GOAL" as const,
      bindingStatus: "MATCHED" as const,
      goalId: "66666666-6666-4666-8666-666666666666",
      goalState: "ACTIVE" as const,
      writerCustody: "ACTIVE" as const,
      overlap: "NONE" as const,
      retirement: "BLOCKED_DIRTY" as const,
      canonicalPathDigest: "f".repeat(64),
      device: "1",
      inode: "2",
      rawStatusDigest: "0".repeat(64),
      identityStatus: "PROVEN" as const,
    }],
  };
}

test("Owner V2 client reads a read-only Candidate Integrity snapshot for its exact admitted Job and Run", async () => {
  const owner: CompanionOwnerBinding = {
    ...binding,
    bindingId: "owner-binding-readback-v1",
    organizationId: "11111111-1111-4111-8111-111111111111",
    workspaceId: "22222222-2222-4222-8222-222222222222",
    sessionId: "33333333-3333-4333-8333-333333333333",
    deviceId: "44444444-4444-4444-8444-444444444444",
    repositoryId: "55555555-5555-4555-8555-555555555555",
    goalId: "66666666-6666-4666-8666-666666666666",
    goalVersionId: "77777777-7777-4777-8777-777777777777",
    goalRepoBindingId: "88888888-8888-4888-8888-888888888888",
    writerLeaseId: "lease-readback-v1",
    expiresAt: "2026-09-28T01:00:00.000Z",
  };
  const executionRunId = "99999999-9999-4999-8999-999999999999";
  const jobId = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
  const lease = {
    contractVersion: 1 as const,
    messageType: "writer.lease" as const,
    leaseId: owner.writerLeaseId,
    ownerId: owner.deviceId,
    repositoryBindingId: owner.goalRepoBindingId,
    executionRunId,
    scopeDigest: "b".repeat(64),
    expectedHead: owner.expectedHead,
    allowedRelativePaths: ["src"],
    issuedAt: "2026-09-27T23:59:00.000Z",
    renewBy: "2026-09-28T00:30:00.000Z",
    expiresAt: "2026-09-28T01:00:00.000Z",
    epoch: owner.writerEpoch,
    fencingToken: owner.writerFencingToken,
  };
  const admission = {
    contractVersion: 1 as const,
    messageType: "execution.admission.binding" as const,
    requestId: "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb",
    ownerBindingId: owner.bindingId,
    organizationId: owner.organizationId,
    workspaceId: owner.workspaceId,
    sessionId: owner.sessionId,
    deviceId: owner.deviceId,
    repositoryId: owner.repositoryId,
    goalId: owner.goalId,
    goalVersionId: owner.goalVersionId,
    repositoryBindingId: owner.goalRepoBindingId,
    authorityRevision: owner.authorityRevision,
    scopeApprovalId: "cccccccc-cccc-4ccc-8ccc-cccccccccccc",
    engineeringExecutionJobId: jobId,
    writerLease: lease,
  };
  const readback = {
    schemaVersion: 1,
    state: "PROVEN_COMPLETE",
    scope: {
      organizationId: owner.organizationId,
      workspaceId: owner.workspaceId,
      sessionId: owner.sessionId,
      goalId: owner.goalId,
      goalVersionId: owner.goalVersionId,
      repositoryId: owner.repositoryId,
      repositoryBindingId: owner.goalRepoBindingId,
      authorityRevision: owner.authorityRevision,
      jobId,
      executionRunId,
    },
    readbackAt: "2026-09-28T00:00:05.000Z",
    sourceSnapshotDigest: "c".repeat(64),
    candidateIntegrityEvidenceCount: 0,
    matchingRunEvidenceCount: 0,
    producerCompletion: "NOT_PROVEN",
    attemptAttribution: "NOT_PROVEN",
    evidence: [],
  };
  const postWriteGoalDagReevaluationV1 = {
    schemaVersion: 1,
    state: "NOT_PROVEN",
    executionAuthority: "NONE",
    scope: {
      organizationId: owner.organizationId,
      workspaceId: owner.workspaceId,
      sessionId: owner.sessionId,
      membershipId: "12121212-1212-4212-8212-121212121212",
      deviceId: owner.deviceId,
      goalId: owner.goalId,
      goalVersionId: owner.goalVersionId,
      repositoryId: owner.repositoryId,
      repositoryBindingId: owner.goalRepoBindingId,
      authorityRevision: owner.authorityRevision,
      jobId,
      executionRunId,
      writerLeaseId: owner.writerLeaseId,
      writerEpoch: owner.writerEpoch,
      writerFencingToken: owner.writerFencingToken,
      terminalProofDigest: "b".repeat(64),
      candidateContentDigest: "f".repeat(64),
    },
    goalVersionDigest: "d".repeat(64),
    semanticRevision: null,
    readbackAt: "2026-09-28T00:00:05.000Z",
    sourceGraphDigest: null,
    evidenceFreshUntil: null,
    sourceSnapshotDigest: null,
    disposition: "NOT_PROVEN",
    lanes: [],
    laneBlockers: {},
    blockers: [],
    evidenceReuseEliminations: [],
  };
  let terminalReadbackState: "ABSENT" | "RECORDED" = "ABSENT";
  const requests: Record<string, unknown>[] = [];
  const socketTimeouts: (number | undefined)[] = [];
  const framing = {
    exchangeProtocolRequest: async (request: unknown, parseResponse: (value: unknown) => unknown, timeoutMs?: number) => {
      const wire = request as Record<string, unknown>;
      requests.push(wire);
      socketTimeouts.push(timeoutMs);
      return parseResponse({
        protocolVersion: 2,
        requestId: wire.requestId,
        operation: wire.operation,
        result: "OK",
        payload: terminalReadbackState === "ABSENT"
          ? { state: "ABSENT", readbackAt: "2026-09-28T00:00:04.000Z" }
          : { candidateIntegrityRunEvidenceReadbackV1: readback, postWriteGoalDagReevaluationV1 },
      });
    },
  };
  const client = new ExecutionOwnerV2SocketClient({
    framing: framing as unknown as OwnerCapabilitySocketClient,
    ownerBinding: owner,
    executionAdmissionBinding: admission,
    now: () => NOW,
  });
  (client as unknown as { planVersionId: string }).planVersionId = "dddddddd-dddd-4ddd-8ddd-dddddddddddd";

  assert.deepEqual(await client.readCandidateIntegrityRunEvidenceReadback(), {
    state: "ABSENT",
    readbackAt: "2026-09-28T00:00:04.000Z",
  });
  assert.deepEqual(await client.verifyCandidateIntegrity(), {
    state: "ABSENT",
    readbackAt: "2026-09-28T00:00:04.000Z",
  });
  terminalReadbackState = "RECORDED";
  const result = await client.readCandidateIntegrityRunEvidenceReadback();
  if (result.state !== "RECORDED") throw new Error("expected recorded Candidate Integrity readback");
  assert.equal(result.candidateIntegrityRunEvidenceReadbackV1.scope.jobId, jobId);
  assert.equal(result.candidateIntegrityRunEvidenceReadbackV1.scope.executionRunId, executionRunId);
  assert.equal(result.candidateIntegrityRunEvidenceReadbackV1.attemptAttribution, "NOT_PROVEN");
  assert.equal(result.postWriteGoalDagReevaluationV1?.state, "NOT_PROVEN");
  assert.deepEqual(await client.verifyCandidateIntegrity(), result);
  readback.scope.organizationId = "99999999-9999-4999-8999-999999999999";
  await assert.rejects(
    client.readCandidateIntegrityRunEvidenceReadback(),
    error => error instanceof OwnerCapabilitySocketClientError && error.code === "BINDING_MISMATCH",
  );
  await assert.rejects(
    client.verifyCandidateIntegrity(),
    error => error instanceof OwnerCapabilitySocketClientError && error.code === "BINDING_MISMATCH",
  );
  assert.equal(requests.length, 6);
  assert.deepEqual(requests.map(request => request.operation), [
    "execution.candidate-integrity.readback", "execution.candidate-integrity.verify",
    "execution.candidate-integrity.readback", "execution.candidate-integrity.verify",
    "execution.candidate-integrity.readback", "execution.candidate-integrity.verify",
  ]);
  assert.ok(requests.every(request => request.jobId === jobId));
  assert.deepEqual(socketTimeouts, [undefined, 30_000, undefined, 30_000, undefined, 30_000]);
  for (const request of requests) {
    const window = Date.parse(String(request.requestExpiresAt)) - Date.parse(String(request.requestedAt));
    assert.equal(window, request.operation === "execution.candidate-integrity.verify" ? 28_000 : 10_000);
  }
});

test("Owner V2 terminal proof uses the latest accepted lease digest for the same Run", async () => {
  const owner: CompanionOwnerBinding = {
    ...binding, bindingId: "owner-binding-terminal-v2",
    organizationId: "11111111-1111-4111-8111-111111111111",
    workspaceId: "22222222-2222-4222-8222-222222222222",
    sessionId: "33333333-3333-4333-8333-333333333333",
    deviceId: "44444444-4444-4444-8444-444444444444",
    repositoryId: "55555555-5555-4555-8555-555555555555",
    goalId: "66666666-6666-4666-8666-666666666666",
    goalVersionId: "77777777-7777-4777-8777-777777777777",
    goalRepoBindingId: "88888888-8888-4888-8888-888888888888",
  };
  const originalLease = {
    contractVersion: 1 as const,
    messageType: "writer.lease" as const,
    leaseId: owner.writerLeaseId,
    ownerId: owner.deviceId,
    repositoryBindingId: owner.goalRepoBindingId,
    executionRunId: "99999999-9999-4999-8999-999999999999",
    scopeDigest: "b".repeat(64),
    expectedHead: owner.expectedHead,
    allowedRelativePaths: ["src"],
    issuedAt: new Date(NOW - 1_000).toISOString(),
    renewBy: new Date(NOW + 10_000).toISOString(),
    expiresAt: new Date(NOW + 20_000).toISOString(),
    epoch: owner.writerEpoch,
    fencingToken: owner.writerFencingToken,
  };
  const requests: Record<string, unknown>[] = [];
  const framing = {
    exchangeProtocolRequest: async (request: unknown, parseResponse: (value: unknown) => unknown) => {
      const wire = request as Record<string, unknown>;
      requests.push(wire);
      return parseResponse({
        protocolVersion: 2, requestId: wire.requestId, operation: wire.operation, result: "OK",
        payload: {
          terminalRecorded: true, released: false, leaseId: owner.writerLeaseId,
          epoch: owner.writerEpoch, fencingToken: owner.writerFencingToken,
        },
      });
    },
  };
  let now = NOW;
  const client = new ExecutionOwnerV2SocketClient({
    framing: framing as unknown as OwnerCapabilitySocketClient,
    ownerBinding: owner,
    executionAdmissionBinding: {
      contractVersion: 1,
      messageType: "execution.admission.binding",
      requestId: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
      ownerBindingId: owner.bindingId,
      organizationId: owner.organizationId,
      workspaceId: owner.workspaceId,
      sessionId: owner.sessionId,
      deviceId: owner.deviceId,
      repositoryId: owner.repositoryId,
      goalId: owner.goalId,
      goalVersionId: owner.goalVersionId,
      repositoryBindingId: owner.goalRepoBindingId,
      authorityRevision: owner.authorityRevision,
      scopeApprovalId: "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb",
      engineeringExecutionJobId: "cccccccc-cccc-4ccc-8ccc-cccccccccccc",
      writerLease: originalLease,
    },
    now: () => now,
  });
  (client as unknown as { planVersionId: string }).planVersionId = "dddddddd-dddd-4ddd-8ddd-dddddddddddd";
  const renewed = {
    ...originalLease,
    renewBy: new Date(NOW + 30_000).toISOString(),
    expiresAt: new Date(NOW + 40_000).toISOString(),
  };
  assert.throws(() => client.updateWriterLease({ ...renewed, scopeDigest: "c".repeat(64) }), /BINDING_MISMATCH/);
  client.updateWriterLease(renewed);
  now += 21_000;
  await client.recordTerminalAfterTurn({
    threadId: "thread-1", turnId: "turn-1", status: "completed",
    canonicalHead: owner.expectedHead, changedPaths: ["src/index.ts"],
  });
  const request = requests[0]!;
  assert.equal(request.operation, "execution.authority.terminal");
  assert.equal((request.identity as Record<string, unknown>).executionRunId, originalLease.executionRunId);
  assert.equal((request.terminalProof as Record<string, unknown>).expectedLeaseDigest, computeWriterLeaseDigest(renewed));
  assert.notEqual(computeWriterLeaseDigest(renewed), computeWriterLeaseDigest(originalLease));
});

test("Owner V2 client reads ABSENT and RECORDED PM acceptance without treating it as Goal completion", async () => {
  const owner: CompanionOwnerBinding = {
    ...binding,
    bindingId: "owner-binding-pm-readback-v1",
    organizationId: "11111111-1111-4111-8111-111111111111",
    workspaceId: "22222222-2222-4222-8222-222222222222",
    sessionId: "33333333-3333-4333-8333-333333333333",
    deviceId: "44444444-4444-4444-8444-444444444444",
    repositoryId: "55555555-5555-4555-8555-555555555555",
    goalId: "66666666-6666-4666-8666-666666666666",
    goalVersionId: "77777777-7777-4777-8777-777777777777",
    goalRepoBindingId: "88888888-8888-4888-8888-888888888888",
    writerLeaseId: "lease-pm-readback-v1",
    expiresAt: "2026-09-28T01:00:00.000Z",
  };
  const executionRunId = "99999999-9999-4999-8999-999999999999";
  const jobId = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
  const lease = {
    contractVersion: 1 as const,
    messageType: "writer.lease" as const,
    leaseId: owner.writerLeaseId,
    ownerId: owner.deviceId,
    repositoryBindingId: owner.goalRepoBindingId,
    executionRunId,
    scopeDigest: "b".repeat(64),
    expectedHead: owner.expectedHead,
    allowedRelativePaths: ["src"],
    issuedAt: "2026-09-27T23:59:00.000Z",
    renewBy: "2026-09-28T00:30:00.000Z",
    expiresAt: "2026-09-28T01:00:00.000Z",
    epoch: owner.writerEpoch,
    fencingToken: owner.writerFencingToken,
  };
  const admission = {
    contractVersion: 1 as const,
    messageType: "execution.admission.binding" as const,
    requestId: "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb",
    ownerBindingId: owner.bindingId,
    organizationId: owner.organizationId,
    workspaceId: owner.workspaceId,
    sessionId: owner.sessionId,
    deviceId: owner.deviceId,
    repositoryId: owner.repositoryId,
    goalId: owner.goalId,
    goalVersionId: owner.goalVersionId,
    repositoryBindingId: owner.goalRepoBindingId,
    authorityRevision: owner.authorityRevision,
    scopeApprovalId: "cccccccc-cccc-4ccc-8ccc-cccccccccccc",
    engineeringExecutionJobId: jobId,
    writerLease: lease,
  };
  let readbackState: "ABSENT" | "RECORDED" = "ABSENT";
  let acceptanceOrganizationId = owner.organizationId;
  const requests: Record<string, unknown>[] = [];
  const framing = {
    exchangeProtocolRequest: async (request: unknown, parseResponse: (value: unknown) => unknown) => {
      const wire = request as Record<string, unknown>;
      requests.push(wire);
      const pmAcceptanceReadbackV1 = readbackState === "ABSENT"
        ? { state: "ABSENT", readbackAt: new Date(NOW + 500).toISOString() }
        : {
          state: "RECORDED",
          readbackAt: new Date(NOW + 1_000).toISOString(),
          acceptance: {
            id: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaab",
            organizationId: acceptanceOrganizationId,
            workspaceId: owner.workspaceId,
            goalId: owner.goalId,
            jobId,
            goalVersionId: owner.goalVersionId,
            repositoryBindingId: owner.goalRepoBindingId,
            repositoryId: owner.repositoryId,
            deviceId: owner.deviceId,
            executionRunId,
            terminalProofDigest: "d".repeat(64),
            reviewedCandidate: {
              custodyRevision: 4,
              baselineCommit: owner.expectedHead,
              candidateContentDigest: "e".repeat(64),
              diffSha256: "f".repeat(64),
              changedPathsDigest: "a".repeat(64),
            },
            decision: "ACCEPTED_WITH_DECLARED_LIMITS",
            acceptedClaimCeiling: "VERIFIED_EVIDENCE",
            decisionDigest: "b".repeat(64),
            auditEventId: "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbc",
            decidedAt: "2026-09-27T23:59:00.000Z",
            verifierId: "planloop.qemu.readonly.candidate.v1",
            verifierVersion: "1.1.0",
            evidenceDigest: "c".repeat(64),
          },
        };
      return parseResponse({
        protocolVersion: 2,
        requestId: wire.requestId,
        operation: wire.operation,
        result: "OK",
        payload: { pmAcceptanceReadbackV1 },
      });
    },
  };
  const client = new ExecutionOwnerV2SocketClient({
    framing: framing as unknown as OwnerCapabilitySocketClient,
    ownerBinding: owner,
    executionAdmissionBinding: admission,
    now: () => NOW,
  });
  (client as unknown as { planVersionId: string }).planVersionId = "dddddddd-dddd-4ddd-8ddd-dddddddddddd";

  assert.deepEqual(await client.readPmAcceptanceReadback(), {
    state: "ABSENT",
    readbackAt: new Date(NOW + 500).toISOString(),
  });
  readbackState = "RECORDED";
  const recorded = await client.readPmAcceptanceReadback();
  assert.equal(recorded.state, "RECORDED");
  if (recorded.state !== "RECORDED") throw new Error("expected recorded PM decision");
  assert.equal(recorded.acceptance.decision, "ACCEPTED_WITH_DECLARED_LIMITS");
  assert.equal(recorded.acceptance.acceptedClaimCeiling, "VERIFIED_EVIDENCE");
  assert.equal(recorded.acceptance.jobId, jobId);
  assert.equal(recorded.acceptance.executionRunId, executionRunId);
  assert.equal("actorUserId" in recorded.acceptance, false);
  assert.equal("evidenceItemIds" in recorded.acceptance, false);
  assert.equal("goalComplete" in recorded, false);
  acceptanceOrganizationId = "12121212-1212-4212-8212-121212121212";
  await assert.rejects(
    client.readPmAcceptanceReadback(),
    (error: unknown) => error instanceof OwnerCapabilitySocketClientError && error.code === "BINDING_MISMATCH",
  );
  assert.equal(requests.length, 3);
  assert.ok(requests.every(request => request.operation === "execution.pm-acceptance.readback" && request.jobId === jobId));
});

test("Owner V2 terminal request carries sanitized inventory without changing the legacy terminal proof digest", async () => {
  const { owner, admission } = makeExecutionOwnerV2Fixture();
  const requests: Record<string, unknown>[] = [];
  const framing = {
    exchangeProtocolRequest: async (request: unknown, parseResponse: (value: unknown) => unknown) => {
      const wire = request as Record<string, unknown>;
      const parsed = parseExecutionOwnerV2Request(wire, NOW);
      requests.push(wire);
      assert.equal(Buffer.byteLength(`${JSON.stringify(wire)}\n`, "utf8") <= 64 * 1024, true);
      return parseResponse({
        protocolVersion: 2,
        requestId: wire.requestId,
        operation: wire.operation,
        result: "OK",
        payload: {
          terminalRecorded: true,
          released: false,
          leaseId: owner.writerLeaseId,
          epoch: owner.writerEpoch,
          fencingToken: owner.writerFencingToken,
        },
      });
    },
  };
  const client = new ExecutionOwnerV2SocketClient({
    framing: framing as unknown as OwnerCapabilitySocketClient,
    ownerBinding: owner,
    executionAdmissionBinding: admission,
    now: () => NOW,
  });
  (client as unknown as { planVersionId: string }).planVersionId = "dddddddd-dddd-4ddd-8ddd-dddddddddddd";
  const workspaceObservation = {
    branchRef: "refs/heads/codex/planloop-run-terminal-v2",
    worktreeStatusDigest: "1".repeat(64),
    worktreeState: "DIRTY" as const,
    indexState: "EMPTY" as const,
    currentHead: owner.expectedHead,
    workspaceIdentity: { pathDigest: "f".repeat(64), device: "1", inode: "2" },
  };
  const companionInventory = makeCompanionInventoryV2();
  await client.recordTerminalAfterTurn({
    threadId: "thread-terminal-v2",
    turnId: "turn-terminal-v2",
    status: "completed",
    canonicalHead: owner.expectedHead,
    changedPaths: ["src/file.ts"],
    workspaceObservation,
    companionInventory,
    companionInventoryStatus: "PASS",
  });

  assert.equal(requests.length, 1);
  const request = parseExecutionOwnerV2Request(requests[0], NOW);
  assert.equal(request.operation, "execution.authority.terminal");
  if (request.operation !== "execution.authority.terminal") throw new Error("unexpected operation");
  assert.equal(request.terminalProof.companionInventoryStatus, "PASS");
  assert.deepEqual(request.terminalProof.companionInventory, companionInventory);
  const wireInventory = request.terminalProof.companionInventory?.worktrees[0] as Record<string, unknown>;
  assert.equal(Object.prototype.hasOwnProperty.call(wireInventory, "path"), false);
  assert.equal(Object.prototype.hasOwnProperty.call(wireInventory, "statusError"), false);
  assert.equal(Object.prototype.hasOwnProperty.call(request.terminalProof.companionInventory, "repositoryPath"), false);
  assert.equal(request.terminalProof.terminalProofDigest, computePayloadDigest({
    threadId: "thread-terminal-v2",
    turnId: "turn-terminal-v2",
    status: "completed",
    testSummary: null,
    buildSummary: null,
    workspaceObservation,
  }));
});

test("Owner V2 terminal frame omits the whole oversized inventory and marks it partial", async () => {
  const { owner, admission } = makeExecutionOwnerV2Fixture();
  const requests: Record<string, unknown>[] = [];
  const framing = {
    exchangeProtocolRequest: async (request: unknown, parseResponse: (value: unknown) => unknown) => {
      const wire = request as Record<string, unknown>;
      assert.equal(Buffer.byteLength(`${JSON.stringify(wire)}\n`, "utf8") <= 64 * 1024, true);
      requests.push(wire);
      return parseResponse({
        protocolVersion: 2,
        requestId: wire.requestId,
        operation: wire.operation,
        result: "OK",
        payload: {
          terminalRecorded: true,
          released: false,
          leaseId: owner.writerLeaseId,
          epoch: owner.writerEpoch,
          fencingToken: owner.writerFencingToken,
        },
      });
    },
  };
  const client = new ExecutionOwnerV2SocketClient({
    framing: framing as unknown as OwnerCapabilitySocketClient,
    ownerBinding: owner,
    executionAdmissionBinding: admission,
    now: () => NOW,
  });
  (client as unknown as { planVersionId: string }).planVersionId = "dddddddd-dddd-4ddd-8ddd-dddddddddddd";
  const workspaceObservation = {
    branchRef: "refs/heads/codex/planloop-run-terminal-v2",
    worktreeStatusDigest: "1".repeat(64),
    worktreeState: "DIRTY" as const,
    indexState: "EMPTY" as const,
    currentHead: owner.expectedHead,
    workspaceIdentity: { pathDigest: "f".repeat(64), device: "1", inode: "2" },
  };
  const oversizedInventory = makeCompanionInventoryV2(Array.from(
    { length: 12_000 },
    (_, index) => `src/file-${String(index).padStart(5, "0")}.ts`,
  ));
  await client.recordTerminalAfterTurn({
    threadId: "thread-terminal-v2",
    turnId: "turn-terminal-v2",
    status: "completed",
    canonicalHead: owner.expectedHead,
    changedPaths: ["src/file.ts"],
    workspaceObservation,
    companionInventory: oversizedInventory,
    companionInventoryStatus: "PASS",
  });

  assert.equal(requests.length, 1);
  const request = parseExecutionOwnerV2Request(requests[0], NOW);
  if (request.operation !== "execution.authority.terminal") throw new Error("unexpected operation");
  assert.equal(request.terminalProof.companionInventory, undefined);
  assert.equal(request.terminalProof.companionInventoryStatus, "PARTIAL");
  assert.equal(request.terminalProof.terminalProofDigest, computePayloadDigest({
    threadId: "thread-terminal-v2",
    turnId: "turn-terminal-v2",
    status: "completed",
    testSummary: null,
    buildSummary: null,
    workspaceObservation,
  }));
});

test("Owner V2 terminal and release responses reject each other's result semantics", () => {
  const { owner, admission } = makeExecutionOwnerV2Fixture();
  const base = {
    protocolVersion: 2,
    requestId: "cccccccc-cccc-4ccc-8ccc-cccccccccccc",
    requestedAt: "2026-09-28T00:00:00.000Z",
    requestExpiresAt: "2026-09-28T00:00:10.000Z",
    identity: {
      bindingId: owner.bindingId,
      admissionRequestId: admission.requestId,
      workspaceId: owner.workspaceId,
      sessionId: owner.sessionId,
      repositoryId: owner.repositoryId,
      goalId: owner.goalId,
      authorityRevision: owner.authorityRevision,
      deviceId: owner.deviceId,
      executionRunId: admission.writerLease.executionRunId,
      goalVersionId: owner.goalVersionId,
      planVersionId: "dddddddd-dddd-4ddd-8ddd-dddddddddddd",
      repositoryBindingId: owner.goalRepoBindingId,
      leaseId: owner.writerLeaseId,
      scopeDigest: admission.writerLease.scopeDigest,
      expectedHead: owner.expectedHead,
      epoch: owner.writerEpoch,
      fencingToken: owner.writerFencingToken,
    },
    terminalProof: {
      threadId: "thread-terminal-v2",
      turnId: "turn-terminal-v2",
      status: "completed",
      expectedLeaseDigest: "1".repeat(64),
      terminalProofDigest: "2".repeat(64),
      canonicalHead: owner.expectedHead,
      changedPathsDigest: "3".repeat(64),
      testSummary: null,
      buildSummary: null,
    },
  };
  const terminalRequest = parseExecutionOwnerV2Request({ ...base, operation: "execution.authority.terminal" }, NOW);
  const releaseRequest = parseExecutionOwnerV2Request({ ...base, requestId: "eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee", operation: "execution.authority.release" }, NOW);
  const response = (request: { requestId: string; operation: string }, payload: Record<string, unknown>) => ({
    protocolVersion: 2,
    requestId: request.requestId,
    operation: request.operation,
    result: "OK",
    payload,
  });
  assert.doesNotThrow(() => parseExecutionOwnerV2Response(response(terminalRequest, {
    terminalRecorded: true, released: false, leaseId: owner.writerLeaseId, epoch: owner.writerEpoch, fencingToken: owner.writerFencingToken,
  }), terminalRequest));
  assert.throws(() => parseExecutionOwnerV2Response(response(terminalRequest, {
    released: true, leaseId: owner.writerLeaseId, epoch: owner.writerEpoch, fencingToken: owner.writerFencingToken,
  }), terminalRequest), /INVALID_RESPONSE/);
  assert.doesNotThrow(() => parseExecutionOwnerV2Response(response(releaseRequest, {
    released: true, leaseId: owner.writerLeaseId, epoch: owner.writerEpoch, fencingToken: owner.writerFencingToken,
  }), releaseRequest));
  assert.throws(() => parseExecutionOwnerV2Response(response(releaseRequest, {
    terminalRecorded: true, released: false, leaseId: owner.writerLeaseId, epoch: owner.writerEpoch, fencingToken: owner.writerFencingToken,
  }), releaseRequest), /INVALID_RESPONSE/);
});

async function listen(handler: (request: OwnerCapabilityRequest, socket: Socket) => void | Promise<void>): Promise<{
  readonly socketPath: string;
  readonly close: () => Promise<void>;
}> {
  const directory = await mkdtemp(join(tmpdir(), "planloop-owner-capability-"));
  const socketPath = join(directory, "owner.sock");
  const server: Server = createServer((socket) => {
    let frame = Buffer.alloc(0);
    let handled = false;
    socket.on("data", (chunk) => {
      frame = Buffer.concat([frame, typeof chunk === "string" ? Buffer.from(chunk) : chunk]);
      const newline = frame.indexOf(0x0a);
      if (newline < 0 || handled) return;
      handled = true;
      try {
        const value: unknown = JSON.parse(frame.subarray(0, newline).toString("utf8"));
        const request = parseOwnerCapabilityRequest(value, new Date(NOW));
        void Promise.resolve(handler(request, socket)).catch(() => socket.destroy());
      } catch {
        socket.destroy();
      }
    });
  });
  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(socketPath, resolve);
  });

  return {
    socketPath,
    close: async () => {
      await new Promise<void>((resolve) => server.close(() => resolve()));
      await rm(directory, { recursive: true, force: true });
    },
  };
}

function client(socketPath: string, now: () => number = () => NOW): OwnerCapabilitySocketClient {
  return new OwnerCapabilitySocketClient({ ownerBinding: binding, authority, socketPath, now });
}

function writeResponse(socket: Socket, response: unknown): void {
  socket.end(`${JSON.stringify(response)}\n`);
}

function success(request: OwnerCapabilityRequest, payload: Record<string, unknown>): Record<string, unknown> {
  return {
    protocolVersion: 1,
    requestId: request.requestId,
    operation: request.operation,
    result: "OK",
    ...payload,
  };
}

function context(): AuthenticatedCloudMaterialAuthorizationContext {
  return {
    authenticated: true,
    organizationId: binding.organizationId,
    workspaceId: binding.workspaceId,
    sessionId: binding.sessionId,
    deviceId: binding.deviceId,
    repositoryId: binding.repositoryId,
    goalId: binding.goalId,
    authorityRevision: binding.authorityRevision,
    expiresAt: contextResponse.contextExpiresAt,
    capabilityReference: contextResponse.capabilityReference,
  };
}

test("owner capability client maps context.read through the strict owner-bound V1 envelope", async () => {
  const requests: OwnerCapabilityRequest[] = [];
  const server = await listen((request, socket) => {
    requests.push(request);
    assert.equal(request.operation, "material.authorization.context.read");
    writeResponse(socket, success(request, { context: contextResponse }));
  });
  try {
    const result = await client(server.socketPath).readContext();
    assert.deepEqual(result, context());
    assert.equal(requests.length, 1);
    assert.equal(requests[0]?.runId, authority.executionRunId);
    assert.equal(requests[0]?.bindingId, binding.bindingId);
    assert.equal(requests[0]?.sessionId, binding.sessionId);
    assert.equal(requests[0]?.repositoryId, binding.repositoryId);
    assert.equal(requests[0]?.goalId, binding.goalId);
    assert.equal(requests[0]?.authorityRevision, binding.authorityRevision);
    assert.equal(requests[0]?.capabilityReference, "cloud.material-authorization");
    assert.doesNotMatch(JSON.stringify(requests[0]), /bearer|token|secret/i);
  } finally {
    await server.close();
  }
});

test("owner capability client submits an operation request and accepts only its Cloud event", async () => {
  const proposal = {
    operation: "SCHEMA_MIGRATION" as const,
    targetDescription: "production database",
    scopeDescription: "migration 0036 only",
    planDescription: "apply the reviewed migration",
  };
  const requests: OwnerCapabilityRequest[] = [];
  const event = {
    eventId: "event-1",
    organizationId: binding.organizationId,
    workspaceId: binding.workspaceId,
    sessionId: binding.sessionId,
    deviceId: binding.deviceId,
    repositoryId: binding.repositoryId,
    goalId: binding.goalId,
    operation: proposal.operation,
    scopeDigest: "a".repeat(64),
    targetDigest: "b".repeat(64),
    planDigest: "c".repeat(64),
    authorityRevision: binding.authorityRevision,
    targetDescription: proposal.targetDescription,
    scopeDescription: proposal.scopeDescription,
    planDescription: proposal.planDescription,
    createdAt: new Date(NOW).toISOString(),
    expiresAt: new Date(NOW + 300_000).toISOString(),
    source: "CLOUD_AUTHORITATIVE",
  };
  const server = await listen((request, socket) => {
    requests.push(request);
    assert.equal(request.operation, "material.authorization.request");
    assert.deepEqual(request.operation === "material.authorization.request" ? request.materialOperation : null, proposal);
    writeResponse(socket, success(request, { event }));
  });
  try {
    const result = await client(server.socketPath).requestMaterialOperation(proposal);
    assert.deepEqual(result, event);
    assert.equal(requests.length, 1);
    assert.equal(requests[0]?.sessionId, binding.sessionId);
    assert.equal(requests[0]?.goalId, binding.goalId);
    assert.doesNotMatch(JSON.stringify(requests[0]), /bearer|token|secret/i);
  } finally {
    await server.close();
  }
});

test("read and consume preserve the grant snapshot and stable consumptionRef across fresh IPC ids", async () => {
  const requests: OwnerCapabilityRequest[] = [];
  const server = await listen((request, socket) => {
    requests.push(request);
    if (request.operation === "material.authorization.context.read") {
      writeResponse(socket, success(request, { context: contextResponse }));
    } else if (request.operation === "material.authorization.read") {
      assert.deepEqual(request.grant, activeGrant);
      writeResponse(socket, success(request, { grant: activeGrant }));
    } else if (request.operation === "material.authorization.consume") {
      assert.deepEqual(request.grant, activeGrant);
      assert.equal(request.consumptionRef, "stable-cloud-consumption-1");
      assert.equal(request.consumedBy, "companion-runtime-1");
      assert.equal(request.consumedAt, "2026-09-28T00:01:00.000Z");
      writeResponse(socket, success(request, {
        grant: {
          ...activeGrant,
          status: "CONSUMED",
          consumedAt: "2026-09-28T00:01:01.000Z",
          consumedBy: request.consumedBy,
          consumptionRef: request.consumptionRef,
        },
      }));
    } else {
      assert.fail("unexpected material authorization request operation");
    }
  });

  try {
    const transport = client(server.socketPath);
    const ownerContext = await transport.readContext();
    const readback = await transport.read({ context: ownerContext, grant: activeGrant });
    assert.deepEqual(readback, activeGrant);
    const consumed = await transport.consume({
      context: ownerContext,
      grant: activeGrant,
      consumptionRef: "stable-cloud-consumption-1",
      consumedBy: "companion-runtime-1",
      consumedAt: "2026-09-28T00:01:00.000Z",
    });
    assert.equal((consumed as { status?: unknown }).status, "CONSUMED");
    assert.equal(requests.length, 3);
    assert.equal(new Set(requests.map((request) => request.requestId)).size, 3);
    const consumeRequest = requests[2];
    assert.equal(consumeRequest?.operation, "material.authorization.consume");
    assert.equal(consumeRequest?.operation === "material.authorization.consume" ? consumeRequest.consumptionRef : null, "stable-cloud-consumption-1");
    assert.doesNotMatch(JSON.stringify(requests), /bearer|token|secret/i);
  } finally {
    await server.close();
  }
});

test("expired owner binding fails locally before connecting to Desktop", async () => {
  let now = NOW;
  const value = client("/tmp/owner-capability-no-server.sock", () => now);
  now = Date.parse(binding.expiresAt);
  await assert.rejects(value.readContext(), (error: unknown) =>
    error instanceof OwnerCapabilitySocketClientError && error.code === "OWNER_NOT_READY");
});

test("authority mismatch fails closed before making a socket request", () => {
  assert.throws(
    () => new OwnerCapabilitySocketClient({
      ownerBinding: binding,
      authority: { ...authority, executionRunId: "different-run", authorityRevision: authority.authorityRevision + 1 },
      socketPath: "/tmp/owner-capability-no-server.sock",
      now: () => NOW,
    }),
    (error: unknown) => error instanceof OwnerCapabilitySocketClientError && error.code === "BINDING_MISMATCH",
  );
});

test("bounded transport rejection is surfaced by code without inventing request correlation", async () => {
  const server = await listen((_request, socket) => writeResponse(socket, {
    protocolVersion: 1,
    requestId: OWNER_CAPABILITY_FALLBACK_REQUEST_ID,
    operation: OWNER_CAPABILITY_FALLBACK_OPERATION,
    result: "REJECTED",
    errorCode: "OWNER_NOT_READY",
  }));
  try {
    await assert.rejects(client(server.socketPath).readContext(), (error: unknown) =>
      error instanceof OwnerCapabilitySocketClientError
        && error.code === "OWNER_NOT_READY"
        && !error.message.includes("token"));
  } finally {
    await server.close();
  }
});

test("explicit protocol timeout bounds the whole exchange even while the peer sends data", async () => {
  const directory = await mkdtemp(join(tmpdir(), "planloop-owner-deadline-"));
  const socketPath = join(directory, "owner.sock");
  const server = createServer({ allowHalfOpen: true }, socket => {
    socket.once("data", () => {
      socket.write("x");
      const stream = setInterval(() => socket.write("x"), 20);
      socket.once("close", () => clearInterval(stream));
      socket.on("error", () => { clearInterval(stream); socket.destroy(); });
    });
  });
  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(socketPath, resolve);
  });
  try {
    await assert.rejects(client(socketPath).exchangeProtocolRequest({}, value => value, 100), (error: unknown) =>
      error instanceof OwnerCapabilitySocketClientError && error.code === "REQUEST_TIMEOUT");
  } finally {
    await new Promise<void>(resolve => server.close(() => resolve()));
    await rm(directory, { recursive: true, force: true });
  }
});

test("context readback must match the Companion's exact owner binding", async () => {
  const server = await listen((request, socket) => writeResponse(socket, success(request, {
    context: { ...contextResponse, goalId: "other-goal" },
  })));
  try {
    await assert.rejects(client(server.socketPath).readContext(), (error: unknown) =>
      error instanceof OwnerCapabilitySocketClientError && error.code === "BINDING_MISMATCH");
  } finally {
    await server.close();
  }
});

test("ambiguous consume transport failure is not retried by the socket client", async () => {
  let connections = 0;
  const server = await listen((request, socket) => {
    connections += 1;
    assert.equal(request.operation, "material.authorization.consume");
    socket.destroy();
  });
  try {
    const value = client(server.socketPath);
    await assert.rejects(value.consume({
      context: context(),
      grant: activeGrant,
      consumptionRef: "stable-cloud-consumption-1",
      consumedBy: "companion-runtime-1",
      consumedAt: "2026-09-28T00:01:00.000Z",
    }), (error: unknown) => error instanceof OwnerCapabilitySocketClientError
      && ["TRANSPORT_UNAVAILABLE", "INVALID_RESPONSE"].includes(error.code));
    assert.equal(connections, 1);
  } finally {
    await server.close();
  }
});
