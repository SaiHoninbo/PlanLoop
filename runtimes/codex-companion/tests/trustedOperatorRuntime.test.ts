import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  TrustedOperatorRuntimeBroker,
  TrustedOperatorRuntimeError,
  InMemoryTrustedOperatorRuntimeExecutionJournal,
  FileTrustedOperatorRuntimeExecutionJournal,
  PlanLoopTrustedOperatorRuntimeCapability,
  createMaterialAuthorizationGrant,
  consumeMaterialAuthorization,
  validateMaterialAuthorization,
  type MaterialAuthorizationGrant,
  type TrustedOperatorRuntimeAuthorizationStore,
  type TrustedOperatorRuntimeExecutionIdentity,
  type TrustedOperatorRuntimeExecutionJournal,
  type TrustedOperatorRuntimeProvider,
  type TrustedOperatorRuntimeRequest,
} from "../src/index.js";

const scopeDigest = "a".repeat(64);
const targetDigest = "b".repeat(64);
const planDigest = "c".repeat(64);
const now = new Date("2026-09-19T00:00:00.000Z");

function request(operation: TrustedOperatorRuntimeRequest["operation"]): TrustedOperatorRuntimeRequest {
  return {
    goalId: "goal-planloop-1",
    operation,
    scopeDigest,
    targetDigest,
    planDigest,
    authorityRevision: 7,
  };
}

function grant(operation: TrustedOperatorRuntimeGrantOperation, approvalRef: string): MaterialAuthorizationGrant {
  return createMaterialAuthorizationGrant({
    approvalRef,
    goalId: "goal-planloop-1",
    operation,
    scopeDigest,
    targetDigest,
    planDigest,
    authorityRevision: 7,
    approvedAt: now.toISOString(),
    expiresAt: "2026-09-19T00:10:00.000Z",
  });
}

type TrustedOperatorRuntimeGrantOperation = TrustedOperatorRuntimeRequest["operation"];

function completedReadback(input: {
  readonly execution: TrustedOperatorRuntimeExecutionIdentity;
  readonly lease: { readonly leaseId: string };
  readonly request: TrustedOperatorRuntimeRequest;
}) {
  return {
    executionId: "execution-1",
    executionOperationId: input.execution.executionOperationId,
    operationDigest: input.execution.operationDigest,
    dispatchRef: input.execution.dispatchRef,
    leaseId: input.lease.leaseId,
    operation: input.request.operation,
    goalId: input.request.goalId,
    scopeDigest: input.request.scopeDigest,
    targetDigest: input.request.targetDigest,
    planDigest: input.request.planDigest,
    authorityRevision: input.request.authorityRevision,
    status: "PASS" as const,
    completedAt: now.toISOString(),
    evidenceRef: "audit://execution-1",
  };
}

function provider(overrides: Partial<TrustedOperatorRuntimeProvider> = {}) {
  const calls: string[] = [];
  const runtime: TrustedOperatorRuntimeProvider = {
    async provision(input) {
      calls.push(`provision:${input.approvalRef}`);
      return {
        contractVersion: 1,
        runtimeId: "runtime-1",
        leaseId: "lease-1",
        goalId: input.request.goalId,
        scopeDigest: input.request.scopeDigest,
        targetDigest: input.request.targetDigest,
        planDigest: input.request.planDigest,
        authorityRevision: input.request.authorityRevision,
        issuedAt: now.toISOString(),
        expiresAt: input.expiresAt,
        state: "ACTIVE",
        capabilityReferences: [{ capabilityId: "native-bind", reference: "capability://native-bind/1", expiresAt: input.expiresAt }],
      };
    },
    async readiness(input) {
      calls.push(`readiness:${input.lease.leaseId}`);
      return { runtimeId: input.lease.runtimeId, leaseId: input.lease.leaseId, ready: true, checkedAt: now.toISOString(), authorityRevision: input.lease.authorityRevision };
    },
    async execute(input) {
      calls.push(`execute:${input.request.operation}:${input.authorization.status}`);
      assert.equal(input.capabilityReferences[0]?.reference, "capability://native-bind/1");
      return {
        executionId: "execution-1",
        executionOperationId: input.execution.executionOperationId,
        operationDigest: input.execution.operationDigest,
        dispatchRef: input.execution.dispatchRef,
        leaseId: input.lease.leaseId,
        operation: input.request.operation,
        goalId: input.request.goalId,
        scopeDigest: input.request.scopeDigest,
        targetDigest: input.request.targetDigest,
        planDigest: input.request.planDigest,
        authorityRevision: input.request.authorityRevision,
        status: "PASS",
        completedAt: now.toISOString(),
        evidenceRef: "audit://execution-1",
      };
    },
    async reconcileExecution(input) {
      calls.push(`reconcile:${input.execution.dispatchRef}:UNKNOWN`);
      return { status: "UNKNOWN", reason: "fixture has no authoritative reconciliation" };
    },
    async retire(input) {
      calls.push(`retire:${input.reason}`);
    },
    ...overrides,
  };
  return { runtime, calls };
}

function authorizationStore(): TrustedOperatorRuntimeAuthorizationStore {
  return {
    async consume(input) {
      return consumeMaterialAuthorization(input.grant, input.consumptionRef, input.consumedBy, input.consumedAt);
    },
  };
}

async function temporaryJournalPath(): Promise<string> {
  const directory = await mkdtemp(join(tmpdir(), "planloop-trusted-runtime-"));
  return join(directory, "execution-journal.json");
}

