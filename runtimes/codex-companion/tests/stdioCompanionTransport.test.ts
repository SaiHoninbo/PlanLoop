import assert from "node:assert/strict";
import { PassThrough } from "node:stream";
import test from "node:test";
import {
  companionProcessCapabilityHello,
  createCompanionStdioSession,
  runCompanionProcess,
  type ManagedCompanionRuntime,
} from "../src/index.js";
import { parseCapabilityHello } from "@planloop/shared-contracts";

const issuedAt = "2099-01-01T00:00:00.000Z";
const expiresAt = "2099-01-01T00:10:00.000Z";
const head = "a".repeat(40);
const authority = {
  goalVersionId: "goal-version-1",
  repositoryBindingId: "goal-repo-binding-1",
  executionRunId: "run-1",
  expectedHead: head,
  authorityRevision: 7,
  leaseId: "lease-1",
  epoch: 2,
  fencingToken: 3,
};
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
    workspaceId: "workspace-1",
    sessionId: "session-1",
    executionRunId: authority.executionRunId,
    goalVersionId: authority.goalVersionId,
    planVersionId: "plan-version-1",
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

function runtime(): ManagedCompanionRuntime {
  return {
    ingress: {} as ManagedCompanionRuntime["ingress"],
    execute: async () => { throw new Error("must not execute during transport construction"); },
    recoverPending: async () => null,
  };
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

test("Desktop-owned process entrypoint constructs once and does not execute on startup", async () => {
  const input = new PassThrough();
  const output = new PassThrough();
  const chunks: Buffer[] = [];
  output.on("data", chunk => chunks.push(Buffer.from(chunk)));
  let constructions = 0;
  let executions = 0;
  const promise = runCompanionProcess({
    createRuntime: () => {
      constructions += 1;
      return runtime();
    },
    authority,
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
  assert.equal(constructions, 1);
  assert.equal(executions, 0);
  assert.equal(chunks.length, 0);
});

test("construction-only child advertises the strict bridge capability without authority", () => {
  const hello = parseCapabilityHello(companionProcessCapabilityHello(Date.parse("2099-01-01T00:00:00.000Z")));
  assert.equal(hello.role, "EXECUTION_COMPANION");
  assert.deepEqual(hello.supportedVersions, [1]);
  assert.ok(hello.features.includes("lease.fencing"));
  assert.equal(hello.requiredFeatures.length, 0);
});
