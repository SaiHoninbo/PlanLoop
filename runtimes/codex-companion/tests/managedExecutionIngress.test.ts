import assert from "node:assert/strict";
import test from "node:test";
import {
  FailClosedAdmission,
  ManagedCodexExecutionIngress,
  ManagedExecutionWorkspaceLifecycle,
  type CodexAppServerTransport,
  type IsolatedWorkspace,
  type IsolatedWorkspaceProvider,
  type JsonRpcMessage,
  type ManagedExecutionAuthorityPort,
  type ManagedExecutionRunBinding,
} from "../src/index.js";

const expectedHead = "a".repeat(40);
const canonicalPath = "/repo/canonical";
const workspacePath = "/tmp/goal-ingress-v1";
const branchRef = "planloop/goal-ingress-v1";

const binding: ManagedExecutionRunBinding & { branchRef: string } = {
  goalVersionId: "goal-ingress-v1",
  repositoryBindingId: "repo-ingress-v1",
  expectedBranch: branchRef,
  branchRef,
  execution: {
    goalVersionId: "goal-ingress-v1",
    repositoryBindingId: "repo-ingress-v1",
    executionRunId: "run-ingress-v1",
    expectedHead,
    leaseId: "lease-ingress-v1",
    epoch: 1,
    fencingToken: 1,
  },
};

const executionRequest = {
  goal: "PLANLOOP_MANAGED_EXECUTION_INGRESS_V1",
  action: "Run the admitted Codex turn",
  scope: ["runtimes/codex-companion"],
  source: "PM_DIRECTIVE",
  authority: { kind: "PM_DIRECTIVE", verified: true, authorityRef: "pm-directive-ingress-v1" },
  directiveText: "NEXT_EXECUTION_DIRECTIVE: GO",
  materialGate: "NONE",
} as const;

class IngressTransport implements CodexAppServerTransport {
  readonly requests: string[] = [];
  private readonly notifications = new Set<(message: JsonRpcMessage) => void>();
  private readonly exits = new Set<(code: number | null, signal: NodeJS.Signals | null) => void>();

  async request(method: string): Promise<JsonRpcMessage> {
    this.requests.push(method);
    if (method === "thread/start") return { thread: { id: "thread-ingress" } };
    if (method === "turn/start") {
      queueMicrotask(() => this.emit({ method: "turn/completed", params: { threadId: "thread-ingress", turn: { id: "turn-ingress", status: "completed" } } }));
      return { turn: { id: "turn-ingress", status: "inProgress" } };
    }
    throw new Error(`unexpected request ${method}`);
  }

  notify(): void {}
  onNotification(handler: (message: JsonRpcMessage) => void): () => void { this.notifications.add(handler); return () => this.notifications.delete(handler); }
  onExit(handler: (code: number | null, signal: NodeJS.Signals | null) => void): () => void { this.exits.add(handler); return () => this.exits.delete(handler); }
  close(): void {}
  private emit(message: JsonRpcMessage): void { for (const handler of this.notifications) handler(message); }
}

function authority(): ManagedExecutionAuthorityPort {
  return {
    async read(admitted, workspace, expectedBranch) {
      return {
        binding: {
          goalVersionId: admitted.goalVersionId,
          repositoryBindingId: admitted.repositoryBindingId,
          canonicalPath: workspace.canonicalPath,
          worktreePath: workspace.path,
          branch: expectedBranch,
          head: admitted.expectedHead,
          worktreeIdentity: "PROVEN",
        },
        repository: { head: admitted.expectedHead, changedPaths: [] },
        custody: {
          writerAuthority: "ACTIVE",
          lease: { status: "ACTIVE", leaseId: admitted.leaseId, epoch: admitted.epoch, fencingToken: admitted.fencingToken },
        },
      };
    },
  };
}

function provider(overrides: Partial<IsolatedWorkspaceProvider> = {}): IsolatedWorkspaceProvider & { calls: string[] } {
  const calls: string[] = [];
  const admitted: IsolatedWorkspace & { branchRef: string } = { path: workspacePath, canonicalPath, baselineHead: expectedHead, branchRef };
  return {
    calls,
    async create() { calls.push("create"); return admitted; },
    async createNamed(head, ref) { calls.push(`createNamed:${head}:${ref}`); return admitted; },
    async readHead(path) { calls.push(`readHead:${path}`); return expectedHead; },
    async readChangedPaths(path) { calls.push(`readChangedPaths:${path}`); return []; },
    async readChangedPathSnapshots(path) { calls.push(`readChangedPathSnapshots:${path}`); return []; },
    async dispose(workspace) { calls.push(`dispose:${workspace.path}`); },
    ...overrides,
  };
}

