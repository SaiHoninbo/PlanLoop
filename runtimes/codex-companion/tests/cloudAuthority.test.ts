import test from "node:test";
import assert from "node:assert/strict";
import {
  CloudWriterAuthorityAdapter,
  type FreshCloudAuthorityReadback,
  type ManagedExecutionAuthority,
  createExecutionBinding,
  bindThread,
  bindTurn,
  type CodexExecutionBinding,
} from "../src/index.js";

const bindingInput = {
  goalVersionId: "goal-v1",
  repositoryBindingId: "repo-1",
  executionRunId: "run-1",
  expectedHead: "head-1",
  leaseId: "lease-1",
  epoch: 2,
  fencingToken: 7,
};

function readback(binding: CodexExecutionBinding, overrides: Partial<FreshCloudAuthorityReadback["custody"]> = {}): FreshCloudAuthorityReadback {
  return {
    repository: { head: binding.expectedHead },
    custody: {
      repositoryBindingId: binding.repositoryBindingId,
      resolutionStatus: "ACTIVE",
      writerAuthority: "ACTIVE",
      currentEpoch: binding.epoch,
      currentFencingToken: binding.fencingToken,
      lease: {
        status: "ACTIVE",
        leaseId: binding.leaseId,
        epoch: binding.epoch,
        fencingToken: binding.fencingToken,
        executionRunId: binding.executionRunId,
        expectedHead: binding.expectedHead,
        allowedRelativePaths: ["src"],
      },
      ...overrides,
    },
  };
}

class AuthorityStub implements ManagedExecutionAuthority {
  reads = 0;
  terminals = 0;
  constructor(private current: (binding: CodexExecutionBinding) => FreshCloudAuthorityReadback) {}
  read(binding: CodexExecutionBinding): Promise<FreshCloudAuthorityReadback> { this.reads += 1; return Promise.resolve(this.current(binding)); }
  recordTerminal(): Promise<void> { this.terminals += 1; return Promise.resolve(); }
}

test("Cloud authority admission performs a fresh read for every turn and rejects stale HEAD", async () => {
  const binding = createExecutionBinding(bindingInput);
  const authority = new AuthorityStub((current) => readback(current));
  const adapter = new CloudWriterAuthorityAdapter(authority);
  await adapter.admitTurnStart({ binding, repository: { head: "constructor-snapshot" }, lease: { status: "ACTIVE", leaseId: binding.leaseId, epoch: binding.epoch, fencingToken: binding.fencingToken } });
  assert.equal(authority.reads, 1);
  const stale = new AuthorityStub((current) => ({ ...readback(current), repository: { head: "stale-head" } }));
  await assert.rejects(() => new CloudWriterAuthorityAdapter(stale).admitTurnStart({ binding, repository: { head: binding.expectedHead }, lease: { status: "ACTIVE", leaseId: binding.leaseId, epoch: binding.epoch, fencingToken: binding.fencingToken } }), /fresh repository HEAD/);
});

test("Cloud authority requires exact executionRunId and rejects missing custody", async () => {
  const binding = createExecutionBinding(bindingInput);
  const wrongRun = new AuthorityStub((current) => ({ ...readback(current), custody: { ...readback(current).custody, lease: { ...readback(current).custody.lease!, executionRunId: "other-run" } } }));
  await assert.rejects(() => new CloudWriterAuthorityAdapter(wrongRun).admitTurnStart({ binding, repository: { head: binding.expectedHead }, lease: { status: "ACTIVE", leaseId: binding.leaseId, epoch: binding.epoch, fencingToken: binding.fencingToken } }), /execution run/);
  const missing = new AuthorityStub((current) => ({ ...readback(current), custody: { ...readback(current).custody, lease: null } }));
  await assert.rejects(() => new CloudWriterAuthorityAdapter(missing).admitTurnStart({ binding, repository: { head: binding.expectedHead }, lease: { status: "ACTIVE", leaseId: binding.leaseId, epoch: binding.epoch, fencingToken: binding.fencingToken } }), /no lease/);
});

test("terminal recording requires the exact bound thread and turn and keeps lease active", async () => {
  const authority = new AuthorityStub((current) => readback(current));
  const adapter = new CloudWriterAuthorityAdapter(authority);
  let binding = bindThread(createExecutionBinding(bindingInput), "thread-1");
  binding = bindTurn(binding, "turn-1");
  await adapter.recordTerminalAfterTurn(binding, { threadId: "thread-1", turnId: "turn-1", status: "interrupted" });
  assert.equal(authority.reads, 1);
  assert.equal(authority.terminals, 1);
  await assert.rejects(() => adapter.recordTerminalAfterTurn(binding, { threadId: "thread-2", turnId: "turn-1", status: "interrupted" }), /terminal proof thread/);
  await assert.rejects(() => adapter.recordTerminalAfterTurn(binding, { threadId: "thread-1", turnId: "turn-1", status: "running" }), /invalid terminal status/);
});

test("replacement admission requires a fresh repository HEAD matching the replacement baseline", async () => {
  const binding = createExecutionBinding({ ...bindingInput, expectedHead: "replacement-head" });
  const authority = new AuthorityStub((current) => ({ ...readback(current), repository: { head: "different-head" } }));
  await assert.rejects(() => new CloudWriterAuthorityAdapter(authority).admitReplacement({
    previousTerminal: true,
    freshRepository: { head: bindingInput.expectedHead },
    previousFencingToken: binding.fencingToken - 1,
    replacement: binding,
    replacementLease: { status: "ACTIVE", leaseId: binding.leaseId, epoch: binding.epoch, fencingToken: binding.fencingToken },
  }), /fresh repository HEAD/);
});

test("out-of-scope changed paths fail closed before admission", async () => {
  const binding = createExecutionBinding(bindingInput);
  const authority = new AuthorityStub((current) => ({ ...readback(current), repository: { head: current.expectedHead, changedPaths: ["outside/file.ts"] } }));
  await assert.rejects(() => new CloudWriterAuthorityAdapter(authority).admitTurnStart({ binding, repository: { head: binding.expectedHead }, lease: { status: "ACTIVE", leaseId: binding.leaseId, epoch: binding.epoch, fencingToken: binding.fencingToken } }), /WRITER_SCOPE_VIOLATION/);
});
