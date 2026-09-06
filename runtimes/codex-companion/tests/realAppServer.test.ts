import test from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { CodexAppServerProcess, CodexExecutionHost, FailClosedAdmission } from "../src/index.js";

const enabled = process.env.PLANLOOP_COMPANION_REAL_APP_SERVER === "1";

test("real Codex app-server campaign proves owned thread, exact turn interrupt, and terminal evidence", { skip: !enabled }, async () => {
  const cwd = "/private/tmp/planloop-codex-companion-v1";
  const before = execFileSync("git", ["-C", cwd, "status", "--porcelain"], { encoding: "utf8" });
  const head = execFileSync("git", ["-C", cwd, "rev-parse", "HEAD"], { encoding: "utf8" }).trim();
  const lease = { status: "ACTIVE" as const, leaseId: "real-lease", epoch: 1, fencingToken: 1 };
  const transport = new CodexAppServerProcess({ binaryPath: process.env.CODEX_BINARY ?? "/Applications/ChatGPT.app/Contents/Resources/codex", cwd });
  const host = new CodexExecutionHost({
    binding: { goalVersionId: "real-goal", repositoryBindingId: "real-repo", executionRunId: "real-run", expectedHead: head, leaseId: lease.leaseId, epoch: lease.epoch, fencingToken: lease.fencingToken },
    repository: { head },
    lease,
    transport,
    admission: new FailClosedAdmission(),
    repositoryPath: cwd,
  });
  try {
    await host.start();
    const turnId = await host.startTurn([{ type: "text", text: "Run one bounded read-only probe: execute /bin/zsh -lc 'sleep 20' in this disposable repository, then reply READY. Do not modify files." }]);
    assert.match(turnId, /^[0-9a-f-]{36}$/i);
    await new Promise(resolve => setTimeout(resolve, 8_000));
    const proof = await host.fenceAndInterrupt();
    assert.equal(proof?.turnId, turnId);
    assert.equal(proof?.status, "interrupted");
    assert.equal(host.currentState, "TERMINAL");
  } finally {
    await host.close();
  }
  const after = execFileSync("git", ["-C", cwd, "status", "--porcelain"], { encoding: "utf8" });
  assert.equal(after, before);
});
