import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import test from "node:test";
import {
  AuthoritativeWorkContextAdmission,
  CodexExecutionHost,
  FailClosedAdmission,
  runTerminalReleaseLoop,
  type CodexAppServerTransport,
  type CodexExecutionAdmission,
  type JsonRpcMessage,
} from "../src/index.js";

const repository = { head: "a".repeat(40) };
const lease = { leaseId: "lease-1", epoch: 3, fencingToken: 7, status: "ACTIVE" as const };
const binding = { goalVersionId: "goal-v1", repositoryBindingId: "repo-1", executionRunId: "run-1", expectedHead: repository.head, leaseId: lease.leaseId, epoch: lease.epoch, fencingToken: lease.fencingToken };

function workContextReadback(): Record<string, unknown> {
  const value: Record<string, unknown> = {
    contractVersion: 1,
    authority: "CLOUD_AUTHORITATIVE",
    source: "CLOUD_CONTROL_PLANE",
    observedAt: "2026-09-14T03:00:00.000Z",
    freshness: "FRESH",
    identity: { organizationId: "org-1", workspaceId: "workspace-1", sessionId: "session-1", deviceId: "device-1", authorityRevision: 1 },
    goal: { goalId: "goal-1", goalRef: "goal-ref-1", goalVersionId: binding.goalVersionId, intentId: "intent-1" },
    repository: { repositoryId: "repository-1", repositoryBindingId: binding.repositoryBindingId, currentHead: binding.expectedHead },
    writer: { status: "ACTIVE", writerAuthority: "ACTIVE", leaseId: binding.leaseId, epoch: binding.epoch, fencingToken: binding.fencingToken },
    localObservation: { worktreeIdentity: "PROVEN", goalWorktreeBinding: "PROVEN", coherence: "COHERENT" },
    executionAuthority: false,
    automaticContinuation: false,
  };
  value.contentDigest = createHash("sha256").update(JSON.stringify(value), "utf8").digest("hex");
  return value;
}

class LoopTransport implements CodexAppServerTransport {
  readonly requests: string[] = [];
  private readonly notifications = new Set<(message: JsonRpcMessage) => void>();
  private readonly exits = new Set<(code: number | null, signal: NodeJS.Signals | null) => void>();

  async request(method: string): Promise<JsonRpcMessage> {
    this.requests.push(method);
    if (method === "thread/start") return { thread: { id: "thread-loop" } };
    if (method === "turn/start") {
      queueMicrotask(() => this.emit({ method: "turn/completed", params: { threadId: "thread-loop", turn: { id: "turn-loop", status: "completed" } } }));
      return { turn: { id: "turn-loop", status: "inProgress" } };
    }
    throw new Error(`unexpected request ${method}`);
  }

  notify(): void {}
  onNotification(handler: (message: JsonRpcMessage) => void): () => void { this.notifications.add(handler); return () => this.notifications.delete(handler); }
  onExit(handler: (code: number | null, signal: NodeJS.Signals | null) => void): () => void { this.exits.add(handler); return () => this.exits.delete(handler); }
  close(): void {}
  private emit(message: JsonRpcMessage): void { for (const handler of this.notifications) handler(message); }
}

test("terminal release loop carries one turn through terminal proof and release", async () => {
  const transport = new LoopTransport();
  const releaseProofs: Array<{ threadId: string; turnId: string; status: string }> = [];
  const delegate: CodexExecutionAdmission = new FailClosedAdmission();
  delegate.releaseAfterTerminal = async (_binding, proof) => { releaseProofs.push(proof); };
  const operations: string[] = [];
  const admission = new AuthoritativeWorkContextAdmission({ read: async () => { operations.push("read"); return workContextReadback(); } }, delegate);
  const host = new CodexExecutionHost({ binding, repository, lease, transport, admission, repositoryPath: "/private/tmp/disposable" });
  const result = await runTerminalReleaseLoop({ host, authoritativeContext: admission, input: [{ type: "text", text: "bounded" }], timeoutMs: 1_000 });
  assert.equal(result.turnId, "turn-loop");
  assert.deepEqual(result.terminalProof, { threadId: "thread-loop", turnId: "turn-loop", status: "completed" });
  assert.equal(result.released, true);
  assert.equal(result.releaseContext.status, "PROVEN");
  assert.equal(result.releaseContext.operation, "RELEASE");
  assert.equal(result.successorExecutionAuthorized, false);
  assert.equal(result.successorAdmission, "BLOCKED_UNTIL_SOURCE_CUSTODY_CLOSED");
  assert.deepEqual(releaseProofs, [result.terminalProof]);
  assert.deepEqual(transport.requests, ["thread/start", "turn/start"]);
  assert.deepEqual(operations, ["read", "read", "read", "read"]);
});

test("terminal release loop fails closed before starting a thread when authoritative context is unavailable", async () => {
  const transport = new LoopTransport();
  const delegate: CodexExecutionAdmission = new FailClosedAdmission();
  const admission = new AuthoritativeWorkContextAdmission({ read: async () => { throw new Error("Cloud unavailable"); } }, delegate);
  const host = new CodexExecutionHost({ binding, repository, lease, transport, admission, repositoryPath: "/private/tmp/disposable" });
  await assert.rejects(() => runTerminalReleaseLoop({ host, authoritativeContext: admission, input: [] }), /TERMINAL_RELEASE_CONTEXT_NOT_PROVEN/);
  assert.deepEqual(transport.requests, []);
});

test("terminal release loop rejects a context with unproven Goal/worktree coherence", async () => {
  const transport = new LoopTransport();
  const delegate: CodexExecutionAdmission = new FailClosedAdmission();
  const admission = new AuthoritativeWorkContextAdmission({ read: async () => {
    const value = workContextReadback();
    const parsed = JSON.parse(JSON.stringify(value)) as Record<string, unknown>;
    (parsed.localObservation as Record<string, unknown>).goalWorktreeBinding = "PARTIAL";
    const { contentDigest: _ignored, ...withoutDigest } = parsed;
    parsed.contentDigest = createHash("sha256").update(JSON.stringify(withoutDigest), "utf8").digest("hex");
    return parsed;
  } }, delegate);
  const host = new CodexExecutionHost({ binding, repository, lease, transport, admission, repositoryPath: "/private/tmp/disposable" });
  await assert.rejects(() => runTerminalReleaseLoop({ host, authoritativeContext: admission, input: [] }), /TERMINAL_RELEASE_WORKTREE_NOT_PROVEN/);
  assert.deepEqual(transport.requests, []);
});