async function seedPendingIntent(filePath: string, operation = request("NATIVE_ACCOUNT_ACTIVATION"), onConsume?: (input: Parameters<TrustedOperatorRuntimeAuthorizationStore["consume"]>[0]) => void): Promise<TrustedOperatorRuntimeExecutionIdentity> {
  const journal = new FileTrustedOperatorRuntimeExecutionJournal(filePath);
  let persistedIdentity: TrustedOperatorRuntimeExecutionIdentity | null = null;
  const fixture = provider();
  const store: TrustedOperatorRuntimeAuthorizationStore = {
    async consume(input) {
      onConsume?.(input);
      throw new Error("simulated process loss after durable intent");
    },
  };
  const recordingJournal: TrustedOperatorRuntimeExecutionJournal = {
    async persistIntent(input) {
      persistedIdentity = input.identity;
      await journal.persistIntent(input);
    },
    async recordOutcome(input) { await journal.recordOutcome(input); },
    async readPendingExecution(input) { return journal.readPendingExecution(input); },
    async readOutcome(input) { return journal.readOutcome(input); },
  };
  const broker = new TrustedOperatorRuntimeBroker(fixture.runtime, store, () => now, recordingJournal, () => "dispatch-restart");
  await broker.provision(operation, grant("TRUSTED_OPERATOR_RUNTIME_PROVISIONING", "approval-runtime-seed"), "2026-09-19T00:05:00.000Z");
  await assert.rejects(
    broker.execute(operation, grant("NATIVE_ACCOUNT_ACTIVATION", "approval-operation-seed"), "operator-runtime-1", "consumption-seed"),
    (error: unknown) => error instanceof TrustedOperatorRuntimeError && error.code === "TRUSTED_OPERATOR_RUNTIME_AUTHORIZATION_CONSUMPTION_FAILED",
  );
  await broker.retire("FAILED");
  assert.ok(persistedIdentity);
  return persistedIdentity as TrustedOperatorRuntimeExecutionIdentity;
}

test("requires the exact runtime-provisioning material approval", async () => {
  const fixture = provider();
  const broker = new TrustedOperatorRuntimeBroker(fixture.runtime, authorizationStore(), () => now);
  await assert.rejects(
    broker.provision(request("NATIVE_ACCOUNT_ACTIVATION"), null, "2026-09-19T00:05:00.000Z"),
    (error: unknown) => error instanceof TrustedOperatorRuntimeError && error.code === "TRUSTED_OPERATOR_RUNTIME_APPROVAL_REQUIRED",
  );
  assert.deepEqual(fixture.calls, []);
});

test("provisions, proves readiness, executes one bounded operation, and retires automatically", async () => {
  const fixture = provider();
  const broker = new TrustedOperatorRuntimeBroker(fixture.runtime, authorizationStore(), () => now);
  const runtimeApproval = grant("TRUSTED_OPERATOR_RUNTIME_PROVISIONING", "approval-runtime-1");
  const operationApproval = grant("NATIVE_ACCOUNT_ACTIVATION", "approval-operation-1");

  const lease = await broker.provision(request("NATIVE_ACCOUNT_ACTIVATION"), runtimeApproval, "2026-09-19T00:05:00.000Z");
  assert.equal(lease.leaseId, "lease-1");
  await assert.doesNotReject(() => broker.ensureReady());
  const readback = await broker.execute(request("NATIVE_ACCOUNT_ACTIVATION"), operationApproval, "operator-runtime-1", "consumption-1");

  assert.equal(readback.status, "PASS");
  assert.deepEqual(fixture.calls, [
    "provision:approval-runtime-1",
    "readiness:lease-1",
    "execute:NATIVE_ACCOUNT_ACTIVATION:CONSUMED",
    "retire:COMPLETED",
  ]);
  assert.equal(broker.snapshot().lease, null);
});

test("product capability owns the complete approved lifecycle without manual provisioning", async () => {
  const fixture = provider();
  const capability = new PlanLoopTrustedOperatorRuntimeCapability(fixture.runtime, authorizationStore(), new InMemoryTrustedOperatorRuntimeExecutionJournal(), () => now);
  const result = await capability.execute({
    request: request("NATIVE_ACCOUNT_ACTIVATION"),
    runtimeAuthorization: grant("TRUSTED_OPERATOR_RUNTIME_PROVISIONING", "approval-runtime-1"),
    operationAuthorization: grant("NATIVE_ACCOUNT_ACTIVATION", "approval-operation-1"),
    expiresAt: "2026-09-19T00:05:00.000Z",
    consumedBy: "operator-runtime-1",
    consumptionRef: "consumption-1",
  });

  assert.equal(result.execution.status, "PASS");
  assert.equal(result.retired, true);
  assert.equal(result.lease.leaseId, "lease-1");
  assert.equal(result.readiness.leaseId, "lease-1");
  assert.deepEqual(fixture.calls, [
    "provision:approval-runtime-1",
    "readiness:lease-1",
    "execute:NATIVE_ACCOUNT_ACTIVATION:CONSUMED",
    "retire:COMPLETED",
  ]);
});

test("product capability retires a provisioned runtime when readiness fails", async () => {
  const fixture = provider({
    async readiness() {
      throw new Error("runtime readiness unavailable");
    },
  });
  const capability = new PlanLoopTrustedOperatorRuntimeCapability(fixture.runtime, authorizationStore(), new InMemoryTrustedOperatorRuntimeExecutionJournal(), () => now);
  await assert.rejects(
    capability.execute({
      request: request("NATIVE_ACCOUNT_ACTIVATION"),
      runtimeAuthorization: grant("TRUSTED_OPERATOR_RUNTIME_PROVISIONING", "approval-runtime-1"),
      operationAuthorization: grant("NATIVE_ACCOUNT_ACTIVATION", "approval-operation-1"),
      expiresAt: "2026-09-19T00:05:00.000Z",
      consumedBy: "operator-runtime-1",
      consumptionRef: "consumption-1",
    }),
    /runtime readiness unavailable/,
  );
  assert.deepEqual(fixture.calls, [
    "provision:approval-runtime-1",
    "retire:FAILED",
  ]);
});

