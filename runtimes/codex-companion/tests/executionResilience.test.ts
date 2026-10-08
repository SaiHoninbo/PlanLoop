import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import {
  ExecutionResilienceSupervisor,
  FileContinuationCheckpointStore,
  createContinuationResiliencePersistence,
  type ExecutionResilienceActions,
  type ResilienceRebindReadback,
} from "../src/index.js";
import type { SafeError } from "@planloop/shared-contracts";

const BASE = {
  goalId: "goal-planloop-1",
  repositoryId: "repo-1",
  executionRunId: "run-1",
  executorId: "executor-1",
  authorityRevision: 4,
  heartbeatTimeoutMs: 1_000,
  maxRecoveryAttempts: 2,
};

const NOW = "2026-09-19T00:00:00.000Z";

function safeError(overrides: Partial<SafeError> = {}): SafeError {
  return {
    code: "CAPACITY_EXHAUSTED",
    retryable: true,
    retryAfterMs: 30_000,
    resetAt: "2026-09-19T00:01:00.000Z",
    message: "external executor capacity is unavailable",
    ...overrides,
  };
}

function readback(state: { executorId: string; threadId?: string; leaseId?: string }): ResilienceRebindReadback {
  return {
    goalId: BASE.goalId,
    repositoryId: BASE.repositoryId,
    executionRunId: BASE.executionRunId,
    executorId: state.executorId,
    authorityRevision: BASE.authorityRevision,
    threadId: state.threadId ?? "thread-1",
    leaseId: state.leaseId ?? "lease-1",
  };
}

function supervisor(overrides: Partial<ConstructorParameters<typeof ExecutionResilienceSupervisor>[0]> = {}, actions: ExecutionResilienceActions = {}) {
  return new ExecutionResilienceSupervisor({
    ...BASE,
    now: () => new Date(NOW),
    ...overrides,
    actions,
  });
}

test("capacity exhaustion parks and durably checkpoints the same Goal", async () => {
  const tempDir = await fs.mkdtemp(path.join(os.tmpdir(), "planloop-resilience-"));
  try {
    const checkpointStore = new FileContinuationCheckpointStore(path.join(tempDir, "checkpoint.json"));
    const checkpoint = {
      checkpointVersion: 1 as const,
      goalId: BASE.goalId,
      repositoryId: BASE.repositoryId,
      authorityRecordId: "authority-1",
      lanes: [{ laneId: "resilience", mode: "READONLY" as const, status: "WAITING" as const, dependencies: [], scope: ["src"] }],
      criteria: [{ criterionId: "criterion-1", status: "PENDING" as const, required: true }],
      lastOutcome: "WAIT_FOR_DEPENDENCY" as const,
      updatedAt: NOW,
    };
    await checkpointStore.write(checkpoint);
    const parked: string[] = [];
    const persist = createContinuationResiliencePersistence(checkpointStore, checkpoint);
    const instance = supervisor({ persist }, {
      parkExecution: async ({ reason }) => { parked.push(reason); },
    });
    const running = await instance.observe({ kind: "SAFE_ERROR", error: safeError({ code: "USAGE_LIMIT_EXHAUSTED" }) });
    assert.equal(running.action, "WAIT");
    assert.equal(running.status, "WAITING_EXTERNAL_CAPACITY");
    assert.equal(running.reason, "USAGE_LIMIT_EXHAUSTED");
    assert.equal(running.retryAfterMs, 30_000);
    assert.equal(running.resetAt, "2026-09-19T00:01:00.000Z");
    assert.deepEqual(parked, ["USAGE_LIMIT_EXHAUSTED"]);

    const persisted = new ExecutionResilienceSupervisor({ ...BASE, now: () => new Date(NOW), persist });
    await persisted.observe({ kind: "SAFE_ERROR", error: safeError({ code: "QUOTA_EXHAUSTED" }) });
    const readbackCheckpoint = await checkpointStore.read();
    assert.equal(readbackCheckpoint?.goalId, BASE.goalId);
    assert.equal(readbackCheckpoint?.executionResilience?.status, "WAITING_EXTERNAL_CAPACITY");
    assert.equal(readbackCheckpoint?.executionResilience?.reason, "QUOTA_EXHAUSTED");
    assert.equal(readbackCheckpoint?.executionResilience?.executionRunId, BASE.executionRunId);
  } finally {
    await fs.rm(tempDir, { recursive: true, force: true });
  }
});

