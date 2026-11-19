import assert from "node:assert/strict";
import { test } from "vitest";
import { buildExecutionRunRecoveryReadback } from "../src/executionRunRecoveryService.ts";

const organizationId = "11111111-1111-4111-8111-111111111111";
const workspaceId = "22222222-2222-4222-8222-222222222222";
const sessionId = "33333333-3333-4333-8333-333333333333";
const deviceId = "44444444-4444-4444-8444-444444444444";
const membershipId = "55555555-5555-4555-8555-555555555555";
const userId = "66666666-6666-4666-8666-666666666666";
const goalId = "77777777-7777-4777-8777-777777777777";
const goalVersionId = "88888888-8888-4888-8888-888888888888";
const repositoryId = "99999999-9999-4999-8999-999999999999";
const repositoryBindingId = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const intentId = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
const intentRevisionId = "cccccccc-cccc-4ccc-8ccc-cccccccccccc";
const jobId = "dddddddd-dddd-4ddd-8ddd-dddddddddddd";
const executionRunId = "eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee";
const leaseId = "ffffffff-ffff-4fff-8fff-ffffffffffff";
const requestId = "12121212-1212-4212-8212-121212121212";
const scopeApprovalId = "13131313-1313-4313-8313-131313131313";
const planVersionId = "14141414-1414-4414-8414-141414141414";
const digestA = "a".repeat(64);
const digestB = "b".repeat(64);
const head = "c".repeat(40);
const paths = ["Sources/App.swift", "Tests/AppTests.swift"];
const now = Date.parse("2026-11-12T04:00:00.000Z");

function makeLease(overrides = {}) {
  return {
    contractVersion: 1,
    messageType: "writer.lease",
    leaseId,
    ownerId: deviceId,
    repositoryBindingId,
    executionRunId,
    scopeDigest: digestA,
    expectedHead: head,
    allowedRelativePaths: [...paths],
    issuedAt: new Date(now - 60_000).toISOString(),
    expiresAt: new Date(now + 600_000).toISOString(),
    renewBy: new Date(now + 300_000).toISOString(),
    epoch: 2,
    fencingToken: 3,
    ...overrides,
  };
}

function fixture(overrides = {}) {
  const lease = makeLease();
  const base = {
    now,
    actor: { organizationId, workspaceId, userId, membershipId, active: true },
    session: {
      id: sessionId, organizationId, workspaceId, deviceId, membershipId, projectRef: intentId, status: "ACTIVE",
      authorityRevision: 7, currentGoalRepoBindingId: repositoryBindingId,
    },
    device: { id: deviceId, organizationId, workspaceId, membershipId, status: "ACTIVE" },
    desktopLeaseActive: true,
    job: {
      id: jobId, organizationId, workspaceId, intentId, intentRevisionId, goalId, goalVersionId,
      repositoryBindingId, repositoryId, targetDeviceId: deviceId, executionRunId, status: "RUNNING",
      repositoryObservationId: requestId, repositoryObservationDigest: digestB,
      repositoryObservationHead: head, repositoryObservationBranch: "main", writerLeaseId: leaseId,
    },
    binding: {
      id: repositoryBindingId, organizationId, workspaceId, sessionId, repositoryId, goalId,
      goalVersionId, goalVersion: 4, branch: "main", authorityRevision: 7,
    },
    intent: { id: intentId, organizationId, workspaceId, goalId, currentRevision: 3, currentState: "INTENT_READY" },
    intentRevision: { id: intentRevisionId, intentId, revisionNumber: 3 },
    goal: { id: goalId, organizationId, workspaceId, status: "ACTIVE" },
    goalVersion: { id: goalVersionId, organizationId, workspaceId, goalId, version: 4, status: "ACTIVE" },
    scopeApproval: {
      id: scopeApprovalId, organizationId, workspaceId, goalId, goalVersionId, repositoryBindingId,
      planVersionId, planDigest: digestB, scopeVersion: 2, allowedRelativePaths: [...paths],
      scopeDigest: digestA, status: "ACTIVE", approvedByUserId: userId,
    },
    latestActiveScopeId: scopeApprovalId,
    scopeDigestIntegrityVerified: true,
    admissionEvent: {
      action: "WRITER_LEASE_ISSUED", organizationId, workspaceId, repositoryBindingId,
      actorUserId: userId, lease,
      admission: { requestId, requestDigest: digestB, scopeApprovalId, scopeDigest: digestA, sessionId },
    },
    custody: {
      resolutionStatus: "ACTIVE", writerAuthority: "ACTIVE", lease: makeLease(), currentEpoch: 2, currentFencingToken: 3,
    },
  };
  return { ...base, ...overrides };
}

