import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  AUTHENTICATED_CLOUD_MATERIAL_AUTHORIZATION_CHANNEL_KIND,
  AUTHENTICATED_CLOUD_TRUSTED_OPERATOR_RUNTIME_CHANNEL_KIND,
  AuthenticatedCloudMaterialAuthorizationAdapter,
  AuthenticatedTrustedOperatorRuntimeCompositionError,
  AuthenticatedCloudTrustedOperatorRuntimeBackend,
  FileTrustedOperatorRuntimeExecutionJournal,
  createAuthenticatedCloudTrustedOperatorRuntimeComposition,
  createAuthenticatedTrustedOperatorRuntimeComposition,
  createMaterialAuthorizationGrant,
  consumeMaterialAuthorization,
  type AuthenticatedCloudMaterialAuthorizationChannel,
  type AuthenticatedCloudTrustedOperatorRuntimeChannel,
  type MaterialAuthorizationGrant,
  type TrustedOperatorRuntimeLease,
  type TrustedOperatorRuntimeRequest,
} from "../src/index.js";

const now = new Date();
const scopeDigest = "a".repeat(64);
const targetDigest = "b".repeat(64);
const planDigest = "c".repeat(64);
const request: TrustedOperatorRuntimeRequest = {
  goalId: "goal-planloop-1",
  operation: "NATIVE_ACCOUNT_ACTIVATION",
  scopeDigest,
  targetDigest,
  planDigest,
  authorityRevision: 7,
};

function grant(operation: TrustedOperatorRuntimeRequest["operation"], approvalRef: string): MaterialAuthorizationGrant {
  return createMaterialAuthorizationGrant({
    approvalRef,
    goalId: request.goalId,
    operation,
    scopeDigest,
    targetDigest,
    planDigest,
    authorityRevision: request.authorityRevision,
    approvedAt: new Date(now.getTime() - 1_000).toISOString(),
    expiresAt: new Date(now.getTime() + 60_000).toISOString(),
  });
}

function digestForOperation(input: TrustedOperatorRuntimeRequest): string {
  return createHash("sha256").update(JSON.stringify({
    goalId: input.goalId,
    operation: input.operation,
    scopeDigest: input.scopeDigest,
    targetDigest: input.targetDigest,
    planDigest: input.planDigest,
    authorityRevision: input.authorityRevision,
  }), "utf8").digest("hex");
}

const context = {
  authenticated: true as const,
  organizationId: "organization-1",
  workspaceId: "workspace-1",
  sessionId: "session-1",
  deviceId: "device-1",
  repositoryId: "repository-1",
  goalId: request.goalId,
  authorityRevision: request.authorityRevision,
  expiresAt: new Date(now.getTime() + 60_000).toISOString(),
  capabilityReference: "capability://operator/context-1",
};

function runtimeChannel(): AuthenticatedCloudTrustedOperatorRuntimeChannel {
  return {
    kind: AUTHENTICATED_CLOUD_TRUSTED_OPERATOR_RUNTIME_CHANNEL_KIND,
    async readContext() {
      return context;
    },
    async provision(input) {
      return {
        contractVersion: 1,
        runtimeId: "runtime-composed-1",
        leaseId: "lease-composed-1",
        goalId: input.request.goalId,
        scopeDigest: input.request.scopeDigest,
        targetDigest: input.request.targetDigest,
        planDigest: input.request.planDigest,
        authorityRevision: input.request.authorityRevision,
        issuedAt: now.toISOString(),
        expiresAt: input.expiresAt,
        state: "ACTIVE",
        capabilityReferences: [{ capabilityId: "operator-capability-1", reference: "capability://operator/composed-1", expiresAt: input.expiresAt }],
      } satisfies TrustedOperatorRuntimeLease;
    },
    async readiness(input) {
      return { runtimeId: input.lease.runtimeId, leaseId: input.lease.leaseId, ready: true, checkedAt: now.toISOString(), authorityRevision: input.lease.authorityRevision };
    },
    async execute(input) {
      const operationDigest = digestForOperation(input.request);
      assert.equal(input.execution.operationDigest, operationDigest);
      return {
        executionId: "execution-composed-1",
        executionOperationId: input.execution.executionOperationId,
        operationDigest,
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
        evidenceRef: "audit://trusted-runtime/composed-1",
      };
    },
    async reconcileExecution(): Promise<{ status: "UNKNOWN"; reason: string }> {
      return { status: "UNKNOWN", reason: "no receipt in bounded composition test" };
    },
    async retire(): Promise<void> {},
  };
}