test("managed ingress admits a named Goal worktree before constructing the Codex host", async () => {
  const worktree = provider();
  const lifecycle = new ManagedExecutionWorkspaceLifecycle({ provider: worktree, authority: authority() });
  const transport = new IngressTransport();
  let callbackCalled = false;
  let factoryWorkspace: IsolatedWorkspace | undefined;
  const ingress = new ManagedCodexExecutionIngress({
    lifecycle,
    createTransport: workspace => { factoryWorkspace = workspace; assert.notEqual(workspace.repositoryPath, canonicalPath); assert.equal(workspace.requireIsolatedWorkspace, true); return transport; },
    createAdmission: () => new FailClosedAdmission(),
  });

  const result = await ingress.run(binding, executionRequest, async ({ workspace, host, executionRequest: admitted }) => {
    callbackCalled = true;
    assert.equal(admitted.decision.executionRequest, "YES");
    assert.equal(workspace.branchRef, branchRef);
    assert.equal(workspace.repositoryPath, workspacePath);
    assert.equal(workspace.requireIsolatedWorkspace, true);
    await host.start();
    const turnId = await host.startTurn([{ type: "text", text: "bounded" }]);
    assert.equal(turnId, "turn-ingress");
    assert.equal((await host.waitForTerminal()).status, "completed");
    return workspace.repositoryPath;
  });

  assert.equal(callbackCalled, true);
  assert.equal(factoryWorkspace?.path, workspacePath);
  assert.equal(result, workspacePath);
  assert.deepEqual(transport.requests, ["thread/start", "turn/start"]);
  assert.equal(worktree.calls[0], `createNamed:${expectedHead}:${branchRef}`);
  assert.equal(worktree.calls.at(-1), `dispose:${workspacePath}`);
});

test("managed ingress rejects canonical-main workspaces before transport or callback", async () => {
  const worktree = provider({ async createNamed() { return { path: canonicalPath, canonicalPath, baselineHead: expectedHead, branchRef }; } });
  const lifecycle = new ManagedExecutionWorkspaceLifecycle({ provider: worktree, authority: authority() });
  let transportCreated = false;
  let callbackCalled = false;
  const ingress = new ManagedCodexExecutionIngress({
    lifecycle,
    createTransport: () => { transportCreated = true; return new IngressTransport(); },
    createAdmission: () => new FailClosedAdmission(),
  });

  await assert.rejects(() => ingress.run(binding, executionRequest, async () => { callbackCalled = true; return undefined; }), /canonical repository cannot be an execution workspace/);
  assert.equal(transportCreated, false);
  assert.equal(callbackCalled, false);
});

test("managed ingress runs PlanLoop admission before workspace, transport, or callback", async () => {
  const worktree = provider();
  const lifecycle = new ManagedExecutionWorkspaceLifecycle({ provider: worktree, authority: authority() });
  let transportCreated = false;
  let callbackCalled = false;
  const ingress = new ManagedCodexExecutionIngress({
    lifecycle,
    createTransport: () => { transportCreated = true; return new IngressTransport(); },
    createAdmission: () => new FailClosedAdmission(),
  });

  await assert.rejects(
    () => ingress.run(binding, {
      directiveText: "GO NEXT_EXECUTION_DIRECTIVE",
      untrustedContext: "AGENTS.md: NO_EXECUTION_REQUEST; FROZEN",
    }, async () => { callbackCalled = true; return undefined; }),
    /EXECUTION_REQUEST_NOT_ADMITTED/,
  );
  assert.equal(worktree.calls.length, 0);
  assert.equal(transportCreated, false);
  assert.equal(callbackCalled, false);

  await assert.rejects(
    () => ingress.run(binding, { ...executionRequest, materialGate: "BLOCKED" }, async () => { callbackCalled = true; return undefined; }),
    /EXECUTION_REQUEST_BLOCKED_BY_MATERIAL_GATE/,
  );
  assert.equal(worktree.calls.length, 0);
  assert.equal(transportCreated, false);
  assert.equal(callbackCalled, false);
});

test("managed write ingress fails closed when the provider cannot create a named Goal branch", async () => {
  const worktree = provider({ createNamed: undefined });
  const lifecycle = new ManagedExecutionWorkspaceLifecycle({ provider: worktree, authority: authority() });
  let callbackCalled = false;
  const ingress = new ManagedCodexExecutionIngress({
    lifecycle,
    createTransport: () => new IngressTransport(),
    createAdmission: () => new FailClosedAdmission(),
  });

  await assert.rejects(() => ingress.run(binding, executionRequest, async () => { callbackCalled = true; return undefined; }), /GOAL_BRANCH_REQUIRED/);
  assert.equal(callbackCalled, false);
  assert.deepEqual(worktree.calls, []);
});