test("fail-closed executor result survives abrupt process termination and fresh-process readback", async () => {
  const tempDir = await fs.mkdtemp(path.join(os.tmpdir(), "planloop-checkpoint-crash-"));
  try {
    const checkpointPath = path.join(tempDir, "checkpoint.json");
    const checkpoint = {
      checkpointVersion: 1 as const,
      goalId: BASE.goalId,
      repositoryId: BASE.repositoryId,
      authorityRecordId: "authority-crash-proof",
      lanes: [{ laneId: "crash-proof", mode: "READONLY" as const, status: "WAITING" as const, dependencies: [], scope: ["src"] }],
      criteria: [{ criterionId: "crash-proof-criterion", status: "PENDING" as const, required: true }],
      lastOutcome: "WAIT_FOR_DEPENDENCY" as const,
      updatedAt: NOW,
    };
    const moduleUrl = new URL("../src/index.js", import.meta.url).href;
    const writeAndCrash = [
      `const { ExecutionResilienceSupervisor, FileContinuationCheckpointStore, createContinuationResiliencePersistence } = await import(${JSON.stringify(moduleUrl)});`,
      "const store = new FileContinuationCheckpointStore(process.env.PLANLOOP_CHECKPOINT_PATH);",
      "const checkpoint = JSON.parse(process.env.PLANLOOP_CHECKPOINT_JSON);",
      "await store.write(checkpoint);",
      "const supervisor = new ExecutionResilienceSupervisor({ goalId: checkpoint.goalId, repositoryId: checkpoint.repositoryId, executionRunId: 'run-crash-proof', executorId: 'executor-crash-proof', authorityRevision: 9, maxRecoveryAttempts: 1, now: () => new Date('2026-09-19T00:00:00.000Z'), persist: createContinuationResiliencePersistence(store, checkpoint) });",
      "const decision = await supervisor.observe({ kind: 'SAFE_ERROR', error: { code: 'INVALID_REQUEST', retryable: false, retryAfterMs: null, resetAt: null, message: 'rejected executor result' } });",
      "if (decision.action !== 'FAIL_CLOSED') process.exit(17);",
      'process.kill(process.pid, "SIGKILL");',
    ].join("\n");
    const crashed = spawnSync(process.execPath, ["--input-type=module", "-e", writeAndCrash], {
      encoding: "utf8",
      timeout: 10_000,
      env: {
        PLANLOOP_CHECKPOINT_PATH: checkpointPath,
        PLANLOOP_CHECKPOINT_JSON: JSON.stringify(checkpoint),
      },
    });
    assert.equal(crashed.error, undefined, crashed.error?.message);
    assert.equal(crashed.signal, "SIGKILL", crashed.stderr);

    const readInFreshProcess = [
      `const { FileContinuationCheckpointStore } = await import(${JSON.stringify(moduleUrl)});`,
      "const checkpoint = await new FileContinuationCheckpointStore(process.env.PLANLOOP_CHECKPOINT_PATH).read();",
      "process.stdout.write(JSON.stringify(checkpoint));",
    ].join("\n");
    const readback = spawnSync(process.execPath, ["--input-type=module", "-e", readInFreshProcess], {
      encoding: "utf8",
      timeout: 10_000,
      env: { PLANLOOP_CHECKPOINT_PATH: checkpointPath },
    });
    assert.equal(readback.error, undefined, readback.error?.message);
    assert.equal(readback.status, 0, readback.stderr);
    const persisted = JSON.parse(readback.stdout);
    assert.equal(persisted.goalId, checkpoint.goalId);
    assert.equal(persisted.repositoryId, checkpoint.repositoryId);
    assert.equal(persisted.authorityRecordId, checkpoint.authorityRecordId);
    assert.equal(persisted.lastOutcome, checkpoint.lastOutcome);
    assert.deepEqual(persisted.lanes, checkpoint.lanes);
    assert.deepEqual(persisted.criteria, checkpoint.criteria);
    assert.deepEqual(persisted.executionResilience, {
      contractVersion: 1,
      goalId: checkpoint.goalId,
      repositoryId: checkpoint.repositoryId,
      executionRunId: "run-crash-proof",
      executorId: "executor-crash-proof",
      authorityRevision: 9,
      status: "FAIL_CLOSED",
      reason: "UNKNOWN_EXECUTOR_STATE",
      recoveryAttempts: 0,
      maxRecoveryAttempts: 1,
      heartbeatTimeoutMs: 60_000,
      lastMeaningfulProgressAt: NOW,
      lastEventAt: NOW,
      retryAfterMs: null,
      resetAt: null,
      updatedAt: NOW,
    });
  } finally {
    await fs.rm(tempDir, { recursive: true, force: true });
  }
});

test("capacity availability resumes through the existing executor only", async () => {
  let calls = 0;
  const instance = supervisor({}, {
    rebindSameExecutor: async ({ state }) => {
      calls += 1;
      return readback(state);
    },
  });
  await instance.observe({ kind: "SAFE_ERROR", error: safeError({ code: "RATE_LIMITED" }) });
  const decision = await instance.observe({ kind: "CAPACITY_AVAILABLE", at: NOW });
  assert.equal(decision.action, "REBIND");
  assert.equal(decision.status, "RUNNING");
  assert.equal(calls, 1);
  assert.equal(instance.snapshot().goalId, BASE.goalId);
});

