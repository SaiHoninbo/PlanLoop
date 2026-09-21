import assert from "node:assert/strict";
import { PassThrough } from "node:stream";
import test from "node:test";
import {
  companionProcessCapabilityHello,
  createCompanionStdioSession,
  runCompanionProcess,
  type ManagedCompanionRuntime,
} from "../src/index.js";
import type { ContinuationRunResult } from "../src/continuationEngine.js";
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
const ownerBinding = {
  contractVersion: 1,
  messageType: "owner.binding",
  bindingId: "owner-binding-1",
  ownerRole: "DESKTOP_AUTHENTICATED_CLOUD_OWNER",
  organizationId: "organization-1",
  workspaceId: "workspace-1",
  sessionId: "session-1",
  deviceId: "device-1",
  repositoryId: "repository-1",
  goalId: "goal-1",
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

function runtime(overrides: Partial<ManagedCompanionRuntime> = {}): ManagedCompanionRuntime {
  return {
    ingress: {} as ManagedCompanionRuntime["ingress"],
    execute: async () => { throw new Error("must not execute during transport construction"); },
    recoverPending: async () => null,
    ...overrides,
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

test("CONTINUE_CLOSEOUT suppresses repeated unchanged material-wait notifications", async () => {
  const output = new PassThrough();
  const chunks: Buffer[] = [];
  output.on("data", chunk => chunks.push(Buffer.from(chunk)));
  let calls = 0;
  const waiting = {
    turns: 0,
    after: { outcome: "WAITING_FOR_MATERIAL" },
    materialWaitNotification: "EMIT",
  } as unknown as ContinuationRunResult;
  const suppressed = {
    turns: 0,
    after: { outcome: "WAITING_FOR_MATERIAL" },
    materialWaitNotification: "SUPPRESS",
  } as unknown as ContinuationRunResult;
  const { value, errors } = session(output, {
    runtime: runtime({ continueUntilStop: async () => {
      calls += 1;
      return calls === 1 ? waiting : suppressed;
    } }),
  });
  const closeout = { ...directive, directive: "CONTINUE_CLOSEOUT" as const };
  await value.handleLine(JSON.stringify(capabilities));
  await value.handleLine(JSON.stringify(lease));
  await value.handleLine(JSON.stringify(closeout));
  await value.handleLine(JSON.stringify({ ...closeout, messageId: "message-2", correlationId: "correlation-2", idempotencyKey: "request-2" }));
  assert.equal(errors.length, 0);
  assert.equal(calls, 2);
  assert.equal(chunks.length, 1);
  const event = JSON.parse(chunks[0].toString("utf8"));
  assert.equal(event.status, "PAUSED");
  assert.equal(event.safeError.code, "MATERIAL_GATE_REQUIRED");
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
    ownerBinding,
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

test("construction-only child advertises the strict bridge capability without authority", () => {
  const hello = parseCapabilityHello(companionProcessCapabilityHello(Date.parse("2099-01-01T00:00:00.000Z")));
  assert.equal(hello.role, "EXECUTION_COMPANION");
  assert.deepEqual(hello.supportedVersions, [1]);
  assert.ok(hello.features.includes("lease.fencing"));
  assert.equal(hello.requiredFeatures.length, 0);
});
