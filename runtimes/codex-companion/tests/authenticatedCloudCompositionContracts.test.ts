import test from "node:test";
import assert from "node:assert/strict";
import {
  AUTHENTICATED_CLOUD_MATERIAL_AUTHORIZATION_CHANNEL_KIND,
  AUTHENTICATED_CLOUD_TRUSTED_OPERATOR_RUNTIME_CHANNEL_KIND,
  AuthenticatedCloudMaterialAuthorizationAdapter,
  AuthenticatedCloudMaterialAuthorizationAdapterError,
  AuthenticatedCloudTrustedOperatorRuntimeBackend,
  AuthenticatedCloudTrustedOperatorRuntimeBackendError,
  AuthenticatedCloudRuntimeChannelError,
  createAuthenticatedCloudRuntimeChannels,
  createMaterialAuthorizationGrant,
  consumeMaterialAuthorization,
  type AuthenticatedCloudMaterialAuthorizationChannel,
  type AuthenticatedCloudMaterialAuthorizationContext,
  type AuthenticatedCloudMaterialAuthorizationExpectedContext,
  type AuthenticatedCloudTrustedOperatorRuntimeChannel,
  type TrustedOperatorRuntimeLease,
  type TrustedOperatorRuntimeRequest,
} from "../src/index.js";

const now = new Date();
const request: TrustedOperatorRuntimeRequest = {
  goalId: "goal-contract-1",
  operation: "NATIVE_ACCOUNT_ACTIVATION",
  scopeDigest: "a".repeat(64),
  targetDigest: "b".repeat(64),
  planDigest: "c".repeat(64),
  authorityRevision: 3,
};
const context: AuthenticatedCloudMaterialAuthorizationContext = {
  authenticated: true,
  organizationId: "organization-1",
  workspaceId: "workspace-1",
  sessionId: "session-1",
  deviceId: "device-1",
  repositoryId: "repository-1",
  goalId: request.goalId,
  authorityRevision: request.authorityRevision,
  expiresAt: new Date(now.getTime() + 60_000).toISOString(),
  capabilityReference: "capability://cloud/context-1",
};
const expectedContext: AuthenticatedCloudMaterialAuthorizationExpectedContext = {
  organizationId: context.organizationId,
  workspaceId: context.workspaceId,
  sessionId: context.sessionId,
  deviceId: context.deviceId,
  repositoryId: context.repositoryId,
  goalId: context.goalId,
  authorityRevision: context.authorityRevision,
};

function grant() {
  return createMaterialAuthorizationGrant({
    approvalRef: "approval-contract-1",
    goalId: request.goalId,
    operation: request.operation,
    scopeDigest: request.scopeDigest,
    targetDigest: request.targetDigest,
    planDigest: request.planDigest,
    authorityRevision: request.authorityRevision,
    approvedAt: new Date(now.getTime() - 1_000).toISOString(),
    expiresAt: new Date(now.getTime() + 60_000).toISOString(),
  });
}

function runtimeChannel(overrides: Partial<AuthenticatedCloudTrustedOperatorRuntimeChannel> = {}): AuthenticatedCloudTrustedOperatorRuntimeChannel {
  const lease: TrustedOperatorRuntimeLease = {
    contractVersion: 1,
    runtimeId: "runtime-contract-1",
    leaseId: "lease-contract-1",
    goalId: request.goalId,
    scopeDigest: request.scopeDigest,
    targetDigest: request.targetDigest,
    planDigest: request.planDigest,
    authorityRevision: request.authorityRevision,
    issuedAt: now.toISOString(),
    expiresAt: new Date(now.getTime() + 60_000).toISOString(),
    state: "ACTIVE",
    capabilityReferences: [{ capabilityId: "capability-contract-1", reference: "capability://cloud/runtime-1", expiresAt: new Date(now.getTime() + 60_000).toISOString() }],
  };
  return {
    kind: AUTHENTICATED_CLOUD_TRUSTED_OPERATOR_RUNTIME_CHANNEL_KIND,
    async readContext() { return context; },
    async provision() { return lease; },
    async readiness() { return { runtimeId: lease.runtimeId, leaseId: lease.leaseId, ready: true, checkedAt: now.toISOString(), authorityRevision: lease.authorityRevision }; },
    async execute(input) { return { executionId: "execution-contract-1", executionOperationId: input.execution.executionOperationId, operationDigest: input.execution.operationDigest, dispatchRef: input.execution.dispatchRef, leaseId: lease.leaseId, operation: request.operation, goalId: request.goalId, scopeDigest: request.scopeDigest, targetDigest: request.targetDigest, planDigest: request.planDigest, authorityRevision: request.authorityRevision, status: "PASS", completedAt: now.toISOString(), evidenceRef: "audit://contract-1" }; },
    async reconcileExecution() { return { status: "UNKNOWN", reason: "contract test" }; },
    async retire() {},
    ...overrides,
  };
}

function materialChannel(overrides: Partial<AuthenticatedCloudMaterialAuthorizationChannel> = {}): AuthenticatedCloudMaterialAuthorizationChannel {
  return {
    kind: AUTHENTICATED_CLOUD_MATERIAL_AUTHORIZATION_CHANNEL_KIND,
    async readContext() { return context; },
    async read(input) { return { ...input.grant, organizationId: context.organizationId }; },
    async consume(input) { return { ...consumeMaterialAuthorization(input.grant, input.consumptionRef, input.consumedBy, input.consumedAt), organizationId: context.organizationId }; },
    ...overrides,
  };
}

