import assert from "node:assert/strict";
import test from "node:test";
import {
  CodexExecutionHost,
  FailClosedAdmission,
  runTerminalReleaseLoop,
  type CodexAppServerTransport,
  type CodexExecutionAdmission,
  type JsonRpcMessage,
} from "../src/index.js";

const repository = { head: "head-1" };
const lease = { leaseId: "lease-1", epoch: 3, fencingToken: 7, status: "ACTIVE" as const };
const binding = { goalVersionId: "goal-v1", repositoryBindingId: "repo-1", executionRunId: "run-1", expectedHead: repository.head, leaseId: lease.leaseId, epoch: lease.epoch, fencingToken: lease.fencingToken };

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
  const admission: CodexExecutionAdmission = new FailClosedAdmission();
  admission.releaseAfterTerminal = async (_binding, proof) => { releaseProofs.push(proof); };
  const host = new CodexExecutionHost({ binding, repository, lease, transport, admission, repositoryPath: "/private/tmp/disposable" });
  const result = await runTerminalReleaseLoop({ host, input: [{ type: "text", text: "bounded" }], timeoutMs: 1_000 });
  assert.equal(result.turnId, "turn-loop");
  assert.deepEqual(result.terminalProof, { threadId: "thread-loop", turnId: "turn-loop", status: "completed" });
  assert.equal(result.released, true);
  assert.deepEqual(releaseProofs, [result.terminalProof]);
  assert.deepEqual(transport.requests, ["thread/start", "turn/start"]);
});
