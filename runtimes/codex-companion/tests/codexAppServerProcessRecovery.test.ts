import assert from "node:assert/strict";
import { chmod, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { CodexAppServerProcess } from "../src/codexAppServerProcess.js";
import { verifyLocalWriterProcessGroupStoppedV1 } from "../src/localProcessRecoverySafety.js";

test("managed App Server shutdown fences and waits for its dedicated process group", async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), "planloop-app-server-group-"));
  const fakeServerPath = path.join(root, "fake-app-server");
  const transport = new CodexAppServerProcess({ binaryPath: fakeServerPath, cwd: root });
  try {
    await writeFile(fakeServerPath, "#!/bin/sh\nexec /bin/cat\n", { mode: 0o700 });
    await chmod(fakeServerPath, 0o700);
    await transport.start();
    const identity = await transport.readLocalExecutorProcessIdentity();
    assert.ok(identity);
    assert.equal(identity.processGroupId, identity.pid);

    await transport.shutdown();

    assert.equal(await verifyLocalWriterProcessGroupStoppedV1({
      localProcess: identity,
      workspace: { workspacePathDigest: identity.workspacePathDigest },
    } as never), "SAFE_TO_RESUME");
  } finally {
    await transport.shutdown().catch(() => undefined);
    await rm(root, { recursive: true, force: true });
  }
});

test("spawn checkpoint failure shuts down the process group before returning", async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), "planloop-app-server-checkpoint-failure-"));
  const fakeServerPath = path.join(root, "fake-app-server");
  const transport = new CodexAppServerProcess({ binaryPath: fakeServerPath, cwd: root });
  let identity: import("../src/localProcessRecoverySafety.js").LocalExecutorProcessIdentityV1 | undefined;
  try {
    await writeFile(fakeServerPath, "#!/bin/sh\nexec /bin/cat\n", { mode: 0o700 });
    await chmod(fakeServerPath, 0o700);
    await assert.rejects(() => transport.start(async () => {
      identity = await transport.readLocalExecutorProcessIdentity() ?? undefined;
      throw new Error("checkpoint write failed");
    }), /checkpoint write failed/);
    assert.ok(identity);
    assert.equal(await verifyLocalWriterProcessGroupStoppedV1({
      localProcess: identity,
      workspace: { workspacePathDigest: identity.workspacePathDigest },
    } as never), "SAFE_TO_RESUME");
  } finally {
    await transport.shutdown().catch(() => undefined);
    await rm(root, { recursive: true, force: true });
  }
});

test("shutdown does not report success after the App Server leader exits with an unproven process-group survivor", async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), "planloop-app-server-orphan-"));
  const fakeServerPath = path.join(root, "fake-app-server");
  const childPidPath = path.join(root, "child.pid");
  const transport = new CodexAppServerProcess({ binaryPath: fakeServerPath, cwd: root });
  const identityRef: { value?: NonNullable<Awaited<ReturnType<typeof transport.readLocalExecutorProcessIdentity>>> } = {};
  let childPid: number | undefined;
  try {
    const script = [
      "#!/bin/sh",
      "IFS= read -r initialize_request",
      "printf '{\"id\":1,\"result\":{}}\\n'",
      "IFS= read -r initialized_notice",
      `(sleep 30 >/dev/null 2>&1 & echo $! > '${childPidPath}')`,
      "exit 0",
      "",
    ].join("\n");
    await writeFile(fakeServerPath, script, { mode: 0o700 });
    await chmod(fakeServerPath, 0o700);
    const exited = new Promise<void>(resolve => transport.onExit(() => resolve()));
    await transport.start(async () => { identityRef.value = await transport.readLocalExecutorProcessIdentity() ?? undefined; });
    await exited;
    const identity = identityRef.value;
    assert.ok(identity);
    childPid = Number((await readFile(childPidPath, "utf8")).trim());
    assert.ok(Number.isSafeInteger(childPid) && childPid > 0);
    assert.notEqual(await verifyLocalWriterProcessGroupStoppedV1({
      localProcess: identity,
      workspace: { workspacePathDigest: identity.workspacePathDigest },
    } as never), "SAFE_TO_RESUME");
    await assert.rejects(() => transport.shutdown(), /CODEX_PROCESS_GROUP_TERMINATION_NOT_PROVEN/);
  } finally {
    if (childPid) {
      try { process.kill(childPid, "SIGKILL"); } catch { /* already exited */ }
    }
    await transport.shutdown().catch(() => undefined);
    await rm(root, { recursive: true, force: true });
  }
});
