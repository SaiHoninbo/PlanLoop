import assert from "node:assert/strict";
import test from "node:test";
import {
  createManagedCompanionRuntime,
  type AuthenticatedCloudMaterialAuthorizationTransport,
  type AuthoritativeWorkContextReader,
  type CodexAppServerTransport,
  type CodexExecutionAdmission,
  type IsolatedWorkspaceProvider,
  type JsonRpcMessage,
} from "../src/index.js";

function ownerInput() {
  const context = {
    authenticated: true as const,
    organizationId: "org-companion-entrypoint-v1",
    workspaceId: "workspace-companion-entrypoint-v1",
    sessionId: "session-companion-entrypoint-v1",
    deviceId: "device-companion-entrypoint-v1",
    repositoryId: "repository-companion-entrypoint-v1",
    goalId: "goal-companion-entrypoint-v1",
    authorityRevision: 5,
    expiresAt: "2099-01-01T00:00:00.000Z",
    capabilityReference: "capability://cloud/companion-entrypoint-v1",
  };
  let provisioningCalls = 0;
  let executionCalls = 0;
  const runtime = {
    readContext: async () => context,
    provision: async () => { provisioningCalls += 1; throw new Error("must not provision during construction"); },
    readiness: async () => { throw new Error("must not probe during construction"); },
    execute: async () => { executionCalls += 1; throw new Error("must not execute during construction"); },
    reconcileExecution: async () => { throw new Error("must not reconcile during construction"); },
    retire: async () => { throw new Error("must not retire during construction"); },
  };
  const materialAuthorization: AuthenticatedCloudMaterialAuthorizationTransport = {
    readContext: async () => context,
    read: async ({ grant }) => ({ ...grant, organizationId: context.organizationId }),
    consume: async () => { throw new Error("must not consume during construction"); },
  };
  const transport: CodexAppServerTransport = {
    request: async (_method: string, _params: Record<string, unknown>): Promise<JsonRpcMessage> => ({}),
    notify: () => undefined,
    onNotification: () => () => undefined,
    onExit: () => () => undefined,
    close: () => undefined,
  };
  const input = {
    provider: {} as IsolatedWorkspaceProvider,
    reader: { read: async () => { throw new Error("reader must not be called during construction"); } } as AuthoritativeWorkContextReader,
    delegate: {
      admitTurnStart: async () => { throw new Error("delegate must not be called during construction"); },
      admitInterrupt: async () => { throw new Error("delegate must not be called during construction"); },
      admitReplacement: async () => { throw new Error("delegate must not be called during construction"); },
    } as CodexExecutionAdmission,
    createTransport: () => transport,
    trustedOperatorRuntimeEnabled: true as const,
    authenticatedCloudRuntimeChannels: {
      runtime,
      materialAuthorization,
      materialAuthorizationContext: context,
      executionJournalPath: "/private/tmp/planloop-companion-entrypoint-v1.json",
    },
  };
  return { input, counters: () => ({ provisioningCalls, executionCalls }) };
}

test("construction exposes only bounded ingress and trusted-runtime operations", () => {
  const { input, counters } = ownerInput();
  const companion = createManagedCompanionRuntime(input);

  assert.deepEqual(Object.keys(companion).sort(), ["execute", "ingress", "recoverPending"]);
  assert.equal("provider" in companion, false);
  assert.equal("authority" in companion, false);
  assert.equal("lifecycle" in companion, false);
  assert.equal("executionJournal" in companion, false);
  assert.deepEqual(counters(), { provisioningCalls: 0, executionCalls: 0 });
});

test("construction requires explicit trusted runtime and owner channels", () => {
  const { input } = ownerInput();
  assert.throws(
    () => createManagedCompanionRuntime({ ...input, trustedOperatorRuntimeEnabled: false as never }),
    error => error instanceof Error
      && error.name === "ManagedCompanionRuntimeEntrypointError"
      && (error as Error & { code?: string }).code === "TRUSTED_RUNTIME_REQUIRED",
  );
  assert.throws(
    () => createManagedCompanionRuntime({ ...input, authenticatedCloudRuntimeChannels: undefined }),
    error => error instanceof Error
      && error.name === "ManagedCompanionRuntimeEntrypointError"
      && (error as Error & { code?: string }).code === "OWNER_CHANNELS_REQUIRED",
  );
});
