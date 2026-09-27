import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import test from "node:test";
import {
  AuthoritativeWorkContextAdmission,
  createExecutionBinding,
  FailClosedAdmission,
  projectAuthoritativeWorkContext,
  type CodexExecutionAdmission,
} from "../src/index.js";

const binding = {
  goalVersionId: "goal-v1",
  repositoryBindingId: "repo-1",
  executionRunId: "run-1",
  expectedHead: "a".repeat(40),
  leaseId: "lease-1",
  epoch: 2,
  fencingToken: 7,
};

function readback(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  const value: Record<string, unknown> = {
    contractVersion: 1,
    authority: "CLOUD_AUTHORITATIVE",
    source: "CLOUD_CONTROL_PLANE",
    observedAt: "2026-09-14T02:30:00.000Z",
    freshness: "FRESH",
    identity: { workspaceId: "workspace-1", sessionId: "session-1", deviceId: "device-1", authorityRevision: 4 },
    goal: { goalId: "goal-1", goalRef: "goal-ref-1", goalVersionId: binding.goalVersionId, intentId: "intent-1", terminal: false },
    repository: {
      repositoryId: "repository-1",
      repositoryBindingId: binding.repositoryBindingId,
      canonicalRemoteIdentity: "github.com/example/planloop",
      branch: "main",
      inheritedHead: binding.expectedHead,
      inheritedStatusDigest: "b".repeat(64),
      currentBranch: "main",
      currentHead: binding.expectedHead,
      currentStatusDigest: "b".repeat(64),
    },
    writer: { status: "ACTIVE", writerAuthority: "ACTIVE", leaseId: binding.leaseId, epoch: binding.epoch, fencingToken: binding.fencingToken },
    localObservation: {
      observationId: "c".repeat(64),
      observedAt: "2026-09-14T02:29:59.000Z",
      source: "DESKTOP_ATTESTED_OBSERVATION",
      coherence: "COHERENT",
      worktreeIdentity: "PROVEN",
      goalWorktreeBinding: "PROVEN",
      statusDigest: "b".repeat(64),
    },
    runtime: { status: "NOT_PROVEN", reason: "runtime is not authorized by readback" },
    executionAuthority: false,
    automaticContinuation: false,
    ...overrides,
  };
  const { contentDigest: _ignored, ...withoutDigest } = value;
  value.contentDigest = createHash("sha256").update(JSON.stringify(withoutDigest), "utf8").digest("hex");
  return value;
}

test("projects a matching fresh authoritative context without granting execution", () => {
  const projection = projectAuthoritativeWorkContext(readback(), createExecutionBinding(binding));
  assert.equal(projection.status, "PROVEN");
  assert.deepEqual(projection.goal, {
    goalId: "goal-1",
    goalRef: "goal-ref-1",
    goalVersionId: binding.goalVersionId,
    intentId: "intent-1",
    goalState: null,
    terminal: false,
  });
  assert.equal(projection.repository?.repositoryId, "repository-1");
  assert.equal(projection.repository?.currentHead, binding.expectedHead);
  assert.equal(projection.worktree?.identityStatus, "PROVEN");
  assert.equal(projection.worktree?.goalBinding, "PROVEN");
  assert.equal(projection.binding.coherence, "PROVEN");
  assert.equal(projection.authority, "CLOUD_AUTHORITATIVE");
  assert.equal(projection.source, "CLOUD_CONTROL_PLANE");
  assert.equal(projection.observedAt, "2026-09-14T02:30:00.000Z");
  assert.equal(projection.executionAuthorized, false);
  assert.equal(projection.automaticContinuation, false);
  assert.match(projection.reason, /execution authority remains false/);
});

