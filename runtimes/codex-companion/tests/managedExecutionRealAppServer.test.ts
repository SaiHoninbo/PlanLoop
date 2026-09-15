import test from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import {
  CodexAppServerProcess,
  CodexExecutionHost,
  FailClosedAdmission,
  GitIsolatedWorkspaceProvider,
  ManagedExecutionWorkspaceLifecycle,
  type IsolatedWorkspace,
  type ManagedExecutionAuthorityPort,
  type ManagedExecutionRunBinding,
} from "../src/index.js";

const enabled = process.env.PLANLOOP_MANAGED_EXECUTION_REAL_APP_SERVER === "1";
const fixture = "/private/tmp/planloop-codex-companion-v1";

function authority(): ManagedExecutionAuthorityPort {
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
          lease: { status: "ACTIVE", leaseId: binding.leaseId, epoch: binding.epoch, fencingToken: binding.fencingToken },
        },
      };
    },
  };
}

test("managed lifecycle gates a real Codex app-server on isolated workspace and releases it", { skip: !enabled, timeout: 60_000 }, async () => {
  const before = execFileSync("git", ["-C", fixture, "status", "--porcelain=v2", "--untracked-files=all"], { encoding: "utf8" });
  const head = execFileSync("git", ["-C", fixture, "rev-parse", "HEAD"], { encoding: "utf8" }).trim();
  const lease = { status: "ACTIVE" as const, leaseId: "real-managed-lease", epoch: 1, fencingToken: 1 };
  const binding: ManagedExecutionRunBinding = {
    goalVersionId: "real-managed-goal",
    repositoryBindingId: "real-managed-repo",
    expectedBranch: "main",
    execution: {
      goalVersionId: "real-managed-goal",
      repositoryBindingId: "real-managed-repo",
      executionRunId: "real-managed-run",
      expectedHead: head,
      leaseId: lease.leaseId,
      epoch: lease.epoch,
      fencingToken: lease.fencingToken,
    },
  };
  const provider = new GitIsolatedWorkspaceProvider(fixture, "/private/tmp");
  const lifecycle = new ManagedExecutionWorkspaceLifecycle({ provider, authority: authority() });
  await lifecycle.run(binding, async context => {
    const transport = new CodexAppServerProcess({
      binaryPath: process.env.CODEX_BINARY ?? "/Applications/ChatGPT.app/Contents/Resources/codex",
      cwd: context.repositoryPath,
      timeoutMs: 30_000,
    });
    const host = new CodexExecutionHost({
      binding: context.binding,
      repository: context.repository,
      lease: context.lease,
      transport,
      admission: new FailClosedAdmission(),
      repositoryPath: context.repositoryPath,
      isolatedWorkspace: context,
      requireIsolatedWorkspace: true,
    });
    try {
      await host.start();
      const turnId = await host.startTurn([{ type: "text", text: "Run a bounded read-only probe: execute /bin/zsh -lc 'sleep 4' in this disposable repository, then reply READY. Do not modify files." }]);
      assert.match(turnId, /^[0-9a-f-]{36}$/i);
      await new Promise(resolve => setTimeout(resolve, 1_000));
      const proof = await host.fenceAndInterrupt();
      assert.equal(proof?.threadId, host.currentBinding.threadId);
      assert.equal(proof?.turnId, turnId);
      assert.equal(proof?.status, "interrupted");
      assert.equal(host.currentState, "TERMINAL");
    } finally {
      await host.close();
    }
  });
  const after = execFileSync("git", ["-C", fixture, "status", "--porcelain=v2", "--untracked-files=all"], { encoding: "utf8" });
  assert.equal(after, before);
  assert.equal(lifecycle.activeWorkspace, undefined);
});
