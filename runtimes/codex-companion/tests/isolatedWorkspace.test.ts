import test from "node:test";
import assert from "node:assert/strict";
import { execFile as nodeExecFile } from "node:child_process";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import { ManagedExecutionWorkspaceLifecycle, type ManagedExecutionAuthorityPort, type ManagedExecutionRunBinding } from "../src/managedExecutionWorkspace.js";
import { GitIsolatedWorkspaceProvider, type GitCommandRunner } from "../src/index.js";
import { randomUUID } from "node:crypto";
import { unstartedExecutionRunObservationDigestV1 } from "@planloop/shared-contracts";
import { FileExecutionRunRecoveryStoreV1 } from "../src/executionRunRecoveryStore.js";
import { managedRunWorktreeBranch } from "../src/isolatedWorkspace.js";
import { observeUnstartedRun } from "../src/unstartedRunObservation.js";

const execFile = promisify(nodeExecFile);

test("Companion proves an unstarted Run and rejects local changes, a live writer, or a retained Run branch", async () => {
  const root = await mkdtemp(join(tmpdir(), "planloop-unstarted-test-"));
  const repository = join(root, "repo");
  const home = join(root, "managed-home");
  await Promise.all([mkdir(repository), mkdir(home)]);
  const runGit = (...args: string[]) => execFile("git", args, { cwd: repository });
  try {
    await runGit("init", "-b", "main");
    await writeFile(join(repository, "README.md"), "fixture\n");
    await runGit("add", "README.md");
    await runGit("-c", "user.name=PlanLoop Test", "-c", "user.email=planloop@example.invalid", "commit", "-m", "fixture");
    const head = (await runGit("rev-parse", "HEAD")).stdout.trim();
    const proof = { jobId: randomUUID(), executionRunId: randomUUID(), predecessorLeaseId: randomUUID(), goalId: randomUUID(), head };
    assert.deepEqual(await observeUnstartedRun(proof, repository, home), {
      companionObservationDigest: unstartedExecutionRunObservationDigestV1(proof),
    });
    const store = new FileExecutionRunRecoveryStoreV1(join(home, "planloop-execution-recovery-v1"));
    const unlock = await store.acquireWriterLock(proof.executionRunId);
    try {
      await assert.rejects(observeUnstartedRun(proof, repository, home), /WRITER_LOCK_HELD_BY_LIVE_PROCESS/);
    } finally {
      await unlock();
    }
    await writeFile(join(repository, "README.md"), "unexpected change\n");
    await assert.rejects(observeUnstartedRun(proof, repository, home), /COMPANION_UNSTARTED_RUN_WORKSPACE_UNPROVEN/);
    await writeFile(join(repository, "README.md"), "fixture\n");
    const branch = managedRunWorktreeBranch(proof.executionRunId);
    const provider = new GitIsolatedWorkspaceProvider(repository, root);
    const workspace = await provider.createNamed(head, branch);
    assert.equal((await runGit("symbolic-ref", "--short", "HEAD")).stdout.trim(), "main");
    assert.equal(await provider.readBranch(workspace.path), branch);
    await assert.rejects(observeUnstartedRun(proof, repository, home), /COMPANION_UNSTARTED_RUN_WORKSPACE_UNPROVEN/);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("Git isolated workspace provider verifies baseline and never uses canonical cwd as worktree", async () => {
  const calls: Array<{ args: readonly string[]; cwd?: string }> = [];
  let created = false;
  const run: GitCommandRunner = async (args, cwd) => {
    calls.push({ args, cwd });
    if (args[0] === "rev-parse") return { stdout: "head-1\n", stderr: "" };
    if (args[0] === "worktree" && args[1] === "add") { created = true; return { stdout: "", stderr: "" }; }
    if (args[0] === "status") return { stdout: " M src/file.ts\0?? src/new.ts\0", stderr: "" };
    throw new Error(`unexpected git call: ${args.join(" ")}`);
  };
  const provider = new GitIsolatedWorkspaceProvider("/canonical/repo", "/tmp", run);
  const workspace = await provider.create("head-1");
  assert.equal(created, true);
  assert.notEqual(workspace.path, workspace.canonicalPath);
  assert.deepEqual(await provider.readChangedPaths(workspace.path), ["src/file.ts", "src/new.ts"]);
  assert.deepEqual(calls.map((call) => call.args.slice(0, 2)), [["rev-parse", "HEAD"], ["worktree", "add"], ["status", "--porcelain=v1"]]);
});

test("Git isolated workspace provider snapshots changed bytes for same-path drift detection", async () => {
  const root = await mkdtemp(join(tmpdir(), "planloop-digest-test-"));
  const canonical = join(root, "repo");
  await mkdir(canonical);
  try {
    await execFile("git", ["init", "-b", "main"], { cwd: canonical });
    await writeFile(join(canonical, "README.md"), "before\n", "utf8");
    await execFile("git", ["add", "README.md"], { cwd: canonical });
    await execFile("git", ["-c", "user.name=PlanLoop Test", "-c", "user.email=planloop@example.invalid", "commit", "-m", "fixture"], { cwd: canonical });
    const provider = new GitIsolatedWorkspaceProvider(canonical, root);
    await writeFile(join(canonical, "README.md"), "first\n", "utf8");
    const before = await provider.readChangedPathSnapshots(canonical);
    await writeFile(join(canonical, "README.md"), "second\n", "utf8");
    const after = await provider.readChangedPathSnapshots(canonical);
    assert.deepEqual(before.map(snapshot => snapshot.path), ["README.md"]);
    assert.deepEqual(after.map(snapshot => snapshot.path), ["README.md"]);
    assert.notEqual(before[0]?.digest, after[0]?.digest);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("Git isolated workspace provider fails closed on a stale canonical HEAD", async () => {
  const run: GitCommandRunner = async () => ({ stdout: "other-head\n", stderr: "" });
  const provider = new GitIsolatedWorkspaceProvider("/canonical/repo", "/tmp", run);
  await assert.rejects(() => provider.create("head-1"), /ISOLATED_WORKSPACE_BASELINE_STALE/);
});

test("named Goal workspace creation binds the exact branchRef and baseline", async () => {
  const calls: Array<{ args: readonly string[]; cwd?: string }> = [];
  const run: GitCommandRunner = async (args, cwd) => {
    calls.push({ args, cwd });
    if (args[0] === "rev-parse") return { stdout: "head-1\n", stderr: "" };
    if (args[0] === "worktree" && args[1] === "add") return { stdout: "", stderr: "" };
    throw new Error(`unexpected git call: ${args.join(" ")}`);
  };
  const provider = new GitIsolatedWorkspaceProvider("/canonical/repo", "/tmp", run);
  const workspace = await provider.createNamed("head-1", "planloop/goal-v1");
  assert.equal(workspace.branchRef, "planloop/goal-v1");
  assert.equal(workspace.baselineHead, "head-1");
  assert.deepEqual(calls.map(call => call.args.slice(0, 3)), [["rev-parse", "HEAD"], ["worktree", "add", "-b"]]);
  assert.deepEqual(calls[1]?.args.slice(3), ["planloop/goal-v1", workspace.path, "head-1"]);
});

test("named Goal branch refs fail closed before any Git mutation when unsafe", async () => {
  let calls = 0;
  const run: GitCommandRunner = async () => { calls += 1; return { stdout: "head-1\n", stderr: "" }; };
  const provider = new GitIsolatedWorkspaceProvider("/canonical/repo", "/tmp", run);
  await assert.rejects(() => provider.createNamed("head-1", "../foreign"), /GOAL_BRANCH_INVALID/);
  assert.equal(calls, 0);
});

test("named branch retirement requires existing closed-custody evidence and exact clean branch", async () => {
  const calls: string[] = [];
  const run: GitCommandRunner = async (args) => {
    calls.push(args.join(" "));
    if (args[0] === "status") return { stdout: "", stderr: "" };
    if (args[0] === "symbolic-ref") return { stdout: "planloop/goal-v1\n", stderr: "" };
    return { stdout: "", stderr: "" };
  };
  const provider = new GitIsolatedWorkspaceProvider("/canonical/repo", "/tmp", run);
  await provider.retireNamed(
    { path: "/tmp/goal-v1", canonicalPath: "/canonical/repo", baselineHead: "head-1", branchRef: "planloop/goal-v1" },
    { sourceCustodyClosed: true, integrationContainmentProven: true, retirementEligible: true },
  );
  assert.deepEqual(calls, [
    "status --porcelain=v1 --untracked-files=all -z",
    "symbolic-ref --quiet --short HEAD",
    "worktree remove /tmp/goal-v1",
    "branch -d planloop/goal-v1",
  ]);
});

test("named branch retirement never mutates when custody or cleanliness is unproven", async () => {
  let calls = 0;
  const run: GitCommandRunner = async () => { calls += 1; return { stdout: "?? src/dirty.ts\0", stderr: "" }; };
  const provider = new GitIsolatedWorkspaceProvider("/canonical/repo", "/tmp", run);
  const workspace = { path: "/tmp/goal-v1", canonicalPath: "/canonical/repo", baselineHead: "head-1", branchRef: "planloop/goal-v1" };
  await assert.rejects(() => provider.retireNamed(workspace, { sourceCustodyClosed: false, integrationContainmentProven: true, retirementEligible: true }), /GOAL_BRANCH_RETIREMENT_NOT_ELIGIBLE/);
  assert.equal(calls, 0);
  await assert.rejects(() => provider.retireNamed(workspace, { sourceCustodyClosed: true, integrationContainmentProven: true, retirementEligible: true }), /GOAL_BRANCH_RETIREMENT_BLOCKED/);
  assert.equal(calls, 1);
});

test("named Goal branch is created and retired against a disposable Git repository", async () => {
  const root = await mkdtemp(join(tmpdir(), "planloop-named-branch-test-"));
  const canonical = join(root, "repo");
  await mkdir(canonical);
  try {
    await execFile("git", ["init", "-b", "main"], { cwd: canonical });
    await writeFile(join(canonical, "README.md"), "disposable\n", "utf8");
    await execFile("git", ["add", "README.md"], { cwd: canonical });
    await execFile("git", ["-c", "user.name=PlanLoop Test", "-c", "user.email=planloop@example.invalid", "commit", "-m", "fixture"], { cwd: canonical });
    const head = (await execFile("git", ["rev-parse", "HEAD"], { cwd: canonical })).stdout.trim();
    const provider = new GitIsolatedWorkspaceProvider(canonical, root);
    const workspace = await provider.createNamed(head, "planloop/goal-retire-v1");
    assert.equal(await provider.readBranch(workspace.path), "planloop/goal-retire-v1");
    assert.equal((await readFile(join(workspace.path, "README.md"), "utf8")), "disposable\n");
    await provider.retireNamed(workspace, { sourceCustodyClosed: true, integrationContainmentProven: true, retirementEligible: true });
    await assert.rejects(() => execFile("git", ["show-ref", "--verify", "refs/heads/planloop/goal-retire-v1"], { cwd: canonical }));
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("named Goal recovery reattaches the exact retained worktree without replacing dirty Writer state", async () => {
  const root = await mkdtemp(join(tmpdir(), "planloop-named-recovery-test-"));
  const canonical = join(root, "repo");
  await mkdir(canonical);
  try {
    await execFile("git", ["init", "-b", "main"], { cwd: canonical });
    await writeFile(join(canonical, "README.md"), "baseline\n", "utf8");
    await execFile("git", ["add", "README.md"], { cwd: canonical });
    await execFile("git", ["-c", "user.name=PlanLoop Test", "-c", "user.email=planloop@example.invalid", "commit", "-m", "fixture"], { cwd: canonical });
    const head = (await execFile("git", ["rev-parse", "HEAD"], { cwd: canonical })).stdout.trim();
    const provider = new GitIsolatedWorkspaceProvider(canonical, root);
    const original = await provider.createNamed(head, "planloop/goal-recovery-v1");
    await mkdir(join(original.path, "src"));
    await writeFile(join(original.path, "src", "partial.ts"), "const checkpoint = 'retained';\n", "utf8");
    const beforeStatus = await provider.readWorktreeStatusDigest(original.path);
    const beforePaths = await provider.readChangedPaths(original.path);
    const originalIdentity = await provider.readWorkspaceIdentity(original.path);

    const resumed = await provider.resumeNamed(original.path, head, "planloop/goal-recovery-v1");

    assert.equal(resumed.path, original.path);
    assert.equal(resumed.canonicalPath, canonical);
    assert.equal(resumed.branchRef, "planloop/goal-recovery-v1");
    assert.equal(await provider.readHead(resumed.path), head);
    assert.deepEqual(await provider.readChangedPaths(resumed.path), beforePaths);
    assert.equal(await provider.readWorktreeStatusDigest(resumed.path), beforeStatus);
    assert.equal(await readFile(join(resumed.path, "src", "partial.ts"), "utf8"), "const checkpoint = 'retained';\n");
    assert.deepEqual(await provider.readWorkspaceIdentity(resumed.path), originalIdentity);
    await assert.rejects(
      () => provider.resumeNamed(original.path, head, "planloop/other-goal-v1"),
      /ISOLATED_WORKSPACE_RECOVERY_BINDING_MISMATCH/,
    );
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("valid AppleDouble sidecars are excluded only when their tracked sibling exists", async () => {
  const root = await mkdtemp(join(tmpdir(), "planloop-appledouble-worktree-test-"));
  const canonical = join(root, "repo");
  await mkdir(canonical);
  const appleDoubleHeader = Buffer.alloc(26);
  Buffer.from([0x00, 0x05, 0x16, 0x07, 0x00, 0x02, 0x00, 0x00]).copy(appleDoubleHeader);
  try {
    await execFile("git", ["init", "-b", "main"], { cwd: canonical });
    await writeFile(join(canonical, "README.md"), "tracked source\n", "utf8");
    await writeFile(join(canonical, "bad.md"), "tracked source\n", "utf8");
    await execFile("git", ["add", "README.md", "bad.md"], { cwd: canonical });
    await execFile("git", ["-c", "user.name=PlanLoop Test", "-c", "user.email=planloop@example.invalid", "commit", "-m", "fixture"], { cwd: canonical });
    const provider = new GitIsolatedWorkspaceProvider(canonical, root);

    await writeFile(join(canonical, "._README.md"), appleDoubleHeader);
    assert.deepEqual(await provider.readChangedPaths(canonical), []);

    await writeFile(join(canonical, "new-source.md"), "untracked source\n", "utf8");
    await writeFile(join(canonical, "._new-source.md"), appleDoubleHeader);
    assert.deepEqual(await provider.readChangedPaths(canonical), ["._new-source.md", "new-source.md"]);

    await writeFile(join(canonical, "._bad.md"), Buffer.from("not AppleDouble"));
    assert.deepEqual(await provider.readChangedPaths(canonical), ["._bad.md", "._new-source.md", "new-source.md"]);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("a mutation after terminal workspace observation prevents terminal proof return", async () => {
  const root = await mkdtemp(join(tmpdir(), "planloop-post-observation-mutation-test-"));
  const canonical = join(root, "repo");
  await mkdir(canonical);
  const branchRef = `planloop/post-observation-${Date.now()}`;
  let workspacePath: string | undefined;
  let capturedObservation = false;
  await execFile("git", ["init", "-b", "main"], { cwd: canonical });
  await writeFile(join(canonical, "README.md"), "baseline\n", "utf8");
  await execFile("git", ["add", "README.md"], { cwd: canonical });
  await execFile("git", ["-c", "user.name=PlanLoop Test", "-c", "user.email=planloop@example.invalid", "commit", "-m", "fixture"], { cwd: canonical });
  const expectedHead = (await execFile("git", ["rev-parse", "HEAD"], { cwd: canonical })).stdout.trim();
  const execution = {
    goalVersionId: "goal-post-observation-test",
    repositoryBindingId: "repo-post-observation-test",
    executionRunId: "run-post-observation-test",
    expectedHead,
    leaseId: "lease-post-observation-test",
    epoch: 1,
    fencingToken: 1,
  };
  const binding: ManagedExecutionRunBinding = {
    goalVersionId: execution.goalVersionId,
    repositoryBindingId: execution.repositoryBindingId,
    expectedBranch: branchRef,
    branchRef,
    execution,
    writerLeaseScope: {
      executionRunId: execution.executionRunId,
      leaseId: execution.leaseId,
      repositoryBindingId: execution.repositoryBindingId,
      expectedHead,
      scopeDigest: "d".repeat(64),
      allowedRelativePaths: ["README.md"],
    },
  };
  const provider = new GitIsolatedWorkspaceProvider(canonical, root);
  const authority: ManagedExecutionAuthorityPort = {
    async read(admitted, workspace, expectedBranch) {
      return {
        binding: {
          goalVersionId: admitted.goalVersionId,
          repositoryBindingId: admitted.repositoryBindingId,
          canonicalPath: workspace.canonicalPath,
          worktreePath: workspace.path,
          branch: expectedBranch,
          head: admitted.expectedHead,
          worktreeIdentity: "PROVEN",
        },
        repository: { head: admitted.expectedHead, changedPaths: [] },
        custody: {
          writerAuthority: "ACTIVE",
          lease: {
            status: "ACTIVE",
            leaseId: admitted.leaseId,
            epoch: admitted.epoch,
            fencingToken: admitted.fencingToken,
          },
        },
      };
    },
  };

  try {
    await assert.rejects(
      () => new ManagedExecutionWorkspaceLifecycle({ provider, authority }).run(
        binding,
        async context => { workspacePath = context.repositoryPath; return "completed"; },
        async () => {
          capturedObservation = true;
          assert.ok(workspacePath);
          await writeFile(join(workspacePath, "README.md"), "changed after observation\n", "utf8");
        },
      ),
      /ISOLATED_WORKSPACE_DISPOSAL_BLOCKED/u,
    );
    assert.equal(capturedObservation, true);
  } finally {
    if (workspacePath) {
      await execFile("git", ["reset", "--hard", "HEAD"], { cwd: workspacePath }).catch(() => undefined);
      await execFile("git", ["-C", canonical, "worktree", "remove", workspacePath]).catch(() => undefined);
    }
    await execFile("git", ["branch", "-D", branchRef], { cwd: canonical }).catch(() => undefined);
    await rm(root, { recursive: true, force: true });
  }
});