test("concrete channel factory binds callback transports without provisioning during construction", async () => {
  let provisionCalls = 0;
  let consumeCalls = 0;
  const { kind: _runtimeKind, ...runtime } = runtimeChannel({ async provision() { provisionCalls += 1; return await runtimeChannel().provision({} as never); } });
  const { kind: _materialKind, ...material } = materialChannel({ async consume(input) { consumeCalls += 1; return await materialChannel().consume(input); } });
  const channels = createAuthenticatedCloudRuntimeChannels({
    runtime,
    materialAuthorization: material,
  });
  assert.equal(channels.runtimeChannel.kind, AUTHENTICATED_CLOUD_TRUSTED_OPERATOR_RUNTIME_CHANNEL_KIND);
  assert.equal(channels.materialAuthorizationChannel.kind, AUTHENTICATED_CLOUD_MATERIAL_AUTHORIZATION_CHANNEL_KIND);
  assert.equal(provisionCalls, 0);
  assert.equal(consumeCalls, 0);
  await channels.runtimeChannel.readContext();
  assert.equal(provisionCalls, 0);
  assert.throws(
    () => createAuthenticatedCloudRuntimeChannels({ runtime: { ...runtime, readContext: undefined as never }, materialAuthorization: material }),
    (error: unknown) => error instanceof AuthenticatedCloudRuntimeChannelError && error.code === "TRANSPORT_METHOD_REQUIRED",
  );
  assert.throws(
    () => createAuthenticatedCloudRuntimeChannels({ runtime: { ...runtime, kind: "FIXTURE" } as never, materialAuthorization: material }),
    (error: unknown) => error instanceof AuthenticatedCloudRuntimeChannelError && error.code === "TRANSPORT_REQUIRED",
  );
});

test("concrete backend requires a fresh authenticated context and rejects marker-only channels", async () => {
  assert.throws(
    () => new AuthenticatedCloudTrustedOperatorRuntimeBackend({ ...runtimeChannel(), kind: "FIXTURE" as never }),
    (error: unknown) => error instanceof AuthenticatedCloudTrustedOperatorRuntimeBackendError && error.code === "CHANNEL_NOT_AUTHENTICATED",
  );
  const backend = new AuthenticatedCloudTrustedOperatorRuntimeBackend({ ...runtimeChannel(), async readContext() { return { ...context, goalId: "other-goal" }; } });
  await assert.rejects(
    () => backend.provision({ request, approvalRef: "approval-contract-1", expiresAt: new Date(now.getTime() + 30_000).toISOString() }),
    (error: unknown) => error instanceof AuthenticatedCloudTrustedOperatorRuntimeBackendError && error.code === "AUTHORITY_BINDING_MISMATCH",
  );
  const expired = new AuthenticatedCloudTrustedOperatorRuntimeBackend({ ...runtimeChannel(), async readContext() { return { ...context, expiresAt: new Date(now.getTime() - 1_000).toISOString() }; } });
  await assert.rejects(
    () => expired.provision({ request, approvalRef: "approval-contract-1", expiresAt: new Date(now.getTime() + 30_000).toISOString() }),
    (error: unknown) => error instanceof AuthenticatedCloudTrustedOperatorRuntimeBackendError && error.code === "AUTHENTICATED_CONTEXT_INVALID",
  );
});

test("concrete Cloud material adapter delegates consume and validates exact authoritative readback", async () => {
  const adapter = new AuthenticatedCloudMaterialAuthorizationAdapter(materialChannel(), expectedContext);
  const consumed = await adapter.consume({ grant: grant(), consumedBy: "device-1", consumptionRef: "consumption-contract-1", consumedAt: new Date(now.getTime() + 1_000).toISOString() });
  assert.equal(consumed.status, "CONSUMED");
  assert.equal(consumed.consumptionRef, "consumption-contract-1");

  const drifted = new AuthenticatedCloudMaterialAuthorizationAdapter(materialChannel({ async readContext() { return { ...context, authorityRevision: 4 }; } }), expectedContext);
  await assert.rejects(
    () => drifted.consume({ grant: grant(), consumedBy: "device-1", consumptionRef: "consumption-contract-2", consumedAt: new Date(now.getTime() + 1_000).toISOString() }),
    (error: unknown) => error instanceof AuthenticatedCloudMaterialAuthorizationAdapterError && error.code === "AUTHORITY_BINDING_MISMATCH",
  );
});

test("material adapter never synthesizes state after an ambiguous Cloud transport failure", async () => {
  const adapter = new AuthenticatedCloudMaterialAuthorizationAdapter(materialChannel({ async consume() { throw new Error("transport unavailable"); } }), expectedContext);
  await assert.rejects(
    () => adapter.consume({ grant: grant(), consumedBy: "device-1", consumptionRef: "consumption-contract-3", consumedAt: new Date(now.getTime() + 1_000).toISOString() }),
    (error: unknown) => error instanceof AuthenticatedCloudMaterialAuthorizationAdapterError && error.code === "CONSUME_UNAVAILABLE",
  );
});

test("material adapter adopts only an exact consumed readback after an ambiguous consume", async () => {
  const consumed = { ...consumeMaterialAuthorization(grant(), "consumption-contract-reconciled", "device-1", new Date(now.getTime() + 1_000).toISOString()), organizationId: context.organizationId };
  const adapter = new AuthenticatedCloudMaterialAuthorizationAdapter(materialChannel({ async consume() { throw new Error("response lost after commit"); }, async read() { return consumed; } }), expectedContext);
  const readback = await adapter.consume({ grant: grant(), consumedBy: "device-1", consumptionRef: "consumption-contract-reconciled", consumedAt: new Date(now.getTime() + 1_000).toISOString() });
  assert.equal(readback.status, "CONSUMED");
  assert.equal(readback.consumptionRef, "consumption-contract-reconciled");
});