test("returns the exact persisted Scope, Admission and active Lease for the original Run", () => {
  const input = fixture();
  const before = structuredClone(input);
  const result = buildExecutionRunRecoveryReadback(input);
  assert.equal(result.ok, true);
  assert.equal(result.readback.status, "RECOVERABLE");
  assert.equal(result.readback.job.jobId, jobId);
  assert.equal(result.readback.job.executionRunId, executionRunId);
  assert.equal(result.readback.admission.requestId, requestId);
  assert.equal(result.readback.admission.engineeringExecutionJobId, jobId);
  assert.equal(result.readback.admission.scopeApprovalId, scopeApprovalId);
  assert.equal(result.readback.admission.scopeDigest, digestA);
  assert.deepEqual(result.readback.admission.writerLease.allowedRelativePaths, paths);
  assert.equal(result.readback.executionAuthority, false);
  assert.equal(result.readback.automaticContinuation, false);
  assert.equal(result.readback.noRunOrLeaseCreated, true);
  assert.deepEqual(input, before);
});

test("rejects legacy Admission receipts without the original Session identity", () => {
  const input = fixture();
  delete input.admissionEvent.admission.sessionId;
  assert.deepEqual(buildExecutionRunRecoveryReadback(input), {
    ok: false,
    code: "RECOVERY_ADMISSION_SESSION_BINDING_UNAVAILABLE",
  });
});

test("rejects an expired, fenced or superseded current Writer Lease", () => {
  const expired = fixture();
  expired.custody.lease.expiresAt = new Date(now - 1).toISOString();
  assert.equal(buildExecutionRunRecoveryReadback(expired).ok, false);

  const fenced = fixture();
  fenced.custody.currentFencingToken += 1;
  assert.equal(buildExecutionRunRecoveryReadback(fenced).code, "RECOVERY_LEASE_FENCED_EXPIRED_OR_DRIFTED");

  const released = fixture();
  released.custody.writerAuthority = "RELEASED";
  assert.equal(buildExecutionRunRecoveryReadback(released).code, "RECOVERY_LEASE_NOT_ACTIVE");
});

test("rejects changed Session, GoalRepoBinding, Scope, or allowed paths", () => {
  const wrongSession = fixture();
  wrongSession.session.id = "15151515-1515-4515-8515-151515151515";
  assert.equal(buildExecutionRunRecoveryReadback(wrongSession).code, "RECOVERY_REPOSITORY_BINDING_MISMATCH");

  const staleBinding = fixture();
  staleBinding.session.currentGoalRepoBindingId = "16161616-1616-4616-8616-161616161616";
  assert.equal(buildExecutionRunRecoveryReadback(staleBinding).code, "RECOVERY_SESSION_BINDING_MISMATCH");

  const supersededScope = fixture();
  supersededScope.latestActiveScopeId = "17171717-1717-4717-8717-171717171717";
  assert.equal(buildExecutionRunRecoveryReadback(supersededScope).code, "RECOVERY_SCOPE_NOT_CURRENT_OR_INVALID");

  const changedPaths = fixture();
  changedPaths.scopeApproval.allowedRelativePaths = ["Sources/Other.swift"];
  assert.equal(buildExecutionRunRecoveryReadback(changedPaths).code, "RECOVERY_ISSUED_LEASE_MISMATCH");
});

test("rejects an updated Intent revision or non-RUNNING Job instead of creating another Run", () => {
  const staleIntent = fixture();
  staleIntent.intent.currentRevision += 1;
  assert.equal(buildExecutionRunRecoveryReadback(staleIntent).code, "RECOVERY_INTENT_REVISION_STALE");

  const terminalJob = fixture();
  terminalJob.job.status = "COMPLETED";
  assert.equal(buildExecutionRunRecoveryReadback(terminalJob).code, "RECOVERY_JOB_NOT_RUNNING_OR_UNBOUND");
});

test("does not accept a synthetic revision field instead of the persisted revisionNumber", () => {
  const input = fixture();
  delete input.intentRevision.revisionNumber;
  input.intentRevision.revision = input.intent.currentRevision;
  assert.equal(buildExecutionRunRecoveryReadback(input).code, "RECOVERY_INTENT_REVISION_STALE");
});

test("accepts a distinct successor only with the exact Cloud-verified Session root", () => {
  const input = fixture();
  input.session.projectRef = "root-intent";
  assert.equal(buildExecutionRunRecoveryReadback(input).code, "RECOVERY_SESSION_BINDING_MISMATCH");
  input.verifiedSuccessorRootIntentId = "other-root";
  assert.equal(buildExecutionRunRecoveryReadback(input).code, "RECOVERY_SESSION_BINDING_MISMATCH");
  input.verifiedSuccessorRootIntentId = "root-intent";
  const result = buildExecutionRunRecoveryReadback(input);
  assert.equal(result.ok, true);
  assert.equal(result.readback.executionAuthority, false);
  assert.equal(result.readback.noRunOrLeaseCreated, true);
});