test("meaningful progress prevents false stalls and a true heartbeat stall rebinds", async () => {
  let calls = 0;
  const instance = supervisor({}, {
    rebindSameExecutor: async ({ state }) => {
      calls += 1;
      return readback(state);
    },
  });
  const progress = await instance.observe({ kind: "MEANINGFUL_PROGRESS", at: "2026-09-19T00:00:00.500Z" });
  assert.equal(progress.action, "CONTINUE");
  const heartbeat = await instance.observe({ kind: "HEARTBEAT", at: "2026-09-19T00:00:00.900Z" });
  assert.equal(heartbeat.action, "CONTINUE");
  const recovered = await instance.observe({ kind: "HEARTBEAT", at: "2026-09-19T00:00:02.000Z" });
  assert.equal(recovered.action, "REBIND");
  assert.equal(recovered.reason, "NONE");
  assert.equal(calls, 1);
});

test("dead thread and lost lease use same-Goal custody recovery, never Goal replacement", async () => {
  const reasons: string[] = [];
  const instance = supervisor({}, {
    rebindSameExecutor: async ({ state, reason }) => {
      reasons.push(reason);
      return readback(state);
    },
  });
  const dead = await instance.observe({ kind: "THREAD_DEAD", at: NOW });
  const lease = await instance.observe({ kind: "LEASE_LOST", at: NOW });
  assert.equal(dead.action, "REBIND");
  assert.equal(lease.action, "REBIND");
  assert.deepEqual(reasons, ["EXECUTOR_DEAD", "LEASE_LOST"]);
  assert.equal(instance.snapshot().goalId, BASE.goalId);
});

test("alternate executor is fail-closed unless already allowed by policy", async () => {
  let called = false;
  const unauthorized = supervisor({}, {
    rebindAlternateExecutor: async () => {
      called = true;
      return readback({ executorId: "executor-2" });
    },
  });
  const waiting = await unauthorized.rebindTo("executor-2");
  assert.equal(waiting.action, "WAIT");
  assert.equal(waiting.status, "WAITING_EXTERNAL_CAPACITY");
  assert.equal(called, false);

  const authorized = supervisor({ allowedAlternateExecutorIds: ["executor-2"] }, {
    rebindAlternateExecutor: async ({ executorId }) => readback({ executorId }),
  });
  const rebound = await authorized.rebindTo("executor-2");
  assert.equal(rebound.action, "REBIND");
  assert.equal(rebound.status, "RUNNING");
  assert.equal(authorized.snapshot().executorId, "executor-2");
});

test("transient errors are bounded, dependencies wait, material gates pause, and unknown state fails closed", async () => {
  const instance = supervisor({ maxRecoveryAttempts: 1 });
  const retry = await instance.observe({ kind: "SAFE_ERROR", error: safeError({ code: "TIMEOUT", retryable: true, retryAfterMs: 100 }) });
  assert.equal(retry.action, "RETRY");
  const exhausted = await instance.observe({ kind: "SAFE_ERROR", error: safeError({ code: "TIMEOUT", retryable: true, retryAfterMs: 100 }) });
  assert.equal(exhausted.status, "WAITING_EXTERNAL_DEPENDENCY");
  assert.equal(exhausted.reason, "RETRY_EXHAUSTED");

  const dependency = supervisor();
  const waiting = await dependency.observe({ kind: "SAFE_ERROR", error: safeError({ code: "EXTERNAL_DEPENDENCY", retryAfterMs: null, resetAt: null }) });
  assert.equal(waiting.status, "WAITING_EXTERNAL_DEPENDENCY");

  const gate = supervisor();
  const gated = await gate.observe({ kind: "MATERIAL_GATE", at: NOW });
  assert.equal(gated.action, "HUMAN_GATE");
  assert.equal(gated.status, "PAUSED");
  const stillGated = await gate.observe({ kind: "MEANINGFUL_PROGRESS", at: NOW });
  assert.equal(stillGated.action, "HUMAN_GATE");

  const unknown = supervisor();
  const closed = await unknown.observe({ kind: "SAFE_ERROR", error: safeError({ code: "INVALID_REQUEST", retryable: false, retryAfterMs: null, resetAt: null }) });
  assert.equal(closed.action, "FAIL_CLOSED");
  assert.equal(closed.status, "FAIL_CLOSED");
  const stillClosed = await unknown.observe({ kind: "MEANINGFUL_PROGRESS", at: NOW });
  assert.equal(stillClosed.action, "FAIL_CLOSED");
});

test("rebind callback failure and mismatched readback fail closed", async () => {
  const failed = supervisor({}, { rebindSameExecutor: async () => { throw new Error("dead"); } });
  const failedDecision = await failed.observe({ kind: "THREAD_DEAD", at: NOW });
  assert.equal(failedDecision.action, "FAIL_CLOSED");
  assert.equal(failed.snapshot().status, "FAIL_CLOSED");

  const mismatched = supervisor({}, {
    rebindSameExecutor: async () => readback({ executorId: "other-executor" }),
  });
  const mismatchedDecision = await mismatched.observe({ kind: "LEASE_LOST", at: NOW });
  assert.equal(mismatchedDecision.action, "FAIL_CLOSED");
  assert.equal(mismatched.snapshot().status, "FAIL_CLOSED");
});
