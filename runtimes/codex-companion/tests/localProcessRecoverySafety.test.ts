import assert from "node:assert/strict";
import { spawn, type ChildProcess } from "node:child_process";
import { once } from "node:events";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import {
  readLocalExecutorProcessIdentityV1,
  verifyLocalWriterProcessGroupStoppedV1,
} from "../src/localProcessRecoverySafety.js";
import type { ExecutionRunRecoveryRecordV1 } from "../src/executionRunRecoveryStore.js";

test("local process-group recovery probe blocks a live Writer and allows only an empty group", async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "planloop-process-group-recovery-"));
  let child: ChildProcess | undefined;
  try {
    child = spawn(process.execPath, ["-e", "setInterval(() => {}, 1000)"], {
      cwd: root,
      detached: true,
      stdio: "ignore",
    });
    await once(child, "spawn");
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

    assert.equal(await verifyLocalWriterProcessGroupStoppedV1(record), "WRITER_STILL_ACTIVE");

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