test("product capability exposes retirement pending instead of masking custody failure", async () => {
  const fixture = provider({
    async readiness() {
      throw new Error("runtime readiness unavailable");
    },
    async retire() {
      throw new Error("operator custody unavailable");
    },
  });
  const capability = new PlanLoopTrustedOperatorRuntimeCapability(fixture.runtime, authorizationStore(), new InMemoryTrustedOperatorRuntimeExecutionJournal(), () => now);
  await assert.rejects(
    capability.execute({
      request: request("NATIVE_ACCOUNT_ACTIVATION"),
      runtimeAuthorization: grant("TRUSTED_OPERATOR_RUNTIME_PROVISIONING", "approval-runtime-1"),
      operationAuthorization: grant("NATIVE_ACCOUNT_ACTIVATION", "approval-operation-1"),
      expiresAt: "2026-09-19T00:05:00.000Z",
      consumedBy: "operator-runtime-1",
      consumptionRef: "consumption-1",
    }),
    (error: unknown) => error instanceof TrustedOperatorRuntimeError && error.code === "TRUSTED_OPERATOR_RUNTIME_RETIREMENT_PENDING",
  );
});

test("reuses the exact active lease but rejects a materially different request", async () => {
  const fixture = provider();
  const broker = new TrustedOperatorRuntimeBroker(fixture.runtime, authorizationStore(), () => now);
  const runtimeApproval = grant("TRUSTED_OPERATOR_RUNTIME_PROVISIONING", "approval-runtime-1");
  const first = await broker.provision(request("NATIVE_ACCOUNT_ACTIVATION"), runtimeApproval, "2026-09-19T00:05:00.000Z");
  const retry = await broker.provision(request("NATIVE_ACCOUNT_ACTIVATION"), runtimeApproval, "2026-09-19T00:05:00.000Z");
  assert.equal(retry.leaseId, first.leaseId);
  const changedRuntimeApproval = createMaterialAuthorizationGrant({
    approvalRef: "approval-runtime-2",
    goalId: "goal-planloop-1",
    operation: "TRUSTED_OPERATOR_RUNTIME_PROVISIONING",
    scopeDigest,
    targetDigest: "d".repeat(64),
    planDigest,
    authorityRevision: 7,
    approvedAt: now.toISOString(),
    expiresAt: "2026-09-19T00:10:00.000Z",
  });
  await assert.rejects(
    broker.provision({ ...request("NATIVE_ACCOUNT_ACTIVATION"), targetDigest: "d".repeat(64) }, changedRuntimeApproval, "2026-09-19T00:05:00.000Z"),
    (error: unknown) => error instanceof TrustedOperatorRuntimeError && error.code === "TRUSTED_OPERATOR_RUNTIME_REQUEST_MISMATCH",
  );
  assert.deepEqual(fixture.calls, ["provision:approval-runtime-1"]);
});

test("does not treat the runtime approval as authorization for the bounded operation", async () => {
  const fixture = provider();
  const broker = new TrustedOperatorRuntimeBroker(fixture.runtime, authorizationStore(), () => now);
  const runtimeApproval = grant("TRUSTED_OPERATOR_RUNTIME_PROVISIONING", "approval-runtime-1");
  await broker.provision(request("NATIVE_ACCOUNT_ACTIVATION"), runtimeApproval, "2026-09-19T00:05:00.000Z");
  await assert.rejects(
    broker.execute(request("NATIVE_ACCOUNT_ACTIVATION"), runtimeApproval, "operator-runtime-1", "consumption-1"),
    (error: unknown) => error instanceof TrustedOperatorRuntimeError && error.code === "TRUSTED_OPERATOR_RUNTIME_APPROVAL_INVALID",
  );
  assert.deepEqual(fixture.calls, ["provision:approval-runtime-1", "readiness:lease-1"]);
});

test("fails closed and retires when authoritative execution readback drifts", async () => {
  const fixture = provider({
    async execute(input) {
      return {
        executionId: "execution-1",
        executionOperationId: input.execution.executionOperationId,
        operationDigest: input.execution.operationDigest,
        dispatchRef: input.execution.dispatchRef,
        leaseId: input.lease.leaseId,
        operation: input.request.operation,
        goalId: input.request.goalId,
        scopeDigest: "e".repeat(64),
        targetDigest: input.request.targetDigest,
        planDigest: input.request.planDigest,
        authorityRevision: input.request.authorityRevision,
        status: "PASS",
        completedAt: now.toISOString(),
        evidenceRef: "audit://execution-1",
      };
    },
  });
  const broker = new TrustedOperatorRuntimeBroker(fixture.runtime, authorizationStore(), () => now);
  await broker.provision(request("NATIVE_ACCOUNT_ACTIVATION"), grant("TRUSTED_OPERATOR_RUNTIME_PROVISIONING", "approval-runtime-1"), "2026-09-19T00:05:00.000Z");
  await assert.rejects(
    broker.execute(request("NATIVE_ACCOUNT_ACTIVATION"), grant("NATIVE_ACCOUNT_ACTIVATION", "approval-operation-1"), "operator-runtime-1", "consumption-1"),
    (error: unknown) => error instanceof TrustedOperatorRuntimeError && error.code === "TRUSTED_OPERATOR_RUNTIME_OUTCOME_UNKNOWN",
  );
  assert.equal(fixture.calls.filter(call => call.startsWith("reconcile:")).length, 1);
  assert.equal(fixture.calls.at(-1), "retire:FAILED");
});

test("surfaces retirement pending instead of pretending the runtime was destroyed", async () => {
  const fixture = provider({ async retire() { throw new Error("operator custody unavailable"); } });
  const broker = new TrustedOperatorRuntimeBroker(fixture.runtime, authorizationStore(), () => now);
  await broker.provision(request("NATIVE_ACCOUNT_ACTIVATION"), grant("TRUSTED_OPERATOR_RUNTIME_PROVISIONING", "approval-runtime-1"), "2026-09-19T00:05:00.000Z");
  await assert.rejects(
    broker.retire("CANCELLED"),
    (error: unknown) => error instanceof TrustedOperatorRuntimeError && error.code === "TRUSTED_OPERATOR_RUNTIME_RETIREMENT_PENDING",
  );
  assert.equal(broker.snapshot().lease?.state, "RETIREMENT_PENDING");
});

