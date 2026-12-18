import test from "node:test";
import { createHash } from "node:crypto";
import assert from "node:assert/strict";
import {
  CodexExecutionHost,
  FileExecutionRunRecoveryStoreV1,
  FailClosedAdmission,
  executionRunRecoveryRequestedPathsDigestV1,
  type CodexAppServerTransport,
  type JsonRpcMessage,
  createExecutionBinding,
  type AuthorityLeaseSnapshot,
  type RepositoryReadback,
  type ExecutorProcessIdentityV1,
  type ExecutionRunRecoveryRecordV1,
  type ExecutionRunRecoveryPendingTerminalProofV1,
} from "../src/index.js";
import type { LocalExecutorProcessIdentityV1 } from "../src/localProcessRecoverySafety.js";

const repository: RepositoryReadback = { head: "head-1" };
const lease: AuthorityLeaseSnapshot = { status: "ACTIVE", leaseId: "lease-1", epoch: 2, fencingToken: 7 };
const binding = { goalVersionId: "goal-v1", repositoryBindingId: "repo-1", executionRunId: "run-1", expectedHead: repository.head, leaseId: lease.leaseId, epoch: lease.epoch, fencingToken: lease.fencingToken };

class FakeTransport implements CodexAppServerTransport {
  readonly requests: Array<{ method: string; params: Record<string, unknown> }> = [];
  constructor(private readonly emitEarlyTerminal = false) {}
  resumeThread: { status: unknown; turns: readonly Record<string, unknown>[] } = { status: "idle", turns: [] };
  localProcessIdentity: LocalExecutorProcessIdentityV1 | null = null;
  private readonly notifications = new Set<(message: JsonRpcMessage) => void>();
  private readonly exits = new Set<(code: number | null, signal: NodeJS.Signals | null) => void>();

  async request(method: string, params: Record<string, unknown>): Promise<JsonRpcMessage> {
    this.requests.push({ method, params });
    if (method === "thread/start") return { thread: { id: "thread-1" } };
    if (method === "thread/resume") return { thread: { id: params.threadId, ...this.resumeThread } };
    if (method === "turn/start") {
      if (this.emitEarlyTerminal) this.emit({ method: "turn/completed", params: { threadId: "thread-1", turn: { id: "turn-1", status: "completed" } } });
      return { turn: { id: "turn-1", status: "inProgress" } };
    }
    if (method === "turn/interrupt") {
      queueMicrotask(() => this.emit({ method: "turn/completed", params: { threadId: "thread-1", turn: { id: "turn-1", status: "interrupted" } } }));
      return {};
    }
    throw new Error(`unexpected request ${method}`);
  }

  notify(): void { /* not used by the host fake */ }
  async readLocalExecutorProcessIdentity(): Promise<LocalExecutorProcessIdentityV1 | null> { return this.localProcessIdentity; }
  onNotification(handler: (message: JsonRpcMessage) => void): () => void { this.notifications.add(handler); return () => this.notifications.delete(handler); }
  onExit(handler: (code: number | null, signal: NodeJS.Signals | null) => void): () => void { this.exits.add(handler); return () => this.exits.delete(handler); }
  close(): void { /* no-op */ }
  emit(message: JsonRpcMessage): void { for (const handler of this.notifications) handler(message); }
  emitExit(code: number | null = 1, signal: NodeJS.Signals | null = null): void { for (const handler of this.exits) handler(code, signal); }
}

class DelayedTurnStartTransport extends FakeTransport {
  private releaseTurnStart?: () => void;
  private resolveTurnStartObserved?: () => void;
  readonly turnStartObserved = new Promise<void>(resolve => { this.resolveTurnStartObserved = resolve; });
  private readonly turnStartGate = new Promise<void>(resolve => { this.releaseTurnStart = resolve; });

  release(): void { this.releaseTurnStart?.(); }

  override async request(method: string, params: Record<string, unknown>): Promise<JsonRpcMessage> {
    if (method === "turn/start") {
      this.requests.push({ method, params });
      this.resolveTurnStartObserved?.();
      await this.turnStartGate;
      return { turn: { id: "turn-1", status: "inProgress" } };
    }
    return super.request(method, params);
  }
}

class UncertainTurnStartTransport extends FakeTransport {
  shutdownCalled = false;

  override async request(method: string, params: Record<string, unknown>): Promise<JsonRpcMessage> {
    if (method === "turn/start") {
      this.requests.push({ method, params });
      throw new Error("simulated lost turn/start response after request write");
    }
    return super.request(method, params);
  }

  async shutdown(): Promise<void> { this.shutdownCalled = true; }
}

class MalformedTurnStartTransport extends FakeTransport {
  shutdownCalled = false;

  override async request(method: string, params: Record<string, unknown>): Promise<JsonRpcMessage> {
    if (method === "turn/start") {
      this.requests.push({ method, params });
      return {};
    }
    return super.request(method, params);
  }

  async shutdown(): Promise<void> { this.shutdownCalled = true; }
}

