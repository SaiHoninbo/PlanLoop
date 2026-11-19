import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { FileExecutionRunRecoveryStoreV1, executionRunRecoveryRequestedPathsDigestV1, type ExecutionRunRecoveryIdentityV1, type ExecutionRunRecoveryPendingTerminalProofV1, type ExecutionRunRecoveryWorkspaceV1 } from "../src/index.js";
import type { ExecutorProcessIdentityV1 } from "../src/orphanDispositionEvidence.js";

const NOW = "2026-11-14T00:00:00.000Z";
const DIGEST = "a".repeat(64);

const identity: ExecutionRunRecoveryIdentityV1 = {
  goalId: "goal-1",
  goalVersionId: "goal-version-1",
  jobId: "job-1",
  executionRunId: "run-1",
  repositoryId: "repo-1",
  repositoryBindingId: "binding-1",
  deviceId: "device-1",
  sessionId: "session-1",
  authorityRevision: 3,
  leaseId: "lease-1",
  leaseEpoch: 4,
  fencingToken: 5,
  expectedHead: "b".repeat(40),
  scopeDigest: DIGEST,
  allowedPathsDigest: "c".repeat(64),
  requestedPaths: ["src/file.ts"],
  requestedPathsDigest: executionRunRecoveryRequestedPathsDigestV1(["src/file.ts"]),
};

const workspace: ExecutionRunRecoveryWorkspaceV1 = {
  canonicalRepositoryPath: "/private/tmp/planloop-recovery/repo",
  workspacePath: "/private/tmp/planloop-recovery/worktree",
  branchRef: "goal/m2c",
  baselineHead: identity.expectedHead,
  currentHead: identity.expectedHead,
  workspacePathDigest: "d".repeat(64),
  filesystemDeviceId: "1",
  filesystemInode: "2",
  baselineStatusDigest: "e".repeat(64),
  currentStatusDigest: "f".repeat(64),
};

const process: ExecutorProcessIdentityV1 = {
  contractVersion: 1,
  pid: 1234,
  processGroupId: 1234,
  processStartIdentityDigest: "1".repeat(64),
  processGroupIdentityDigest: "2".repeat(64),
  hostBootId: "boot-1",
  supervisorId: "supervisor-1",
  attestationDigest: "3".repeat(64),
  observedAt: NOW,
};

function draft(overrides: Partial<{
  revision: number;
  phase: "WORKSPACE_READY" | "PROCESS_STARTING" | "THREAD_STARTING" | "THREAD_BOUND" | "TURN_STARTING" | "TURN_ACTIVE" | "TURN_INTERRUPTED" | "TURN_FINISHED_AWAITING_CLOUD" | "RECOVERY_APPROVED" | "TERMINAL";
  recoveryOriginPhase: import("../src/executionRunRecoveryStore.js").ExecutionRunRecoveryPhaseV1 | null;
  identity: ExecutionRunRecoveryIdentityV1;
  threadId: string | null;
  turnId: string | null;
  process: ExecutorProcessIdentityV1 | null;
  workspace: ExecutionRunRecoveryWorkspaceV1;
  localProcess: import("../src/localProcessRecoverySafety.js").LocalExecutorProcessIdentityV1 | null;
  pendingTerminalProof: ExecutionRunRecoveryPendingTerminalProofV1 | null;
}> = {}) {
  return {
    revision: 1,
    phase: "WORKSPACE_READY" as const,
    recoveryOriginPhase: null,
    identity,
    workspace,
    threadId: null,
    turnId: null,
    process: null,
    localProcess: null,
    updatedAt: NOW,
    ...overrides,
  };
}

test("recovery record durably binds one Run to its worktree, Thread and executor identity", async () => {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), "planloop-run-recovery-"));
  try {
    const store = new FileExecutionRunRecoveryStoreV1(directory);
    await store.write(draft());
    const bound = await store.write(draft({
      revision: 2,
      phase: "THREAD_STARTING",
      threadId: "thread-1",
      process,
    }));

    const loaded = await store.read(identity.executionRunId);
    assert.equal(loaded?.recordDigest, bound.recordDigest);
    assert.equal(loaded?.identity.jobId, identity.jobId);
    assert.equal(loaded?.identity.executionRunId, identity.executionRunId);
    assert.equal(loaded?.workspace.workspacePath, workspace.workspacePath);
    assert.equal(loaded?.threadId, "thread-1");
    assert.equal(loaded?.process?.processGroupIdentityDigest, process.processGroupIdentityDigest);
    assert.equal((await fs.stat(path.join(directory, `${createHash("sha256").update(identity.executionRunId).digest("hex")}.json`))).mode & 0o077, 0);
  } finally {
    await fs.rm(directory, { recursive: true, force: true });
  }
});

