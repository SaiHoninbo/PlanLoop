import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import test from "node:test";
import {
  createCloudEngineeringWorkContextAdmission,
  createExecutionBinding,
  FailClosedAdmission,
  type CodexExecutionBinding,
  type EngineeringWorkStatusQuery,
} from "../src/index.js";

const bindingInput = {
  goalVersionId: "goal-v1",
  repositoryBindingId: "repo-1",
  executionRunId: "run-1",
  expectedHead: "a".repeat(40),
  leaseId: "lease-1",
  epoch: 2,
  fencingToken: 7,
};

function workStatus(binding: CodexExecutionBinding): Record<string, unknown> {
  const value: Record<string, unknown> = {
    contractVersion: 1,
    authority: "CLOUD_AUTHORITATIVE",
    source: "CLOUD_CONTROL_PLANE",
    observedAt: "2026-09-14T03:00:00.000Z",
    freshness: "FRESH",
    goal: { goalId: "goal-1", goalVersionId: binding.goalVersionId },
    repository: { repositoryId: "repository-1", repositoryBindingId: binding.repositoryBindingId, currentHead: binding.expectedHead },
    writer: { status: "ACTIVE", writerAuthority: "ACTIVE", leaseId: binding.leaseId, epoch: binding.epoch, fencingToken: binding.fencingToken },
    executionAuthority: false,
    automaticContinuation: false,
  };
  const { contentDigest: _ignored, ...withoutDigest } = value;
  value.contentDigest = createHash("sha256").update(JSON.stringify(withoutDigest), "utf8").digest("hex");
  return value;
}

const query: EngineeringWorkStatusQuery = {
  workspaceId: "workspace-1",
  sessionId: "session-1",
  intentId: "intent-1",
  deviceId: "device-1",
};

function turnRequest(binding: CodexExecutionBinding) {
  return {
    binding,
    repository: { head: binding.expectedHead },
    lease: { status: "ACTIVE" as const, leaseId: binding.leaseId, epoch: binding.epoch, fencingToken: binding.fencingToken },
  };
}

test("wires the existing acquisition callback and re-reads on each admission", async () => {
  const binding = createExecutionBinding(bindingInput);
  const queries: EngineeringWorkStatusQuery[] = [];
  const admission = createCloudEngineeringWorkContextAdmission({
    query,
    acquire: async received => { queries.push(received); return workStatus(binding); },
    delegate: new FailClosedAdmission(),
  });
  await admission.admitTurnStart(turnRequest(binding));
  await admission.admitTurnStart(turnRequest(binding));
  assert.deepEqual(queries, [query, query]);
  assert.equal(admission.currentProjection?.status, "PROVEN");
  assert.equal(admission.currentProjection?.executionAuthorized, false);
});

test("keeps Cloud credentials outside Companion and fails closed when acquisition is unavailable", async () => {
  const binding = createExecutionBinding(bindingInput);
  let received: EngineeringWorkStatusQuery | undefined;
  const admission = createCloudEngineeringWorkContextAdmission({
    query,
    acquire: async value => { received = value; throw new Error("ENGINEERING_WORK_STATUS_UNAVAILABLE"); },
    delegate: new FailClosedAdmission(),
  });
  await assert.rejects(() => admission.admitTurnStart(turnRequest(binding)), /AUTHORITATIVE_WORK_CONTEXT_NOT_PROVEN/);
  assert.deepEqual(received, query);
  assert.equal(admission.currentProjection?.status, "UNAVAILABLE");
});

test("rejects malformed query configuration before contacting Cloud", () => {
  assert.throws(() => createCloudEngineeringWorkContextAdmission({
    query: { ...query, sessionId: "" },
    acquire: async () => workStatus(createExecutionBinding(bindingInput)),
    delegate: new FailClosedAdmission(),
  }), /sessionId must be non-empty/);
});
