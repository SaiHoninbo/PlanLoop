import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { spawn } from "node:child_process";
import { mkdtempSync, mkdirSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { createServer } from "node:net";
import { fileURLToPath } from "node:url";
import { PassThrough } from "node:stream";
import test from "node:test";
import {
  companionProcessCapabilityHello,
  createCompanionStdioSession,
  runCompanionProcess,
  type ManagedCompanionRuntime,
} from "../src/index.js";
import type { TrustedDirectiveExecutionV2OwnerContext } from "../src/trustedDirectiveExecutionV2.js";
import type { ContinuationEvaluation, ContinuationRunResult } from "../src/continuationEngine.js";
import {
  candidateContentIdentityV1Digest,
  computePayloadDigest,
  parseCapabilityHello,
  parseControlAuthoritySnapshotV2,
  parseExecutionOwnerV2Request,
  parseExecutionOwnerV2Response,
} from "@planloop/shared-contracts";
import type { CandidateBytesSnapshotV1 } from "../src/candidateBytesSnapshotV1.js";
import { CandidateBytesEscrowSinkV1 } from "../src/candidateBytesEscrowSinkV1.js";

const issuedAt = "2099-01-01T00:00:00.000Z";
const expiresAt = "2099-01-01T00:10:00.000Z";
const head = "a".repeat(40);
const organizationId = "00000000-0000-4000-8000-000000000001";
const workspaceId = "00000000-0000-4000-8000-000000000002";
const sessionId = "00000000-0000-4000-8000-000000000003";
const deviceId = "00000000-0000-4000-8000-000000000004";
const repositoryId = "00000000-0000-4000-8000-000000000005";
const goalId = "00000000-0000-4000-8000-000000000006";
const goalVersionId = "00000000-0000-4000-8000-000000000007";
const planVersionId = "00000000-0000-4000-8000-000000000008";
const admissionRequestId = "00000000-0000-4000-8000-000000000009";
const authority = {
  goalVersionId,
  repositoryBindingId: "goal-repo-binding-1",
  executionRunId: "run-1",
  expectedHead: head,
  authorityRevision: 7,
  leaseId: "lease-1",
  epoch: 2,
  fencingToken: 3,
};
const ownerBinding = {
  contractVersion: 1,
  messageType: "owner.binding",
  bindingId: "owner-binding-1",
  ownerRole: "DESKTOP_AUTHENTICATED_CLOUD_OWNER",
  organizationId,
  workspaceId,
  sessionId,
  deviceId,
  repositoryId,
  goalId,
  goalVersionId: authority.goalVersionId,
  goalRepoBindingId: authority.repositoryBindingId,
  expectedHead: head,
  authorityRevision: authority.authorityRevision,
  writerLeaseId: authority.leaseId,
  writerEpoch: authority.epoch,
  writerFencingToken: authority.fencingToken,
  capabilityReferences: {
    workContextReader: "cloud.work-context.reader",
    writerAdmission: "cloud.writer.admission",
    runtimeChannels: "cloud.trusted-runtime.channels",
    materialAuthorization: "cloud.material-authorization",
  },
  issuedAt,
  expiresAt,
} as const;
const capabilities = {
  contractVersion: 1,
  messageType: "capability.hello",
  nodeId: "control-plane-1",
  role: "PLANLOOP_CONTROL_PLANE",
  supportedVersions: [1],
  features: ["directive.execute", "event.sequence", "lease.fencing", "thread.resume"],
  requiredFeatures: ["event.sequence"],
  issuedAt,
  expiresAt,
} as const;
const lease = {
  contractVersion: 1,
  messageType: "writer.lease",
  leaseId: authority.leaseId,
  ownerId: "companion-1",
  repositoryBindingId: authority.repositoryBindingId,
  executionRunId: authority.executionRunId,
  scopeDigest: "b".repeat(64),
  expectedHead: head,
  allowedRelativePaths: ["runtimes/codex-companion"],
  issuedAt,
  expiresAt,
  renewBy: "2099-01-01T00:05:00.000Z",
  epoch: authority.epoch,
  fencingToken: authority.fencingToken,
} as const;
const directive = {
  contractVersion: 1,
  messageType: "directive.request",
  messageId: "message-1",
  correlationId: "correlation-1",
  idempotencyKey: "request-1",
  issuedAt,
  expiresAt,
  timeoutMs: 30_000,
  identity: {
    workspaceId,
    sessionId,
    executionRunId: authority.executionRunId,
    goalVersionId: authority.goalVersionId,
    planVersionId,
    sliceVersionId: "slice-version-1",
    repositoryBindingId: authority.repositoryBindingId,
    authorityRevision: authority.authorityRevision,
  },
  directive: "EXECUTE",
  operationClass: "TEST",
  allowedRelativePaths: ["runtimes/codex-companion"],
  expectedHead: head,
  requiredCapabilities: ["event.sequence"],
  parameters: { testName: "stdio" },
} as const;
const directiveV2 = {
  contractVersion: 2,
  messageType: "directive.request",
  messageId: "message-v2-1",
  correlationId: "correlation-v2-1",
  idempotencyKey: "request-v2-1",
  issuedAt,
  expiresAt,
  timeoutMs: 30_000,
  identity: {
    workspaceId: ownerBinding.workspaceId,
    sessionId: ownerBinding.sessionId,
    executionRunId: authority.executionRunId,
    goalVersionId: authority.goalVersionId,
    planVersionId,
    repositoryBindingId: authority.repositoryBindingId,
    authorityRevision: authority.authorityRevision,
  },
  directive: "EXECUTE",
  operationClass: "SOURCE_MUTATION",
  allowedRelativePaths: ["runtimes/codex-companion"],
  expectedHead: head,
  requiredCapabilities: ["directive.execute", "lease.fencing"],
  parameters: { action: "Implement the approved source change" },
} as const;

function admissionBinding() {
  return {
    contractVersion: 1,
    messageType: "execution.admission.binding",
    requestId: admissionRequestId,
    ownerBindingId: ownerBinding.bindingId,
    organizationId: ownerBinding.organizationId,
    workspaceId: ownerBinding.workspaceId,
    sessionId: ownerBinding.sessionId,
    deviceId: ownerBinding.deviceId,
    repositoryId: ownerBinding.repositoryId,
    goalId: ownerBinding.goalId,
    goalVersionId: ownerBinding.goalVersionId,
    repositoryBindingId: ownerBinding.goalRepoBindingId,
    authorityRevision: ownerBinding.authorityRevision,
    scopeApprovalId: "scope-approval-1",
    writerLease: { ...lease, ownerId: ownerBinding.deviceId },
  } as const;
}

function trustedDirectiveV2OwnerContext(
  options: { allowSourceMutation?: boolean } = {},
): TrustedDirectiveExecutionV2OwnerContext {
  const activeGoalRef = "active-goal-ref-1";
  const trustedRequest = {
    goal: ownerBinding.goalId,
    action: directiveV2.parameters.action,
    scope: [...directiveV2.allowedRelativePaths],
    source: "USER",
    authority: {
      kind: "USER_DELEGATION",
      authorityRef: "scope-approval-1",
      verified: true,
    },
    directiveText: "NEXT_EXECUTION_DIRECTIVE: GO",
    materialGate: "NONE",
  } as const;
  const admission = admissionBinding();
  const capabilitySnapshot = parseControlAuthoritySnapshotV2({
    snapshotVersion: 2,
    sessionId: ownerBinding.sessionId,
    workspaceId: ownerBinding.workspaceId,
    deviceId: ownerBinding.deviceId,
    repositoryId: ownerBinding.repositoryId,
    canonicalAlias: "planloop",
    canonicalRepoPathHash: "c".repeat(64),
    locationRevision: 1,
    registryRevision: 1,
    activeGoalRef,
    authorityRevision: ownerBinding.authorityRevision,
    defaultEffect: "DENY",
    issuedAt: "2099-01-01T00:00:00.000Z",
    expiresAt: "2099-01-01T00:09:00.000Z",
    capabilities: options.allowSourceMutation === false ? [] : [{
      capabilityId: "LOCAL_SOURCE_WRITE",
      effect: "ALLOW",
      binding: {
        workspaceId: ownerBinding.workspaceId,
        sessionId: ownerBinding.sessionId,
        deviceId: ownerBinding.deviceId,
        repositoryId: ownerBinding.repositoryId,
        goalRef: activeGoalRef,
      },
      authorityRevision: ownerBinding.authorityRevision,
      issuedAt: "2099-01-01T00:00:00.000Z",
      expiresAt: "2099-01-01T00:08:00.000Z",
    }],
  });
  return {
    intent: {
      organizationId: ownerBinding.organizationId,
      workspaceId: ownerBinding.workspaceId,
      goalId: ownerBinding.goalId,
      goalVersionId: ownerBinding.goalVersionId,
      planVersionId,
      repositoryBindingId: ownerBinding.goalRepoBindingId,
      executionRunId: authority.executionRunId,
      writerLeaseId: lease.leaseId,
      scopeApprovalId: admission.scopeApprovalId,
      scopeDigest: lease.scopeDigest,
      expectedHead: lease.expectedHead,
      approvedRelativePaths: [...lease.allowedRelativePaths],
      requestedPaths: [...directiveV2.allowedRelativePaths],
      action: directiveV2.parameters.action,
      operationClass: "SOURCE_MUTATION",
      executionRequest: trustedRequest,
    },
    ownerBinding,
    admissionBinding: admission,
    capabilitySnapshot,
    runBinding: {
      goalVersionId: ownerBinding.goalVersionId,
      repositoryBindingId: ownerBinding.goalRepoBindingId,
      expectedBranch: "planloop/approved-execution",
      branchRef: "planloop/approved-execution",
      execution: {
        goalVersionId: ownerBinding.goalVersionId,
        repositoryBindingId: ownerBinding.goalRepoBindingId,
        executionRunId: authority.executionRunId,
        expectedHead: lease.expectedHead,
        leaseId: lease.leaseId,
        epoch: lease.epoch,
        fencingToken: lease.fencingToken,
      },
    },
  };
}

function runtime(overrides: Partial<ManagedCompanionRuntime> = {}): ManagedCompanionRuntime {
  return {
    ingress: {} as ManagedCompanionRuntime["ingress"],
    execute: async () => { throw new Error("must not execute during transport construction"); },
    recoverPending: async () => null,
    ...overrides,
  };
}

function v2LocalCapabilities() {
  return {
    ...capabilities,
    nodeId: "companion-v2-1",
    role: "EXECUTION_COMPANION" as const,
    supportedVersions: [1, 2],
  };
}

function v2PeerCapabilities() {
  return { ...capabilities, supportedVersions: [1, 2] };
}

function candidateSnapshot(): CandidateBytesSnapshotV1 {
  const binaryPatch = Uint8Array.of(0x50, 0x41, 0x54, 0x43, 0x48);
  const files = [{ path: "runtimes/codex-companion/candidate.ts", bytes: Buffer.from("candidate\n") }];
  return {
    schemaVersion: 1,
    jobId: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
    executionRunId: authority.executionRunId,
    writerLeaseId: authority.leaseId,
    writerEpoch: authority.epoch,
    writerFencingToken: authority.fencingToken,
    baselineCommit: head,
    changedPaths: files.map(file => file.path),
    binaryPatch,
    files,
    candidateContentDigest: candidateContentIdentityV1Digest({ baselineCommit: head, binaryPatch, files }),
  };
}

function successfulDirectiveRuntime(observed: {
  binding?: unknown;
  request?: unknown;
  releaseCount: number;
  releaseProof?: unknown;
  writerScopeVerifiedCount?: number;
}, options: { candidateSnapshot?: CandidateBytesSnapshotV1 } = {}): ManagedCompanionRuntime {
  const proof = { threadId: "thread-1", turnId: "turn-1", status: "completed" as const };
  const host = {
    start: async () => undefined,
    startTurn: async () => undefined,
    waitForTerminal: async () => proof,
    recordTerminalAfterTurn: async (terminalProof: unknown) => { observed.releaseCount += 1; observed.releaseProof = terminalProof; },
  };
  const ingress = {
    run: async (
      binding: unknown,
      request: unknown,
      callback: (context: { host: typeof host }) => Promise<{ host: typeof host; proof: typeof proof }>,
      onWriterLeaseScopeVerified?: (evidence: { canonicalHead: string; changedPaths: readonly string[] }) => void | Promise<void>,
      onCandidateBytesSnapshot?: (snapshot: CandidateBytesSnapshotV1) => unknown | Promise<unknown>,
    ) => {
      observed.binding = binding;
      observed.request = request;
      const result = await callback({ host });
      if (options.candidateSnapshot) {
        if (!onCandidateBytesSnapshot) throw new Error("CANDIDATE_SNAPSHOT_CONSUMER_MISSING");
        await onCandidateBytesSnapshot(options.candidateSnapshot);
      }
      await onWriterLeaseScopeVerified?.({ canonicalHead: head, changedPaths: [] });
      observed.writerScopeVerifiedCount = (observed.writerScopeVerifiedCount ?? 0) + 1;
      return result;
    },
  } as unknown as ManagedCompanionRuntime["ingress"];
  return runtime({ ingress });
}

function session(output: PassThrough, overrides: Partial<Parameters<typeof createCompanionStdioSession>[0]> = {}) {
  const errors: Error[] = [];
  const value = createCompanionStdioSession({
    runtime: runtime(),
    authority,
    output,
    localCapabilities: {
      contractVersion: 1,
      messageType: "capability.hello",
      nodeId: "companion-1",
      role: "EXECUTION_COMPANION",
      supportedVersions: [1],
      features: ["directive.execute", "event.sequence", "lease.fencing", "thread.resume"],
      requiredFeatures: [],
      issuedAt,
      expiresAt,
    },
    now: () => Date.parse("2099-01-01T00:01:00.000Z"),
    onProtocolError: error => errors.push(error),
    ...overrides,
  });
  return { value, errors };
}

test("strict stdio transport validates capability, lease, and identity before a directive", async () => {
  const output = new PassThrough();
  const chunks: Buffer[] = [];
  output.on("data", chunk => chunks.push(Buffer.from(chunk)));
  const { value, errors } = session(output);
  await value.handleLine(JSON.stringify(capabilities));
  await value.handleLine(JSON.stringify(lease));
  await value.handleLine(JSON.stringify(directive));
  assert.equal(errors.length, 0);
  const event = JSON.parse(Buffer.concat(chunks).toString("utf8"));
  assert.equal(event.messageType, "execution.event");
  assert.equal(event.status, "FAILED");
  assert.equal(event.safeError.code, "UNAUTHORIZED_SCOPE");
  assert.equal(value.writerLease()?.leaseId, "lease-1");
});

test("invalid, unknown, and mismatched envelopes fail closed without execution", async () => {
  const output = new PassThrough();
  const { value, errors } = session(output);
  await value.handleLine(JSON.stringify({ ...capabilities, unknown: true }));
  await value.handleLine(JSON.stringify({ ...capabilities, nodeId: "adapter-1", role: "CODEX_APP_SERVER_ADAPTER" }));
  await value.handleLine(JSON.stringify({ ...lease, authorityRevision: 999 }));
  await value.handleLine(JSON.stringify({ ...directive, identity: { ...directive.identity, goalVersionId: "other-goal-version" } }));
  assert.equal(errors.length, 4);
  assert.equal(value.writerLease(), null);
});

test("owner executor receives the already-constructed runtime only after all bridge checks", async () => {
  const output = new PassThrough();
  let calls = 0;
  const { value, errors } = session(output, {
    executeDirective: async context => {
      calls += 1;
      assert.equal(context.runtime.ingress !== undefined, true);
      assert.equal(context.request.identity.goalVersionId, authority.goalVersionId);
      return { eventType: "COMPLETED", status: "SUCCEEDED", summary: "bounded operation complete" };
    },
  });
  await value.handleLine(JSON.stringify(capabilities));
  await value.handleLine(JSON.stringify(lease));
  await value.handleLine(JSON.stringify(directive));
  assert.equal(calls, 1);
  assert.equal(errors.length, 0);
});

test("CONTINUE_CLOSEOUT invokes the owner-bound runUntilStop path without an intermediate PM return", async () => {
  const output = new PassThrough();
  const chunks: Buffer[] = [];
  output.on("data", chunk => chunks.push(Buffer.from(chunk)));
  let calls = 0;
  const result = {
    turns: 2,
    after: { outcome: "HUMAN_MATERIAL_GATE" },
  } as unknown as ContinuationRunResult;
  const { value, errors } = session(output, {
    runtime: runtime({ continueUntilStop: async () => { calls += 1; return result; } }),
  });
  const closeout = { ...directive, directive: "CONTINUE_CLOSEOUT" as const };
  await value.handleLine(JSON.stringify(capabilities));
  await value.handleLine(JSON.stringify(lease));
  await value.handleLine(JSON.stringify(closeout));
  assert.equal(errors.length, 0);
  assert.equal(calls, 1);
  const event = JSON.parse(Buffer.concat(chunks).toString("utf8"));
  assert.equal(event.eventType, "FAILED");
  assert.equal(event.status, "PAUSED");
  assert.equal(event.safeError.code, "MATERIAL_GATE_REQUIRED");
  assert.match(event.summary, /2 turns/);
});

test("CONTINUE_CLOSEOUT without a WriterLease only evaluates state and leaves ready lanes paused", async () => {
  const output = new PassThrough();
  const chunks: Buffer[] = [];
  output.on("data", chunk => chunks.push(Buffer.from(chunk)));
  let evaluationCalls = 0;
  let runCalls = 0;
  const evaluation = { outcome: "CONTINUE_READY_LANES" } as unknown as ContinuationEvaluation;
  const { value, errors } = session(output, {
    runtime: runtime({
      evaluateContinuationCloseout: () => { evaluationCalls += 1; return evaluation; },
      continueUntilStop: async () => {
        runCalls += 1;
        throw new Error("read-only closeout must not run a lane");
      },
    }),
  });
  const closeout = {
    ...directive,
    directive: "CONTINUE_CLOSEOUT" as const,
    operationClass: "CHECK" as const,
    allowedRelativePaths: [],
    parameters: {},
  };

  await value.handleLine(JSON.stringify(capabilities));
  await value.handleLine(JSON.stringify(closeout));

  assert.equal(value.writerLease(), null);
  assert.equal(errors.length, 0);
  assert.equal(evaluationCalls, 1);
  assert.equal(runCalls, 0);
  assert.equal(chunks.length, 1);
  const event = JSON.parse(Buffer.concat(chunks).toString("utf8"));
  assert.equal(event.eventType, "PROGRESS");
  assert.equal(event.status, "PAUSED");
  assert.equal(event.safeError.code, "EXTERNAL_DEPENDENCY");
  assert.equal(event.leaseId, authority.leaseId);
  assert.equal(event.fencingToken, authority.fencingToken);
});

test("CONTINUE_CLOSEOUT with an expired WriterLease evaluates state without running lanes", async () => {
  const output = new PassThrough();
  const chunks: Buffer[] = [];
  output.on("data", chunk => chunks.push(Buffer.from(chunk)));
  let currentTime = Date.parse("2099-01-01T00:01:00.000Z");
  let evaluationCalls = 0;
  let runCalls = 0;
  const evaluation = { outcome: "CONTINUE_READY_LANES" } as unknown as ContinuationEvaluation;
  const { value, errors } = session(output, {
    now: () => currentTime,
    runtime: runtime({
      evaluateContinuationCloseout: () => { evaluationCalls += 1; return evaluation; },
      continueUntilStop: async () => {
        runCalls += 1;
        throw new Error("read-only closeout must not run a lane");
      },
    }),
  });
  const shortLease = {
    ...lease,
    expiresAt: "2099-01-01T00:02:00.000Z",
    renewBy: "2099-01-01T00:01:30.000Z",
  };
  const closeout = {
    ...directive,
    directive: "CONTINUE_CLOSEOUT" as const,
    operationClass: "CHECK" as const,
    allowedRelativePaths: [],
    parameters: {},
  };

  await value.handleLine(JSON.stringify(capabilities));
  await value.handleLine(JSON.stringify(shortLease));
  currentTime = Date.parse("2099-01-01T00:03:00.000Z");
  await value.handleLine(JSON.stringify(closeout));

  assert.equal(value.writerLease(), null);
  assert.equal(errors.length, 0);
  assert.equal(evaluationCalls, 1);
  assert.equal(runCalls, 0);
  assert.equal(chunks.length, 1);
  const event = JSON.parse(Buffer.concat(chunks).toString("utf8"));
  assert.equal(event.eventType, "PROGRESS");
  assert.equal(event.status, "PAUSED");
  assert.equal(event.safeError.code, "EXTERNAL_DEPENDENCY");
  assert.equal(event.leaseId, authority.leaseId);
  assert.equal(event.fencingToken, authority.fencingToken);
});

test("CONTINUE_CLOSEOUT without a WriterLease rejects mutation scope before evaluation", async () => {
  const output = new PassThrough();
  const chunks: Buffer[] = [];
  output.on("data", chunk => chunks.push(Buffer.from(chunk)));
  const errors: Error[] = [];
  let evaluationCalls = 0;
  const value = createCompanionStdioSession({
    runtime: runtime({
      evaluateContinuationCloseout: () => {
        evaluationCalls += 1;
        return { outcome: "CLOSE_GOAL" } as unknown as ContinuationEvaluation;
      },
    }),
    authority,
    output,
    initialPeerCapabilities: capabilities,
    localCapabilities: {
      ...capabilities,
      nodeId: "companion-1",
      role: "EXECUTION_COMPANION",
    },
    now: () => Date.parse("2099-01-01T00:01:00.000Z"),
    onProtocolError: error => errors.push(error),
  });
  const closeout = {
    ...directive,
    directive: "CONTINUE_CLOSEOUT" as const,
    operationClass: "BUILD" as const,
    allowedRelativePaths: ["runtimes/codex-companion"],
    parameters: {},
  };

  await value.handleLine(JSON.stringify(closeout));

  assert.equal(evaluationCalls, 0);
  assert.equal(chunks.length, 0);
  assert.equal(errors.length, 1);
  assert.match(errors[0]?.message ?? "", /CLOSEOUT_MUST_BE_READ_ONLY/u);
});

test("Desktop-owned process entrypoint defers runtime construction and does not execute on startup", async () => {
  const input = new PassThrough();
  const output = new PassThrough();
  const chunks: Buffer[] = [];
  output.on("data", chunk => chunks.push(Buffer.from(chunk)));
  let constructions = 0;
  let executions = 0;
  const promise = runCompanionProcess({
    createRuntime: owner => {
      constructions += 1;
      assert.deepEqual(Object.keys(owner.materialAuthorization).sort(), ["consume", "read", "readContext"]);
      assert.equal("kind" in owner.materialAuthorization, false);
      return runtime();
    },
    ownerBinding,
    authority,
    ownerCapabilitySocketPath: "/tmp/planloop-owner-capability-not-started.sock",
    input,
    output,
    now: () => Date.parse("2099-01-01T00:01:00.000Z"),
    executeDirective: async () => {
      executions += 1;
      return { eventType: "COMPLETED", status: "SUCCEEDED", summary: "must not execute at startup" };
    },
  });
  input.end();
  await promise;
  assert.equal(constructions, 0);
  assert.equal(executions, 0);
  assert.equal(chunks.length, 0);
});

test("V2 dispatch validates owner-held authority before lazy runtime construction and releases only after terminal proof", async () => {
  const output = new PassThrough();
  const chunks: Buffer[] = [];
  output.on("data", chunk => chunks.push(Buffer.from(chunk)));
  const observed: { binding?: unknown; request?: unknown; releaseCount: number; releaseProof?: unknown; writerScopeVerifiedCount?: number } = { releaseCount: 0 };
  let constructions = 0;
  const errors: Error[] = [];
  const bytes = candidateSnapshot();
  const candidateTempRoot = mkdtempSync(join(tmpdir(), "planloop-candidate-handoff-"));
  const candidateRoot = join(candidateTempRoot, "store");
  mkdirSync(candidateRoot, { mode: 0o700 });
  const canonicalCandidateRoot = realpathSync(candidateRoot);
  const candidateSink = new CandidateBytesEscrowSinkV1(canonicalCandidateRoot);
  const value = createCompanionStdioSession({
    createSourceMutationRuntime: async () => {
      constructions += 1;
      const runtime = successfulDirectiveRuntime(observed, { candidateSnapshot: bytes });
      return { ingress: runtime.ingress };
    },
    authority,
    initialWriterLease: { ...lease, ownerId: ownerBinding.deviceId },
    output,
    localCapabilities: v2LocalCapabilities(),
    trustedDirectiveV2OwnerContext: async () => ({
      ...trustedDirectiveV2OwnerContext(),
      onCandidateBytesSnapshot: snapshot => candidateSink.persist(snapshot),
    }),
    now: () => Date.parse("2099-01-01T00:01:00.000Z"),
    onProtocolError: error => errors.push(error),
  });

  await value.handleLine(JSON.stringify(v2PeerCapabilities()));
  await value.handleLine(JSON.stringify(directiveV2));

  assert.equal(errors.length, 0);
  assert.equal(constructions, 1);
  assert.equal(observed.releaseCount, 1);
  assert.equal(observed.writerScopeVerifiedCount, 1);
  assert.equal((observed.releaseProof as { candidateContentDigest?: string }).candidateContentDigest, bytes.candidateContentDigest);
  const restored = await new CandidateBytesEscrowSinkV1(canonicalCandidateRoot).read({
    jobId: bytes.jobId,
    executionRunId: bytes.executionRunId,
    writerLeaseId: bytes.writerLeaseId,
    writerEpoch: bytes.writerEpoch,
    writerFencingToken: bytes.writerFencingToken,
    baselineCommit: bytes.baselineCommit,
    changedPathsDigest: computePayloadDigest({ changedPaths: [...bytes.changedPaths].sort() }),
    candidateContentDigest: bytes.candidateContentDigest,
  });
  assert.equal(restored.candidateContentDigest, bytes.candidateContentDigest);
  assert.deepEqual((observed.binding as { writerLeaseScope: { allowedRelativePaths: string[] } }).writerLeaseScope.allowedRelativePaths, lease.allowedRelativePaths);
  assert.equal((observed.request as { authority: { authorityRef: string } }).authority.authorityRef, "scope-approval-1");
  const event = JSON.parse(Buffer.concat(chunks).toString("utf8"));
  assert.equal(event.messageType, "execution.event");
  assert.equal(event.parentRequestId, directiveV2.messageId);
  assert.equal(event.eventType, "COMPLETED");
  assert.equal(event.status, "SUCCEEDED");
  rmSync(candidateTempRoot, { recursive: true, force: true });
});

test("V2 candidate persistence failure or mismatched receipt prevents WriterLease release", async () => {
  const bytes = candidateSnapshot();
  for (const failureKind of ["sink-failure", "receipt-mismatch"] as const) {
    const output = new PassThrough();
    const chunks: Buffer[] = [];
    output.on("data", chunk => chunks.push(Buffer.from(chunk)));
    const observed: { binding?: unknown; request?: unknown; releaseCount: number; releaseProof?: unknown; writerScopeVerifiedCount?: number } = { releaseCount: 0 };
    const errors: Error[] = [];
    const value = createCompanionStdioSession({
      createSourceMutationRuntime: async () => ({ ingress: successfulDirectiveRuntime(observed, { candidateSnapshot: bytes }).ingress }),
      authority,
      initialWriterLease: { ...lease, ownerId: ownerBinding.deviceId },
      output,
      localCapabilities: v2LocalCapabilities(),
      trustedDirectiveV2OwnerContext: async () => ({
        ...trustedDirectiveV2OwnerContext(),
        onCandidateBytesSnapshot: async snapshot => {
          if (failureKind === "sink-failure") throw new Error("local sink unavailable");
          return {
            schemaVersion: 1,
            candidateContentDigest: "f".repeat(64),
            contentAddressedReference: `candidate-content-v1:${"f".repeat(64)}`,
            storageClass: "LOCAL_PERSISTED" as const,
          };
        },
      }),
      now: () => Date.parse("2099-01-01T00:01:00.000Z"),
      onProtocolError: error => errors.push(error),
    });

    await value.handleLine(JSON.stringify(v2PeerCapabilities()));
    await value.handleLine(JSON.stringify(directiveV2));

    assert.equal(observed.releaseCount, 0, `${failureKind} must stop before host.recordTerminalAfterTurn`);
    assert.equal(observed.writerScopeVerifiedCount ?? 0, 0, `${failureKind} must stop before the verified-release callback`);
    const event = JSON.parse(Buffer.concat(chunks).toString("utf8"));
    assert.equal(event.messageType, "execution.event");
    assert.equal(event.eventType, "FAILED");
    assert.equal(event.status, "FAILED");
  }
});

test("Desktop-owned Companion process executes V2 through a source-only runtime factory", async () => {
  const input = new PassThrough();
  const output = new PassThrough();
  const chunks: Buffer[] = [];
  output.on("data", chunk => chunks.push(Buffer.from(chunk)));
  const observed: { binding?: unknown; request?: unknown; releaseCount: number } = { releaseCount: 0 };
  let constructions = 0;
  let materialFactoryCalls = 0;
  const executionAdmissionBinding = admissionBinding();
  const process = runCompanionProcess({
    createSourceMutationRuntime: async () => {
      constructions += 1;
      const runtime = successfulDirectiveRuntime(observed);
      return { ingress: runtime.ingress };
    },
    createRuntime: async () => {
      materialFactoryCalls += 1;
      throw new Error("source mutation must not construct the MaterialOperation runtime");
    },
    ownerBinding,
    executionAdmissionBinding,
    input,
    output,
    localCapabilities: v2LocalCapabilities(),
    trustedDirectiveV2OwnerContext: async () => trustedDirectiveV2OwnerContext(),
    now: () => Date.parse("2099-01-01T00:01:00.000Z"),
  });

  await new Promise<void>(resolve => setImmediate(resolve));
  input.write(`${JSON.stringify(v2PeerCapabilities())}\n`);
  input.write(`${JSON.stringify(directiveV2)}\n`);
  input.end();
  await process;

  assert.equal(constructions, 1);
  assert.equal(materialFactoryCalls, 0);
  assert.equal(observed.releaseCount, 1);
  assert.deepEqual((observed.binding as { writerLeaseScope: { allowedRelativePaths: string[] } }).writerLeaseScope.allowedRelativePaths, lease.allowedRelativePaths);
  const event = JSON.parse(Buffer.concat(chunks).toString("utf8"));
  assert.equal(event.messageType, "execution.event");
  assert.equal(event.parentRequestId, directiveV2.messageId);
  assert.equal(event.status, "SUCCEEDED");
});

test("V2 request without owner context fails closed without constructing a runtime", async () => {
  const output = new PassThrough();
  const chunks: Buffer[] = [];
  output.on("data", chunk => chunks.push(Buffer.from(chunk)));
  let constructions = 0;
  const errors: Error[] = [];
  const value = createCompanionStdioSession({
    createRuntime: () => { constructions += 1; return runtime(); },
    authority,
    initialWriterLease: { ...lease, ownerId: ownerBinding.deviceId },
    output,
    localCapabilities: v2LocalCapabilities(),
    now: () => Date.parse("2099-01-01T00:01:00.000Z"),
    onProtocolError: error => errors.push(error),
  });

  await value.handleLine(JSON.stringify(v2PeerCapabilities()));
  await value.handleLine(JSON.stringify(directiveV2));

  assert.equal(errors.length, 0);
  assert.equal(constructions, 0);
  const event = JSON.parse(Buffer.concat(chunks).toString("utf8"));
  assert.equal(event.eventType, "FAILED");
  assert.equal(event.safeError.code, "UNAUTHORIZED_SCOPE");
});

test("V2 capability denial and unnegotiated V2 both fail before runtime construction", async () => {
  let constructions = 0;
  const errors: Error[] = [];
  const deniedOutput = new PassThrough();
  const deniedChunks: Buffer[] = [];
  deniedOutput.on("data", chunk => deniedChunks.push(Buffer.from(chunk)));
  const denied = createCompanionStdioSession({
    createRuntime: () => { constructions += 1; return runtime(); },
    authority,
    initialWriterLease: { ...lease, ownerId: ownerBinding.deviceId },
    output: deniedOutput,
    localCapabilities: v2LocalCapabilities(),
    trustedDirectiveV2OwnerContext: async () => trustedDirectiveV2OwnerContext({ allowSourceMutation: false }),
    now: () => Date.parse("2099-01-01T00:01:00.000Z"),
    onProtocolError: error => errors.push(error),
  });
  await denied.handleLine(JSON.stringify(v2PeerCapabilities()));
  await denied.handleLine(JSON.stringify(directiveV2));
  assert.equal(constructions, 0);
  assert.equal(errors.length, 1);
  assert.equal(errors[0]!.message, "SOURCE_MUTATION_CAPABILITY_DENIED");
  const deniedEvent = JSON.parse(Buffer.concat(deniedChunks).toString("utf8"));
  assert.equal(deniedEvent.safeError.code, "UNAUTHORIZED_SCOPE");
  assert.equal(Buffer.concat(deniedChunks).toString("utf8").includes("CAPABILITY_DENIED"), false);

  errors.length = 0;
  const missingLease = createCompanionStdioSession({
    createSourceMutationRuntime: () => { constructions += 1; return { ingress: runtime().ingress }; },
    authority,
    output: new PassThrough(),
    localCapabilities: v2LocalCapabilities(),
    trustedDirectiveV2OwnerContext: async () => trustedDirectiveV2OwnerContext(),
    now: () => Date.parse("2099-01-01T00:01:00.000Z"),
    onProtocolError: error => errors.push(error),
  });
  await missingLease.handleLine(JSON.stringify(v2PeerCapabilities()));
  await missingLease.handleLine(JSON.stringify(directiveV2));
  assert.equal(constructions, 0);
  assert.equal(errors.length, 1);
  assert.match(errors[0]!.message, /WRITER_LEASE_REQUIRED/);

  errors.length = 0;
  const notNegotiated = createCompanionStdioSession({
    createRuntime: () => { constructions += 1; return runtime(); },
    authority,
    initialWriterLease: { ...lease, ownerId: ownerBinding.deviceId },
    output: new PassThrough(),
    localCapabilities: {
      ...v2LocalCapabilities(),
      supportedVersions: [1],
    },
    trustedDirectiveV2OwnerContext: async () => trustedDirectiveV2OwnerContext(),
    now: () => Date.parse("2099-01-01T00:01:00.000Z"),
    onProtocolError: error => errors.push(error),
  });
  await notNegotiated.handleLine(JSON.stringify(capabilities));
  await notNegotiated.handleLine(JSON.stringify(directiveV2));
  assert.equal(constructions, 0);
  assert.equal(errors.length, 1);
  assert.match(errors[0]!.message, /V2_NOT_NEGOTIATED/);
});

test("Cloud execution admission supplies the initial fenced lease to the active Companion session", async () => {
  const input = new PassThrough();
  const output = new PassThrough();
  const chunks: Buffer[] = [];
  output.on("data", chunk => chunks.push(Buffer.from(chunk)));
  let constructions = 0;
  let executions = 0;
  const executionAdmissionBinding = {
    contractVersion: 1,
    messageType: "execution.admission.binding",
    requestId: admissionRequestId,
    ownerBindingId: ownerBinding.bindingId,
    organizationId: ownerBinding.organizationId,
    workspaceId: ownerBinding.workspaceId,
    sessionId: ownerBinding.sessionId,
    deviceId: ownerBinding.deviceId,
    repositoryId: ownerBinding.repositoryId,
    goalId: ownerBinding.goalId,
    goalVersionId: ownerBinding.goalVersionId,
    repositoryBindingId: ownerBinding.goalRepoBindingId,
    authorityRevision: ownerBinding.authorityRevision,
    scopeApprovalId: "scope-approval-1",
    writerLease: { ...lease, ownerId: ownerBinding.deviceId },
  } as const;
  const process = runCompanionProcess({
    createRuntime: owner => {
      constructions += 1;
      assert.deepEqual(Object.keys(owner.materialAuthorization).sort(), ["consume", "read", "readContext"]);
      return runtime();
    },
    ownerBinding,
    executionAdmissionBinding,
    ownerCapabilitySocketPath: "/tmp/planloop-owner-capability-not-started.sock",
    input,
    output,
    localCapabilities: {
      contractVersion: 1,
      messageType: "capability.hello",
      nodeId: "companion-1",
      role: "EXECUTION_COMPANION",
      supportedVersions: [1],
      features: ["directive.execute", "event.sequence", "lease.fencing", "thread.resume"],
      requiredFeatures: [],
      issuedAt,
      expiresAt,
    },
    now: () => Date.parse("2099-01-01T00:01:00.000Z"),
    executeDirective: async context => {
      executions += 1;
      assert.equal(context.request.identity.executionRunId, executionAdmissionBinding.writerLease.executionRunId);
      assert.equal(context.request.expectedHead, executionAdmissionBinding.writerLease.expectedHead);
      return { eventType: "COMPLETED", status: "SUCCEEDED", summary: "lease-gated execution completed" };
    },
  });

  await new Promise<void>(resolve => setImmediate(resolve));
  input.write(`${JSON.stringify(capabilities)}\n`);
  input.write(`${JSON.stringify({ ...directive, allowedRelativePaths: ["runtimes/codex-companion"] })}\n`);
  input.end();
  await process;

  assert.equal(constructions, 1);
  assert.equal(executions, 1);
  const event = JSON.parse(Buffer.concat(chunks).toString("utf8"));
  assert.equal(event.messageType, "execution.event");
  assert.equal(event.executionRunId, executionAdmissionBinding.writerLease.executionRunId);
  assert.equal(event.leaseId, executionAdmissionBinding.writerLease.leaseId);
});

test("Companion rejects an admission binding for a different active owner before runtime construction", async () => {
  const input = new PassThrough();
  const output = new PassThrough();
  let constructions = 0;
  await assert.rejects(
    () => runCompanionProcess({
      createRuntime: () => { constructions += 1; return runtime(); },
      ownerBinding,
      executionAdmissionBinding: {
        contractVersion: 1,
        messageType: "execution.admission.binding",
        requestId: admissionRequestId,
        ownerBindingId: ownerBinding.bindingId,
        organizationId: ownerBinding.organizationId,
        workspaceId: ownerBinding.workspaceId,
        sessionId: ownerBinding.sessionId,
        deviceId: ownerBinding.deviceId,
        repositoryId: "different-repository",
        goalId: ownerBinding.goalId,
        goalVersionId: ownerBinding.goalVersionId,
        repositoryBindingId: ownerBinding.goalRepoBindingId,
        authorityRevision: ownerBinding.authorityRevision,
        scopeApprovalId: "scope-approval-1",
        writerLease: { ...lease, ownerId: ownerBinding.deviceId },
      },
      input,
      output,
      now: () => Date.parse("2099-01-01T00:01:00.000Z"),
    }),
    /ADMISSION_BINDING_MISMATCH/,
  );
  input.end();
  assert.equal(constructions, 0);
});

test("Desktop-owned process rejects an owner binding that drifts from the exact Cloud authority", async () => {
  const input = new PassThrough();
  const output = new PassThrough();
  await assert.rejects(
    () => runCompanionProcess({
      createRuntime: () => runtime(),
      ownerBinding: { ...ownerBinding, goalVersionId: "other-goal-version" },
      authority,
      input,
      output,
      now: () => Date.parse("2099-01-01T00:01:00.000Z"),
    }),
    /OWNER_BINDING_MISMATCH/,
  );
  input.end();
});

test("bundled child advertises the strict bridge capability before owner binding", () => {
  const hello = parseCapabilityHello(companionProcessCapabilityHello(Date.parse("2099-01-01T00:00:00.000Z")));
  assert.equal(hello.role, "EXECUTION_COMPANION");
  assert.deepEqual(hello.supportedVersions, [1, 2]);
  assert.ok(hello.features.includes("lease.fencing"));
  assert.equal(hello.requiredFeatures.length, 0);
});

test("bundled child hands buffered frames to V2 owner dispatch and lazy managed runtime factory", async () => {
  const tempRoot = mkdtempSync(join(tmpdir(), "planloop-companion-runtime-e2e-"));
  const socketPath = join("/tmp", `pl-owner-${randomUUID().slice(0, 8)}.sock`);
  const isolatedWorkspaceRoot = join(tempRoot, "workspace");
  const codexHomePath = join(tempRoot, "codex-home");
  const candidateBytesRoot = join(tempRoot, "candidate-bytes");
  mkdirSync(isolatedWorkspaceRoot);
  mkdirSync(codexHomePath);
  mkdirSync(candidateBytesRoot, { mode: 0o700 });
  const requests: Record<string, unknown>[] = [];
  const runtimeContext = trustedDirectiveV2OwnerContext();
  const socketServer = createServer(socket => {
    let buffer = "";
    socket.on("data", chunk => {
      buffer += chunk.toString("utf8");
      const separator = buffer.indexOf("\n");
      if (separator < 0) return;
      const request = JSON.parse(buffer.slice(0, separator)) as Record<string, unknown>;
      requests.push(request);
      const parsedRequest = parseExecutionOwnerV2Request(request);
      const trustedIntent = { ...runtimeContext.intent } as Record<string, unknown>;
      delete trustedIntent.approvedRelativePaths;
      const payload = {
        trustedIntent,
        capabilityPolicyV2: runtimeContext.capabilitySnapshot,
        branchRef: runtimeContext.runBinding.branchRef,
      };
      const response = {
        protocolVersion: 2,
        requestId: request.requestId,
        operation: request.operation,
        result: "OK",
        payload,
      };
      assert.doesNotThrow(() => parseExecutionOwnerV2Response(response, parsedRequest));
      socket.end(`${JSON.stringify(response)}\n`);
    });
  });
  await new Promise<void>((resolveListen, reject) => {
    socketServer.once("error", reject);
    socketServer.listen(socketPath, resolveListen);
  });

  const repoRoot = resolve(process.cwd(), "../..");
  const child = spawn(process.execPath, [fileURLToPath(new URL("../src/companionProcess.js", import.meta.url))], {
    stdio: ["pipe", "pipe", "pipe"],
    env: {
      ...process.env,
      CODEX_HOME: codexHomePath,
      PLANLOOP_CANONICAL_REPOSITORY_PATH: repoRoot,
      PLANLOOP_ISOLATED_WORKSPACE_ROOT: isolatedWorkspaceRoot,
      PLANLOOP_OWNER_CAPABILITY_SOCKET: socketPath,
      PLANLOOP_RUNTIME_DIRECTORY: resolve(repoRoot, "apps/desktop-macos/Runtime"),
      PLANLOOP_CANDIDATE_BYTES_ROOT: candidateBytesRoot,
    },
  });
  const stdout: Buffer[] = [];
  const stderr: Buffer[] = [];
  child.stdout.on("data", chunk => stdout.push(Buffer.from(chunk)));
  child.stderr.on("data", chunk => stderr.push(Buffer.from(chunk)));

  const observedNow = Date.now();
  const runtimeDirective = {
    ...directiveV2,
    issuedAt: new Date(observedNow - 1_000).toISOString(),
    expiresAt: new Date(observedNow + 300_000).toISOString(),
  } as const;
  const executionAdmissionBinding = {
    contractVersion: 1,
    messageType: "execution.admission.binding",
    requestId: admissionRequestId,
    ownerBindingId: ownerBinding.bindingId,
    organizationId: ownerBinding.organizationId,
    workspaceId: ownerBinding.workspaceId,
    sessionId: ownerBinding.sessionId,
    deviceId: ownerBinding.deviceId,
    repositoryId: ownerBinding.repositoryId,
    goalId: ownerBinding.goalId,
    goalVersionId: ownerBinding.goalVersionId,
    repositoryBindingId: ownerBinding.goalRepoBindingId,
    authorityRevision: ownerBinding.authorityRevision,
    scopeApprovalId: "scope-approval-1",
    writerLease: {
      ...lease,
      ownerId: ownerBinding.deviceId,
      issuedAt: new Date(observedNow - 1_000).toISOString(),
      renewBy: new Date(observedNow + 300_000).toISOString(),
      expiresAt: new Date(observedNow + 600_000).toISOString(),
    },
  } as const;
  const processExit = new Promise<number | null>((resolve, reject) => {
    child.once("error", reject);
    child.once("close", code => resolve(code));
  });
  child.stdin.write(`${JSON.stringify(v2PeerCapabilities())}\n`);
  child.stdin.write(`${JSON.stringify(ownerBinding)}\n`);
  child.stdin.write(`${JSON.stringify(executionAdmissionBinding)}\n`);
  // Queue Execute in the same stdin burst as bootstrap to exercise buffered
  // frame handoff without installing a second readline consumer.
  child.stdin.write(`${JSON.stringify(runtimeDirective)}\n`);
  child.stdin.end();

  try {
    assert.equal(await processExit, 0);
    const messages = Buffer.concat(stdout).toString("utf8").trim().split("\n").map(line => JSON.parse(line));
    assert.deepEqual(messages.map(message => message.messageType), [
      "capability.hello",
      "owner.binding.accepted",
      "execution.admission.binding.accepted",
      "execution.event",
    ], `stderr=${Buffer.concat(stderr).toString("utf8")} ownerRequests=${JSON.stringify(requests)}`);
    assert.equal(messages[2].executionRunId, lease.executionRunId);
    assert.equal(messages[3].parentRequestId, runtimeDirective.messageId);
    assert.equal(messages[3].status, "FAILED");
    assert.equal(messages[3].safeError.code, "EXTERNAL_DEPENDENCY", Buffer.concat(stderr).toString("utf8"));
    assert.equal(messages[3].safeError.message, "The managed Codex runtime is not included in this build.");
    assert.equal(requests.length, 1);
    assert.equal(requests[0]?.operation, "execution.runtime-context.read");
    assert.equal(Buffer.concat(stderr).toString("utf8").includes("COMPANION_BOOTSTRAP_MESSAGE_REJECTED"), false);
  } finally {
    await new Promise<void>(resolveClose => socketServer.close(() => resolveClose()));
    rmSync(tempRoot, { recursive: true, force: true });
  }
});