class DeferredSecondTurnAdmission extends FailClosedAdmission {
  private calls = 0;
  private release?: () => void;
  private signalStarted?: () => void;
  readonly secondAdmissionStarted = new Promise<void>(resolve => { this.signalStarted = resolve; });
  private readonly secondAdmission = new Promise<void>(resolve => { this.release = resolve; });

  allowSecondAdmissionToFinish(): void { this.release?.(); }

  override async admitTurnStart(request: Parameters<FailClosedAdmission["admitTurnStart"]>[0]): Promise<void> {
    this.calls += 1;
    await super.admitTurnStart(request);
    if (this.calls === 2) {
      this.signalStarted?.();
      await this.secondAdmission;
    }
  }
}

function host(transport = new FakeTransport(), admission = new FailClosedAdmission()): { host: CodexExecutionHost; transport: FakeTransport; admission: FailClosedAdmission } {
  return { host: new CodexExecutionHost({ binding, repository, lease, transport, admission, repositoryPath: "/private/tmp/disposable" }), transport, admission };
}

test("binding digest is deterministic and does not infer identity from cwd", () => {
  const a = createExecutionBinding(binding);
  const b = createExecutionBinding(binding);
  assert.equal(a.bindingDigest, b.bindingDigest);
  assert.equal(a.threadId, undefined);
  // Changed inputs produce a different digest, not a cwd-derived identity.
  assert.notEqual(a.bindingDigest, createExecutionBinding({ ...binding, expectedHead: "other-head" }).bindingDigest);
});

test("managed runs require an isolated workspace proof and reject canonical cwd", () => {
  assert.throws(() => new CodexExecutionHost({ binding, repository, lease, transport: new FakeTransport(), admission: new FailClosedAdmission(), repositoryPath: "/repo", requireIsolatedWorkspace: true }), /ISOLATED_WORKSPACE_REQUIRED/);
  assert.throws(() => new CodexExecutionHost({ binding, repository, lease, transport: new FakeTransport(), admission: new FailClosedAdmission(), repositoryPath: "/repo", requireIsolatedWorkspace: true, isolatedWorkspace: { path: "/repo", canonicalPath: "/repo", baselineHead: binding.expectedHead } }), /canonical repository/);
});

test("fresh exact ACTIVE lease and HEAD are required before thread and turn start", async () => {
  const transport = new FakeTransport();
  const admission = new FailClosedAdmission();
  const denied = new CodexExecutionHost({ binding, repository: { head: "stale-head" }, lease, transport, admission, repositoryPath: "/private/tmp/disposable" });
  await assert.rejects(() => denied.start(), /HEAD is stale/);
  assert.deepEqual(transport.requests, []);

  const accepted = host();
  await accepted.host.start();
  assert.deepEqual(accepted.transport.requests[0], {
    method: "thread/start",
    params: { cwd: "/private/tmp/disposable", ephemeral: false },
  });
  const turnId = await accepted.host.startTurn([{ type: "text", text: "read-only" }]);
  assert.equal(turnId, "turn-1");
  assert.deepEqual(accepted.transport.requests.map(request => request.method), ["thread/start", "turn/start"]);
});

test("a same-Run lease renewal during turn/start prevents stale-expiry fencing", async () => {
  const now = Date.now();
  const initialExpiry = new Date(now + 180).toISOString();
  const transport = new DelayedTurnStartTransport();
  const executionHost = new CodexExecutionHost({
    binding,
    repository,
    lease: { ...lease, expiresAt: initialExpiry },
    transport,
    admission: new FailClosedAdmission(),
    repositoryPath: "/private/tmp/disposable",
  });
  await executionHost.start();
  const turn = executionHost.startTurn([{ type: "text", text: "bounded" }]);
  await transport.turnStartObserved;
  assert.equal(executionHost.updateWriterLease({
    contractVersion: 1,
    messageType: "writer.lease",
    leaseId: binding.leaseId,
    ownerId: "device-1",
    repositoryBindingId: binding.repositoryBindingId,
    executionRunId: binding.executionRunId,
    scopeDigest: "a".repeat(64),
    expectedHead: binding.expectedHead,
    allowedRelativePaths: ["src"],
    issuedAt: new Date(now - 60_000).toISOString(),
    expiresAt: new Date(now + 2_000).toISOString(),
    renewBy: new Date(now + 1_500).toISOString(),
    epoch: binding.epoch,
    fencingToken: binding.fencingToken,
  }), true);
  await new Promise(resolve => setTimeout(resolve, 220));
  transport.release();
  assert.equal(await turn, "turn-1");
  assert.equal(executionHost.currentState, "RUNNING");
  await executionHost.fenceAndInterrupt();
});