test("normal exact PASS records one physical dispatch and never reconciles", async () => {
  const fixture = provider();
  const broker = new TrustedOperatorRuntimeBroker(fixture.runtime, authorizationStore(), () => now);
  await broker.provision(request("NATIVE_ACCOUNT_ACTIVATION"), grant("TRUSTED_OPERATOR_RUNTIME_PROVISIONING", "approval-runtime-pass"), "2026-09-19T00:05:00.000Z");
  const readback = await broker.execute(request("NATIVE_ACCOUNT_ACTIVATION"), grant("NATIVE_ACCOUNT_ACTIVATION", "approval-operation-pass"), "operator-runtime-1", "consumption-pass");

  assert.equal(readback.status, "PASS");
  assert.equal(fixture.calls.filter(call => call.startsWith("execute:")).length, 1);
  assert.equal(fixture.calls.filter(call => call.startsWith("reconcile:")).length, 0);
  assert.equal(readback.executionOperationId, `execution-operation-${readback.operationDigest}`);
  assert.match(readback.dispatchRef, /^dispatch-/u);
});

test("adopts an exact completed receipt after a lost execute response without redispatch", async () => {
  let executeCount = 0;
  const reconciliationIdentities: TrustedOperatorRuntimeExecutionIdentity[] = [];
  const fixture = provider({
    async execute() {
      executeCount += 1;
      throw new Error("response lost after provider dispatch");
    },
    async reconcileExecution(input) {
      reconciliationIdentities.push(input.execution);
      return { status: "COMPLETED", readback: completedReadback(input) };
    },
  });
  const broker = new TrustedOperatorRuntimeBroker(fixture.runtime, authorizationStore(), () => now);
  await broker.provision(request("NATIVE_ACCOUNT_ACTIVATION"), grant("TRUSTED_OPERATOR_RUNTIME_PROVISIONING", "approval-runtime-adopt"), "2026-09-19T00:05:00.000Z");
  const readback = await broker.execute(request("NATIVE_ACCOUNT_ACTIVATION"), grant("NATIVE_ACCOUNT_ACTIVATION", "approval-operation-adopt"), "operator-runtime-1", "consumption-adopt");

  assert.equal(executeCount, 1);
  assert.equal(reconciliationIdentities.length, 1);
  assert.equal(readback.executionOperationId, reconciliationIdentities[0]?.executionOperationId);
  assert.equal(fixture.calls.filter(call => call.startsWith("retire:")).at(-1), "retire:COMPLETED");
});

test("proven non-application is reauthorization-required and never resurrects the consumed grant", async () => {
  let consumedGrant: MaterialAuthorizationGrant | null = null;
  let executeCount = 0;
  const operationAuthorization = grant("NATIVE_ACCOUNT_ACTIVATION", "approval-operation-not-applied");
  const store: TrustedOperatorRuntimeAuthorizationStore = {
    async consume(input) {
      consumedGrant = consumeMaterialAuthorization(input.grant, input.consumptionRef, input.consumedBy, input.consumedAt);
      return consumedGrant;
    },
  };
  const fixture = provider({
    async execute() {
      executeCount += 1;
      throw new Error("dispatch response lost");
    },
    async reconcileExecution() {
      return { status: "PROVEN_NOT_APPLIED", authoritativeEvidenceRef: "audit://absence-proof-1" };
    },
  });
  const broker = new TrustedOperatorRuntimeBroker(fixture.runtime, store, () => now);
  const exactRequest = request("NATIVE_ACCOUNT_ACTIVATION");
  await broker.provision(exactRequest, grant("TRUSTED_OPERATOR_RUNTIME_PROVISIONING", "approval-runtime-not-applied"), "2026-09-19T00:05:00.000Z");
  await assert.rejects(
    broker.execute(exactRequest, operationAuthorization, "operator-runtime-1", "consumption-not-applied"),
    (error: unknown) => error instanceof TrustedOperatorRuntimeError && error.code === "TRUSTED_OPERATOR_RUNTIME_REAUTH_REQUIRED",
  );
  assert.equal(executeCount, 1);
  assert.equal(validateMaterialAuthorization(consumedGrant, exactRequest, now).reason, "CONSUMED_APPROVAL");
  assert.equal(fixture.calls.filter(call => call.startsWith("retire:")).at(-1), "retire:FAILED");
});

test("missing receipt is UNKNOWN and reconciliation failure never becomes a retry", async () => {
  let executeCount = 0;
  let reconciliationCount = 0;
  const fixture = provider({
    async execute() {
      executeCount += 1;
      throw new Error("network timeout");
    },
    async reconcileExecution() {
      reconciliationCount += 1;
      return { status: "UNKNOWN", reason: "receipt lookup did not prove absence" };
    },
  });
  const broker = new TrustedOperatorRuntimeBroker(fixture.runtime, authorizationStore(), () => now);
  await broker.provision(request("NATIVE_ACCOUNT_ACTIVATION"), grant("TRUSTED_OPERATOR_RUNTIME_PROVISIONING", "approval-runtime-unknown"), "2026-09-19T00:05:00.000Z");
  await assert.rejects(
    broker.execute(request("NATIVE_ACCOUNT_ACTIVATION"), grant("NATIVE_ACCOUNT_ACTIVATION", "approval-operation-unknown"), "operator-runtime-1", "consumption-unknown"),
    (error: unknown) => error instanceof TrustedOperatorRuntimeError && error.code === "TRUSTED_OPERATOR_RUNTIME_OUTCOME_UNKNOWN",
  );
  assert.equal(executeCount, 1);
  assert.equal(reconciliationCount, 1);
  assert.equal(fixture.calls.filter(call => call.startsWith("execute:")).length, 0);
});

