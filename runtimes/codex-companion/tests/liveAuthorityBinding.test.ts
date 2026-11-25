import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import test from "node:test";
import {
  AUTHENTICATED_CLOUD_MATERIAL_AUTHORIZATION_CHANNEL_KIND,
  AUTHENTICATED_CLOUD_TRUSTED_OPERATOR_RUNTIME_CHANNEL_KIND,
  createExecutionBinding,
  createLiveManagedCodexExecutionIngress,
  createLiveAuthorityBinding,
  FailClosedAdmission,
  ManagedCodexExecutionIngress,
  ManagedExecutionWorkspaceLifecycle,
  type AuthoritativeWorkContextReader,
  type AuthenticatedCloudMaterialAuthorizationChannel,
  type AuthenticatedCloudMaterialAuthorizationTransport,
  type AuthenticatedCloudTrustedOperatorRuntimeChannel,
  type CodexAppServerTransport,
  type IsolatedWorkspace,
  type IsolatedWorkspaceProvider,
  type JsonRpcMessage,
  type ManagedExecutionRunBinding,
} from "../src/index.js";

const expectedHead = "a".repeat(40);
const branchRef = "planloop/live-authority-v1";
const canonicalPath = "/repo/canonical";
const workspacePath = "/tmp/live-authority-v1";

const bindingInput: ManagedExecutionRunBinding & { branchRef: string } = {
  goalVersionId: "goal-live-authority-v1",
  repositoryBindingId: "repo-live-authority-v1",
  expectedBranch: branchRef,
  branchRef,
  execution: {
    goalVersionId: "goal-live-authority-v1",
    repositoryBindingId: "repo-live-authority-v1",
    executionRunId: "run-live-authority-v1",
    expectedHead,
    leaseId: "lease-live-authority-v1",
    epoch: 3,
    fencingToken: 11,
  },
};

const executionRequest = {
  goal: "PLANLOOP_LIVE_AUTHORITY_BINDING_V1",
  action: "Run the admitted Codex turn",
  scope: ["runtimes/codex-companion"],
  source: "PM_DIRECTIVE",
  authority: { kind: "PM_DIRECTIVE", verified: true, authorityRef: "pm-directive-live-v1" },
  directiveText: "GO",
  materialGate: "NONE",
} as const;

function authoritativeReadback(binding: ManagedExecutionRunBinding & { branchRef: string }, overrides: Record<string, unknown> = {}): Record<string, unknown> {
  const value: Record<string, unknown> = {
    contractVersion: 1,
    authority: "CLOUD_AUTHORITATIVE",
    source: "CLOUD_CONTROL_PLANE",
    observedAt: "2026-09-15T03:00:00.000Z",
    freshness: "FRESH",
    identity: {
      organizationId: "org-live-authority-v1",
      workspaceId: "workspace-live-authority-v1",
      sessionId: "session-live-authority-v1",
      deviceId: "device-live-authority-v1",
      authorityRevision: 4,
    },
    goal: {
      goalId: "goal-id-live-authority-v1",
      goalRef: "PLANLOOP_MANAGED_EXECUTION_LIVE_AUTHORITY_BINDING_V1",
      goalVersionId: binding.goalVersionId,
      intentId: "intent-live-authority-v1",
      status: "ACTIVE",
    },
    repository: {
      repositoryId: "repository-live-authority-v1",
      repositoryBindingId: binding.repositoryBindingId,
      branch: binding.branchRef,
      currentBranch: binding.branchRef,
      currentHead: binding.execution.expectedHead,
      changedPaths: [],
    },
    writer: {
      status: "ACTIVE",
      writerAuthority: "ACTIVE",
      leaseId: binding.execution.leaseId,
      epoch: binding.execution.epoch,
      fencingToken: binding.execution.fencingToken,
      expiresAt: "2099-01-01T00:00:00.000Z",
    },
    executionAuthority: false,
    automaticContinuation: false,
    ...overrides,
  };
  const { contentDigest: _ignored, ...withoutDigest } = value;
  value.contentDigest = createHash("sha256").update(JSON.stringify(withoutDigest), "utf8").digest("hex");
  return value;
}

class IngressTransport implements CodexAppServerTransport {
  readonly requests: string[] = [];
  private readonly notifications = new Set<(message: JsonRpcMessage) => void>();
  private readonly exits = new Set<(code: number | null, signal: NodeJS.Signals | null) => void>();