function materialAuthorizationChannel(): AuthenticatedCloudMaterialAuthorizationChannel {
  return {
    kind: AUTHENTICATED_CLOUD_MATERIAL_AUTHORIZATION_CHANNEL_KIND,
    async readContext() {
      return context;
    },
    async request() {
      throw new Error("not invoked in trusted operator runtime test");
    },
    async read(input) {
      return { ...input.grant, organizationId: context.organizationId };
    },
    async consume(input) {
      return { ...consumeMaterialAuthorization(input.grant, input.consumptionRef, input.consumedBy, input.consumedAt), organizationId: context.organizationId };
    },
  };
}

async function journalPath(): Promise<string> {
  return join(await mkdtemp(join(tmpdir(), "planloop-trusted-composition-")), "execution-journal.json");
}

test("composition wires authenticated provider, durable journal, authoritative grant adapter, and product capability", async () => {
  const path = await journalPath();
  const composition = createAuthenticatedCloudTrustedOperatorRuntimeComposition({
    runtimeChannel: runtimeChannel(),
    materialAuthorizationChannel: materialAuthorizationChannel(),
    materialAuthorizationContext: context,
    executionJournalPath: path,
    now: () => now,
  });
  const result = await composition.execute({
    request,
    runtimeAuthorization: grant("TRUSTED_OPERATOR_RUNTIME_PROVISIONING", "approval-runtime-composed-1"),
    operationAuthorization: grant(request.operation, "approval-operation-composed-1"),
    expiresAt: new Date(now.getTime() + 60_000).toISOString(),
    consumedBy: "operator-runtime-composed-1",
    consumptionRef: "consumption-composed-1",
  });
  assert.equal(result.retired, true);
  assert.equal((await new FileTrustedOperatorRuntimeExecutionJournal(path).readOutcome(result.execution.dispatchRef))?.status, "COMPLETED");
});

test("composition rejects fixture or unauthenticated backend before any operation", () => {
  const materialAuthorization = new AuthenticatedCloudMaterialAuthorizationAdapter(materialAuthorizationChannel(), context);
  assert.throws(
    () => createAuthenticatedTrustedOperatorRuntimeComposition({ backend: { kind: "FIXTURE" } as never, materialAuthorization, executionJournalPath: "/private/tmp/planloop-composition-journal.json" }),
    (error: unknown) => error instanceof AuthenticatedTrustedOperatorRuntimeCompositionError && error.code === "BACKEND_REQUIRED",
  );
});

test("composition rejects missing authoritative material adapter and missing durable journal", () => {
  const backend = new AuthenticatedCloudTrustedOperatorRuntimeBackend(runtimeChannel());
  assert.throws(
    () => createAuthenticatedTrustedOperatorRuntimeComposition({ backend, materialAuthorization: { consume: async () => grant(request.operation, "local") } as never, executionJournalPath: "/private/tmp/planloop-composition-journal.json" }),
    (error: unknown) => error instanceof AuthenticatedTrustedOperatorRuntimeCompositionError && error.code === "AUTHORIZATION_ADAPTER_REQUIRED",
  );
  assert.throws(
    () => createAuthenticatedTrustedOperatorRuntimeComposition({ backend, materialAuthorization: new AuthenticatedCloudMaterialAuthorizationAdapter(materialAuthorizationChannel(), context), executionJournalPath: null }),
    (error: unknown) => error instanceof AuthenticatedTrustedOperatorRuntimeCompositionError && error.code === "JOURNAL_REQUIRED",
  );
  assert.throws(
    () => createAuthenticatedTrustedOperatorRuntimeComposition({ backend, materialAuthorization: new AuthenticatedCloudMaterialAuthorizationAdapter(materialAuthorizationChannel(), context), executionJournalPath: "relative/execution-journal.json" }),
    (error: unknown) => error instanceof AuthenticatedTrustedOperatorRuntimeCompositionError && error.code === "JOURNAL_REQUIRED",
  );
});

test("composition never accepts an implicit in-memory or local material authority", () => {
  const backend = new AuthenticatedCloudTrustedOperatorRuntimeBackend(runtimeChannel());
  assert.throws(
    () => createAuthenticatedTrustedOperatorRuntimeComposition({ backend, materialAuthorization: { consume: async () => grant(request.operation, "local") } as never, executionJournalPath: "/private/tmp/planloop-composition-journal.json" }),
    (error: unknown) => error instanceof AuthenticatedTrustedOperatorRuntimeCompositionError && error.code === "AUTHORIZATION_ADAPTER_REQUIRED",
  );
});