test("ambiguous or false PROVEN_NOT_APPLIED evidence is rejected as UNKNOWN", async () => {
  for (const reconciliation of [
    { status: "PROVEN_NOT_APPLIED" },
    { status: "CONFLICTING", authoritativeEvidenceRef: "audit://conflict" },
  ]) {
    const fixture = provider({
      async execute() { throw new Error("response lost"); },
      async reconcileExecution() { return reconciliation as never; },
    });
    const broker = new TrustedOperatorRuntimeBroker(fixture.runtime, authorizationStore(), () => now);
    await broker.provision(request("NATIVE_ACCOUNT_ACTIVATION"), grant("TRUSTED_OPERATOR_RUNTIME_PROVISIONING", `approval-runtime-ambiguous-${reconciliation.status}`), "2026-09-19T00:05:00.000Z");
    await assert.rejects(
      broker.execute(request("NATIVE_ACCOUNT_ACTIVATION"), grant("NATIVE_ACCOUNT_ACTIVATION", `approval-operation-ambiguous-${reconciliation.status}`), "operator-runtime-1", `consumption-ambiguous-${reconciliation.status}`),
      (error: unknown) => error instanceof TrustedOperatorRuntimeError && error.code === "TRUSTED_OPERATOR_RUNTIME_OUTCOME_UNKNOWN",
    );
  }
});

test("reconciliation receipt identity drift is never adopted", async () => {
  const driftCases: readonly [string, string][] = [
    ["executionOperationId", "execution-operation-wrong"],
    ["operationDigest", "d".repeat(64)],
    ["dispatchRef", "dispatch-wrong"],
  ];
  for (const [field, value] of driftCases) {
    let executeCount = 0;
    const fixture = provider({
      async execute() {
        executeCount += 1;
        throw new Error("response lost");
      },
      async reconcileExecution(input) {
        return { status: "COMPLETED", readback: { ...completedReadback(input), [field]: value } };
      },
    });
    const broker = new TrustedOperatorRuntimeBroker(fixture.runtime, authorizationStore(), () => now);
    await broker.provision(request("NATIVE_ACCOUNT_ACTIVATION"), grant("TRUSTED_OPERATOR_RUNTIME_PROVISIONING", `approval-runtime-drift-${field}`), "2026-09-19T00:05:00.000Z");
    await assert.rejects(
      broker.execute(request("NATIVE_ACCOUNT_ACTIVATION"), grant("NATIVE_ACCOUNT_ACTIVATION", `approval-operation-drift-${field}`), "operator-runtime-1", `consumption-drift-${field}`),
      (error: unknown) => error instanceof TrustedOperatorRuntimeError && error.code === "TRUSTED_OPERATOR_RUNTIME_OUTCOME_UNKNOWN",
    );
    assert.equal(executeCount, 1);
  }
});

test("consumed authorization remains consumed after proven non-application", async () => {
  const original = grant("NATIVE_ACCOUNT_ACTIVATION", "approval-operation-consumed");
  const consumed = consumeMaterialAuthorization(original, "consumption-consumed", "operator-runtime-1", now.toISOString());
  assert.equal(validateMaterialAuthorization(consumed, request("NATIVE_ACCOUNT_ACTIVATION"), now).reason, "CONSUMED_APPROVAL");
  assert.equal(consumed.status, "CONSUMED");
  assert.equal(consumed.approvalRef, original.approvalRef);
});

test("later exact reauthorization keeps the logical identity and allocates a new dispatchRef", async () => {
  const identities: TrustedOperatorRuntimeExecutionIdentity[] = [];
  const fixture = provider({
    async execute(input) {
      identities.push(input.execution);
      return completedReadback(input);
    },
  });
  const exactRequest = request("NATIVE_ACCOUNT_ACTIVATION");
  for (const suffix of ["one", "two"]) {
    const broker = new TrustedOperatorRuntimeBroker(fixture.runtime, authorizationStore(), () => now);
    await broker.provision(exactRequest, grant("TRUSTED_OPERATOR_RUNTIME_PROVISIONING", `approval-runtime-${suffix}`), "2026-09-19T00:05:00.000Z");
    await broker.execute(exactRequest, grant("NATIVE_ACCOUNT_ACTIVATION", `approval-operation-${suffix}`), "operator-runtime-1", `consumption-${suffix}`);
  }
  assert.equal(identities.length, 2);
  assert.equal(identities[0]?.executionOperationId, identities[1]?.executionOperationId);
  assert.equal(identities[0]?.operationDigest, identities[1]?.operationDigest);
  assert.notEqual(identities[0]?.dispatchRef, identities[1]?.dispatchRef);
});

test("changed operation identity cannot reuse old authorization or reconciliation identity", async () => {
  const originalRequest = request("NATIVE_ACCOUNT_ACTIVATION");
  const changedRequest = { ...originalRequest, targetDigest: "d".repeat(64) };
  const oldAuthorization = grant("NATIVE_ACCOUNT_ACTIVATION", "approval-operation-old");
  assert.equal(validateMaterialAuthorization(oldAuthorization, changedRequest, now).reason, "TARGET_DIGEST_MISMATCH");
  const fixture = provider();
  const broker = new TrustedOperatorRuntimeBroker(fixture.runtime, authorizationStore(), () => now);
  await broker.provision(originalRequest, grant("TRUSTED_OPERATOR_RUNTIME_PROVISIONING", "approval-runtime-old"), "2026-09-19T00:05:00.000Z");
  await assert.rejects(
    broker.execute(changedRequest, oldAuthorization, "operator-runtime-1", "consumption-changed"),
    (error: unknown) => error instanceof TrustedOperatorRuntimeError && error.code === "TRUSTED_OPERATOR_RUNTIME_REQUEST_MISMATCH",
  );
  assert.equal(fixture.calls.filter(call => call.startsWith("execute:")).length, 0);
});

