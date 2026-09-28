import assert from "node:assert/strict";
import test from "node:test";
import {
  createManagedCompanionRuntime,
  createProductionManagedCompanionRuntime,
  managedCodexAppServerEnvironment,
  type AuthenticatedCloudMaterialAuthorizationTransport,
  type AuthoritativeWorkContextReader,
  type CodexAppServerTransport,
  type CodexExecutionAdmission,
  type IsolatedWorkspaceProvider,
  type JsonRpcMessage,
} from "../src/index.js";
import { createAuthoritySatisfactionRecord, type ContinuationLane } from "../src/continuationEngine.js";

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

test("production construction wires the real providers without starting them", () => {
  const { input, counters } = ownerInput();
  const { provider: _fixtureProvider, createTransport: _fixtureTransport, ...owner } = input;
  void _fixtureProvider;
  void _fixtureTransport;
  const companion = createProductionManagedCompanionRuntime({
    ...owner,
    canonicalRepositoryPath: "/private/tmp/planloop-companion-canonical",
    isolatedWorkspaceRoot: "/private/tmp",
    codexHomePath: "/private/tmp/PlanLoop Desktop/Managed Companion/codex-home",
    codexBinaryPath: "/usr/bin/true",
    gitCommandRunner: async () => {
      throw new Error("Git must remain lazy until an admitted execution run");
    },
  });

  assert.deepEqual(Object.keys(companion).sort(), ["execute", "ingress", "recoverPending"]);
  assert.deepEqual(counters(), { provisioningCalls: 0, executionCalls: 0 });
});

test("production construction rejects non-absolute provider paths", () => {
  const { input } = ownerInput();
  const { provider: _fixtureProvider, createTransport: _fixtureTransport, ...owner } = input;
  void _fixtureProvider;
  void _fixtureTransport;
  assert.throws(
    () => createProductionManagedCompanionRuntime({
      ...owner,
      canonicalRepositoryPath: "relative/repository",
      isolatedWorkspaceRoot: "/private/tmp",
      codexHomePath: "/private/tmp/PlanLoop Desktop/Managed Companion/codex-home",
      codexBinaryPath: "/usr/bin/true",
    }),
    error => error instanceof Error
      && error.name === "ProductionManagedCompanionRuntimeConstructionError"
      && (error as Error & { code?: string }).code === "CANONICAL_REPOSITORY_PATH_REQUIRED",
  );
});

test("managed Codex app-server receives only its isolated home environment", () => {
  assert.deepEqual(
    managedCodexAppServerEnvironment("/private/tmp/PlanLoop Desktop/Managed Companion/codex-home"),
    {
      HOME: "/private/tmp/PlanLoop Desktop/Managed Companion/codex-home",
      CODEX_HOME: "/private/tmp/PlanLoop Desktop/Managed Companion/codex-home",
      LANG: "en_US.UTF-8",
      PATH: "/usr/bin:/bin:/usr/sbin:/sbin",
    },
  );
  assert.throws(
    () => managedCodexAppServerEnvironment("relative/.codex"),
    error => error instanceof Error
      && error.name === "ProductionManagedCompanionRuntimeConstructionError"
      && (error as Error & { code?: string }).code === "CODEX_HOME_PATH_REQUIRED",
  );
});

test("the production Companion owner drains dependency-ready lanes in one runUntilStop turn", async () => {
  const { input } = ownerInput();
  const executed: string[] = [];
  const authority = createAuthoritySatisfactionRecord({
    recordId: "continuation-authority-1",
    goalId: "goal-companion-entrypoint-v1",
    workspaceId: "workspace-companion-entrypoint-v1",
    repositoryId: "repository-companion-entrypoint-v1",
    approvedScope: ["runtimes/codex-companion"],
    allowedCapabilities: ["LOCAL_REPO_READONLY", "TEST_BUILD"],
    authorityRevision: 5,
    approvedBy: "human-1",
    approvalEvidenceRef: "approval-1",
    approvedAt: "2098-01-01T00:00:00.000Z",
    validUntil: "2099-01-02T00:00:00.000Z",
    executionContextId: "context-companion-entrypoint-v1",
  });
  const first: ContinuationLane = {
    laneId: "continuation-first",
    mode: "READONLY",
    status: "READY",
    dependencies: [],
    scope: ["runtimes/codex-companion"],
    requiredCapabilities: ["LOCAL_REPO_READONLY"],
  };
  const second: ContinuationLane = {
    laneId: "continuation-second",
    mode: "READONLY",
    status: "READY",
    dependencies: [first.laneId],
    scope: ["runtimes/codex-companion"],
    requiredCapabilities: ["LOCAL_REPO_READONLY"],
  };
  const companion = createManagedCompanionRuntime({
    ...input,
    continuation: {
      input: {
        authority,
        request: {
          goalId: authority.goalId,
          workspaceId: authority.workspaceId,
          repositoryId: authority.repositoryId,
          scope: authority.approvedScope,
          capabilities: authority.allowedCapabilities,
          authorityRevision: authority.authorityRevision,
        },
        lanes: [first, second],
        criteria: [{ criterionId: "continuation-criterion", status: "PENDING", required: true }],
        operation: "TEST",
      },
      runner: async lane => {
        executed.push(lane.laneId);
        return { laneId: lane.laneId, status: "PASS" };
      },
      now: () => new Date("2099-01-01T00:01:00.000Z"),
    },
  });

  assert.equal(typeof companion.continueUntilStop, "function");
  const result = await companion.continueUntilStop!();
  assert.equal(result.turns, 1);
  assert.deepEqual(executed, [first.laneId, second.laneId]);
  assert.equal(result.after.outcome, "WAIT_FOR_DEPENDENCY");
});
