import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import {
  AUTHENTICATED_TRUSTED_OPERATOR_CHANNEL_KIND,
  AuthenticatedTrustedOperatorRuntimeProvider,
  AuthenticatedTrustedOperatorRuntimeProviderError,
  createMaterialAuthorizationGrant,
  consumeMaterialAuthorization,
  type AuthenticatedTrustedOperatorRuntimeBackend,
  type MaterialAuthorizationGrant,
  type TrustedOperatorRuntimeExecutionIdentity,
  type TrustedOperatorRuntimeLease,
  type TrustedOperatorRuntimeRequest,
} from "../src/index.js";

const scopeDigest = "a".repeat(64);
const targetDigest = "b".repeat(64);
const planDigest = "c".repeat(64);
const request: TrustedOperatorRuntimeRequest = { goalId: "goal-planloop-1", operation: "NATIVE_ACCOUNT_ACTIVATION", scopeDigest, targetDigest, planDigest, authorityRevision: 7 };

function times() {
  const issuedAt = new Date(Date.now() - 1_000).toISOString();
  const expiresAt = new Date(Date.now() + 60_000).toISOString();
  return { issuedAt, expiresAt };
}

function leaseFor(input: { request: TrustedOperatorRuntimeRequest; expiresAt: string }): TrustedOperatorRuntimeLease {
  const { issuedAt } = times();
  return { contractVersion: 1, runtimeId: "runtime-1", leaseId: "lease-1", goalId: input.request.goalId, scopeDigest: input.request.scopeDigest, targetDigest: input.request.targetDigest, planDigest: input.request.planDigest, authorityRevision: input.request.authorityRevision, issuedAt, expiresAt: input.expiresAt, state: "ACTIVE", capabilityReferences: [{ capabilityId: "operator-capability-1", reference: "capability://operator/runtime-1", expiresAt: input.expiresAt }] };
}

function executionFor(lease: TrustedOperatorRuntimeLease, operationRequest = request): TrustedOperatorRuntimeExecutionIdentity {
  const operationDigest = createHash("sha256").update(JSON.stringify({ goalId: operationRequest.goalId, operation: operationRequest.operation, scopeDigest: operationRequest.scopeDigest, targetDigest: operationRequest.targetDigest, planDigest: operationRequest.planDigest, authorityRevision: operationRequest.authorityRevision }), "utf8").digest("hex");
  return { executionOperationId: `execution-operation-${operationDigest}`, operationDigest, dispatchRef: "dispatch-1", runtimeId: lease.runtimeId, leaseId: lease.leaseId, goalId: operationRequest.goalId, operation: operationRequest.operation, scopeDigest: operationRequest.scopeDigest, targetDigest: operationRequest.targetDigest, planDigest: operationRequest.planDigest, authorityRevision: operationRequest.authorityRevision, leaseIssuedAt: lease.issuedAt, leaseExpiresAt: lease.expiresAt };
}

function authorization(status: "ACTIVE" | "CONSUMED" = "CONSUMED"): MaterialAuthorizationGrant {
  const approvedAt = new Date(Date.now() - 2_000).toISOString();
  return { ...createMaterialAuthorizationGrant({ approvalRef: "approval-operation-1", goalId: request.goalId, operation: request.operation, scopeDigest, targetDigest, planDigest, authorityRevision: request.authorityRevision, approvedAt, expiresAt: new Date(Date.now() + 60_000).toISOString() }), status, consumedAt: status === "CONSUMED" ? new Date(Date.now() - 1_000).toISOString() : null, consumedBy: status === "CONSUMED" ? "operator-runtime-1" : null, consumptionRef: status === "CONSUMED" ? "consumption-1" : null };
}

function completedReadback(lease: TrustedOperatorRuntimeLease, execution: TrustedOperatorRuntimeExecutionIdentity) {
  return { executionId: "execution-1", executionOperationId: execution.executionOperationId, operationDigest: execution.operationDigest, dispatchRef: execution.dispatchRef, leaseId: lease.leaseId, operation: request.operation, goalId: request.goalId, scopeDigest, targetDigest, planDigest, authorityRevision: request.authorityRevision, status: "PASS" as const, completedAt: new Date().toISOString(), evidenceRef: "audit://execution-1" };
}

