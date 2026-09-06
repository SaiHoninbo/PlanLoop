import test from "node:test";
import assert from "node:assert/strict";
import { GitIsolatedWorkspaceProvider, type GitCommandRunner } from "../src/index.js";

test("Git isolated workspace provider verifies baseline and never uses canonical cwd as worktree", async () => {
  const calls: Array<{ args: readonly string[]; cwd?: string }> = [];
  let created = false;
  const run: GitCommandRunner = async (args, cwd) => {
    calls.push({ args, cwd });
    if (args[0] === "rev-parse") return { stdout: "head-1\n", stderr: "" };
    if (args[0] === "worktree" && args[1] === "add") { created = true; return { stdout: "", stderr: "" }; }
    if (args[0] === "status") return { stdout: " M src/file.ts\n?? src/new.ts\n", stderr: "" };
    throw new Error(`unexpected git call: ${args.join(" ")}`);
  };
  const provider = new GitIsolatedWorkspaceProvider("/canonical/repo", "/tmp", run);
  const workspace = await provider.create("head-1");
  assert.equal(created, true);
  assert.notEqual(workspace.path, workspace.canonicalPath);
  assert.deepEqual(await provider.readChangedPaths(workspace.path), ["src/file.ts", "src/new.ts"]);
  assert.deepEqual(calls.map((call) => call.args.slice(0, 2)), [["rev-parse", "HEAD"], ["worktree", "add"], ["status", "--porcelain=v1"]]);
});

test("Git isolated workspace provider fails closed on a stale canonical HEAD", async () => {
  const run: GitCommandRunner = async () => ({ stdout: "other-head\n", stderr: "" });
  const provider = new GitIsolatedWorkspaceProvider("/canonical/repo", "/tmp", run);
  await assert.rejects(() => provider.create("head-1"), /ISOLATED_WORKSPACE_BASELINE_STALE/);
});
