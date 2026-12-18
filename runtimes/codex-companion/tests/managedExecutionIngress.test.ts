import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { chmod, lstat, mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { computePayloadDigest } from "@planloop/shared-contracts";
import {
  CodexAppServerProcess,
  CodexExecutionHost,
  executionRunRecoveryRequestedPathsDigestV1,
  FailClosedAdmission,
  FileExecutionRunRecoveryStoreV1,
  ManagedCodexExecutionIngress,
  ManagedExecutionWorkspaceLifecycle,
  signalLocalExecutorProcessGroupV1,
  verifyLocalWriterProcessGroupStoppedV1,
  type CodexAppServerTransport,
  type IsolatedWorkspace,
  type IsolatedWorkspaceProvider,
  type JsonRpcMessage,
  type ManagedExecutionAuthorityPort,
  type ManagedExecutionRunBinding,
  type ExecutionRunRecoveryIdentityV1,
  type LocalExecutorProcessIdentityV1,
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

interface IngressThreadState {
  threadId: string | null;
  turns: Array<{ id: string; status: string }>;
  nextTurn: number;
}

function ingressLocalProcessIdentity(pid = 1234): LocalExecutorProcessIdentityV1 {
  const payload = {
    schemaVersion: 1 as const,
    pid,
    processGroupId: pid,
    leaderStartTime: `Sat Nov 14 00:00:0${pid % 10} 2026`,
    hostBootId: "ingress-test-boot",
    workspacePathDigest: "f".repeat(64),
    observedAt: new Date().toISOString(),
  };
  return {
    ...payload,
    identityDigest: createHash("sha256").update(JSON.stringify([
      payload.schemaVersion, payload.pid, payload.processGroupId, payload.leaderStartTime,
      payload.hostBootId, payload.workspacePathDigest, payload.observedAt,
    ])).digest("hex"),
  };
}

class IngressTransport implements CodexAppServerTransport {
  readonly requests: Array<{ method: string; params: Record<string, unknown> }> = [];
  private readonly notifications = new Set<(message: JsonRpcMessage) => void>();
  private readonly exits = new Set<(code: number | null, signal: NodeJS.Signals | null) => void>();
  constructor(
    private readonly state: IngressThreadState = { threadId: null, turns: [], nextTurn: 0 },
    private readonly localIdentity: LocalExecutorProcessIdentityV1 = ingressLocalProcessIdentity(),
    private readonly autoCompleteTurns = true,
  ) {}

  async start(afterSpawn?: () => Promise<void>): Promise<void> { await afterSpawn?.(); }
  async readLocalExecutorProcessIdentity(): Promise<LocalExecutorProcessIdentityV1> { return this.localIdentity; }
  async request(method: string, params: Record<string, unknown>): Promise<JsonRpcMessage> {
    this.requests.push({ method, params });
    if (method === "thread/start") {
      this.state.threadId = "thread-ingress";
      this.state.turns = [];
      return { thread: { id: this.state.threadId, status: "idle", turns: [] } };
    }
    if (method === "thread/resume") {
      return { thread: { id: this.state.threadId, status: "idle", turns: this.state.turns.map(turn => ({ ...turn })) } };
    }
    if (method === "turn/start") {
      const turn = { id: this.state.nextTurn === 0 ? "turn-ingress" : `turn-ingress-${this.state.nextTurn + 1}`, status: "inProgress" };
      this.state.nextTurn += 1;
      this.state.turns.push(turn);
      if (this.autoCompleteTurns) {
        queueMicrotask(() => {
          turn.status = "completed";
          this.emit({ method: "turn/completed", params: { threadId: this.state.threadId, turn: { ...turn } } });
        });
      }
      return { turn: { ...turn } };
    }
    throw new Error(`unexpected request ${method}`);
  }

  notify(): void {}
  onNotification(handler: (message: JsonRpcMessage) => void): () => void { this.notifications.add(handler); return () => this.notifications.delete(handler); }
  onExit(handler: (code: number | null, signal: NodeJS.Signals | null) => void): () => void { this.exits.add(handler); return () => this.exits.delete(handler); }
  close(): void {}
  async shutdown(): Promise<void> {}
  private emit(message: JsonRpcMessage): void { for (const handler of this.notifications) handler(message); }
}

function shellQuote(value: string): string {
  return `'${value.replaceAll("'", "'\\''")}'`;
}

function inheritedNodeLoaderArgs(): string[] {
  const result: string[] = [];
  for (let index = 0; index < process.execArgv.length; index += 1) {
    const argument = process.execArgv[index]!;
    if (argument === "--experimental-loader" || argument === "--loader") {
      const value = process.execArgv[index + 1];
      if (value) result.push(argument, value);
      index += 1;
    } else if (argument === "--experimental-transform-types" || argument === "--experimental-strip-types") {
      result.push(argument);
    }
  }
  return result;
}

async function createFileBackedTestAppServer(directory: string): Promise<{ launcherPath: string; threadStatePath: string }> {
  const serverSourcePath = path.join(directory, "fake-app-server.mjs");
  const launcherPath = path.join(directory, "fake-app-server");
  const threadStatePath = path.join(directory, "thread-state.json");
  const appServerSource = [
    "import { createInterface } from 'node:readline';",
    "import { readFile, writeFile } from 'node:fs/promises';",
    "const statePath = process.env.PLANLOOP_TEST_THREAD_STATE;",
    "const initialState = () => ({ threadId: null, turns: [], nextTurn: 1 });",
    "async function loadState() { try { return JSON.parse(await readFile(statePath, 'utf8')); } catch { return initialState(); } }",
    "async function saveState(state) { await writeFile(statePath, JSON.stringify(state), { mode: 0o600 }); }",
    "function respond(message, result) { process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id: message.id, result }) + '\\n'); }",
    "function reject(message, error) { process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id: message.id, error: { code: -32000, message } }) + '\\n'); }",
    "const input = createInterface({ input: process.stdin });",
    "input.on('line', line => {",
    "  let message; try { message = JSON.parse(line); } catch { return; }",
    "  void (async () => {",
    "    if (message.method === 'initialize') { respond(message, {}); return; }",
    "    if (message.method === 'initialized') return;",
    "    if (message.method === 'thread/start') {",
    "      const state = await loadState();",
    "      if (state.threadId) { reject(message, 'A persisted Thread already exists; recovery must use thread/resume.'); return; }",
    "      state.threadId = 'thread-ingress-process-recovery';",
    "      await saveState(state);",
    "      respond(message, { thread: { id: state.threadId, status: 'idle', turns: [] } });",
    "      return;",
    "    }",
    "    if (message.method === 'thread/resume') {",
    "      const state = await loadState();",
    "      if (state.threadId !== message.params.threadId) { reject(message, 'Thread identity mismatch.'); return; }",
    "      const lastTurn = state.turns.at(-1);",
    "      if (lastTurn?.status === 'inProgress') lastTurn.status = 'interrupted';",
    "      await saveState(state);",
    "      respond(message, { thread: { id: state.threadId, status: 'idle', turns: state.turns } });",
    "      return;",
    "    }",
    "    if (message.method === 'turn/start') {",
    "      const state = await loadState();",
    "      if (state.threadId !== message.params.threadId) { reject(message, 'Turn Thread mismatch.'); return; }",
    "      const turn = { id: 'turn-' + state.nextTurn++, status: 'inProgress' };",
    "      state.turns.push(turn);",
    "      await saveState(state);",
    "      respond(message, { turn });",
    "      return;",
    "    }",
    "    if (message.id !== undefined) reject(message, 'Unsupported method.');",
    "  })().catch(error => { if (message.id !== undefined) reject(message, String(error?.message ?? error)); });",
    "});",
    "setInterval(() => {}, 1000);",
    "",
  ].join("\n");
  await writeFile(serverSourcePath, appServerSource, { mode: 0o600 });
  await writeFile(launcherPath, `#!/bin/sh\nexec ${shellQuote(process.execPath)} ${shellQuote(serverSourcePath)} "$@"\n`, { mode: 0o700 });
  await chmod(launcherPath, 0o700);
  return { launcherPath, threadStatePath };
}

function authority(leaseExpiresAt?: string): ManagedExecutionAuthorityPort {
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
          lease: { status: "ACTIVE", leaseId: admitted.leaseId, epoch: admitted.epoch, fencingToken: admitted.fencingToken, ...(leaseExpiresAt ? { expiresAt: leaseExpiresAt } : {}) },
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
  assert.deepEqual(transport.requests.map(request => request.method), ["thread/start", "turn/start"]);
  assert.equal(worktree.calls[0], `createNamed:${expectedHead}:${branchRef}`);
  assert.equal(worktree.calls.at(-1), `dispose:${workspacePath}`);
});

test("managed ingress forwards a same-Run lease renewal only to its active scoped Host", async () => {
  const issuedAt = Date.now();
  const oldExpiry = issuedAt + 120;
  const renewedExpiry = issuedAt + 600;
  const writerLeaseScope = {
    executionRunId: binding.execution.executionRunId,
    leaseId: binding.execution.leaseId,
    repositoryBindingId: binding.repositoryBindingId,
    expectedHead,
    scopeDigest: "c".repeat(64),
    allowedRelativePaths: ["src/file.ts"],
  };
  const runBinding = { ...binding, writerLeaseScope };
  const worktree = provider();
  const lifecycle = new ManagedExecutionWorkspaceLifecycle({
    provider: worktree,
    authority: authority(new Date(oldExpiry).toISOString()),
  });
  const transport = new IngressTransport();
  const ingress = new ManagedCodexExecutionIngress({
    lifecycle,
    createTransport: () => transport,
    createAdmission: () => new FailClosedAdmission(),
  });

  await ingress.run(runBinding, executionRequest, async ({ host }) => {
    await host.start();
    assert.equal(ingress.updateWriterLease({
      contractVersion: 1,
      messageType: "writer.lease",
      leaseId: binding.execution.leaseId,
      ownerId: "device-ingress-v1",
      repositoryBindingId: binding.repositoryBindingId,
      executionRunId: binding.execution.executionRunId,
      scopeDigest: writerLeaseScope.scopeDigest,
      expectedHead,
      allowedRelativePaths: writerLeaseScope.allowedRelativePaths,
      issuedAt: new Date(issuedAt).toISOString(),
      expiresAt: new Date(renewedExpiry).toISOString(),
      renewBy: new Date(issuedAt + 480).toISOString(),
      epoch: binding.execution.epoch,
      fencingToken: binding.execution.fencingToken,
    }), true);
    await new Promise(resolve => setTimeout(resolve, 180));
    assert.equal(host.currentState, "IDLE");
    assert.equal(transport.requests.some(request => request.method === "turn/interrupt"), false);
    return "renewed";
  });
});

test("managed ingress resumes the persisted Thread on the same Run and retained dirty worktree", async () => {
  const directory = await mkdtemp(path.join(os.tmpdir(), "planloop-ingress-run-recovery-"));
  try {
    const store = new FileExecutionRunRecoveryStoreV1(directory);
    const scopeDigest = "c".repeat(64);
    const recoveryIdentity: ExecutionRunRecoveryIdentityV1 = {
      goalId: "goal-ingress-v1",
      goalVersionId: binding.goalVersionId,
      jobId: "job-ingress-v1",
      executionRunId: "run-ingress-v1",
      repositoryId: "repository-ingress-v1",
      repositoryBindingId: binding.repositoryBindingId,
      deviceId: "device-ingress-v1",
      sessionId: "session-ingress-v1",
      authorityRevision: 1,
      leaseId: binding.execution.leaseId,
      leaseEpoch: binding.execution.epoch,
      fencingToken: binding.execution.fencingToken,
      expectedHead,
      scopeDigest,
      allowedPathsDigest: computePayloadDigest(["src/file.ts"]),
      requestedPaths: ["src/file.ts"],
      requestedPathsDigest: executionRunRecoveryRequestedPathsDigestV1(["src/file.ts"]),
    };
    const changedPaths: string[] = [];
    const worktree = provider({
      async resumeNamed(savedPath, head, ref) {
        worktree.calls.push(`resumeNamed:${savedPath}:${ref}`);
        return { path: savedPath, canonicalPath, baselineHead: head, branchRef: ref };
      },
      async readChangedPaths(path) { return path === canonicalPath ? [] : changedPaths; },
      async readWorkspaceIdentity() { return { pathDigest: "f".repeat(64), device: "1", inode: "2" }; },
      async readWorktreeStatusDigest() { return "e".repeat(64); },
    });
    const recoveryBinding: ManagedExecutionRunBinding & { branchRef: string } = {
      ...binding,
      engineeringExecutionJobId: "job-ingress-v1",
      execution: { ...binding.execution, executionRunId: "run-ingress-v1" },
      recoveryIdentity,
      writerLeaseScope: {
        executionRunId: "run-ingress-v1",
        leaseId: binding.execution.leaseId,
        repositoryBindingId: binding.repositoryBindingId,
        expectedHead,
        scopeDigest,
        allowedRelativePaths: ["src/file.ts"],
      },
    };
    const threadState: IngressThreadState = { threadId: null, turns: [], nextTurn: 0 };
    let transportIndex = 0;
    const transports: IngressTransport[] = [];
    const lifecycle = new ManagedExecutionWorkspaceLifecycle({
      provider: worktree,
      authority: authority(),
      recoveryStore: store,
      recoverySafetyVerifier: async record => record.localProcess ? "SAFE_TO_RESUME" : "NOT_PROVEN",
    });
    const ingress = new ManagedCodexExecutionIngress({
      lifecycle,
      createTransport: () => {
        const transport = new IngressTransport(threadState, ingressLocalProcessIdentity(1234 + transportIndex), false);
        transportIndex += 1;
        transports.push(transport);
        return transport;
      },
      createAdmission: () => new FailClosedAdmission(),
    });

    await assert.rejects(() => ingress.run(recoveryBinding, executionRequest, async ({ host }) => {
      await host.start();
      await host.startTurn([{ type: "text", text: "Write the first retained checkpoint." }]);
      changedPaths.push("src/file.ts");
      threadState.turns.at(-1)!.status = "interrupted";
      throw new Error("simulated Companion restart after the Run/Thread/worktree checkpoint");
    }), /simulated Companion restart/);

    const interrupted = await store.read("run-ingress-v1");
    assert.equal(interrupted?.phase, "TURN_ACTIVE");
    assert.equal(interrupted?.threadId, "thread-ingress");
    assert.equal(interrupted?.turnId, "turn-ingress");
    assert.deepEqual(changedPaths, ["src/file.ts"]);

    const resumedTurnId = await ingress.run(recoveryBinding, executionRequest, async ({ host, workspace }) => {
      assert.equal(workspace.resumedFromRecovery, true);
      assert.equal(workspace.repositoryPath, workspacePath);
      assert.deepEqual(changedPaths, ["src/file.ts"]);
      await host.start();
      assert.equal(host.currentBinding.threadId, "thread-ingress");
      assert.equal((await store.read("run-ingress-v1"))?.phase, "TURN_INTERRUPTED");
      const turnId = await host.startTurn([{ type: "text", text: "Continue the same Run." }]);
      assert.equal(turnId, "turn-ingress-2");
      return turnId;
    });

    assert.equal(resumedTurnId, "turn-ingress-2");
    assert.equal(transports.length, 2);
    assert.deepEqual(transports[1]?.requests.map(request => request.method), ["thread/resume", "turn/start"]);
    assert.equal(transports[1]?.requests[0]?.params.threadId, "thread-ingress");
    assert.equal((await store.read("run-ingress-v1"))?.phase, "TURN_ACTIVE");
    assert.equal(worktree.calls.some(call => call.startsWith("resumeNamed:")), true);
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

test("managed ingress resumes across real App Server process restart using file-backed test Thread state", { timeout: 30_000 }, async () => {
  const directory = await mkdtemp(path.join(os.tmpdir(), "planloop-ingress-process-recovery-"));
  const canonical = path.join(directory, "canonical");
  const worktreePath = path.join(directory, "worktree");
  try {
    await mkdir(canonical);
    await mkdir(worktreePath);
    await mkdir(path.join(worktreePath, "src"));
    const { launcherPath, threadStatePath } = await createFileBackedTestAppServer(directory);

    const scopeDigest = "c".repeat(64);
    const recoveryIdentity: ExecutionRunRecoveryIdentityV1 = {
      goalId: "goal-ingress-process-v1",
      goalVersionId: binding.goalVersionId,
      jobId: "job-ingress-process-v1",
      executionRunId: "run-ingress-process-v1",
      repositoryId: "repository-ingress-v1",
      repositoryBindingId: binding.repositoryBindingId,
      deviceId: "device-ingress-v1",
      sessionId: "session-ingress-v1",
      authorityRevision: 1,
      leaseId: binding.execution.leaseId,
      leaseEpoch: binding.execution.epoch,
      fencingToken: binding.execution.fencingToken,
      expectedHead,
      scopeDigest,
      allowedPathsDigest: computePayloadDigest(["src/partial.ts"]),
      requestedPaths: ["src/partial.ts"],
      requestedPathsDigest: executionRunRecoveryRequestedPathsDigestV1(["src/partial.ts"]),
    };
    const changedPaths: string[] = [];
    const worktree = provider({
      async createNamed(head, ref) { return { path: worktreePath, canonicalPath: canonical, baselineHead: head, branchRef: ref }; },
      async resumeNamed(savedPath, head, ref) {
        worktree.calls.push(`resumeNamed:${savedPath}:${ref}`);
        return { path: savedPath, canonicalPath: canonical, baselineHead: head, branchRef: ref };
      },
      async readHead() { return expectedHead; },
      async readChangedPaths(pathValue) { return pathValue === canonical ? [] : changedPaths; },
      async readWorkspaceIdentity(pathValue) {
        const resolved = path.resolve(pathValue);
        const info = await lstat(resolved);
        return { pathDigest: createHash("sha256").update(resolved, "utf8").digest("hex"), device: String(info.dev), inode: String(info.ino) };
      },
      async readWorktreeStatusDigest() { return createHash("sha256").update(JSON.stringify(changedPaths), "utf8").digest("hex"); },
    });
    const recoveryBinding: ManagedExecutionRunBinding & { branchRef: string } = {
      ...binding,
      engineeringExecutionJobId: "job-ingress-process-v1",
      execution: { ...binding.execution, executionRunId: "run-ingress-process-v1" },
      recoveryIdentity,
      writerLeaseScope: {
        executionRunId: "run-ingress-process-v1",
        leaseId: binding.execution.leaseId,
        repositoryBindingId: binding.repositoryBindingId,
        expectedHead,
        scopeDigest,
        allowedRelativePaths: ["src/partial.ts"],
      },
    };
    const store = new FileExecutionRunRecoveryStoreV1(path.join(directory, "recovery"));
    const lifecycle = new ManagedExecutionWorkspaceLifecycle({ provider: worktree, authority: authority(), recoveryStore: store });
    const ingress = new ManagedCodexExecutionIngress({
      lifecycle,
      createTransport: workspace => new CodexAppServerProcess({
        binaryPath: launcherPath,
        cwd: workspace.repositoryPath,
        env: { PLANLOOP_TEST_THREAD_STATE: threadStatePath },
        timeoutMs: 5_000,
      }),
      createAdmission: () => new FailClosedAdmission(),
    });

    await assert.rejects(() => ingress.run(recoveryBinding, executionRequest, async ({ host }) => {
      await host.start();
      await host.startTurn([{ type: "text", text: "Save a partial checkpoint, then simulate a Companion interruption." }]);
      await writeFile(path.join(worktreePath, "src", "partial.ts"), "const checkpoint = 'preserved';\n", "utf8");
      changedPaths.push("src/partial.ts");
      throw new Error("simulated Companion process interruption after the durable turn checkpoint");
    }), /simulated Companion process interruption/);

    const interrupted = await store.read("run-ingress-process-v1");
    assert.equal(interrupted?.phase, "TURN_ACTIVE");
    assert.equal(interrupted?.threadId, "thread-ingress-process-recovery");
    assert.equal(interrupted?.turnId, "turn-1");
    assert.deepEqual(changedPaths, ["src/partial.ts"]);

    const resumedTurnId = await ingress.run(recoveryBinding, executionRequest, async ({ host, workspace }) => {
      assert.equal(workspace.resumedFromRecovery, true);
      assert.equal(workspace.repositoryPath, worktreePath);
      assert.equal(await readFile(path.join(workspace.repositoryPath, "src", "partial.ts"), "utf8"), "const checkpoint = 'preserved';\n");
      await host.start();
      assert.equal(host.currentBinding.threadId, "thread-ingress-process-recovery");
      assert.equal((await store.read("run-ingress-process-v1"))?.phase, "TURN_INTERRUPTED");
      return host.startTurn([{ type: "text", text: "Continue the same Run after the process restart." }]);
    });

    assert.equal(resumedTurnId, "turn-2");
    const finalRecovery = await store.read("run-ingress-process-v1");
    assert.equal(finalRecovery?.phase, "TURN_ACTIVE");
    assert.equal(finalRecovery?.threadId, "thread-ingress-process-recovery");
    assert.equal(finalRecovery?.turnId, "turn-2");
    assert.equal(worktree.calls.some(call => call.startsWith("resumeNamed:")), true);
    const persistedThread = JSON.parse(await readFile(threadStatePath, "utf8")) as IngressThreadState;
    assert.equal(persistedThread.threadId, "thread-ingress-process-recovery");
    assert.deepEqual(persistedThread.turns.map(turn => turn.status), ["interrupted", "inProgress"]);
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

test("forced Companion termination blocks while its App Server survives, then resumes after the old process group exits", { timeout: 45_000 }, async () => {
  const directory = await mkdtemp(path.join(os.tmpdir(), "planloop-ingress-hard-kill-recovery-"));
  const canonical = path.join(directory, "canonical");
  const worktreePath = path.join(directory, "worktree");
  const partialPath = path.join(worktreePath, "src", "partial.ts");
  const readyPath = path.join(directory, "worker-ready.json");
  const workerConfigPath = path.join(directory, "worker-config.json");
  const workerPath = path.join(directory, "recovery-worker.mjs");
  const scopeDigest = "d".repeat(64);
  let worker: ReturnType<typeof spawn> | undefined;
  let workerStderr = "";
  let store: FileExecutionRunRecoveryStoreV1 | undefined;
  let recoveryIdentity: ExecutionRunRecoveryIdentityV1 | undefined;
  try {
    await mkdir(canonical);
    await mkdir(path.join(worktreePath, "src"), { recursive: true });
    const { launcherPath, threadStatePath } = await createFileBackedTestAppServer(directory);
    const recoveryDirectory = path.join(directory, "recovery");
    store = new FileExecutionRunRecoveryStoreV1(recoveryDirectory);
    recoveryIdentity = {
      goalId: "goal-ingress-hard-kill-v1",
      goalVersionId: binding.goalVersionId,
      jobId: "job-ingress-hard-kill-v1",
      executionRunId: "run-ingress-hard-kill-v1",
      repositoryId: "repository-ingress-v1",
      repositoryBindingId: binding.repositoryBindingId,
      deviceId: "device-ingress-hard-kill-v1",
      sessionId: "session-ingress-hard-kill-v1",
      authorityRevision: 1,
      leaseId: binding.execution.leaseId,
      leaseEpoch: binding.execution.epoch,
      fencingToken: binding.execution.fencingToken,
      expectedHead,
      scopeDigest,
      allowedPathsDigest: computePayloadDigest(["src/partial.ts"]),
      requestedPaths: ["src/partial.ts"],
      requestedPathsDigest: executionRunRecoveryRequestedPathsDigestV1(["src/partial.ts"]),
    };
    const initialIdentity = await lstat(worktreePath);
    const initialStatusDigest = createHash("sha256").update(JSON.stringify([]), "utf8").digest("hex");
    await store.write({
      revision: 1,
      phase: "WORKSPACE_READY",
      recoveryOriginPhase: null,
      identity: recoveryIdentity,
      workspace: {
        canonicalRepositoryPath: canonical,
        workspacePath: worktreePath,
        branchRef,
        baselineHead: expectedHead,
        currentHead: expectedHead,
        workspacePathDigest: createHash("sha256").update(worktreePath, "utf8").digest("hex"),
        filesystemDeviceId: String(initialIdentity.dev),
        filesystemInode: String(initialIdentity.ino),
        baselineStatusDigest: initialStatusDigest,
        currentStatusDigest: initialStatusDigest,
      },
      threadId: null,
      turnId: null,
      process: null,
      localProcess: null,
      updatedAt: new Date().toISOString(),
    });

    const workerModuleExtension = import.meta.url.endsWith(".ts") ? "ts" : "js";
    const workerSource = [
      "import { readFile, writeFile } from 'node:fs/promises';",
      "const config = JSON.parse(await readFile(process.env.PLANLOOP_RECOVERY_WORKER_CONFIG, 'utf8'));",
      "await readFile(config.launcherPath, 'utf8');",
      "await (await import('node:fs/promises')).lstat(config.workspacePath);",
      "const [{ CodexExecutionHost }, { CodexAppServerProcess }, { FileExecutionRunRecoveryStoreV1 }] = await Promise.all([",
      "  import(config.hostModuleUrl), import(config.processModuleUrl), import(config.storeModuleUrl),",
      "]);",
      "const store = new FileExecutionRunRecoveryStoreV1(config.recoveryDirectory);",
      "await store.acquireWriterLock(config.executionRunId);",
      "const recoveryRecord = await store.read(config.executionRunId);",
      "if (!recoveryRecord) throw new Error('missing initial recovery record');",
      "const host = new CodexExecutionHost({",
      "  binding: config.hostBinding,",
      "  repository: config.repository,",
      "  lease: config.lease,",
      "  transport: new CodexAppServerProcess({ binaryPath: config.launcherPath, cwd: config.workspacePath, env: { PLANLOOP_TEST_THREAD_STATE: config.threadStatePath }, timeoutMs: 5000 }),",
      "  admission: { async admitTurnStart() {} },",
      "  repositoryPath: config.workspacePath,",
      "  isolatedWorkspace: { path: config.workspacePath, canonicalPath: config.canonicalPath, baselineHead: config.expectedHead },",
      "  requireIsolatedWorkspace: true,",
      "  executionRecovery: { store, record: recoveryRecord },",
      "});",
      "await host.start();",
      "const turnId = await host.startTurn([{ type: 'text', text: 'Persist a checkpoint before the parent is force-terminated.' }]);",
      "await writeFile(config.partialPath, \"const checkpoint = 'survives SIGKILL';\\n\", 'utf8');",
      "await writeFile(config.readyPath, JSON.stringify({ pid: process.pid, threadId: host.currentBinding.threadId, turnId }), { mode: 0o600 });",
      "setInterval(() => {}, 1000);",
      "",
    ].join("\n");
    await writeFile(workerPath, workerSource, { mode: 0o600 });
    const workerConfig = {
      hostModuleUrl: new URL(`../src/codexExecutionHost.${workerModuleExtension}`, import.meta.url).href,
      processModuleUrl: new URL(`../src/codexAppServerProcess.${workerModuleExtension}`, import.meta.url).href,
      storeModuleUrl: new URL(`../src/executionRunRecoveryStore.${workerModuleExtension}`, import.meta.url).href,
      recoveryDirectory,
      executionRunId: recoveryIdentity.executionRunId,
      workspacePath: worktreePath,
      canonicalPath: canonical,
      expectedHead,
      partialPath,
      readyPath,
      launcherPath,
      threadStatePath,
      hostBinding: {
        goalVersionId: binding.goalVersionId,
        repositoryBindingId: binding.repositoryBindingId,
        executionRunId: recoveryIdentity.executionRunId,
        expectedHead,
        leaseId: binding.execution.leaseId,
        epoch: binding.execution.epoch,
        fencingToken: binding.execution.fencingToken,
      },
      repository: { head: expectedHead, changedPaths: [] },
      lease: { status: "ACTIVE", leaseId: binding.execution.leaseId, epoch: binding.execution.epoch, fencingToken: binding.execution.fencingToken },
    };
    await writeFile(workerConfigPath, JSON.stringify(workerConfig), { mode: 0o600 });
    const nodeOptions = inheritedNodeLoaderArgs();
    worker = spawn(process.execPath, [...nodeOptions, workerPath], {
      env: { PLANLOOP_RECOVERY_WORKER_CONFIG: workerConfigPath },
      stdio: ["ignore", "ignore", "pipe"],
    });
    worker.stderr?.setEncoding("utf8");
    worker.stderr?.on("data", chunk => { workerStderr += chunk; });

    const readyDeadline = Date.now() + 15_000;
    let ready: { pid: number; threadId: string; turnId: string } | undefined;
    while (!ready && Date.now() < readyDeadline) {
      try {
        ready = JSON.parse(await readFile(readyPath, "utf8")) as typeof ready;
      } catch {
        if (worker.exitCode !== null) throw new Error(`recovery Worker exited before checkpoint: ${workerStderr}`);
        await new Promise(resolve => setTimeout(resolve, 25));
      }
    }
    assert.ok(ready, `recovery Worker did not reach its durable checkpoint: ${workerStderr}`);
    assert.equal(ready.threadId, "thread-ingress-process-recovery");
    assert.equal(ready.turnId, "turn-1");

    const beforeKill = await store.read(recoveryIdentity.executionRunId);
    assert.equal(beforeKill?.phase, "TURN_ACTIVE");
    assert.ok(beforeKill?.localProcess);
    const workerExit = once(worker, "exit");
    worker.kill("SIGKILL");
    await workerExit;
    assert.equal(await verifyLocalWriterProcessGroupStoppedV1(beforeKill!), "WRITER_STILL_ACTIVE");

    const changedPaths = async (pathValue: string): Promise<readonly string[]> => {
      if (pathValue === canonical) return [];
      try { await lstat(partialPath); return ["src/partial.ts"]; } catch { return []; }
    };
    let resumeWorktreeCalls = 0;
    const worktree = provider({
      async createNamed(head, ref) { return { path: worktreePath, canonicalPath: canonical, baselineHead: head, branchRef: ref }; },
      async resumeNamed(savedPath, head, ref) {
        resumeWorktreeCalls += 1;
        return { path: savedPath, canonicalPath: canonical, baselineHead: head, branchRef: ref };
      },
      async readHead() { return expectedHead; },
      async readChangedPaths(pathValue) { return changedPaths(pathValue); },
      async readWorkspaceIdentity(pathValue) {
        const resolved = path.resolve(pathValue);
        const info = await lstat(resolved);
        return { pathDigest: createHash("sha256").update(resolved, "utf8").digest("hex"), device: String(info.dev), inode: String(info.ino) };
      },
      async readWorktreeStatusDigest(pathValue) {
        return createHash("sha256").update(JSON.stringify(await changedPaths(pathValue)), "utf8").digest("hex");
      },
    });
    const recoveryBinding: ManagedExecutionRunBinding & { branchRef: string } = {
      ...binding,
      engineeringExecutionJobId: recoveryIdentity.jobId,
      execution: { ...binding.execution, executionRunId: recoveryIdentity.executionRunId },
      recoveryIdentity,
      writerLeaseScope: {
        executionRunId: recoveryIdentity.executionRunId,
        leaseId: binding.execution.leaseId,
        repositoryBindingId: binding.repositoryBindingId,
        expectedHead,
        scopeDigest,
        allowedRelativePaths: ["src/partial.ts"],
      },
    };
    const lifecycle = new ManagedExecutionWorkspaceLifecycle({ provider: worktree, authority: authority(), recoveryStore: store });
    let prematureCallbackCalled = false;
    const blockedIngress = new ManagedCodexExecutionIngress({
      lifecycle,
      createTransport: () => { throw new Error("must not create a second App Server while the old process group is alive"); },
      createAdmission: () => new FailClosedAdmission(),
    });
    await assert.rejects(
      () => blockedIngress.run(recoveryBinding, executionRequest, async () => { prematureCallbackCalled = true; return undefined; }),
      /MANAGED_RECOVERY_WRITER_STILL_ACTIVE/,
    );
    assert.equal(prematureCallbackCalled, false);
    assert.equal(resumeWorktreeCalls, 0);

    const signalResult = await signalLocalExecutorProcessGroupV1(beforeKill!.localProcess!, "SIGTERM");
    assert.equal(signalResult, "SIGNALED");
    const stopDeadline = Date.now() + 5_000;
    let oldWriterStopped = false;
    while (Date.now() < stopDeadline) {
      if (await verifyLocalWriterProcessGroupStoppedV1(beforeKill!) === "SAFE_TO_RESUME") { oldWriterStopped = true; break; }
      await new Promise(resolve => setTimeout(resolve, 25));
    }
    assert.equal(oldWriterStopped, true);

    const recoveredIngress = new ManagedCodexExecutionIngress({
      lifecycle,
      createTransport: workspace => new CodexAppServerProcess({
        binaryPath: launcherPath,
        cwd: workspace.repositoryPath,
        env: { PLANLOOP_TEST_THREAD_STATE: threadStatePath },
        timeoutMs: 5_000,
      }),
      createAdmission: () => new FailClosedAdmission(),
    });
    const resumedTurnId = await recoveredIngress.run(recoveryBinding, executionRequest, async ({ host, workspace }) => {
      assert.equal(workspace.resumedFromRecovery, true);
      assert.equal(workspace.repositoryPath, worktreePath);
      assert.equal(await readFile(partialPath, "utf8"), "const checkpoint = 'survives SIGKILL';\n");
      await host.start();
      assert.equal(host.currentBinding.threadId, ready!.threadId);
      assert.equal((await store!.read(recoveryIdentity!.executionRunId))?.phase, "TURN_INTERRUPTED");
      return host.startTurn([{ type: "text", text: "Continue the same Run after the old process group is gone." }]);
    });
    assert.equal(resumedTurnId, "turn-2");
    assert.equal((await store.read(recoveryIdentity.executionRunId))?.phase, "TURN_ACTIVE");
    assert.equal(resumeWorktreeCalls, 1);
    const persistedThread = JSON.parse(await readFile(threadStatePath, "utf8")) as IngressThreadState;
    assert.equal(persistedThread.threadId, ready.threadId);
    assert.deepEqual(persistedThread.turns.map(turn => turn.status), ["interrupted", "inProgress"]);
  } finally {
    if (worker && worker.exitCode === null && worker.signalCode === null) {
      const workerExit = once(worker, "exit");
      worker.kill("SIGKILL");
      await workerExit;
    }
    if (store && recoveryIdentity) {
      const record = await store.read(recoveryIdentity.executionRunId).catch(() => null);
      if (record?.localProcess) await signalLocalExecutorProcessGroupV1(record.localProcess, "SIGKILL");
    }
    await rm(directory, { recursive: true, force: true });
  }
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

test("managed ingress checks executor availability after request admission and before workspace", async () => {
  const worktree = provider();
  const lifecycle = new ManagedExecutionWorkspaceLifecycle({ provider: worktree, authority: authority() });
  let executorChecks = 0;
  let transportCreated = false;
  let callbackCalled = false;
  const ingress = new ManagedCodexExecutionIngress({
    lifecycle,
    assertExecutorAvailable: () => {
      executorChecks += 1;
      throw new Error("CODEX_BINARY_PROVENANCE_REQUIRED");
    },
    createTransport: () => { transportCreated = true; return new IngressTransport(); },
    createAdmission: () => new FailClosedAdmission(),
  });

  await assert.rejects(
    () => ingress.run(binding, executionRequest, async () => { callbackCalled = true; return undefined; }),
    /CODEX_BINARY_PROVENANCE_REQUIRED/,
  );
  assert.equal(executorChecks, 1);
  assert.deepEqual(worktree.calls, [], "executor readiness must fail before creating or inspecting a workspace");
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