  async request(method: string): Promise<JsonRpcMessage> {
    this.requests.push(method);
    if (method === "thread/start") return { thread: { id: "thread-live-authority" } };
    if (method === "turn/start") {
      queueMicrotask(() => {
        for (const handler of this.notifications) handler({ method: "turn/completed", params: { threadId: "thread-live-authority", turn: { id: "turn-live-authority", status: "completed" } } });
      });
      return { turn: { id: "turn-live-authority", status: "inProgress" } };
    }
    throw new Error(`unexpected request ${method}`);
  }

  notify(): void {}
  onNotification(handler: (message: JsonRpcMessage) => void): () => void { this.notifications.add(handler); return () => this.notifications.delete(handler); }
  onExit(handler: (code: number | null, signal: NodeJS.Signals | null) => void): () => void { this.exits.add(handler); return () => this.exits.delete(handler); }
  close(): void {}
}

function provider(): IsolatedWorkspaceProvider & { calls: string[] } {
  const calls: string[] = [];
  const workspace: IsolatedWorkspace & { branchRef: string } = { path: workspacePath, canonicalPath, baselineHead: expectedHead, branchRef };
  return {
    calls,
    async create() { calls.push("create"); return workspace; },
    async createNamed(head, branch) { calls.push(`createNamed:${head}:${branch}`); return { ...workspace, baselineHead: head, branchRef: branch }; },
    async readHead(path) { calls.push(`readHead:${path}`); return expectedHead; },
    async readChangedPaths(path) { calls.push(`readChangedPaths:${path}`); return []; },
    async readChangedPathSnapshots(path) { calls.push(`readChangedPathSnapshots:${path}`); return []; },
    async dispose(value) { calls.push(`dispose:${value.path}`); },
  };
}

function readerFor(binding: ManagedExecutionRunBinding & { branchRef: string }, mutate?: (value: Record<string, unknown>) => Record<string, unknown>): AuthoritativeWorkContextReader & { reads: number } {
  const result = {
    reads: 0,
    async read() {
      result.reads += 1;
      const value = mutate ? mutate(authoritativeReadback(binding)) : authoritativeReadback(binding);
      const { contentDigest: _ignored, ...withoutDigest } = value;
      value.contentDigest = createHash("sha256").update(JSON.stringify(withoutDigest), "utf8").digest("hex");
      return value;
    },
  };
  return result;
}

test("live authority binding feeds the same Cloud reader into lifecycle and managed ingress", async () => {
  const worktree = provider();
  const reader = readerFor(bindingInput);
  const live = createLiveAuthorityBinding({ reader, delegate: new FailClosedAdmission() });
  const lifecycle = new ManagedExecutionWorkspaceLifecycle({ provider: worktree, authority: live.authority });
  const transport = new IngressTransport();
  let callbackCalled = false;
  const ingress = new ManagedCodexExecutionIngress({
    lifecycle,
    createTransport: context => {
      assert.equal(context.branch, branchRef);
      assert.equal(context.repositoryPath, workspacePath);
      assert.equal(context.requireIsolatedWorkspace, true);
      return transport;
    },
    createAdmission: () => live.admission,
  });

  const result = await ingress.run(bindingInput, executionRequest, async ({ host, workspace, executionRequest: admitted }) => {
    assert.equal(admitted.decision.executionRequest, "YES");
    callbackCalled = true;
    assert.equal(workspace.branchRef, branchRef);
    assert.equal(host.admission, live.admission);
    await host.start();
    const turnId = await host.startTurn([{ type: "text", text: "bounded" }]);
    assert.equal(turnId, "turn-live-authority");
    assert.equal((await host.waitForTerminal()).status, "completed");
    assert.equal(live.admission.currentProjection?.status, "PROVEN");
    assert.equal(live.admission.currentProjection?.executionAuthorized, false);
    return workspace.repositoryPath;
  });

  assert.equal(callbackCalled, true);
  assert.equal(result, workspacePath);
  assert.deepEqual(transport.requests, ["thread/start", "turn/start"]);
  assert.ok(reader.reads >= 2, "lifecycle and host admission must perform fresh reads");
  assert.equal(worktree.calls[0], `createNamed:${expectedHead}:${branchRef}`);
  assert.equal(worktree.calls.at(-1), `dispose:${workspacePath}`);
});

