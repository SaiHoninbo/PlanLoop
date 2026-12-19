import assert from "node:assert/strict";
import { spawn, type ChildProcess } from "node:child_process";
import { once } from "node:events";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import {
  inspectLocalProcessInstanceV1,
  readLocalExecutorProcessIdentityV1,
  readLocalProcessInstanceIdentityV1,
  verifyLocalWriterProcessGroupStoppedV1,
} from "../src/localProcessRecoverySafety.js";
import type { ExecutionRunRecoveryRecordV1 } from "../src/executionRunRecoveryStore.js";

test("local process-group recovery probe blocks a live Writer and allows only an empty group", async context => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "planloop-process-group-recovery-"));
  let child: ChildProcess | undefined;
  try {
    child = spawn(process.execPath, ["-e", "setInterval(() => {}, 1000)"], {
      cwd: root,
      detached: true,
      stdio: "ignore",
    });
    try {
      await once(child, "spawn");
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "EPERM") {
        context.skip("sandbox does not permit spawning a process group for this runtime safety probe");
        return;
      }
      throw error;
    }
    const pid = child.pid;
    assert.ok(pid);
    const identity = await readLocalExecutorProcessIdentityV1({
      pid,
      processGroupId: pid,
      workspacePath: root,
    });
    const record = {
      localProcess: identity,
      workspace: { workspacePathDigest: identity.workspacePathDigest },
    } as ExecutionRunRecoveryRecordV1;

    assert.notEqual(await verifyLocalWriterProcessGroupStoppedV1(record), "SAFE_TO_RESUME");

    process.kill(-pid, "SIGTERM");
    await once(child, "exit");
    assert.equal(await verifyLocalWriterProcessGroupStoppedV1(record), "SAFE_TO_RESUME");
  } finally {
    if (child?.pid && child.exitCode === null) {
      try { process.kill(-child.pid, "SIGKILL"); } catch { child.kill("SIGKILL"); }
    }
    await fs.rm(root, { recursive: true, force: true });
  }
});

test("local process-group recovery fails closed for missing or malformed identity", async () => {
  const record = { localProcess: null, workspace: { workspacePathDigest: "a".repeat(64) } } as ExecutionRunRecoveryRecordV1;
  assert.equal(await verifyLocalWriterProcessGroupStoppedV1(record), "NOT_PROVEN");
});

test("process-instance fallback distinguishes a live PID from a confirmed absent PID", async () => {
  const current = await readLocalProcessInstanceIdentityV1(process.pid);
  assert.ok(current);
  assert.equal(await inspectLocalProcessInstanceV1(current), "ALIVE");
  assert.equal(await readLocalProcessInstanceIdentityV1(999_999_991), null);
  assert.equal(await inspectLocalProcessInstanceV1({
    pid: 999_999_991,
    leaderStartTime: "PROCESS_START_UNVERIFIED",
    hostBootId: "HOST_BOOT_UNVERIFIED",
  }), "ABSENT");
});