test("lease expiry during awaited turn admission blocks turn/start dispatch", async () => {
  const initialExpiry = new Date(Date.now() + 1_000).toISOString();
  const transport = new FakeTransport();
  const admission = new DeferredSecondTurnAdmission();
  const executionHost = new CodexExecutionHost({
    binding,
    repository,
    lease: { ...lease, expiresAt: initialExpiry },
    transport,
    admission,
    repositoryPath: "/private/tmp/disposable",
  });
  await executionHost.start();

  const turn = executionHost.startTurn([{ type: "text", text: "must not dispatch after expiry" }]);
  await admission.secondAdmissionStarted;
  await new Promise(resolve => setTimeout(resolve, 1_050));
  admission.allowSecondAdmissionToFinish();

  await assert.rejects(() => turn, /WRITER_LEASE_EXPIRED_TURN_START_BLOCKED/);
  assert.equal(executionHost.currentState, "FENCED");
  assert.equal(transport.requests.some(request => request.method === "turn/start"), false);
  await executionHost.close();
});

test("an ambiguous turn/start failure closes the host as NOT_PROVEN and cannot be retried", async () => {
  const transport = new UncertainTurnStartTransport();
  const executionHost = new CodexExecutionHost({ binding, repository, lease, transport, admission: new FailClosedAdmission(), repositoryPath: "/private/tmp/disposable" });
  await executionHost.start();
  await assert.rejects(() => executionHost.startTurn([{ type: "text", text: "may have been accepted remotely" }]), /TURN_START_RESULT_NOT_PROVEN/);
  assert.equal(executionHost.currentState, "NOT_PROVEN");
  assert.equal(transport.shutdownCalled, true);
  await assert.rejects(() => executionHost.startTurn([{ type: "text", text: "do not replay writer" }]), /host state is NOT_PROVEN/);
  assert.equal(transport.requests.filter(request => request.method === "turn/start").length, 1);
});

test("a successful but malformed turn/start response is NOT_PROVEN and cannot leave an untracked child", async () => {
  const transport = new MalformedTurnStartTransport();
  const executionHost = new CodexExecutionHost({ binding, repository, lease, transport, admission: new FailClosedAdmission(), repositoryPath: "/private/tmp/disposable" });
  await executionHost.start();

  await assert.rejects(() => executionHost.startTurn([{ type: "text", text: "malformed response" }]), /TURN_START_RESULT_NOT_PROVEN/);

  assert.equal(executionHost.currentState, "NOT_PROVEN");
  assert.equal(transport.shutdownCalled, true);
  await assert.rejects(() => executionHost.startTurn([{ type: "text", text: "do not retry" }]), /host state is NOT_PROVEN/);
  assert.equal(transport.requests.filter(request => request.method === "turn/start").length, 1);
});

test("a recovered Run resumes only its exact persisted Codex Thread", async () => {
  const transport = new FakeTransport();
  const resumed = new CodexExecutionHost({
    binding,
    resumeThreadId: "thread-persisted-1",
    repository,
    lease,
    transport,
    admission: new FailClosedAdmission(),
    repositoryPath: "/private/tmp/disposable",
  });

  const recoveredBinding = await resumed.start();

  assert.equal(recoveredBinding.threadId, "thread-persisted-1");
  assert.deepEqual(transport.requests, [{
    method: "thread/resume",
    params: { threadId: "thread-persisted-1", cwd: "/private/tmp/disposable", excludeTurns: false },
  }]);
});

function recoveryRecord(phase: "TURN_ACTIVE" = "TURN_ACTIVE"): ExecutionRunRecoveryRecordV1 {
  const localProcessPayload = {
    schemaVersion: 1 as const,
    pid: 1234,
    processGroupId: 1234,
    leaderStartTime: "Sat Nov 14 00:00:00 2026",
    hostBootId: "boot-1",
    workspacePathDigest: "d".repeat(64),
    observedAt: new Date().toISOString(),
  };
  const localProcess: LocalExecutorProcessIdentityV1 = {
    ...localProcessPayload,
    identityDigest: createHash("sha256").update(JSON.stringify([
      localProcessPayload.schemaVersion, localProcessPayload.pid, localProcessPayload.processGroupId,
      localProcessPayload.leaderStartTime, localProcessPayload.hostBootId,
      localProcessPayload.workspacePathDigest, localProcessPayload.observedAt,
    ]), "utf8").digest("hex"),
  };
  return {
    schemaVersion: 1,
    revision: 4,
    phase,
    recoveryOriginPhase: null,
    identity: {
      goalId: "goal-1", goalVersionId: binding.goalVersionId, jobId: "job-1",
      executionRunId: binding.executionRunId, repositoryId: "repository-1",
      repositoryBindingId: binding.repositoryBindingId, deviceId: "device-1", sessionId: "session-1",
      authorityRevision: 1, leaseId: binding.leaseId, leaseEpoch: binding.epoch,
      fencingToken: binding.fencingToken, expectedHead: binding.expectedHead,
      scopeDigest: "a".repeat(64), allowedPathsDigest: "b".repeat(64),
      requestedPaths: ["src/file.ts"], requestedPathsDigest: executionRunRecoveryRequestedPathsDigestV1(["src/file.ts"]),
    },
    workspace: {
      canonicalRepositoryPath: "/private/tmp/canonical",
      workspacePath: "/private/tmp/disposable",
      branchRef: "goal/run-1",
      baselineHead: binding.expectedHead,
      currentHead: binding.expectedHead,
      workspacePathDigest: localProcess.workspacePathDigest,
      filesystemDeviceId: "1", filesystemInode: "2",
      baselineStatusDigest: "f".repeat(64), currentStatusDigest: "f".repeat(64),
    },
    threadId: "thread-persisted-1",
    turnId: "turn-interrupted-1",
    process: null,
    localProcess,
    updatedAt: new Date().toISOString(),
    recordDigest: "c".repeat(64),
  };
}

