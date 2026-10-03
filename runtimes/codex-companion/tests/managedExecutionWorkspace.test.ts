import test from "node:test";
import assert from "node:assert/strict";
import {
  ManagedExecutionWorkspaceLifecycle,
  type IsolatedWorkspace,
  type IsolatedWorkspaceProvider,
  type ManagedExecutionAuthorityPort,
  type ManagedExecutionRunBinding,
} from "../src/index.js";

const expectedHead = "head-managed";
const admitted: IsolatedWorkspace = {
  path: "/tmp/managed-workspace",
  canonicalPath: "/repo/canonical",
  baselineHead: expectedHead,
};

const runBinding: ManagedExecutionRunBinding = {
  goalVersionId: "goal-managed",
  repositoryBindingId: "repo-managed",
  expectedBranch: "main",
  execution: {
    goalVersionId: "goal-managed",
    repositoryBindingId: "repo-managed",
    executionRunId: "run-managed",
    expectedHead,
    leaseId: "lease-managed",
    epoch: 1,
    fencingToken: 1,
  },
};

function authority(overrides: Partial<ManagedExecutionAuthorityPort> = {}): ManagedExecutionAuthorityPort {
  return {
    async read(binding, workspace, expectedBranch) {
      return {
        binding: {
          goalVersionId: binding.goalVersionId,
          repositoryBindingId: binding.repositoryBindingId,
          canonicalPath: workspace.canonicalPath,
          worktreePath: workspace.path,
          branch: expectedBranch,
          head: binding.expectedHead,
          worktreeIdentity: "PROVEN",
        },
        repository: { head: binding.expectedHead, changedPaths: [] },
        custody: {
          writerAuthority: "ACTIVE",
          lease: {
            status: "ACTIVE",
            leaseId: binding.leaseId,
            epoch: binding.epoch,
            fencingToken: binding.fencingToken,
          },
        },
      };
    },
    ...overrides,
  };
}

function provider(overrides: Partial<IsolatedWorkspaceProvider> = {}): IsolatedWorkspaceProvider & { calls: string[] } {
  const calls: string[] = [];
  return {
    calls,
    async create(head) { calls.push(`create:${head}`); return admitted; },
    async readHead(path) { calls.push(`readHead:${path}`); return expectedHead; },
    async readChangedPaths(path) { calls.push(`readChangedPaths:${path}`); return []; },
    async readChangedPathSnapshots(path) { calls.push(`readChangedPathSnapshots:${path}`); return []; },
    async dispose(workspace) { calls.push(`dispose:${workspace.path}`); },
    ...overrides,
  };
}

test("managed lifecycle proves binding and active custody before invoking the callback", async () => {
  const worktree = provider();
  const lifecycle = new ManagedExecutionWorkspaceLifecycle({ provider: worktree, authority: authority() });
  const result = await lifecycle.run(runBinding, async context => {
    assert.equal(context.repositoryPath, admitted.path);
    assert.equal(context.requireIsolatedWorkspace, true);
    assert.equal(context.binding.goalVersionId, runBinding.goalVersionId);
    assert.equal(context.branch, "main");
    assert.equal(context.authorityReadback.binding.worktreeIdentity, "PROVEN");
    assert.equal(context.lease.leaseId, runBinding.execution.leaseId);
    assert.equal(lifecycle.activeWorkspace?.path, admitted.path);
    return "done";
  });
  assert.equal(result, "done");
  assert.equal(lifecycle.activeWorkspace, undefined);
  assert.deepEqual(worktree.calls, [
    `create:${expectedHead}`,
    `readChangedPathSnapshots:${admitted.canonicalPath}`,
    `readHead:${admitted.path}`,
    `readChangedPaths:${admitted.path}`,
    `readHead:${admitted.path}`,
    `readChangedPathSnapshots:${admitted.canonicalPath}`,
    `dispose:${admitted.path}`,
  ]);
});