test("recovery store rejects identity drift, stale revisions, tampering and nonterminal removal", async () => {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), "planloop-run-recovery-reject-"));
  try {
    const store = new FileExecutionRunRecoveryStoreV1(directory);
    await store.write(draft());
    await assert.rejects(() => store.write(draft({ revision: 3 })), /REVISION_CONFLICT/);
    await assert.rejects(() => store.write(draft({ revision: 2, identity: { ...identity, leaseId: "other-lease" } })), /IMMUTABLE_BINDING_CONFLICT/);
    await assert.rejects(() => store.removeTerminal(identity.executionRunId), /ACTIVE_RECORD_CANNOT_BE_REMOVED/);

    const loaded = await store.read(identity.executionRunId);
    assert.ok(loaded);
    const fileName = `${createHash("sha256").update(identity.executionRunId).digest("hex")}.json`;
    const filePath = path.join(directory, fileName);
    const tampered = JSON.parse(await fs.readFile(filePath, "utf8"));
    tampered.identity.leaseId = "forged-lease";
    await fs.writeFile(filePath, `${JSON.stringify(tampered)}\n`, { mode: 0o600 });
    await assert.rejects(() => store.read(identity.executionRunId), /RECORD_DIGEST_MISMATCH/);
  } finally {
    await fs.rm(directory, { recursive: true, force: true });
  }
});

test("terminal recovery record is immutable and can be retired", async () => {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), "planloop-run-recovery-terminal-"));
  try {
    const store = new FileExecutionRunRecoveryStoreV1(directory);
    await store.write(draft());
    await store.write(draft({ revision: 2, phase: "THREAD_STARTING", threadId: "thread-1", process }));
    await store.write(draft({ revision: 3, phase: "TURN_STARTING", threadId: "thread-1", process }));
    await store.write(draft({ revision: 4, phase: "TURN_ACTIVE", threadId: "thread-1", turnId: "turn-1", process }));
    await store.write(draft({ revision: 5, phase: "TURN_FINISHED_AWAITING_CLOUD", threadId: "thread-1", turnId: "turn-1", process }));
    await store.write(draft({ revision: 6, phase: "TERMINAL", threadId: "thread-1", turnId: "turn-1", process }));
    await assert.rejects(
      () => store.write(draft({ revision: 7, phase: "TURN_ACTIVE", threadId: "thread-1", turnId: "turn-2", process })),
      /IMMUTABLE_BINDING_CONFLICT/,
    );
    await store.removeTerminal(identity.executionRunId);
    assert.equal(await store.read(identity.executionRunId), null);
  } finally {
    await fs.rm(directory, { recursive: true, force: true });
  }
});

test("per-Run writer lock blocks a concurrent live Companion process and releases after completion", async () => {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), "planloop-run-writer-lock-"));
  try {
    const store = new FileExecutionRunRecoveryStoreV1(directory);
    const release = await store.acquireWriterLock(identity.executionRunId);
    await assert.rejects(
      () => store.acquireWriterLock(identity.executionRunId),
      /WRITER_LOCK_HELD_BY_LIVE_PROCESS/,
    );
    await release();
    const releaseAgain = await store.acquireWriterLock(identity.executionRunId);
    await releaseAgain();
  } finally {
    await fs.rm(directory, { recursive: true, force: true });
  }
});