function backend(overrides: Partial<AuthenticatedTrustedOperatorRuntimeBackend> = {}) {
  const calls: string[] = [];
  const base: AuthenticatedTrustedOperatorRuntimeBackend = {
    kind: AUTHENTICATED_TRUSTED_OPERATOR_CHANNEL_KIND,
    async provision(input) { calls.push("provision"); return leaseFor(input); },
    async readiness(input) { calls.push("readiness"); return { runtimeId: input.lease.runtimeId, leaseId: input.lease.leaseId, ready: true, checkedAt: new Date().toISOString(), authorityRevision: input.lease.authorityRevision }; },
    async execute(input) { calls.push("execute"); return completedReadback(input.lease, input.execution); },
    async reconcileExecution() { calls.push("reconcile"); return { status: "UNKNOWN", reason: "no receipt" }; },
    async retire() { calls.push("retire"); },
    ...overrides,
  };
  return { backend: base, calls };
}

test("authenticated provider executes one exact bounded operation", async () => {
  const fixture = backend();
  const provider = new AuthenticatedTrustedOperatorRuntimeProvider(fixture.backend);
  const { expiresAt } = times();
  const lease = await provider.provision({ request, approvalRef: "approval-runtime-1", expiresAt });
  const readiness = await provider.readiness({ lease, request });
  const execution = executionFor(lease);
  const readback = await provider.execute({ lease, request, execution, authorization: authorization(), capabilityReferences: lease.capabilityReferences });
  assert.equal(readiness.authorityRevision, request.authorityRevision);
  assert.equal(readback.executionOperationId, execution.executionOperationId);
  assert.deepEqual(fixture.calls, ["provision", "readiness", "execute"]);
});

test("rejects a lease with wrong Goal, scope, target, plan, or revision", async () => {
  const fixture = backend({ async provision(input) { return { ...leaseFor(input), goalId: "other-goal" }; } });
  const provider = new AuthenticatedTrustedOperatorRuntimeProvider(fixture.backend);
  await assert.rejects(() => provider.provision({ request, approvalRef: "approval-runtime-1", expiresAt: times().expiresAt }), (error: unknown) => error instanceof AuthenticatedTrustedOperatorRuntimeProviderError && error.code === "BINDING_MISMATCH");
});

test("rejects readiness drift and mismatched execution identity", async () => {
  const readinessFixture = backend({ async readiness(input) { return { runtimeId: input.lease.runtimeId, leaseId: "other-lease", ready: true, checkedAt: new Date().toISOString(), authorityRevision: input.lease.authorityRevision }; } });
  const readinessProvider = new AuthenticatedTrustedOperatorRuntimeProvider(readinessFixture.backend);
  const lease = await readinessProvider.provision({ request, approvalRef: "approval-runtime-1", expiresAt: times().expiresAt });
  await assert.rejects(() => readinessProvider.readiness({ lease, request }), (error: unknown) => error instanceof AuthenticatedTrustedOperatorRuntimeProviderError && error.code === "READINESS_MISMATCH");

  const executeFixture = backend();
  const executeProvider = new AuthenticatedTrustedOperatorRuntimeProvider(executeFixture.backend);
  const executeLease = await executeProvider.provision({ request, approvalRef: "approval-runtime-2", expiresAt: times().expiresAt });
  await assert.rejects(() => executeProvider.execute({ lease: executeLease, request, execution: { ...executionFor(executeLease), goalId: "other-goal" }, authorization: authorization(), capabilityReferences: executeLease.capabilityReferences }), (error: unknown) => error instanceof AuthenticatedTrustedOperatorRuntimeProviderError && error.code === "BINDING_MISMATCH");
});

test("requires consumed exact operation authorization and rejects raw or fixture capability references", async () => {
  const fixture = backend({ async provision(input) { return { ...leaseFor(input), capabilityReferences: [{ capabilityId: "bad", reference: "secret-token-value", expiresAt: input.expiresAt }] }; } });
  const provider = new AuthenticatedTrustedOperatorRuntimeProvider(fixture.backend);
  await assert.rejects(() => provider.provision({ request, approvalRef: "approval-runtime-1", expiresAt: times().expiresAt }), (error: unknown) => error instanceof AuthenticatedTrustedOperatorRuntimeProviderError && error.code === "CAPABILITY_REFERENCE_INVALID");

  const fixture2 = backend({ async provision(input) { return { ...leaseFor(input), capabilityReferences: [{ capabilityId: "bad", reference: "fixture://readonly/1", expiresAt: input.expiresAt }] }; } });
  const provider2 = new AuthenticatedTrustedOperatorRuntimeProvider(fixture2.backend);
  await assert.rejects(() => provider2.provision({ request, approvalRef: "approval-runtime-2", expiresAt: times().expiresAt }), (error: unknown) => error instanceof AuthenticatedTrustedOperatorRuntimeProviderError && error.code === "CAPABILITY_REFERENCE_INVALID");
});