test("dispatchRef replay is rejected by the journal before a second physical execute", async () => {
  const dispatchRefs = new Set<string>();
  const journal: TrustedOperatorRuntimeExecutionJournal = {
    async persistIntent(input) {
      if (dispatchRefs.has(input.identity.dispatchRef)) throw new Error("dispatchRef replay");
      dispatchRefs.add(input.identity.dispatchRef);
    },
    async recordOutcome() {},
    async readPendingExecution() { return null; },
    async readOutcome() { return null; },
  };
  const fixture = provider();
  const exactRequest = request("NATIVE_ACCOUNT_ACTIVATION");
  const first = new TrustedOperatorRuntimeBroker(fixture.runtime, authorizationStore(), () => now, journal, () => "dispatch-reused");
  await first.provision(exactRequest, grant("TRUSTED_OPERATOR_RUNTIME_PROVISIONING", "approval-runtime-replay-one"), "2026-09-19T00:05:00.000Z");
  await first.execute(exactRequest, grant("NATIVE_ACCOUNT_ACTIVATION", "approval-operation-replay-one"), "operator-runtime-1", "consumption-replay-one");
  const second = new TrustedOperatorRuntimeBroker(fixture.runtime, authorizationStore(), () => now, journal, () => "dispatch-reused");
  await second.provision(exactRequest, grant("TRUSTED_OPERATOR_RUNTIME_PROVISIONING", "approval-runtime-replay-two"), "2026-09-19T00:05:00.000Z");
  await assert.rejects(
    second.execute(exactRequest, grant("NATIVE_ACCOUNT_ACTIVATION", "approval-operation-replay-two"), "operator-runtime-1", "consumption-replay-two"),
    (error: unknown) => error instanceof TrustedOperatorRuntimeError && error.code === "TRUSTED_OPERATOR_RUNTIME_EXECUTION_JOURNAL_FAILED",
  );
  assert.equal(fixture.calls.filter(call => call.startsWith("execute:")).length, 1);
});

test("intent persistence failure prevents authorization consumption and provider execution", async () => {
  let consumeCount = 0;
  let executeCount = 0;
  const journal: TrustedOperatorRuntimeExecutionJournal = {
    async persistIntent() { throw new Error("journal unavailable"); },
    async recordOutcome() {},
    async readPendingExecution() { return null; },
    async readOutcome() { return null; },
  };
  const fixture = provider({ async execute() { executeCount += 1; throw new Error("must not execute"); } });
  const store: TrustedOperatorRuntimeAuthorizationStore = {
    async consume() { consumeCount += 1; return grant("NATIVE_ACCOUNT_ACTIVATION", "unexpected"); },
  };
  const broker = new TrustedOperatorRuntimeBroker(fixture.runtime, store, () => now, journal);
  await broker.provision(request("NATIVE_ACCOUNT_ACTIVATION"), grant("TRUSTED_OPERATOR_RUNTIME_PROVISIONING", "approval-runtime-journal-failure"), "2026-09-19T00:05:00.000Z");
  await assert.rejects(
    broker.execute(request("NATIVE_ACCOUNT_ACTIVATION"), grant("NATIVE_ACCOUNT_ACTIVATION", "approval-operation-journal-failure"), "operator-runtime-1", "consumption-journal-failure"),
    (error: unknown) => error instanceof TrustedOperatorRuntimeError && error.code === "TRUSTED_OPERATOR_RUNTIME_EXECUTION_JOURNAL_FAILED",
  );
  assert.equal(consumeCount, 0);
  assert.equal(executeCount, 0);
  await broker.retire("FAILED");
});

test("persists exact dispatch intent before consuming authorization and dispatching", async () => {
  const events: string[] = [];
  let persistedIdentity: TrustedOperatorRuntimeExecutionIdentity | null = null;
  const journal: TrustedOperatorRuntimeExecutionJournal = {
    async persistIntent(input) {
      events.push("intent");
      persistedIdentity = input.identity;
      assert.equal(input.authorizationRef, "approval-operation-order");
      assert.equal(input.consumptionRef, "consumption-order");
    },
    async recordOutcome() { events.push("outcome"); },
    async readPendingExecution() { return null; },
    async readOutcome() { return null; },
  };
  const baseStore = authorizationStore();
  const store: TrustedOperatorRuntimeAuthorizationStore = {
    async consume(input) {
      events.push("consume");
      return baseStore.consume(input);
    },
  };
  const fixture = provider({
    async execute(input) {
      events.push("execute");
      return completedReadback(input);
    },
  });
  const exactRequest = request("NATIVE_ACCOUNT_ACTIVATION");
  const broker = new TrustedOperatorRuntimeBroker(fixture.runtime, store, () => now, journal, () => "dispatch-order");
  await broker.provision(exactRequest, grant("TRUSTED_OPERATOR_RUNTIME_PROVISIONING", "approval-runtime-order"), "2026-09-19T00:05:00.000Z");
  await broker.execute(exactRequest, grant("NATIVE_ACCOUNT_ACTIVATION", "approval-operation-order"), "operator-runtime-1", "consumption-order");
  assert.deepEqual(events, ["intent", "consume", "execute", "outcome"]);
  assert.ok(persistedIdentity);
  const identity = persistedIdentity as TrustedOperatorRuntimeExecutionIdentity;
  assert.equal(identity.executionOperationId, `execution-operation-${identity.operationDigest}`);
  assert.equal(identity.dispatchRef, "dispatch-order");
});