function mockRecoveryStore(initial: ExecutionRunRecoveryRecordV1) {
  let current = initial;
  const writes: ExecutionRunRecoveryRecordV1[] = [];
  return {
    store: {
      async write(next: ExecutionRunRecoveryRecordV1) { current = next; writes.push(next); return current; },
    } as unknown as FileExecutionRunRecoveryStoreV1,
    read: () => current,
    writes,
  };
}

test("resumed interrupted turn reuses the exact Thread and starts continuation on that Thread", async () => {
  const transport = new FakeTransport();
  transport.localProcessIdentity = recoveryRecord().localProcess;
  transport.resumeThread = { status: "idle", turns: [{ id: "turn-interrupted-1", status: "interrupted" }] };
  const recovery = mockRecoveryStore(recoveryRecord());
  const resumed = new CodexExecutionHost({
    binding,
    resumeThreadId: "thread-persisted-1",
    executionRecovery: { store: recovery.store, record: recovery.read() },
    repository,
    lease,
    transport,
    admission: new FailClosedAdmission(),
    repositoryPath: "/private/tmp/disposable",
  });

  await resumed.start();
  assert.equal(recovery.read().phase, "TURN_INTERRUPTED");
  assert.equal(await resumed.startTurn([{ type: "text", text: "Continue the interrupted Run from the retained workspace." }]), "turn-1");
  assert.deepEqual(transport.requests.map(item => item.method), ["thread/resume", "turn/start"]);
  assert.equal(transport.requests[1]?.params.threadId, "thread-persisted-1");
});

test("resumed active turn reattaches and waits without issuing a second turn/start", async () => {
  const transport = new FakeTransport();
  transport.localProcessIdentity = recoveryRecord().localProcess;
  transport.resumeThread = { status: { type: "active", activeFlags: [] }, turns: [{ id: "turn-interrupted-1", status: "inProgress" }] };
  const recovery = mockRecoveryStore(recoveryRecord());
  const resumed = new CodexExecutionHost({
    binding,
    resumeThreadId: "thread-persisted-1",
    executionRecovery: { store: recovery.store, record: recovery.read() },
    repository,
    lease,
    transport,
    admission: new FailClosedAdmission(),
    repositoryPath: "/private/tmp/disposable",
  });

  await resumed.start();
  assert.equal(resumed.currentState, "RUNNING");
  const terminal = resumed.waitForTerminal(1_000);
  transport.emit({ method: "turn/completed", params: { threadId: "thread-persisted-1", turn: { id: "turn-interrupted-1", status: "completed" } } });
  assert.equal((await terminal).turnId, "turn-interrupted-1");
  assert.equal(recovery.read().phase, "TURN_FINISHED_AWAITING_CLOUD");
  assert.deepEqual(transport.requests.map(item => item.method), ["thread/resume"]);
});

test("pending terminal recovery replays its exact proof before persisting terminal disposition", async () => {
  const pendingTerminalProof = {
    threadId: "thread-persisted-1",
    turnId: "turn-interrupted-1",
    status: "completed" as const,
    testSummary: "Observed 1 test command completion(s): 1 exit 0, 0 non-zero or failed, 0 without an exit code.",
    buildSummary: null,
    candidateContentDigest: "c".repeat(64),
    terminalEvidence: {
      canonicalHead: binding.expectedHead,
      changedPaths: ["src/file.ts"],
      workspaceObservation: {
        branchRef: "goal/run-1",
        worktreeStatusDigest: "f".repeat(64),
        worktreeState: "DIRTY" as const,
        indexState: "EMPTY" as const,
        currentHead: binding.expectedHead,
        workspaceIdentity: { pathDigest: "d".repeat(64), device: "1", inode: "2" },
      },
    },
  } satisfies ExecutionRunRecoveryPendingTerminalProofV1;
  const initial: ExecutionRunRecoveryRecordV1 = {
    ...recoveryRecord(),
    phase: "RECOVERY_APPROVED",
    recoveryOriginPhase: "TURN_FINISHED_AWAITING_CLOUD",
    pendingTerminalProof,
  };
  const recovery = mockRecoveryStore(initial);
  const transport = new FakeTransport();
  transport.localProcessIdentity = initial.localProcess;
  transport.resumeThread = {
    status: "idle",
    turns: [{ id: pendingTerminalProof.turnId, status: pendingTerminalProof.status }],
  };
  let cloudProof: import("../src/admission.js").TerminalReleaseProof | undefined;
  const admission = Object.assign(new FailClosedAdmission(), {
    async recordTerminalAfterTurn(_terminalBinding: unknown, proof: import("../src/admission.js").TerminalReleaseProof): Promise<void> {
      assert.equal(recovery.read().phase, "TURN_FINISHED_AWAITING_CLOUD");
      assert.deepEqual(recovery.read().pendingTerminalProof, pendingTerminalProof);
      cloudProof = proof;
    },
  });
  const resumed = new CodexExecutionHost({
    binding,
    resumeThreadId: pendingTerminalProof.threadId,
    executionRecovery: { store: recovery.store, record: initial },
    repository,
    lease,
    transport,
    admission,
    repositoryPath: "/private/tmp/disposable",
  });

  await resumed.start();

  assert.equal(resumed.currentState, "TERMINAL");
  assert.equal(resumed.currentRecoveredTerminalProof?.threadId, pendingTerminalProof.threadId);
  assert.equal(resumed.currentRecoveredTerminalProof?.turnId, pendingTerminalProof.turnId);
  assert.equal(resumed.currentRecoveredTerminalProof?.testSummary, pendingTerminalProof.testSummary);
  assert.deepEqual(transport.requests.map(item => item.method), ["thread/resume"]);
  await resumed.recordTerminalAfterTurn(resumed.currentRecoveredTerminalProof);
  assert.equal(cloudProof?.threadId, pendingTerminalProof.threadId);
  assert.equal(cloudProof?.turnId, pendingTerminalProof.turnId);
  assert.equal(cloudProof?.testSummary, pendingTerminalProof.testSummary);
  assert.equal(recovery.read().phase, "TERMINAL");
  assert.equal(recovery.read().pendingTerminalProof, null);
});