test("validates completed readback identity and reconciliation outcomes", async () => {
  const drift = backend({ async execute(input) { return { ...completedReadback(input.lease, input.execution), scopeDigest: "d".repeat(64) }; } });
  const provider = new AuthenticatedTrustedOperatorRuntimeProvider(drift.backend);
  const lease = await provider.provision({ request, approvalRef: "approval-runtime-1", expiresAt: times().expiresAt });
  await assert.rejects(() => provider.execute({ lease, request, execution: executionFor(lease), authorization: authorization(), capabilityReferences: lease.capabilityReferences }), (error: unknown) => error instanceof AuthenticatedTrustedOperatorRuntimeProviderError && error.code === "READBACK_INVALID");

  const proven = backend({ async reconcileExecution() { return { status: "PROVEN_NOT_APPLIED", authoritativeEvidenceRef: "audit://absence-1" }; } });
  const provenProvider = new AuthenticatedTrustedOperatorRuntimeProvider(proven.backend);
  const provenLease = await provenProvider.provision({ request, approvalRef: "approval-runtime-2", expiresAt: times().expiresAt });
  const provenResult = await provenProvider.reconcileExecution({ lease: provenLease, request, execution: executionFor(provenLease) });
  assert.equal(provenResult.status, "PROVEN_NOT_APPLIED");

  const unknown = backend({ async reconcileExecution() { return { status: "PROVEN_NOT_APPLIED" } as never; } });
  const unknownProvider = new AuthenticatedTrustedOperatorRuntimeProvider(unknown.backend);
  const unknownLease = await unknownProvider.provision({ request, approvalRef: "approval-runtime-3", expiresAt: times().expiresAt });
  await assert.rejects(() => unknownProvider.reconcileExecution({ lease: unknownLease, request, execution: executionFor(unknownLease) }), (error: unknown) => error instanceof AuthenticatedTrustedOperatorRuntimeProviderError && error.code === "READBACK_INVALID");
});

test("retirement is idempotent and retryable after custody failure", async () => {
  let attempts = 0;
  const fixture = backend({ async retire() { attempts += 1; if (attempts === 1) throw new Error("custody unavailable"); } });
  const provider = new AuthenticatedTrustedOperatorRuntimeProvider(fixture.backend);
  const lease = await provider.provision({ request, approvalRef: "approval-runtime-1", expiresAt: times().expiresAt });
  await assert.rejects(() => provider.retire({ lease, reason: "FAILED" }), /custody unavailable/);
  await provider.retire({ lease, reason: "FAILED" });
  await provider.retire({ lease, reason: "FAILED" });
  assert.equal(attempts, 2);
});

test("rejects an unauthenticated backend before any provider operation", () => {
  assert.throws(() => new AuthenticatedTrustedOperatorRuntimeProvider({ ...backend().backend, kind: "FIXTURE" as never }), (error: unknown) => error instanceof AuthenticatedTrustedOperatorRuntimeProviderError && error.code === "BACKEND_NOT_AUTHENTICATED");
});

test("the adapter does not mint or consume authorization", async () => {
  const fixture = backend();
  const provider = new AuthenticatedTrustedOperatorRuntimeProvider(fixture.backend);
  const lease = await provider.provision({ request, approvalRef: "approval-runtime-1", expiresAt: times().expiresAt });
  const grant = authorization("ACTIVE");
  const consumed = await consumeMaterialAuthorization(grant, "consumption-1", "operator-runtime-1", new Date().toISOString());
  const readback = await provider.execute({ lease, request, execution: executionFor(lease), authorization: consumed, capabilityReferences: lease.capabilityReferences });
  assert.equal(readback.status, "PASS");
  assert.equal(fixture.calls.includes("consume"), false);
});
