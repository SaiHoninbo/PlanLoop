import test from "node:test";
import assert from "node:assert/strict";
import {
  CodexExecutionHost,
  FailClosedAdmission,
  type CodexAppServerTransport,
  type JsonRpcMessage,
  createExecutionBinding,
  type AuthorityLeaseSnapshot,
  type RepositoryReadback,
} from "../src/index.js";

const repository: RepositoryReadback = { head: "head-1" };
const lease: AuthorityLeaseSnapshot = { status: "ACTIVE", leaseId: "lease-1", epoch: 2, fencingToken: 7 };
const binding = { goalVersionId: "goal-v1", repositoryBindingId: "repo-1", executionRunId: "run-1", expectedHead: repository.head, leaseId: lease.leaseId, epoch: lease.epoch, fencingToken: lease.fencingToken };

class FakeTransport implements CodexAppServerTransport {
  readonly requests: Array<{ method: string; params: Record<string, unknown> }> = [];
  constructor(private readonly emitEarlyTerminal = false) {}
  private readonly notifications = new Set<(message: JsonRpcMessage) => void>();
  private readonly exits = new Set<(code: number | null, signal: NodeJS.Signals | null) => void>();

  async request(method: string, params: Record<string, unknown>): Promise<JsonRpcMessage> {
    this.requests.push({ method, params });
    if (method === "thread/start") return { thread: { id: "thread-1" } };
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
  onNotification(handler: (message: JsonRpcMessage) => void): () => void { this.notifications.add(handler); return () => this.notifications.delete(handler); }
  onExit(handler: (code: number | null, signal: NodeJS.Signals | null) => void): () => void { this.exits.add(handler); return () => this.exits.delete(handler); }
  close(): void { /* no-op */ }
  emit(message: JsonRpcMessage): void { for (const handler of this.notifications) handler(message); }
  emitExit(code: number | null = 1, signal: NodeJS.Signals | null = null): void { for (const handler of this.exits) handler(code, signal); }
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
  const turnId = await accepted.host.startTurn([{ type: "text", text: "read-only" }]);
  assert.equal(turnId, "turn-1");
  assert.deepEqual(accepted.transport.requests.map(request => request.method), ["thread/start", "turn/start"]);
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