test("recovery durably checkpoints process startup and local identity before App Server initialization work", async () => {
  const initial: ExecutionRunRecoveryRecordV1 = {
    ...recoveryRecord(),
    revision: 1,
    phase: "WORKSPACE_READY",
    threadId: null,
    turnId: null,
    process: null,
    localProcess: null,
  };
  const recovery = mockRecoveryStore(initial);
  const events: string[] = [];
  const processIdentity: ExecutorProcessIdentityV1 = {
    contractVersion: 1,
    pid: 4321,
    processGroupId: 4321,
    processStartIdentityDigest: "1".repeat(64),
    processGroupIdentityDigest: "2".repeat(64),
    hostBootId: "boot-1",
    supervisorId: "supervisor-1",
    attestationDigest: "3".repeat(64),
    observedAt: new Date().toISOString(),
  };
  const localProcess = recoveryRecord().localProcess!;
  class SpawnHookTransport extends FakeTransport {
    async start(afterSpawn?: () => Promise<void>): Promise<void> {
      events.push("spawn");
      await afterSpawn?.();
      events.push("initialize");
    }
    async readExecutorProcessIdentity(): Promise<ExecutorProcessIdentityV1> {
      events.push("read-process-identity");
      return processIdentity;
    }
    override async readLocalExecutorProcessIdentity(): Promise<LocalExecutorProcessIdentityV1> {
      events.push("read-local-process-identity");
      return localProcess;
    }
    override async request(method: string, params: Record<string, unknown>): Promise<JsonRpcMessage> {
      events.push(method);
      return super.request(method, params);
    }
  }
  const transport = new SpawnHookTransport();
  const resumed = new CodexExecutionHost({
    binding,
    repository,
    lease,
    transport,
    admission: new FailClosedAdmission(),
    repositoryPath: "/private/tmp/disposable",
    executionRecovery: { store: recovery.store, record: initial },
  });

  await resumed.start();

  assert.equal(recovery.writes[0]?.phase, "PROCESS_STARTING");
  assert.equal(recovery.writes[0]?.localProcess, null);
  assert.equal(recovery.writes[1]?.phase, "PROCESS_STARTING");
  assert.equal(recovery.writes[1]?.localProcess?.identityDigest, localProcess.identityDigest);
  assert.ok(events.indexOf("read-local-process-identity") < events.indexOf("initialize"));
  assert.ok(events.indexOf("initialize") < events.indexOf("thread/start"));
  assert.equal(recovery.read().phase, "THREAD_STARTING");
});

test("startup failure without a local process identity leaves an explicit non-resumable checkpoint", async () => {
  const initial: ExecutionRunRecoveryRecordV1 = {
    ...recoveryRecord(),
    revision: 1,
    phase: "WORKSPACE_READY",
    threadId: null,
    turnId: null,
    process: null,
    localProcess: null,
  };
  const recovery = mockRecoveryStore(initial);
  const transport = new FakeTransport();
  const failed = new CodexExecutionHost({
    binding,
    repository,
    lease,
    transport,
    admission: new FailClosedAdmission(),
    repositoryPath: "/private/tmp/disposable",
    executionRecovery: { store: recovery.store, record: initial },
  });

  await assert.rejects(() => failed.start(), /EXECUTION_RUN_RECOVERY_LOCAL_PROCESS_IDENTITY_NOT_PROVEN/);

  assert.equal(recovery.read().phase, "PROCESS_STARTING");
  assert.equal(recovery.read().localProcess, null);
  assert.deepEqual(transport.requests, []);
});