test("terminal release carries bounded metadata from the exact isolated workspace", async () => {
  let changedPathReadCount = 0;
  let captured: import("../src/managedExecutionWorkspace.js").VerifiedWriterLeaseTerminalEvidence | undefined;
  const statusDigest = "a".repeat(64);
  const isolatedPathDigest = "b".repeat(64);
  const worktree = provider({
    async createNamed(head, branchRef) { return { ...admitted, baselineHead: head, branchRef }; },
    async readChangedPaths(path) {
      if (path !== admitted.path) return [];
      changedPathReadCount += 1;
      return changedPathReadCount === 1 ? [] : ["src/file.ts"];
    },
    async readBranch() { return "planloop/goal-v1"; },
    async readWorktreeStatusDigest() { return statusDigest; },
    async readIndexState() { return "EMPTY"; },
    async readWorkspaceIdentity() { return { pathDigest: isolatedPathDigest, device: "1", inode: "42" }; },
  });
  const binding: ManagedExecutionRunBinding = {
    ...runBinding,
    expectedBranch: "planloop/goal-v1",
    branchRef: "planloop/goal-v1",
    writerLeaseScope: {
      executionRunId: runBinding.execution.executionRunId,
      leaseId: runBinding.execution.leaseId,
      repositoryBindingId: runBinding.repositoryBindingId,
      expectedHead,
      scopeDigest: "c".repeat(64),
      allowedRelativePaths: ["src/file.ts"],
    },
  };

  await new ManagedExecutionWorkspaceLifecycle({ provider: worktree, authority: authority() }).run(
    binding,
    async () => undefined,
    evidence => { captured = evidence; },
  );

  assert.deepEqual(captured?.workspaceObservation, {
    branchRef: "planloop/goal-v1",
    worktreeStatusDigest: statusDigest,
    worktreeState: "DIRTY",
    indexState: "EMPTY",
    currentHead: expectedHead,
    workspaceIdentity: { pathDigest: isolatedPathDigest, device: "1", inode: "42" },
  });
  assert.equal(JSON.stringify(captured).includes(admitted.path), false);
});

test("missing authoritative binding/custody fails closed before callback", async () => {
  const worktree = provider();
  let callbackCalled = false;
  await assert.rejects(
    () => new ManagedExecutionWorkspaceLifecycle({ provider: worktree, authority: authority({ async read() {
      return {
        binding: {
          goalVersionId: runBinding.goalVersionId,
          repositoryBindingId: runBinding.repositoryBindingId,
          canonicalPath: admitted.canonicalPath,
          worktreePath: admitted.path,
          branch: "main",
          head: expectedHead,
          worktreeIdentity: "PROVEN",
        },
        repository: { head: expectedHead },
        custody: { writerAuthority: "UNPROVEN", lease: null },
      };
    } }) }).run(runBinding, async () => { callbackCalled = true; return undefined; }),
    /WRITER_CUSTODY_NOT_PROVEN/,
  );
  assert.equal(callbackCalled, false);
  assert.equal(worktree.calls.at(-1), `dispose:${admitted.path}`);
});

test("a mismatched authoritative branch or worktree fails closed", async () => {
  const worktree = provider();
  const mismatched = authority({ async read(binding, workspace) {
    return {
      binding: {
        goalVersionId: binding.goalVersionId,
        repositoryBindingId: binding.repositoryBindingId,
        canonicalPath: workspace.canonicalPath,
        worktreePath: workspace.path,
        branch: "feature/other",
        head: binding.expectedHead,
        worktreeIdentity: "PROVEN",
      },
      repository: { head: binding.expectedHead },
      custody: { writerAuthority: "ACTIVE", lease: { status: "ACTIVE", leaseId: binding.leaseId, epoch: binding.epoch, fencingToken: binding.fencingToken } },
    };
  } });
  await assert.rejects(() => new ManagedExecutionWorkspaceLifecycle({ provider: worktree, authority: mismatched }).run(runBinding, async () => undefined), /GOAL_WORKTREE_BINDING_MISMATCH/);
});