test("unavailable authoritative context fails closed before transport or callback", async () => {
  const worktree = provider();
  const reader: AuthoritativeWorkContextReader = { async read() { throw new Error("ENGINEERING_WORK_STATUS_UNAVAILABLE"); } };
  const live = createLiveAuthorityBinding({ reader, delegate: new FailClosedAdmission() });
  const lifecycle = new ManagedExecutionWorkspaceLifecycle({ provider: worktree, authority: live.authority });
  let transportCreated = false;
  let callbackCalled = false;
  const ingress = new ManagedCodexExecutionIngress({
    lifecycle,
    createTransport: () => { transportCreated = true; return new IngressTransport(); },
    createAdmission: () => live.admission,
  });

  await assert.rejects(() => ingress.run(bindingInput, executionRequest, async () => { callbackCalled = true; return undefined; }), /LIVE_AUTHORITY_NOT_PROVEN/);
  assert.equal(transportCreated, false);
  assert.equal(callbackCalled, false);
  assert.equal(worktree.calls.at(-1), `dispose:${workspacePath}`);
});

test("stale lease, wrong Goal, and wrong named branch all fail closed", async () => {
  for (const [label, mutate] of [
    ["stale lease", (value: Record<string, unknown>) => ({ ...value, writer: { ...(value.writer as Record<string, unknown>), expiresAt: "2000-01-01T00:00:00.000Z" } })],
    ["wrong Goal", (value: Record<string, unknown>) => ({ ...value, goal: { ...(value.goal as Record<string, unknown>), goalVersionId: "other-goal-version" } })],
    ["wrong branch", (value: Record<string, unknown>) => ({ ...value, repository: { ...(value.repository as Record<string, unknown>), branch: "main", currentBranch: "main" } })],
  ] as const) {
    const worktree = provider();
    const reader = readerFor(bindingInput, mutate);
    const live = createLiveAuthorityBinding({ reader, delegate: new FailClosedAdmission() });
    const lifecycle = new ManagedExecutionWorkspaceLifecycle({ provider: worktree, authority: live.authority });
    let callbackCalled = false;
    const ingress = new ManagedCodexExecutionIngress({
      lifecycle,
      createTransport: () => { throw new Error(`${label}: transport must not be created`); },
      createAdmission: () => live.admission,
    });
    await assert.rejects(() => ingress.run(bindingInput, executionRequest, async () => { callbackCalled = true; return undefined; }), /LIVE_AUTHORITY_NOT_PROVEN/);
    assert.equal(callbackCalled, false);
    assert.equal(worktree.calls.at(-1), `dispose:${workspacePath}`);
  }
});

test("terminal authoritative Goal is fenced before a managed workspace callback", async () => {
  const worktree = provider();
  const reader = readerFor(bindingInput, value => ({
    ...value,
    goal: { ...(value.goal as Record<string, unknown>), status: "CLOSED_PASS" },
  }));
  const live = createLiveAuthorityBinding({ reader, delegate: new FailClosedAdmission() });
  const lifecycle = new ManagedExecutionWorkspaceLifecycle({ provider: worktree, authority: live.authority });
  let callbackCalled = false;
  const ingress = new ManagedCodexExecutionIngress({
    lifecycle,
    createTransport: () => { throw new Error("terminal Goal must not create a transport"); },
    createAdmission: () => live.admission,
  });
  await assert.rejects(() => ingress.run(bindingInput, executionRequest, async () => { callbackCalled = true; return undefined; }), /LIVE_AUTHORITY_NOT_PROVEN/);
  assert.equal(callbackCalled, false);
  assert.equal(worktree.calls.at(-1), `dispose:${workspacePath}`);
});

test("factory requires one authoritative reader and one execution delegate", () => {
  assert.throws(() => createLiveAuthorityBinding({ reader: {} as AuthoritativeWorkContextReader, delegate: new FailClosedAdmission() }), /LIVE_AUTHORITY_READER_REQUIRED/);
  const reader = readerFor(bindingInput);
  assert.throws(() => createLiveAuthorityBinding({ reader, delegate: {} as never }), /LIVE_AUTHORITY_DELEGATE_REQUIRED/);
  const binding = createExecutionBinding(bindingInput.execution);
  assert.equal(binding.goalVersionId, bindingInput.goalVersionId);
});