test("managed recovery rejects sentinel process identity before starting a Thread", async () => {
  const initial: ExecutionRunRecoveryRecordV1 = {
    ...recoveryRecord(),
    revision: 1,
    phase: "WORKSPACE_READY",
    threadId: null,
    turnId: null,
    process: null,
    localProcess: null,
  };
  const recovery = mockRecoveryStore(initial);
  const transport = new FakeTransport();
  const payload = {
    schemaVersion: 1 as const,
    pid: 1234,
    processGroupId: 1234,
    leaderStartTime: "PROCESS_START_UNVERIFIED",
    hostBootId: "HOST_BOOT_UNVERIFIED",
    workspacePathDigest: "a".repeat(64),
    observedAt: new Date().toISOString(),
  };
  transport.localProcessIdentity = {
    ...payload,
    identityDigest: createHash("sha256").update(JSON.stringify([
      payload.schemaVersion, payload.pid, payload.processGroupId, payload.leaderStartTime,
      payload.hostBootId, payload.workspacePathDigest, payload.observedAt,
    ]), "utf8").digest("hex"),
  };
  const host = new CodexExecutionHost({
    binding,
    repository,
    lease,
    transport,
    admission: new FailClosedAdmission(),
    repositoryPath: "/private/tmp/disposable",
    executionRecovery: { store: recovery.store, record: initial },
  });

  await assert.rejects(() => host.start(), /EXECUTION_RUN_RECOVERY_LOCAL_PROCESS_IDENTITY_NOT_PROVEN/);
  assert.equal(recovery.read().phase, "PROCESS_STARTING");
  assert.equal(recovery.read().localProcess, null);
  assert.deepEqual(transport.requests, []);
});

test("managed executor identity is checkpointed before thread/start, and missing persistence denies the turn", async () => {
  const processIdentity: ExecutorProcessIdentityV1 = {
    contractVersion: 1,
    pid: 1234,
    processGroupId: 1234,
    processStartIdentityDigest: "a".repeat(64),
    processGroupIdentityDigest: "b".repeat(64),
    hostBootId: "boot-1",
    supervisorId: "supervisor-1",
    attestationDigest: "a".repeat(64),
    observedAt: "2026-11-12T03:00:00.000Z",
  };
  const events: string[] = [];
  class EvidenceTransport extends FakeTransport {
    async start(): Promise<void> { events.push("process-start"); }
    async readExecutorProcessIdentity(): Promise<ExecutorProcessIdentityV1> { events.push("process-identity-read"); return processIdentity; }
    override async request(method: string, params: Record<string, unknown>): Promise<JsonRpcMessage> {
      events.push(method);
      return super.request(method, params);
    }
    override close(): void { events.push("process-close"); }
  }
  const capture = {
    recordStarting: async () => { events.push("checkpoint-starting"); },
    recordProcessIdentity: async () => { events.push("checkpoint-identity"); },
  };
  const transport = new EvidenceTransport();
  const managed = new CodexExecutionHost({
    binding,
    repository,
    lease,
    transport,
    admission: new FailClosedAdmission(),
    repositoryPath: "/private/tmp/disposable",
    executorEvidencePolicy: { mode: "CAPTURE_REQUIRED", capture },
  });
  await managed.start();
  assert.deepEqual(events, ["checkpoint-starting", "process-start", "process-identity-read", "checkpoint-identity", "thread/start"]);

  const missingIdentityTransport = new FakeTransport();
  const missingIdentity = new CodexExecutionHost({
    binding,
    repository,
    lease,
    transport: missingIdentityTransport,
    admission: new FailClosedAdmission(),
    repositoryPath: "/private/tmp/disposable",
    executorEvidencePolicy: { mode: "CAPTURE_REQUIRED", capture },
  });
  await assert.rejects(() => missingIdentity.start(), /EXECUTOR_PROCESS_IDENTITY_NOT_PROVEN/);
  assert.deepEqual(missingIdentityTransport.requests, []);

  const failedEvents: string[] = [];
  const failingCapture = {
    recordStarting: async () => { failedEvents.push("checkpoint-starting"); },
    recordProcessIdentity: async () => { failedEvents.push("checkpoint-identity"); throw new Error("checkpoint unavailable"); },
  };
  class FailingEvidenceTransport extends EvidenceTransport {
    override async start(): Promise<void> { failedEvents.push("process-start"); }
    override async readExecutorProcessIdentity(): Promise<ExecutorProcessIdentityV1> { failedEvents.push("process-identity-read"); return processIdentity; }
    override async request(method: string, params: Record<string, unknown>): Promise<JsonRpcMessage> {
      failedEvents.push(method);
      return super.request(method, params);
    }
    override close(): void { failedEvents.push("process-close"); }
  }
  const failed = new CodexExecutionHost({
    binding,
    repository,
    lease,
    transport: new FailingEvidenceTransport(),
    admission: new FailClosedAdmission(),
    repositoryPath: "/private/tmp/disposable",
    executorEvidencePolicy: { mode: "CAPTURE_REQUIRED", capture: failingCapture },
  });
  await assert.rejects(() => failed.start(), /checkpoint unavailable/);
  assert.deepEqual(failedEvents, ["checkpoint-starting", "process-start", "process-identity-read", "checkpoint-identity", "process-close"]);
  assert.equal(failedEvents.includes("thread/start"), false);
});