test("concurrent lifecycle instances are rejected for one canonical writer", async () => {
  let release!: () => void;
  const waiting = new Promise<void>(resolve => { release = resolve; });
  const firstProvider = provider();
  const secondProvider = provider({ async create(head) { secondProvider.calls.push(`create:${head}`); return { ...admitted, path: "/tmp/managed-workspace-2" }; } });
  const first = new ManagedExecutionWorkspaceLifecycle({ provider: firstProvider, authority: authority() });
  const second = new ManagedExecutionWorkspaceLifecycle({ provider: secondProvider, authority: authority() });
  const running = first.run(runBinding, async () => { await waiting; return "first"; });
  await new Promise(resolve => setImmediate(resolve));
  await assert.rejects(() => second.run(runBinding, async () => "second"), /MANAGED_WORKSPACE_OVERLAP/);
  release();
  assert.equal(await running, "first");
  assert.equal(secondProvider.calls.at(-1), "dispose:/tmp/managed-workspace-2");
});

test("canonical execution paths are rejected before authority or disposal", async () => {
  let disposed = false;
  const worktree = provider({
    async create(head) { return { path: "/repo/canonical", canonicalPath: "/repo/canonical", baselineHead: head }; },
    async dispose() { disposed = true; },
  });
  await assert.rejects(() => new ManagedExecutionWorkspaceLifecycle({ provider: worktree, authority: authority() }).run(runBinding, async () => undefined), /canonical repository cannot be an execution workspace/);
  assert.equal(disposed, false);
});

test("advanced or dirty workspaces remain for explicit custody handoff", async () => {
  let reads = 0;
  let disposed = false;
  const worktree = provider({
    async readHead() { reads += 1; return reads === 1 ? expectedHead : "candidate-head"; },
    async dispose() { disposed = true; },
  });
  await assert.rejects(() => new ManagedExecutionWorkspaceLifecycle({ provider: worktree, authority: authority() }).run(runBinding, async () => "committed"), /MANAGED_WORKSPACE_HEAD_ADVANCED/);
  assert.equal(disposed, false);
});

test("canonical drift during execution fails closed and preserves the isolated workspace", async () => {
  let canonicalReads = 0;
  let disposed = false;
  const worktree = provider({
    async readChangedPathSnapshots(path) {
      if (path === admitted.canonicalPath) {
        canonicalReads += 1;
        return canonicalReads === 1 ? [{ path: "foreign/live-writer.ts", digest: "before" }] : [{ path: "foreign/live-writer.ts", digest: "after" }];
      }
      return [];
    },
    async dispose() { disposed = true; },
  });
  await assert.rejects(() => new ManagedExecutionWorkspaceLifecycle({ provider: worktree, authority: authority() }).run(runBinding, async () => "result"), /MANAGED_CANONICAL_OVERLAP/);
  assert.equal(disposed, false);
});

test("same canonical dirty path changing bytes fails closed even when its path set is unchanged", async () => {
  let canonicalReads = 0;
  let disposed = false;
  const worktree = provider({
    async readChangedPathSnapshots(path) {
      if (path === admitted.canonicalPath) {
        canonicalReads += 1;
        return [{ path: "foreign/live-writer.ts", digest: canonicalReads === 1 ? "sha-before" : "sha-after" }];
      }
      return [];
    },
    async dispose() { disposed = true; },
  });
  await assert.rejects(
    () => new ManagedExecutionWorkspaceLifecycle({ provider: worktree, authority: authority() }).run(runBinding, async () => "result"),
    /MANAGED_CANONICAL_OVERLAP/,
  );
  assert.equal(disposed, false);
});

test("missing canonical digest readback fails closed before invoking the callback", async () => {
  const worktree = provider({ readChangedPathSnapshots: undefined as never });
  let callbackCalled = false;
  await assert.rejects(
    () => new ManagedExecutionWorkspaceLifecycle({ provider: worktree, authority: authority() }).run(runBinding, async () => { callbackCalled = true; return undefined; }),
    /MANAGED_CANONICAL_DIGEST_READBACK_REQUIRED/,
  );
  assert.equal(callbackCalled, false);
});