test("the existing live runtime owner exposes only the bounded trusted-operator composition", () => {
  const context = {
    authenticated: true as const,
    organizationId: "org-live-runtime-owner-v1",
    workspaceId: "workspace-live-runtime-owner-v1",
    sessionId: "session-live-runtime-owner-v1",
    deviceId: "device-live-runtime-owner-v1",
    repositoryId: "repository-live-runtime-owner-v1",
    goalId: "goal-live-runtime-owner-v1",
    authorityRevision: 4,
    expiresAt: "2099-01-01T00:00:00.000Z",
    capabilityReference: "capability://cloud/live-runtime-owner-v1",
  };
  const runtimeChannel: AuthenticatedCloudTrustedOperatorRuntimeChannel = {
    kind: AUTHENTICATED_CLOUD_TRUSTED_OPERATOR_RUNTIME_CHANNEL_KIND,
    async readContext() { return context; },
    async provision() { throw new Error("not invoked in owner wiring test"); },
    async readiness() { throw new Error("not invoked in owner wiring test"); },
    async execute() { throw new Error("not invoked in owner wiring test"); },
    async reconcileExecution() { throw new Error("not invoked in owner wiring test"); },
    async retire() { throw new Error("not invoked in owner wiring test"); },
  };
  const materialAuthorizationChannel: AuthenticatedCloudMaterialAuthorizationChannel = {
    kind: AUTHENTICATED_CLOUD_MATERIAL_AUTHORIZATION_CHANNEL_KIND,
    async readContext() { return context; },
    async request() { throw new Error("not invoked in live owner binding test"); },
    async read(input) { return { ...input.grant, organizationId: context.organizationId }; },
    async consume() { throw new Error("not invoked in owner wiring test"); },
  };
  const live = createLiveManagedCodexExecutionIngress({
    provider: provider(),
    reader: readerFor(bindingInput),
    delegate: new FailClosedAdmission(),
    createTransport: () => new IngressTransport(),
    trustedOperatorRuntime: {
      runtimeChannel,
      materialAuthorizationChannel,
      materialAuthorizationContext: context,
      executionJournalPath: "/private/tmp/planloop-live-runtime-owner-v1.json",
    },
  });
  assert.ok(live.trustedOperatorRuntime);
  assert.deepEqual(Object.keys(live.trustedOperatorRuntime).sort(), ["execute", "recoverPending"]);
  assert.equal("provider" in live.trustedOperatorRuntime, false);
  assert.equal("backend" in live.trustedOperatorRuntime, false);
  assert.equal("executionJournal" in live.trustedOperatorRuntime, false);
});

test("the live owner builds concrete channels from callback-only transports and fails closed when enabled without them", () => {
  const context = {
    authenticated: true as const,
    organizationId: "org-live-channel-owner-v1",
    workspaceId: "workspace-live-channel-owner-v1",
    sessionId: "session-live-channel-owner-v1",
    deviceId: "device-live-channel-owner-v1",
    repositoryId: "repository-live-channel-owner-v1",
    goalId: "goal-live-channel-owner-v1",
    authorityRevision: 4,
    expiresAt: "2099-01-01T00:00:00.000Z",
    capabilityReference: "capability://cloud/live-channel-owner-v1",
  };
  const runtime = {
    readContext: async () => context,
    provision: async () => { throw new Error("must not provision during bootstrap"); },
    readiness: async () => { throw new Error("must not probe during bootstrap"); },
    execute: async () => { throw new Error("must not execute during bootstrap"); },
    reconcileExecution: async () => { throw new Error("must not reconcile during bootstrap"); },
    retire: async () => { throw new Error("must not retire during bootstrap"); },
  };
  const materialAuthorization: AuthenticatedCloudMaterialAuthorizationTransport = {
    readContext: async () => context,
    request: async () => { throw new Error("must not request material authorization during bootstrap"); },
    read: async ({ grant }) => ({ ...grant, organizationId: context.organizationId }),
    consume: async () => { throw new Error("must not consume during bootstrap"); },
  };
  const live = createLiveManagedCodexExecutionIngress({
    provider: provider(),
    reader: readerFor(bindingInput),
    delegate: new FailClosedAdmission(),
    createTransport: () => new IngressTransport(),
    trustedOperatorRuntimeEnabled: true,
    authenticatedCloudRuntimeChannels: {
      runtime,
      materialAuthorization,
      materialAuthorizationContext: context,
      executionJournalPath: "/private/tmp/planloop-live-channel-owner-v1.json",
    },
  });
  assert.ok(live.trustedOperatorRuntime);
  assert.deepEqual(Object.keys(live.trustedOperatorRuntime).sort(), ["execute", "recoverPending"]);
  assert.throws(
    () => createLiveManagedCodexExecutionIngress({
      provider: provider(),
      reader: readerFor(bindingInput),
      delegate: new FailClosedAdmission(),
      createTransport: () => new IngressTransport(),
      trustedOperatorRuntimeEnabled: true,
    }),
    /TRUSTED_OPERATOR_RUNTIME_UNAVAILABLE/,
  );
});