test("fails closed for unavailable, stale, mismatched, or unsafe context", () => {
  const base = createExecutionBinding(binding);
  assert.equal(projectAuthoritativeWorkContext(undefined, base).status, "NOT_PROVEN");
  assert.equal(projectAuthoritativeWorkContext(readback({ freshness: "UNAVAILABLE" }), base).status, "NOT_PROVEN");
  assert.equal(projectAuthoritativeWorkContext(readback({ goal: { goalVersionId: "other-goal" } }), base).status, "MISMATCH");
  assert.equal(projectAuthoritativeWorkContext(readback({ executionAuthority: true }), base).status, "MISMATCH");
  assert.equal(projectAuthoritativeWorkContext(readback({ writer: { status: "UNPROVEN", writerAuthority: "UNPROVEN", leaseId: null, epoch: null, fencingToken: null } }), base).status, "NOT_PROVEN");
  assert.equal(projectAuthoritativeWorkContext(readback({ goal: { goalVersionId: binding.goalVersionId } }), base).status, "NOT_PROVEN");
});

test("fails closed when a fresh Cloud readback proves the Goal is terminal", () => {
  const base = createExecutionBinding(binding);
  for (const goal of [
    { ...readback().goal as Record<string, unknown>, status: "CLOSED_PASS" },
    { ...readback().goal as Record<string, unknown>, status: "CLOSED_PASS_WITH_DECLARED_LIMITS" },
    { ...readback().goal as Record<string, unknown>, status: "CLOSED_NOT_ACHIEVED" },
    { ...readback().goal as Record<string, unknown>, status: "CANCELLED" },
    { ...readback().goal as Record<string, unknown>, terminal: true },
  ]) {
    assert.equal(projectAuthoritativeWorkContext(readback({ goal }), base).status, "MISMATCH");
    assert.match(projectAuthoritativeWorkContext(readback({ goal }), base).reason, /terminal|non-ACTIVE/);
  }
});

test("context admission guards every operation and delegates only after a matching readback", async () => {
  let reads = 0;
  let starts = 0;
  const delegate: CodexExecutionAdmission = new FailClosedAdmission();
  const originalStart = delegate.admitTurnStart.bind(delegate);
  delegate.admitTurnStart = async request => { starts += 1; await originalStart(request); };
  const admission = new AuthoritativeWorkContextAdmission({ read: async () => { reads += 1; return readback(); } }, delegate);
  const executionBinding = createExecutionBinding(binding);
  await admission.admitTurnStart({ binding: executionBinding, repository: { head: binding.expectedHead }, lease: { status: "ACTIVE", leaseId: binding.leaseId, epoch: binding.epoch, fencingToken: binding.fencingToken } });
  assert.equal(reads, 1);
  assert.equal(starts, 1);
  assert.equal(admission.currentProjection?.status, "PROVEN");
  const blocked = new AuthoritativeWorkContextAdmission({ read: async () => { throw new Error("Cloud unavailable"); } }, new FailClosedAdmission());
  await assert.rejects(() => blocked.admitTurnStart({ binding: executionBinding, repository: { head: binding.expectedHead }, lease: { status: "ACTIVE", leaseId: binding.leaseId, epoch: binding.epoch, fencingToken: binding.fencingToken } }), /AUTHORITATIVE_WORK_CONTEXT_NOT_PROVEN/);
});

test("exposes a read-only unavailable projection without opening the admission boundary", async () => {
  const executionBinding = createExecutionBinding(binding);
  const admission = new AuthoritativeWorkContextAdmission({ read: async () => { throw new Error("Cloud unavailable"); } }, new FailClosedAdmission());
  const projection = await admission.read(executionBinding);
  assert.equal(projection.status, "UNAVAILABLE");
  assert.equal(projection.executionAuthorized, false);
  assert.equal(projection.automaticContinuation, false);
  assert.equal(projection.binding.coherence, "UNAVAILABLE");
  await assert.rejects(() => admission.admitTurnStart({ binding: executionBinding, repository: { head: binding.expectedHead }, lease: { status: "ACTIVE", leaseId: binding.leaseId, epoch: binding.epoch, fencingToken: binding.fencingToken } }), /AUTHORITATIVE_WORK_CONTEXT_NOT_PROVEN/);
});