test("legacy execution remains available only with an explicit NOT_PROVEN evidence policy", async () => {
  const transport = new FakeTransport();
  const legacy = new CodexExecutionHost({
    binding,
    repository,
    lease,
    transport,
    admission: new FailClosedAdmission(),
    repositoryPath: "/private/tmp/disposable",
    executorEvidencePolicy: { mode: "UNAVAILABLE", reasonCode: "SUPERVISOR_ADAPTER_NOT_CONNECTED" },
  });
  await legacy.start();
  assert.equal(legacy.currentExecutorEvidenceStatus, "NOT_PROVEN");
  assert.equal(legacy.currentExecutorEvidenceReasonCode, "SUPERVISOR_ADAPTER_NOT_CONNECTED");
  assert.equal(transport.requests.some(request => request.method === "thread/start"), true);
});

test("a changed lease epoch or fencing token fails closed before any thread request", async () => {
  const transport = new FakeTransport();
  const mismatchedLease = { ...lease, epoch: lease.epoch + 1 };
  const denied = new CodexExecutionHost({ binding, repository, lease: mismatchedLease, transport, admission: new FailClosedAdmission(), repositoryPath: "/private/tmp/disposable" });
  await assert.rejects(() => denied.start(), /lease identity does not exactly match/);
  assert.deepEqual(transport.requests, []);
});

test("fence interrupts exactly the bound turn, waits for terminal, and cannot be reopened by late events", async () => {
  const { host: executionHost, transport } = host();
  await executionHost.start();
  await executionHost.startTurn([{ type: "text", text: "bounded" }]);
  const proof = await executionHost.fenceAndInterrupt();
  assert.deepEqual(proof, { threadId: "thread-1", turnId: "turn-1", status: "interrupted" });
  assert.equal(executionHost.currentState, "TERMINAL");
  assert.equal(transport.requests.filter(request => request.method === "turn/interrupt").length, 1);
  transport.emit({ method: "turn/completed", params: { threadId: "thread-1", turn: { id: "turn-1", status: "completed" } } });
  assert.equal(executionHost.currentState, "TERMINAL");
  await assert.rejects(() => executionHost.startTurn([]), /host state is TERMINAL/);
});

test("fencing closes the admission boundary before the interrupt RPC settles", async () => {
  const { host: executionHost } = host();
  await executionHost.start();
  await executionHost.startTurn([{ type: "text", text: "bounded" }]);
  const interrupt = executionHost.fenceAndInterrupt();
  await assert.rejects(() => executionHost.startTurn([{ type: "text", text: "late mutation" }]), /host state is FENCED/);
  await interrupt;
});

test("a terminal notification racing the turn/start response is buffered and still closes the exact turn", async () => {
  const transport = new FakeTransport(true);
  const executionHost = new CodexExecutionHost({ binding, repository, lease, transport, admission: new FailClosedAdmission(), repositoryPath: "/private/tmp/disposable" });
  await executionHost.start();
  const turnId = await executionHost.startTurn([{ type: "text", text: "bounded" }]);
  assert.equal(turnId, "turn-1");
  const proof = await executionHost.waitForTerminal(1000);
  assert.deepEqual(proof, { threadId: "thread-1", turnId: "turn-1", status: "completed" });
  assert.equal(executionHost.currentState, "TERMINAL");
});

test("terminal proof carries aggregate summaries plus bounded non-authoritative command observations", async () => {
  const { host: executionHost, transport } = host();
  await executionHost.start();
  await executionHost.startTurn([{ type: "text", text: "verify" }]);
  transport.emit({ method: "item/completed", params: { threadId: "thread-1", turnId: "turn-1", item: { id: "item-test", type: "commandExecution", command: ["pnpm", "test"], status: "completed", exitCode: 0, aggregatedOutput: "do not retain this output" } } });
  transport.emit({ method: "item/completed", params: { threadId: "thread-1", turnId: "turn-1", item: { id: "item-build", type: "commandExecution", command: ["pnpm", "run", "build"], status: "completed", exitCode: 2 } } });
  transport.emit({ method: "item/completed", params: { threadId: "thread-1", turnId: "other-turn", item: { id: "item-wrong-turn", type: "commandExecution", command: ["pnpm", "test"], status: "completed", exitCode: 0 } } });
  transport.emit({ method: "turn/completed", params: { threadId: "thread-1", turn: { id: "turn-1", status: "completed" } } });

  const proof = await executionHost.waitForTerminal(1000);
  const { commandObservations, ...legacyProof } = proof;
  assert.deepEqual(legacyProof, {
    threadId: "thread-1",
    turnId: "turn-1",
    status: "completed",
    testSummary: "Observed 1 test command completion(s): 1 exit 0, 0 non-zero or failed, 0 without an exit code.",
    buildSummary: "Observed 1 build command completion(s): 0 exit 0, 1 non-zero or failed, 0 without an exit code.",
  });
  assert.equal(JSON.stringify(proof).includes("do not retain this output"), false);
  assert.equal(commandObservations?.testEvidenceDisposition, "NOT_PROVEN");
  assert.deepEqual(commandObservations?.observations.map(item => item.itemId), ["item-build", "item-test"]);
  assert.equal(commandObservations?.observations.length, 2);
  assert.equal(commandObservations?.observations.some(item => item.itemId === "item-wrong-turn"), false);
});