test("PROCESS_STARTING is durably distinct from an untouched workspace before process identity is saved", async () => {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), "planloop-process-starting-"));
  try {
    const store = new FileExecutionRunRecoveryStoreV1(directory);
    const starting = await store.write(draft({ phase: "PROCESS_STARTING" }));
    assert.equal(starting.phase, "PROCESS_STARTING");
    assert.equal(starting.localProcess, null);
    const localProcessPayload = {
      schemaVersion: 1 as const,
      pid: 1234,
      processGroupId: 1234,
      leaderStartTime: "current-test-process",
      hostBootId: "boot-test",
      workspacePathDigest: workspace.workspacePathDigest,
      observedAt: NOW,
    };
    const identified = await store.write(draft({
      revision: 2,
      phase: "PROCESS_STARTING",
      localProcess: {
        ...localProcessPayload,
        identityDigest: createHash("sha256").update(JSON.stringify([
          localProcessPayload.schemaVersion, localProcessPayload.pid, localProcessPayload.processGroupId,
          localProcessPayload.leaderStartTime, localProcessPayload.hostBootId,
          localProcessPayload.workspacePathDigest, localProcessPayload.observedAt,
        ])).digest("hex"),
      },
    }));
    assert.equal((await store.read(identity.executionRunId))?.recordDigest, identified.recordDigest);
    assert.equal(identified.localProcess?.pid, 1234);
  } finally {
    await fs.rm(directory, { recursive: true, force: true });
  }
});

test("pending terminal proof survives recovery approval and is immutable until terminal persistence completes", async () => {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), "planloop-pending-terminal-proof-"));
  try {
    const store = new FileExecutionRunRecoveryStoreV1(directory);
    const pendingTerminalProof = {
      threadId: "thread-terminal-replay",
      turnId: "turn-terminal-replay",
      status: "completed" as const,
      testSummary: "Observed 1 test command completion(s): 1 exit 0, 0 non-zero or failed, 0 without an exit code.",
      buildSummary: null,
      candidateContentDigest: null,
      terminalEvidence: {
        canonicalHead: identity.expectedHead,
        changedPaths: ["src/file.ts"],
        workspaceObservation: {
          branchRef: workspace.branchRef,
          worktreeStatusDigest: workspace.currentStatusDigest,
          worktreeState: "DIRTY" as const,
          indexState: "EMPTY" as const,
          currentHead: identity.expectedHead,
          workspaceIdentity: {
            pathDigest: workspace.workspacePathDigest,
            device: workspace.filesystemDeviceId,
            inode: workspace.filesystemInode,
          },
        },
      },
    };
    await store.write(draft());
    await store.write(draft({ revision: 2, phase: "THREAD_STARTING", threadId: "thread-terminal-replay", process }));
    await store.write(draft({ revision: 3, phase: "TURN_STARTING", threadId: "thread-terminal-replay", process }));
    await store.write(draft({ revision: 4, phase: "TURN_ACTIVE", threadId: "thread-terminal-replay", turnId: "turn-terminal-replay", process }));
    await store.write(draft({ revision: 5, phase: "TURN_FINISHED_AWAITING_CLOUD", threadId: "thread-terminal-replay", turnId: "turn-terminal-replay", process, pendingTerminalProof }));
    const approved = await store.write(draft({
      revision: 6,
      phase: "RECOVERY_APPROVED",
      recoveryOriginPhase: "TURN_FINISHED_AWAITING_CLOUD",
      threadId: "thread-terminal-replay",
      turnId: "turn-terminal-replay",
      process,
      pendingTerminalProof,
    }));
    assert.deepEqual((await store.read(identity.executionRunId))?.pendingTerminalProof, pendingTerminalProof);
    await assert.rejects(() => store.write(draft({
      revision: 7,
      phase: "PROCESS_STARTING",
      recoveryOriginPhase: "TURN_FINISHED_AWAITING_CLOUD",
      threadId: "thread-terminal-replay",
      turnId: "turn-terminal-replay",
      process,
      pendingTerminalProof: { ...pendingTerminalProof, testSummary: "changed summary" },
    })), /IMMUTABLE_BINDING_CONFLICT/);
    await store.write(draft({
      revision: 7,
      phase: "TERMINAL",
      recoveryOriginPhase: "TURN_FINISHED_AWAITING_CLOUD",
      threadId: "thread-terminal-replay",
      turnId: "turn-terminal-replay",
      process,
      pendingTerminalProof: null,
    }));
    assert.equal((await store.read(identity.executionRunId))?.phase, "TERMINAL");
    assert.equal((await store.read(identity.executionRunId))?.pendingTerminalProof, null);
    await store.removeTerminal(identity.executionRunId);
    assert.equal(approved.phase, "RECOVERY_APPROVED");
  } finally {
    await fs.rm(directory, { recursive: true, force: true });
  }
});