test("authorization consumption failure after intent persistence prevents provider execution", async () => {
  let persisted = false;
  let executeCount = 0;
  const journal: TrustedOperatorRuntimeExecutionJournal = {
    async persistIntent() { persisted = true; },
    async recordOutcome() {},
    async readPendingExecution() { return null; },
    async readOutcome() { return null; },
  };
  const fixture = provider({ async execute() { executeCount += 1; throw new Error("must not execute"); } });
  const store: TrustedOperatorRuntimeAuthorizationStore = {
    async consume() { throw new Error("authorization store unavailable"); },
  };
  const broker = new TrustedOperatorRuntimeBroker(fixture.runtime, store, () => now, journal);
  await broker.provision(request("NATIVE_ACCOUNT_ACTIVATION"), grant("TRUSTED_OPERATOR_RUNTIME_PROVISIONING", "approval-runtime-consume-failure"), "2026-09-19T00:05:00.000Z");
  await assert.rejects(
    broker.execute(request("NATIVE_ACCOUNT_ACTIVATION"), grant("NATIVE_ACCOUNT_ACTIVATION", "approval-operation-consume-failure"), "operator-runtime-1", "consumption-consume-failure"),
    (error: unknown) => error instanceof TrustedOperatorRuntimeError && error.code === "TRUSTED_OPERATOR_RUNTIME_AUTHORIZATION_CONSUMPTION_FAILED",
  );
  assert.equal(persisted, true);
  assert.equal(executeCount, 0);
  await broker.retire("FAILED");
});

test("reconciliation unavailability remains UNKNOWN and never retries", async () => {
  let executeCount = 0;
  let reconcileCount = 0;
  const fixture = provider({
    async execute() { executeCount += 1; throw new Error("provider timeout"); },
    async reconcileExecution() { reconcileCount += 1; throw new Error("reconciler timeout"); },
  });
  const broker = new TrustedOperatorRuntimeBroker(fixture.runtime, authorizationStore(), () => now);
  await broker.provision(request("NATIVE_ACCOUNT_ACTIVATION"), grant("TRUSTED_OPERATOR_RUNTIME_PROVISIONING", "approval-runtime-reconcile-timeout"), "2026-09-19T00:05:00.000Z");
  await assert.rejects(
    broker.execute(request("NATIVE_ACCOUNT_ACTIVATION"), grant("NATIVE_ACCOUNT_ACTIVATION", "approval-operation-reconcile-timeout"), "operator-runtime-1", "consumption-reconcile-timeout"),
    (error: unknown) => error instanceof TrustedOperatorRuntimeError && error.code === "TRUSTED_OPERATOR_RUNTIME_OUTCOME_UNKNOWN",
  );
  assert.equal(executeCount, 1);
  assert.equal(reconcileCount, 1);
});

test("unknown outcome plus retirement failure preserves RETIREMENT_PENDING and no PASS claim", async () => {
  const fixture = provider({
    async execute() { throw new Error("response lost"); },
    async reconcileExecution() { return { status: "UNKNOWN", reason: "authoritative provider unavailable" }; },
    async retire() { throw new Error("custody unavailable"); },
  });
  const broker = new TrustedOperatorRuntimeBroker(fixture.runtime, authorizationStore(), () => now);
  await broker.provision(request("NATIVE_ACCOUNT_ACTIVATION"), grant("TRUSTED_OPERATOR_RUNTIME_PROVISIONING", "approval-runtime-retire-unknown"), "2026-09-19T00:05:00.000Z");
  await assert.rejects(
    broker.execute(request("NATIVE_ACCOUNT_ACTIVATION"), grant("NATIVE_ACCOUNT_ACTIVATION", "approval-operation-retire-unknown"), "operator-runtime-1", "consumption-retire-unknown"),
    (error: unknown) => error instanceof TrustedOperatorRuntimeError && error.code === "TRUSTED_OPERATOR_RUNTIME_RETIREMENT_PENDING",
  );
  assert.equal(broker.snapshot().lease?.state, "RETIREMENT_PENDING");
  assert.equal(broker.snapshot().lastReadback, null);
});

test("product capability requires an explicit execution journal and never falls back silently", () => {
  const fixture = provider();
  assert.throws(
    () => new PlanLoopTrustedOperatorRuntimeCapability(fixture.runtime, authorizationStore(), undefined as never, () => now),
    (error: unknown) => error instanceof TrustedOperatorRuntimeError && error.code === "TRUSTED_OPERATOR_RUNTIME_EXECUTION_JOURNAL_FAILED",
  );
});

test("file journal intent and outcome survive recreation, and restart reconciles before execute", async () => {
  const filePath = await temporaryJournalPath();
  const exactRequest = request("NATIVE_ACCOUNT_ACTIVATION");
  const identity = await seedPendingIntent(filePath, exactRequest);
  const reopened = new FileTrustedOperatorRuntimeExecutionJournal(filePath);
  const pending = await reopened.readPendingExecution({ executionOperationId: identity.executionOperationId, operationDigest: identity.operationDigest });
  assert.deepEqual(pending?.identity, identity);
  assert.equal(await reopened.readOutcome(identity.dispatchRef), null);

  let executeCount = 0;
  let reconcileCount = 0;
  const fixture = provider({
    async execute() {
      executeCount += 1;
      throw new Error("restart recovery must not dispatch");
    },
    async reconcileExecution(input) {
      reconcileCount += 1;
      return { status: "COMPLETED", readback: completedReadback(input) };
    },
  });
  const capability = new PlanLoopTrustedOperatorRuntimeCapability(fixture.runtime, authorizationStore(), reopened, () => now);
  const result = await capability.recoverPending(exactRequest);
  assert.equal(result?.status, "COMPLETED");
  assert.equal(executeCount, 0);
  assert.equal(reconcileCount, 1);
  assert.equal((await new FileTrustedOperatorRuntimeExecutionJournal(filePath).readOutcome(identity.dispatchRef))?.status, "COMPLETED");
});