test("conflicting replay is discarded and cannot resurrect a command observation", async () => {
  const now = () => Date.parse("2026-09-24T01:02:03.000Z");
  const transport = new FakeTransport();
  const executionHost = new CodexExecutionHost({ binding, repository, lease, transport, admission: new FailClosedAdmission(), repositoryPath: "/private/tmp/disposable", commandObservationNow: now });
  await executionHost.start();
  await executionHost.startTurn([{ type: "text", text: "verify" }]);
  transport.emit({ method: "item/completed", params: { threadId: "thread-1", turnId: "turn-1", item: { id: "item-1", type: "commandExecution", command: ["pnpm", "test"], status: "completed", exitCode: 0 } } });
  transport.emit({ method: "item/completed", params: { threadId: "thread-1", turnId: "turn-1", item: { id: "item-1", type: "commandExecution", command: ["pnpm", "test"], status: "failed", exitCode: 1 } } });
  transport.emit({ method: "item/completed", params: { threadId: "thread-1", turnId: "turn-1", item: { id: "item-1", type: "commandExecution", command: ["pnpm", "test"], status: "completed", exitCode: 0 } } });
  transport.emit({ method: "turn/completed", params: { threadId: "thread-1", turn: { id: "turn-1", status: "completed" } } });
  const proof = await executionHost.waitForTerminal(1000);
  assert.equal(proof.commandObservations?.observations.length, 0);
  assert.equal(proof.commandObservations?.discardedCount, 1);
  assert.equal(proof.commandObservations?.testEvidenceDisposition, "NOT_PROVEN");
});

test("process death during a nonterminal turn is NOT_PROVEN and blocks replacement", async () => {
  const { host: executionHost, transport } = host();
  await executionHost.start();
  await executionHost.startTurn([{ type: "text", text: "bounded" }]);
  const terminal = executionHost.waitForTerminal(1000);
  transport.emitExit(9, "SIGKILL");
  await assert.rejects(() => terminal, /exited before the execution turn became terminal/);
  assert.equal(executionHost.currentState, "NOT_PROVEN");
  await assert.rejects(() => executionHost.assertReplacementAllowed({ previousTerminal: false, freshRepository: { head: "head-2" }, previousFencingToken: 7, replacement: { ...binding, fencingToken: 8 }, replacementLease: { ...lease, fencingToken: 8 } }), /prior runtime is not terminal/);
});

test("replacement requires terminal proof, fresh HEAD, exact active lease, and a strictly higher fencing token", async () => {
  const { host: executionHost } = host();
  await assert.rejects(() => executionHost.assertReplacementAllowed({ previousTerminal: true, freshRepository: { head: "head-1" }, previousFencingToken: 7, replacement: { ...binding, fencingToken: 7 }, replacementLease: { ...lease, fencingToken: 7 } }), /strictly higher/);
  await assert.rejects(() => executionHost.assertReplacementAllowed({ previousTerminal: true, freshRepository: { head: "" }, previousFencingToken: 7, replacement: { ...binding, fencingToken: 8 }, replacementLease: { ...lease, fencingToken: 8 } }), /fresh repository HEAD/);
  await assert.rejects(() => executionHost.assertReplacementAllowed({ previousTerminal: true, freshRepository: { head: "head-2" }, previousFencingToken: 7, replacement: { ...binding, fencingToken: 8 }, replacementLease: { ...lease, fencingToken: 8 } }), /fresh repository HEAD does not match/);
  await assert.doesNotReject(() => executionHost.assertReplacementAllowed({ previousTerminal: true, freshRepository: { head: "head-2" }, previousFencingToken: 7, replacement: { ...binding, expectedHead: "head-2", fencingToken: 8 }, replacementLease: { ...lease, fencingToken: 8 } }));
});

test("terminal recording requires exact terminal proof", async () => {
  const { host: executionHost } = host();
  await executionHost.start();
  await executionHost.startTurn([{ type: "text", text: "bounded" }]);
  await executionHost.fenceAndInterrupt();
  await assert.rejects(() => executionHost.recordTerminalAfterTurn({ threadId: "thread-1", turnId: "other-turn", status: "interrupted" }), /terminal proof does not exactly match/);
  await assert.rejects(() => executionHost.recordTerminalAfterTurn({ threadId: "thread-1", turnId: "turn-1", status: "running" as never }), /terminal proof does not exactly match/);
  await assert.doesNotReject(() => executionHost.recordTerminalAfterTurn({ threadId: "thread-1", turnId: "turn-1", status: "interrupted" }));
});
