import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdir, mkdtemp, realpath, rm, stat } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { computePayloadDigest } from "@planloop/shared-contracts";
import {
  CodexExecutionHost,
  FailClosedAdmission,
  FileExecutionRunRecoveryStoreV1,
  executionRunRecoveryRequestedPathsDigestV1,
  ManagedExecutionWorkspaceLifecycle,
  type IsolatedWorkspace,
  type IsolatedWorkspaceProvider,
  type ManagedExecutionAuthorityPort,
  type ManagedExecutionRunBinding,
  type CodexAppServerTransport,
  type JsonRpcMessage,
  type ExecutionRunRecoveryIdentityV1,
  type ExecutionRunRecoveryRecordV1,
  type ExecutorProcessIdentityV1,
} from "../src/index.js";
import {
  RepositoryWorktreeCustodyInventory,
  type WorktreeInventoryCommandRunner,
} from "../src/worktreeCustodyInventory.js";

const expectedHead = "a".repeat(40);
const recoveryWorkspacePathDigest = "f".repeat(64);
const admitted: IsolatedWorkspace = {
  path: "/tmp/managed-workspace",
  canonicalPath: "/repo/canonical",
  baselineHead: expectedHead,
};

function localProcessIdentity(): import("../src/localProcessRecoverySafety.js").LocalExecutorProcessIdentityV1 {
  const payload = {
    schemaVersion: 1 as const,
    pid: 1234,
    processGroupId: 1234,
    leaderStartTime: "Sat Nov 14 00:00:00 2026",
    hostBootId: "boot-id-1",
    workspacePathDigest: recoveryWorkspacePathDigest,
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

test("managed lifecycle carries a sanitized Companion V2 inventory tied to the exact writer identity", async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), "planloop-managed-inventory-v2-"));
  const canonical = path.join(root, "repo");
  const writer = path.join(root, "writer");
  await mkdir(canonical);
  await mkdir(writer);
  try {
    const writerStatus = Buffer.from(" M src/file.ts\u0000", "utf8");
    const statusCwds: string[] = [];
    const listOutput = [
      `worktree ${canonical}\u0000HEAD ${expectedHead}\u0000branch refs/heads/main\u0000`,
      `worktree ${writer}\u0000HEAD ${expectedHead}\u0000branch refs/heads/codex/planloop-run-terminal-v2\u0000`,
    ].join("\u0000");
    const inventoryRunner: WorktreeInventoryCommandRunner = async (args, cwd) => {
      if (args[0] === "worktree" && args[1] === "list") {
        return { stdout: listOutput, stdoutBytes: Buffer.from(listOutput, "utf8"), stderr: "", exitCode: 0, truncated: false };
      }
      if (args.includes("status")) {
        assert.deepEqual(args.slice(0, 7), [
          "--no-pager", "--no-optional-locks", "--no-lazy-fetch",
          "-c", "core.fsmonitor=false", "-c", "diff.autoRefreshIndex=false",
        ]);
        statusCwds.push(cwd);
        const stdoutBytes = path.resolve(cwd) === path.resolve(writer) ? writerStatus : Buffer.alloc(0);
        return { stdout: stdoutBytes.toString("utf8"), stdoutBytes, stderr: "", exitCode: 0, truncated: false };
      }
      return { stdout: "", stdoutBytes: Buffer.alloc(0), stderr: "", exitCode: 0, truncated: false };
    };
    const pathIdentity = async (value: string) => {
      const canonicalPath = await realpath(value);
      const metadata = await stat(canonicalPath, { bigint: true });
      return {
        pathDigest: createHash("sha256").update(canonicalPath, "utf8").digest("hex"),
        device: String(metadata.dev),
        inode: String(metadata.ino),
      };
    };
    const workspace = { path: writer, canonicalPath: canonical, baselineHead: expectedHead, branchRef: "codex/planloop-run-terminal-v2" };
    let changedPathReadCount = 0;
    const worktree = provider({
      async create() { return workspace; },
      async createNamed() { return workspace; },
      async readHead() { return expectedHead; },
      async readBranch() { return workspace.branchRef ?? null; },
      async readWorktreeStatusDigest() { return "a".repeat(64); },
      async readIndexState() { return "CONTAMINATED"; },
      async readWorkspaceIdentity(value) { return pathIdentity(value); },
      async readChangedPaths() {
        changedPathReadCount += 1;
        return changedPathReadCount === 1 ? [] : ["src/file.ts"];
      },
    });
    const binding: ManagedExecutionRunBinding = {
      ...runBinding,
      goalId: "66666666-6666-4666-8666-666666666666",
      expectedBranch: workspace.branchRef,
      branchRef: workspace.branchRef,
      writerLeaseScope: {
        executionRunId: runBinding.execution.executionRunId,
        leaseId: runBinding.execution.leaseId,
        repositoryBindingId: runBinding.repositoryBindingId,
        expectedHead,
        scopeDigest: "b".repeat(64),
        allowedRelativePaths: ["src"],
      },
    };
    const evidence: Array<import("../src/managedExecutionWorkspace.js").VerifiedWriterLeaseTerminalEvidence> = [];
    const lifecycle = new ManagedExecutionWorkspaceLifecycle({
      provider: worktree,
      authority: authority(),
      worktreeInventory: () => new RepositoryWorktreeCustodyInventory(inventoryRunner),
    });

    const result = await lifecycle.run(binding, async () => "done", item => { evidence.push(item); });
    assert.equal(result, "done");
    assert.equal(evidence.length, 1);
    const terminal = evidence[0];
    assert.equal(terminal.companionInventoryStatus, "PASS");
    assert.equal(terminal.companionInventory?.status, "PASS");
    assert.equal(terminal.companionInventory?.completeness, "COMPLETE");
    assert.equal(Object.prototype.hasOwnProperty.call(terminal.companionInventory, "repositoryPath"), false);
    const writerIdentity = terminal.workspaceObservation.workspaceIdentity;
    assert.ok(writerIdentity);
    const writerItem = terminal.companionInventory?.worktrees.find(item =>
      item.canonicalPathDigest === writerIdentity.pathDigest && item.device === writerIdentity.device && item.inode === writerIdentity.inode,
    );
    assert.ok(writerItem);
    assert.equal(Object.prototype.hasOwnProperty.call(writerItem, "path"), false);
    assert.equal(Object.prototype.hasOwnProperty.call(writerItem, "statusError"), false);
    assert.equal(writerItem.rawStatusDigest, createHash("sha256").update(writerStatus).digest("hex"), JSON.stringify({ writer, writerIdentity, writerItem, statusCwds }));
    assert.deepEqual(writerItem.changedPaths, ["src/file.ts"]);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("managed lifecycle reattaches an exact retained Run/worktree/Thread only after Supervisor safety readback", async () => {
  const directory = await import("node:fs/promises").then(fs => fs.mkdtemp(path.join(os.tmpdir(), "planloop-recovery-lifecycle-")));
  try {
    const store = new FileExecutionRunRecoveryStoreV1(directory);
    const scopeDigest = "c".repeat(64);
    const recoveryIdentity: ExecutionRunRecoveryIdentityV1 = {
      goalId: "goal-1",
      goalVersionId: "goal-managed",
      jobId: "job-1",
      executionRunId: "run-1",
      repositoryId: "repo-1",
      repositoryBindingId: "repo-managed",
      deviceId: "device-1",
      sessionId: "session-1",
      authorityRevision: 3,
      leaseId: "lease-managed",
      leaseEpoch: 1,
      fencingToken: 1,
      expectedHead,
      scopeDigest,
      allowedPathsDigest: computePayloadDigest(["src/file.ts"]),
      requestedPaths: ["src/file.ts"],
      requestedPathsDigest: executionRunRecoveryRequestedPathsDigestV1(["src/file.ts"]),
    };
    const executor: ExecutorProcessIdentityV1 = {
      contractVersion: 1,
      pid: 1234,
      processGroupId: 1234,
      processStartIdentityDigest: "a".repeat(64),
      processGroupIdentityDigest: "b".repeat(64),
      hostBootId: "boot-1",
      supervisorId: "supervisor-1",
      attestationDigest: "d".repeat(64),
      observedAt: new Date().toISOString(),
    };
    const localProcess = localProcessIdentity();
    let changedPaths: readonly string[] = [];
    const worktree = provider({
      async createNamed(head, branchRef) { return { ...admitted, baselineHead: head, branchRef }; },
      async resumeNamed(savedPath, head, branchRef) {
        worktree.calls.push(`resumeNamed:${savedPath}:${branchRef}`);
        return { ...admitted, path: savedPath, baselineHead: head, branchRef };
      },
      async readChangedPaths(path) { return path === admitted.canonicalPath ? [] : changedPaths; },
      async readBranch() { return "main"; },
      async readWorktreeStatusDigest() { return "e".repeat(64); },
      async readWorkspaceIdentity() { return { pathDigest: recoveryWorkspacePathDigest, device: "1", inode: "2" }; },
    });
    const binding: ManagedExecutionRunBinding = {
      ...runBinding,
      engineeringExecutionJobId: "job-1",
      execution: { ...runBinding.execution, executionRunId: "run-1" },
      branchRef: "main",
      recoveryIdentity,
      writerLeaseScope: {
        executionRunId: "run-1",
        leaseId: runBinding.execution.leaseId,
        repositoryBindingId: runBinding.repositoryBindingId,
        expectedHead,
        scopeDigest,
        allowedRelativePaths: ["src/file.ts"],
      },
    };
    const lifecycle = new ManagedExecutionWorkspaceLifecycle({
      provider: worktree,
      authority: authority(),
      recoveryStore: store,
      recoverySafetyVerifier: async saved => saved.process?.processGroupIdentityDigest === executor.processGroupIdentityDigest
        && saved.localProcess?.identityDigest === localProcess.identityDigest
        ? "SAFE_TO_RESUME"
        : "NOT_PROVEN",
    });

    await lifecycle.run(binding, async context => {
      assert.equal(context.resumedFromRecovery, false);
      const record = await context.recoveryStore!.write({
        ...context.recoveryRecord!,
        revision: context.recoveryRecord!.revision + 1,
        phase: "THREAD_STARTING",
        threadId: "thread-run-1",
        process: executor,
        localProcess,
        updatedAt: new Date().toISOString(),
      });
      const startingTurn = await context.recoveryStore!.write({
        ...record,
        revision: record.revision + 1,
        phase: "TURN_STARTING",
        updatedAt: new Date().toISOString(),
      });
      const activeTurn = await context.recoveryStore!.write({
        ...startingTurn,
        revision: startingTurn.revision + 1,
        phase: "TURN_ACTIVE",
        turnId: "turn-run-1",
        updatedAt: new Date().toISOString(),
      });
      await context.recoveryStore!.write({
        ...activeTurn,
        revision: activeTurn.revision + 1,
        phase: "TURN_INTERRUPTED",
        updatedAt: new Date().toISOString(),
      });
      assert.equal(record.identity.executionRunId, "run-1");
      changedPaths = ["src/file.ts"];
    });

    const exactRecoveryRecord = await store.read("run-1");
    assert.ok(exactRecoveryRecord);
    const changedRecoveryDigest = exactRecoveryRecord.recordDigest === "a".repeat(64) ? "b".repeat(64) : "a".repeat(64);
    await assert.rejects(
      lifecycle.run({
        ...binding,
        expectedRecoveryRecordDigest: changedRecoveryDigest,
      }, async () => assert.fail("a changed journal must not enter the Writer")),
      /MANAGED_RECOVERY_RECORD_CHANGED_OR_MISSING/u,
    );
    assert.equal(worktree.calls.some(call => call.startsWith("resumeNamed:")), false);
    await lifecycle.run({ ...binding, expectedRecoveryRecordDigest: exactRecoveryRecord.recordDigest }, async context => {
      assert.equal(context.resumedFromRecovery, true);
      assert.equal(context.repositoryPath, admitted.path);
      assert.equal(context.recoveryRecord?.threadId, "thread-run-1");
      assert.deepEqual(changedPaths, ["src/file.ts"]);
    });
    assert.equal(worktree.calls.some(call => call.startsWith("resumeNamed:")), true);
  } finally {
    await import("node:fs/promises").then(fs => fs.rm(directory, { recursive: true, force: true }));
  }
});

test("an interrupted PROCESS_STARTING checkpoint without saved process identity blocks a second Writer", async () => {
  const scopeDigest = "c".repeat(64);
  const recoveryIdentity: ExecutionRunRecoveryIdentityV1 = {
    goalId: "goal-1", goalVersionId: "goal-managed", jobId: "job-1", executionRunId: "run-managed",
    repositoryId: "repo-1", repositoryBindingId: "repo-managed", deviceId: "device-1", sessionId: "session-1",
    authorityRevision: 3, leaseId: "lease-managed", leaseEpoch: 1, fencingToken: 1, expectedHead,
    scopeDigest, allowedPathsDigest: computePayloadDigest(["src/file.ts"]),
    requestedPaths: ["src/file.ts"], requestedPathsDigest: executionRunRecoveryRequestedPathsDigestV1(["src/file.ts"]),
  };
  const record: ExecutionRunRecoveryRecordV1 = {
    schemaVersion: 1,
    revision: 2,
    phase: "PROCESS_STARTING",
    recoveryOriginPhase: null,
    identity: recoveryIdentity,
    workspace: {
      canonicalRepositoryPath: admitted.canonicalPath,
      workspacePath: admitted.path,
      branchRef: "main",
      baselineHead: expectedHead,
      currentHead: expectedHead,
      workspacePathDigest: recoveryWorkspacePathDigest,
      filesystemDeviceId: "1",
      filesystemInode: "2",
      baselineStatusDigest: "e".repeat(64),
      currentStatusDigest: "e".repeat(64),
    },
    threadId: null,
    turnId: null,
    process: null,
    localProcess: null,
    updatedAt: new Date().toISOString(),
    recordDigest: "a".repeat(64),
  };
  const calls: string[] = [];
  const recoveryStore = {
    async acquireWriterLock() { calls.push("lock"); return async () => { calls.push("unlock"); }; },
    async read() { return record; },
    async write() { throw new Error("must not mutate an unproven startup checkpoint"); },
  } as unknown as FileExecutionRunRecoveryStoreV1;
  const worktree = provider({
    async resumeNamed() { calls.push("resumeNamed"); return { ...admitted, branchRef: "main" }; },
  });
  const binding: ManagedExecutionRunBinding = {
    ...runBinding,
    engineeringExecutionJobId: "job-1",
    recoveryIdentity,
    branchRef: "main",
    writerLeaseScope: {
      executionRunId: runBinding.execution.executionRunId,
      leaseId: runBinding.execution.leaseId,
      repositoryBindingId: runBinding.repositoryBindingId,
      expectedHead,
      scopeDigest,
      allowedRelativePaths: ["src/file.ts"],
    },
  };
  let callbackCalled = false;
  const lifecycle = new ManagedExecutionWorkspaceLifecycle({ provider: worktree, authority: authority(), recoveryStore });

  await assert.rejects(
    () => lifecycle.run(binding, async () => { callbackCalled = true; }),
    /MANAGED_RECOVERY_PROCESS_IDENTITY_NOT_PROVEN/,
  );

  assert.equal(callbackCalled, false);
  assert.deepEqual(calls, ["lock", "unlock"]);
  assert.equal(worktree.calls.some(call => call.startsWith("resumeNamed:")), false);
});

test("TURN_FINISHED_AWAITING_CLOUD recovery reattaches only after process proof and preserves the saved terminal facts", async () => {
  const directory = await import("node:fs/promises").then(fs => fs.mkdtemp(path.join(os.tmpdir(), "planloop-terminal-pending-recovery-")));
  try {
    const store = new FileExecutionRunRecoveryStoreV1(directory);
    const scopeDigest = "c".repeat(64);
    const recoveryIdentity: ExecutionRunRecoveryIdentityV1 = {
      goalId: "goal-1", goalVersionId: "goal-managed", jobId: "job-1", executionRunId: "run-1",
      repositoryId: "repo-1", repositoryBindingId: "repo-managed", deviceId: "device-1", sessionId: "session-1",
      authorityRevision: 3, leaseId: "lease-managed", leaseEpoch: 1, fencingToken: 1, expectedHead,
      scopeDigest, allowedPathsDigest: computePayloadDigest(["src/file.ts"]),
      requestedPaths: ["src/file.ts"], requestedPathsDigest: executionRunRecoveryRequestedPathsDigestV1(["src/file.ts"]),
    };
    const localProcess = localProcessIdentity();
    const terminalProof = {
      threadId: "thread-terminal-pending",
      turnId: "turn-terminal-pending",
      status: "completed" as const,
      testSummary: "Observed 1 test command completion(s): 1 exit 0, 0 non-zero or failed, 0 without an exit code.",
      buildSummary: null,
      candidateContentDigest: null,
      terminalEvidence: {
        canonicalHead: expectedHead,
        changedPaths: ["src/file.ts"],
        workspaceObservation: {
          branchRef: "main",
          worktreeStatusDigest: "e".repeat(64),
          worktreeState: "DIRTY" as const,
          indexState: "EMPTY" as const,
          currentHead: expectedHead,
          workspaceIdentity: { pathDigest: recoveryWorkspacePathDigest, device: "1", inode: "2" },
        },
      },
    };
    await store.write({
      revision: 1,
      phase: "TURN_FINISHED_AWAITING_CLOUD",
      recoveryOriginPhase: null,
      identity: recoveryIdentity,
      workspace: {
        canonicalRepositoryPath: admitted.canonicalPath,
        workspacePath: admitted.path,
        branchRef: "main",
        baselineHead: expectedHead,
        currentHead: expectedHead,
        workspacePathDigest: recoveryWorkspacePathDigest,
        filesystemDeviceId: "1",
        filesystemInode: "2",
        baselineStatusDigest: "e".repeat(64),
        currentStatusDigest: "e".repeat(64),
      },
      threadId: terminalProof.threadId,
      turnId: terminalProof.turnId,
      process: null,
      localProcess,
      pendingTerminalProof: terminalProof,
      updatedAt: new Date().toISOString(),
    });
    const changedPaths = ["src/file.ts"];
    const worktree = provider({
      async resumeNamed(savedPath, head, branchRef) {
        worktree.calls.push(`resumeNamed:${savedPath}:${branchRef}`);
        return { ...admitted, path: savedPath, baselineHead: head, branchRef };
      },
      async readChangedPaths(pathValue) { return pathValue === admitted.canonicalPath ? [] : changedPaths; },
      async readWorkspaceIdentity() { return { pathDigest: recoveryWorkspacePathDigest, device: "1", inode: "2" }; },
      async readWorktreeStatusDigest() { return "e".repeat(64); },
    });
    const binding: ManagedExecutionRunBinding = {
      ...runBinding,
      engineeringExecutionJobId: "job-1",
      execution: { ...runBinding.execution, executionRunId: "run-1" },
      branchRef: "main",
      recoveryIdentity,
      writerLeaseScope: {
        executionRunId: "run-1", leaseId: "lease-managed", repositoryBindingId: "repo-managed",
        expectedHead, scopeDigest, allowedRelativePaths: ["src/file.ts"],
      },
    };
    const lifecycle = new ManagedExecutionWorkspaceLifecycle({
      provider: worktree,
      authority: authority(),
      recoveryStore: store,
      recoverySafetyVerifier: async record => record.localProcess ? "SAFE_TO_RESUME" : "NOT_PROVEN",
    });

    await lifecycle.run(binding, async context => {
      assert.equal(context.resumedFromRecovery, true);
      assert.equal(context.recoveryRecord?.phase, "RECOVERY_APPROVED");
      assert.equal(context.recoveryRecord?.recoveryOriginPhase, "TURN_FINISHED_AWAITING_CLOUD");
      assert.deepEqual(context.recoveryRecord?.pendingTerminalProof, terminalProof);
      assert.equal(context.recoveryRecord?.threadId, terminalProof.threadId);
      assert.equal(context.recoveryRecord?.turnId, terminalProof.turnId);
    });

    assert.equal(worktree.calls.some(call => call.startsWith("resumeNamed:")), true);
    assert.deepEqual((await store.read("run-1"))?.pendingTerminalProof, terminalProof);
  } finally {
    await import("node:fs/promises").then(fs => fs.rm(directory, { recursive: true, force: true }));
  }
});

test("persistent recovery store, retained worktree and Host resume continue the same Run and Thread", async () => {
  const directory = await import("node:fs/promises").then(fs => fs.mkdtemp(path.join(os.tmpdir(), "planloop-run-thread-recovery-integration-")));
  try {
    const store = new FileExecutionRunRecoveryStoreV1(directory);
    const scopeDigest = "c".repeat(64);
    const recoveryIdentity: ExecutionRunRecoveryIdentityV1 = {
      goalId: "goal-1", goalVersionId: "goal-managed", jobId: "job-1", executionRunId: "run-1",
      repositoryId: "repo-1", repositoryBindingId: "repo-managed", deviceId: "device-1", sessionId: "session-1",
      authorityRevision: 3, leaseId: "lease-managed", leaseEpoch: 1, fencingToken: 1, expectedHead,
      scopeDigest, allowedPathsDigest: computePayloadDigest(["src/file.ts"]),
      requestedPaths: ["src/file.ts"], requestedPathsDigest: executionRunRecoveryRequestedPathsDigestV1(["src/file.ts"]),
    };
    const changedPaths: string[] = [];
    const worktree = provider({
      async createNamed(head, branchRef) { return { ...admitted, baselineHead: head, branchRef }; },
      async resumeNamed(savedPath, head, branchRef) {
        worktree.calls.push(`resumeNamed:${savedPath}:${branchRef}`);
        return { ...admitted, path: savedPath, baselineHead: head, branchRef };
      },
      async readChangedPaths(path) { return path === admitted.canonicalPath ? [] : changedPaths; },
      async readWorkspaceIdentity() { return { pathDigest: recoveryWorkspacePathDigest, device: "1", inode: "2" }; },
      async readWorktreeStatusDigest() { return "e".repeat(64); },
    });
    const binding: ManagedExecutionRunBinding = {
      ...runBinding,
      engineeringExecutionJobId: "job-1",
      execution: { ...runBinding.execution, executionRunId: "run-1" },
      branchRef: "main",
      recoveryIdentity,
      writerLeaseScope: {
        executionRunId: "run-1", leaseId: "lease-managed", repositoryBindingId: "repo-managed",
        expectedHead, scopeDigest, allowedRelativePaths: ["src/file.ts"],
      },
    };
    const hostBinding = {
      goalVersionId: "goal-managed",
      repositoryBindingId: "repo-managed",
      executionRunId: "run-1",
      expectedHead,
      leaseId: "lease-managed",
      epoch: 1,
      fencingToken: 1,
    };
    const serverState: { threadId: string | null; turns: Array<{ id: string; status: string }>; nextTurn: number } = {
      threadId: null,
      turns: [],
      nextTurn: 1,
    };
    const firstProcessIdentity = localProcessIdentity();
    const secondProcessIdentity = localProcessIdentity();
    class RecoveryTransport implements CodexAppServerTransport {
      readonly requests: Array<{ method: string; params: Record<string, unknown> }> = [];
      private readonly notifications = new Set<(message: JsonRpcMessage) => void>();
      private readonly exits = new Set<(code: number | null, signal: NodeJS.Signals | null) => void>();
      constructor(private readonly localIdentity: ReturnType<typeof localProcessIdentity>) {}
      async start(afterSpawn?: () => Promise<void>): Promise<void> { await afterSpawn?.(); }
      async readLocalExecutorProcessIdentity() { return this.localIdentity; }
      async request(method: string, params: Record<string, unknown>): Promise<JsonRpcMessage> {
        this.requests.push({ method, params });
        if (method === "thread/start") {
          serverState.threadId = "thread-persisted-run-1";
          serverState.turns = [];
          return { thread: { id: serverState.threadId, status: "idle", turns: [] } };
        }
        if (method === "thread/resume") {
          assert.equal(params.threadId, serverState.threadId);
          return { thread: { id: serverState.threadId, status: "idle", turns: serverState.turns.map(turn => ({ ...turn })) } };
        }
        if (method === "turn/start") {
          const turn = { id: `turn-${serverState.nextTurn++}`, status: "inProgress" };
          serverState.turns.push(turn);
          return { turn: { ...turn } };
        }
        throw new Error(`unexpected recovery RPC ${method}`);
      }
      notify(): void { /* no notifications are needed for this recovery-boundary test */ }
      onNotification(handler: (message: JsonRpcMessage) => void): () => void { this.notifications.add(handler); return () => this.notifications.delete(handler); }
      onExit(handler: (code: number | null, signal: NodeJS.Signals | null) => void): () => void { this.exits.add(handler); return () => this.exits.delete(handler); }
      close(): void { /* temporary transport */ }
      async shutdown(): Promise<void> { /* temporary transport */ }
    }
    const lifecycle = new ManagedExecutionWorkspaceLifecycle({
      provider: worktree,
      authority: authority(),
      recoveryStore: store,
      recoverySafetyVerifier: async record => record.localProcess ? "SAFE_TO_RESUME" : "NOT_PROVEN",
    });

    await assert.rejects(() => lifecycle.run(binding, async context => {
      const firstHost = new CodexExecutionHost({
        binding: hostBinding,
        repository: context.authorityReadback.repository,
        lease: context.lease,
        transport: new RecoveryTransport(firstProcessIdentity),
        admission: new FailClosedAdmission(),
        repositoryPath: context.repositoryPath,
        requireIsolatedWorkspace: true,
        isolatedWorkspace: { path: context.repositoryPath, canonicalPath: context.canonicalPath, baselineHead: expectedHead },
        executionRecovery: { store, record: context.recoveryRecord! },
      });
      await firstHost.start();
      await firstHost.startTurn([{ type: "text", text: "Write the first checkpoint." }]);
      changedPaths.push("src/file.ts");
      serverState.turns.at(-1)!.status = "interrupted";
      await firstHost.close();
      throw new Error("simulated Companion process interruption after durable Run/Thread/Worktree checkpoint");
    }), /simulated Companion process interruption/);

    const afterInterruption = await store.read("run-1");
    assert.equal(afterInterruption?.phase, "TURN_ACTIVE");
    assert.equal(afterInterruption?.threadId, "thread-persisted-run-1");
    assert.equal(afterInterruption?.turnId, "turn-1");
    assert.deepEqual(changedPaths, ["src/file.ts"]);

    const resumedTurnId = await lifecycle.run(binding, async context => {
      assert.equal(context.resumedFromRecovery, true);
      assert.equal(context.repositoryPath, admitted.path);
      assert.deepEqual(changedPaths, ["src/file.ts"]);
      const resumeTransport = new RecoveryTransport(secondProcessIdentity);
      const resumedHost = new CodexExecutionHost({
        binding: hostBinding,
        resumeThreadId: context.recoveryRecord?.threadId ?? undefined,
        repository: context.authorityReadback.repository,
        lease: context.lease,
        transport: resumeTransport,
        admission: new FailClosedAdmission(),
        repositoryPath: context.repositoryPath,
        requireIsolatedWorkspace: true,
        isolatedWorkspace: { path: context.repositoryPath, canonicalPath: context.canonicalPath, baselineHead: expectedHead },
        executionRecovery: { store, record: context.recoveryRecord! },
      });
      await resumedHost.start();
      assert.equal(resumedHost.currentBinding.threadId, "thread-persisted-run-1");
      assert.equal((await store.read("run-1"))?.phase, "TURN_INTERRUPTED");
      const turnId = await resumedHost.startTurn([{ type: "text", text: "Continue the same Run from its retained checkpoint." }]);
      assert.equal(turnId, "turn-2");
      assert.equal(resumeTransport.requests[0]?.method, "thread/resume");
      assert.equal(resumeTransport.requests[1]?.params.threadId, "thread-persisted-run-1");
      await resumedHost.close();
      return turnId;
    });

    assert.equal(resumedTurnId, "turn-2");
    assert.equal((await store.read("run-1"))?.phase, "TURN_ACTIVE");
    assert.equal(worktree.calls.some(call => call.startsWith("resumeNamed:")), true);
  } finally {
    await import("node:fs/promises").then(fs => fs.rm(directory, { recursive: true, force: true }));
  }
});

test("recovery discards only a pre-turn Thread that Codex did not persist and reuses its exact worktree", async () => {
  const directory = await import("node:fs/promises").then(fs => fs.mkdtemp(path.join(os.tmpdir(), "planloop-empty-thread-recovery-")));
  try {
    const store = new FileExecutionRunRecoveryStoreV1(directory);
    const scopeDigest = "c".repeat(64);
    const recoveryIdentity: ExecutionRunRecoveryIdentityV1 = {
      goalId: "goal-1", goalVersionId: "goal-managed", jobId: "job-1", executionRunId: "run-1",
      repositoryId: "repo-1", repositoryBindingId: "repo-managed", deviceId: "device-1", sessionId: "session-1",
      authorityRevision: 3, leaseId: "lease-managed", leaseEpoch: 1, fencingToken: 1, expectedHead,
      scopeDigest, allowedPathsDigest: computePayloadDigest(["src/file.ts"]),
      requestedPaths: ["src/file.ts"], requestedPathsDigest: executionRunRecoveryRequestedPathsDigestV1(["src/file.ts"]),
    };
    await store.write({
      revision: 1,
      phase: "THREAD_STARTING",
      recoveryOriginPhase: null,
      identity: recoveryIdentity,
      workspace: {
        canonicalRepositoryPath: admitted.canonicalPath,
        workspacePath: admitted.path,
        branchRef: "main",
        baselineHead: expectedHead,
        currentHead: expectedHead,
        workspacePathDigest: recoveryWorkspacePathDigest,
        filesystemDeviceId: "1",
        filesystemInode: "2",
        baselineStatusDigest: "e".repeat(64),
        currentStatusDigest: "e".repeat(64),
      },
      threadId: "empty-unpersisted-thread",
      turnId: null,
      process: null,
      localProcess: localProcessIdentity(),
      updatedAt: new Date().toISOString(),
    });
    const worktree = provider({
      async resumeNamed(savedPath, head, branchRef) {
        worktree.calls.push(`resumeNamed:${savedPath}:${branchRef}`);
        return { ...admitted, path: savedPath, baselineHead: head, branchRef };
      },
      async readWorkspaceIdentity() { return { pathDigest: recoveryWorkspacePathDigest, device: "1", inode: "2" }; },
      async readWorktreeStatusDigest() { return "e".repeat(64); },
    });
    const binding: ManagedExecutionRunBinding = {
      ...runBinding,
      engineeringExecutionJobId: "job-1",
      execution: { ...runBinding.execution, executionRunId: "run-1" },
      branchRef: "main",
      recoveryIdentity,
      writerLeaseScope: {
        executionRunId: "run-1", leaseId: "lease-managed", repositoryBindingId: "repo-managed",
        expectedHead, scopeDigest, allowedRelativePaths: ["src/file.ts"],
      },
    };
    const lifecycle = new ManagedExecutionWorkspaceLifecycle({
      provider: worktree,
      authority: authority(),
      recoveryStore: store,
      recoverySafetyVerifier: async () => "SAFE_TO_RESUME",
    });

    await lifecycle.run(binding, async context => {
      assert.equal(context.resumedFromRecovery, true);
      assert.equal(context.recoveryRecord?.phase, "RECOVERY_APPROVED");
      assert.equal(context.recoveryRecord?.recoveryOriginPhase, "THREAD_STARTING");
      assert.equal(context.recoveryRecord?.threadId, null);
      assert.equal(context.repositoryPath, admitted.path);
    });
    assert.equal(worktree.calls.some(call => call.startsWith("resumeNamed:")), true);
  } finally {
    await import("node:fs/promises").then(fs => fs.rm(directory, { recursive: true, force: true }));
  }
});

test("managed lifecycle refuses a saved Thread when previous process termination is unproven", async () => {
  const directory = await import("node:fs/promises").then(fs => fs.mkdtemp(path.join(os.tmpdir(), "planloop-recovery-block-")));
  try {
    const store = new FileExecutionRunRecoveryStoreV1(directory);
    const scopeDigest = "c".repeat(64);
    const recoveryIdentity: ExecutionRunRecoveryIdentityV1 = {
      goalId: "goal-1", goalVersionId: "goal-managed", jobId: "job-1", executionRunId: "run-1",
      repositoryId: "repo-1", repositoryBindingId: "repo-managed", deviceId: "device-1", sessionId: "session-1",
      authorityRevision: 3, leaseId: "lease-managed", leaseEpoch: 1, fencingToken: 1, expectedHead,
      scopeDigest, allowedPathsDigest: computePayloadDigest(["src/file.ts"]),
      requestedPaths: ["src/file.ts"], requestedPathsDigest: executionRunRecoveryRequestedPathsDigestV1(["src/file.ts"]),
    };
    const workspaceIdentity = { pathDigest: "f".repeat(64), device: "1", inode: "2" };
    await store.write({
      revision: 1,
      phase: "THREAD_BOUND",
      recoveryOriginPhase: null,
      identity: recoveryIdentity,
      workspace: {
        canonicalRepositoryPath: admitted.canonicalPath,
        workspacePath: admitted.path,
        branchRef: "main",
        baselineHead: expectedHead,
        currentHead: expectedHead,
        workspacePathDigest: workspaceIdentity.pathDigest,
        filesystemDeviceId: workspaceIdentity.device,
        filesystemInode: workspaceIdentity.inode,
        baselineStatusDigest: "e".repeat(64),
        currentStatusDigest: "e".repeat(64),
      },
      threadId: "thread-run-1",
      turnId: null,
      process: null,
      localProcess: null,
      updatedAt: new Date().toISOString(),
    });
    const worktree = provider({ async createNamed(head, branchRef) { return { ...admitted, baselineHead: head, branchRef }; } });
    const binding: ManagedExecutionRunBinding = {
      ...runBinding,
      engineeringExecutionJobId: "job-1",
      execution: { ...runBinding.execution, executionRunId: "run-1" },
      branchRef: "main",
      recoveryIdentity,
      writerLeaseScope: {
        executionRunId: "run-1",
        leaseId: runBinding.execution.leaseId,
        repositoryBindingId: runBinding.repositoryBindingId,
        expectedHead,
        scopeDigest,
        allowedRelativePaths: ["src/file.ts"],
      },
    };
    const lifecycle = new ManagedExecutionWorkspaceLifecycle({ provider: worktree, authority: authority(), recoveryStore: store });
    let callbackCalled = false;
    await assert.rejects(
      () => lifecycle.run(binding, async () => { callbackCalled = true; }),
      /MANAGED_RECOVERY_PROCESS_IDENTITY_NOT_PROVEN/,
    );
    assert.equal(callbackCalled, false);
    assert.equal(worktree.calls.some(call => call.startsWith("resumeNamed:")), false);
  } finally {
    await import("node:fs/promises").then(fs => fs.rm(directory, { recursive: true, force: true }));
  }
});

test("recovery-only binding cannot create a worktree when its exact journal is missing", async () => {
  const directory = await import("node:fs/promises").then(fs => fs.mkdtemp(path.join(os.tmpdir(), "planloop-recovery-required-")));
  try {
    const store = new FileExecutionRunRecoveryStoreV1(directory);
    const scopeDigest = "c".repeat(64);
    const recoveryIdentity: ExecutionRunRecoveryIdentityV1 = {
      goalId: "goal-1", goalVersionId: "goal-managed", jobId: "job-1", executionRunId: "run-1",
      repositoryId: "repo-1", repositoryBindingId: "repo-managed", deviceId: "device-1", sessionId: "session-1",
      authorityRevision: 3, leaseId: "lease-managed", leaseEpoch: 1, fencingToken: 1, expectedHead,
      scopeDigest, allowedPathsDigest: computePayloadDigest(["src/file.ts"]),
      requestedPaths: ["src/file.ts"], requestedPathsDigest: executionRunRecoveryRequestedPathsDigestV1(["src/file.ts"]),
    };
    let creations = 0;
    const worktree = provider({
      async createNamed(head, branchRef) { creations += 1; return { ...admitted, baselineHead: head, branchRef }; },
    });
    const binding: ManagedExecutionRunBinding = {
      ...runBinding, engineeringExecutionJobId: "job-1", branchRef: "main",
      execution: { ...runBinding.execution, executionRunId: "run-1" },
      recoveryIdentity,
      expectedRecoveryRecordDigest: "a".repeat(64),
    };
    const lifecycle = new ManagedExecutionWorkspaceLifecycle({ provider: worktree, authority: authority(), recoveryStore: store });
    for (let attempt = 0; attempt < 2; attempt += 1) {
      await assert.rejects(lifecycle.run(binding, async () => assert.fail("Writer must stay stopped")), /MANAGED_RECOVERY_RECORD_CHANGED_OR_MISSING/u);
    }
    assert.equal(creations, 0);
    const release = await store.acquireWriterLock("run-1");
    await release();
  } finally {
    await import("node:fs/promises").then(fs => fs.rm(directory, { recursive: true, force: true }));
  }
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