test("restart PROVEN_NOT_APPLIED preserves consumed authorization and requires reauthorization without dispatch", async () => {
  const filePath = await temporaryJournalPath();
  let consumedGrant: MaterialAuthorizationGrant | null = null;
  const exactRequest = request("NATIVE_ACCOUNT_ACTIVATION");
  const identity = await seedPendingIntent(filePath, exactRequest, input => {
    consumedGrant = consumeMaterialAuthorization(input.grant, input.consumptionRef, input.consumedBy, input.consumedAt);
  });
  let executeCount = 0;
  const fixture = provider({
    async execute() { executeCount += 1; throw new Error("must not dispatch on restart"); },
    async reconcileExecution() { return { status: "PROVEN_NOT_APPLIED", authoritativeEvidenceRef: "audit://restart-absence" }; },
  });
  const broker = new TrustedOperatorRuntimeBroker(fixture.runtime, authorizationStore(), () => now, new FileTrustedOperatorRuntimeExecutionJournal(filePath));
  await assert.rejects(
    broker.recoverPending(exactRequest),
    (error: unknown) => error instanceof TrustedOperatorRuntimeError && error.code === "TRUSTED_OPERATOR_RUNTIME_REAUTH_REQUIRED",
  );
  assert.equal(executeCount, 0);
  assert.equal(validateMaterialAuthorization(consumedGrant, exactRequest, now).reason, "CONSUMED_APPROVAL");
  assert.equal((await new FileTrustedOperatorRuntimeExecutionJournal(filePath).readOutcome(identity.dispatchRef))?.status, "PROVEN_NOT_APPLIED");
});

test("restart UNKNOWN is durable fail-closed and never dispatches", async () => {
  const filePath = await temporaryJournalPath();
  const exactRequest = request("NATIVE_ACCOUNT_ACTIVATION");
  const identity = await seedPendingIntent(filePath, exactRequest);
  let executeCount = 0;
  const fixture = provider({
    async execute() { executeCount += 1; throw new Error("must not dispatch on unknown recovery"); },
    async reconcileExecution() { return { status: "UNKNOWN", reason: "provider receipt unavailable" }; },
  });
  const broker = new TrustedOperatorRuntimeBroker(fixture.runtime, authorizationStore(), () => now, new FileTrustedOperatorRuntimeExecutionJournal(filePath));
  await assert.rejects(
    broker.recoverPending(exactRequest),
    (error: unknown) => error instanceof TrustedOperatorRuntimeError && error.code === "TRUSTED_OPERATOR_RUNTIME_OUTCOME_UNKNOWN",
  );
  assert.equal(executeCount, 0);
  assert.equal((await new FileTrustedOperatorRuntimeExecutionJournal(filePath).readOutcome(identity.dispatchRef))?.status, "UNKNOWN");
});

test("journal corruption and multiple unresolved intents fail closed before provider access", async () => {
  const filePath = await temporaryJournalPath();
  const exactRequest = request("NATIVE_ACCOUNT_ACTIVATION");
  const identity = await seedPendingIntent(filePath, exactRequest);
  const journal = new FileTrustedOperatorRuntimeExecutionJournal(filePath);
  await journal.persistIntent({
    identity: { ...identity, dispatchRef: "dispatch-restart-2" },
    authorizationRef: "approval-operation-seed-2",
    consumptionRef: "consumption-seed-2",
  });
  await assert.rejects(
    journal.readPendingExecution({ executionOperationId: identity.executionOperationId, operationDigest: identity.operationDigest }),
    /TRUSTED_OPERATOR_RUNTIME_JOURNAL_CONFLICT/u,
  );
  await writeFile(filePath, "{\"contractVersion\":1", "utf8");
  await assert.rejects(
    journal.readPendingExecution({ executionOperationId: identity.executionOperationId, operationDigest: identity.operationDigest }),
    /TRUSTED_OPERATOR_RUNTIME_JOURNAL_CORRUPT/u,
  );
});

test("stale lease and changed operation identity cannot trigger recovery", async () => {
  const stalePath = await temporaryJournalPath();
  const exactRequest = request("NATIVE_ACCOUNT_ACTIVATION");
  const identity = await seedPendingIntent(stalePath, exactRequest);
  const staleJournal = new FileTrustedOperatorRuntimeExecutionJournal(stalePath);
  await writeFile(stalePath, JSON.stringify({
    contractVersion: 1,
    records: [{
      intent: {
        identity: { ...identity, leaseIssuedAt: "2026-09-18T00:00:00.000Z", leaseExpiresAt: "2026-09-19T00:00:00.000Z" },
        authorizationRef: "approval-operation-stale",
        consumptionRef: "consumption-stale",
      },
      outcome: null,
    }],
  }), "utf8");
  const fixture = provider({ async reconcileExecution() { throw new Error("must not reconcile stale lease"); } });
  const broker = new TrustedOperatorRuntimeBroker(fixture.runtime, authorizationStore(), () => now, staleJournal);
  await assert.rejects(broker.recoverPending(exactRequest), (error: unknown) => error instanceof TrustedOperatorRuntimeError && error.code === "TRUSTED_OPERATOR_RUNTIME_EXPIRED");
  assert.equal(fixture.calls.filter(call => call.startsWith("reconcile:")).length, 0);

  const changed = await broker.recoverPending({ ...exactRequest, targetDigest: "d".repeat(64) });
  assert.equal(changed, null);
});

test("terminal outcome is adopted as closed journal state and never reopens", async () => {
  const filePath = await temporaryJournalPath();
  const exactRequest = request("NATIVE_ACCOUNT_ACTIVATION");
  const identity = await seedPendingIntent(filePath, exactRequest);
  const journal = new FileTrustedOperatorRuntimeExecutionJournal(filePath);
  await journal.recordOutcome({ identity, reconciliation: { status: "COMPLETED", readback: completedReadback({ execution: identity, lease: { leaseId: identity.leaseId }, request: exactRequest }) } });
  const reopened = new FileTrustedOperatorRuntimeExecutionJournal(filePath);
  assert.equal(await reopened.readPendingExecution({ executionOperationId: identity.executionOperationId, operationDigest: identity.operationDigest }), null);
  let providerCalls = 0;
  const fixture = provider({ async execute() { providerCalls += 1; throw new Error("terminal outcome must not execute"); }, async reconcileExecution() { providerCalls += 1; throw new Error("terminal outcome must not reconcile"); } });
  const broker = new TrustedOperatorRuntimeBroker(fixture.runtime, authorizationStore(), () => now, reopened);
  assert.equal(await broker.recoverPending(exactRequest), null);
  assert.equal(providerCalls, 0);
});
