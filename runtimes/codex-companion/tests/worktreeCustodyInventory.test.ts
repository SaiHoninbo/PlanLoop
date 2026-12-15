import test from "node:test";
import assert from "node:assert/strict";
import {
  RepositoryWorktreeCustodyInventory,
  evaluateWorktreeLifecycleIdentity,
  parseStatusPorcelainV1ZForInventory,
  parseWorktreeListPorcelainZForInventory,
  worktreePathIdentityDigest,
  type WorktreeCustodyBinding,
  type WorktreeInventoryCommandResult,
  type WorktreeInventoryCommandRunner,
} from "../src/index.js";

const headMain = "a".repeat(40);
const headFeature = "b".repeat(40);
const headDetached = "c".repeat(40);
const observedAt = new Date("2026-09-19T00:00:00.000Z");

function list(...records: string[]): string {
  return `${records.join("\u0000\u0000")}\u0000\u0000`;
}

function worktree(path: string, head: string, branch?: string, flags: string[] = []): string {
  return [
    `worktree ${path}`,
    `HEAD ${head}`,
    ...(branch ? [`branch ${branch}`] : []),
    ...flags,
  ].join("\u0000");
}

function fakeRunner(
  worktreeList: string,
  statuses: Record<string, string | WorktreeInventoryCommandResult>,
  calls: Array<{ args: readonly string[]; cwd: string }>,
): WorktreeInventoryCommandRunner {
  return async (args, cwd) => {
    calls.push({ args, cwd });
    if (args[0] === "worktree") return { stdout: worktreeList, stderr: "", exitCode: 0, truncated: false };
    const value = statuses[cwd];
    if (value === undefined) return { stdout: "", stderr: "", exitCode: 0, truncated: false };
    if (typeof value === "string") return { stdout: value, stderr: "", exitCode: 0, truncated: false };
    return value;
  };
}

function binding(overrides: Partial<WorktreeCustodyBinding> & Pick<WorktreeCustodyBinding, "worktreePath">): WorktreeCustodyBinding {
  return {
    owner: "CURRENT_GOAL",
    goalId: "PLANLOOP_PRODUCT_CLOSURE_V1",
    goalState: "ACTIVE",
    writerCustody: "ACTIVE",
    ...overrides,
  };
}

test("parses NUL-delimited worktree metadata and preserves unknown fields as errors", () => {
  const records = parseWorktreeListPorcelainZForInventory(
    list(
      worktree("/repo", headMain, "refs/heads/main"),
      worktree("/repo-detached", headDetached, undefined, ["detached", "locked"]),
      `worktree /repo-prunable\u0000HEAD ${headFeature}\u0000prunable stale gitdir\u0000unknown something`,
    ),
  );

  assert.equal(records.length, 3);
  assert.equal(records[0]?.branchRef, "refs/heads/main");
  assert.equal(records[1]?.detached, true);
  assert.equal(records[1]?.locked, true);
  assert.equal(records[2]?.prunable, true);
  assert.deepEqual(records[2]?.metadataErrors, ["UNKNOWN_FIELD_unknown"]);
});

test("accepts detached lifecycle identity without promoting a Goal branch", () => {
  const detached = evaluateWorktreeLifecycleIdentity({
    branchRef: null,
    detached: true,
    head: headDetached,
    worktreePathDigest: worktreePathIdentityDigest("/repo-detached"),
    statusCompleteness: "COMPLETE",
    cleanliness: "CLEAN",
  });
  assert.equal(detached.state, "DETACHED");
  assert.equal(detached.proven, true);
  assert.equal(detached.branchRef, null);
  assert.equal(evaluateWorktreeLifecycleIdentity({
    branchRef: null,
    detached: true,
    head: headDetached,
    worktreePathDigest: "b".repeat(64),
    statusCompleteness: "COMPLETE",
    cleanliness: "CLEAN",
  }, headMain).reason, "EXPECTED_HEAD_MISMATCH");
  assert.equal(evaluateWorktreeLifecycleIdentity({
    branchRef: null,
    detached: true,
    head: headDetached,
    worktreePathDigest: "",
    statusCompleteness: "COMPLETE",
    cleanliness: "CLEAN",
  }).reason, "WORKTREE_PATH_DIGEST_MISSING");
});

test("parses staged, unstaged, untracked, and rename status without mutating Git", () => {
  const records = parseStatusPorcelainV1ZForInventory("M  staged.ts\u0000 M unstaged.ts\u0000?? new.ts\u0000R  renamed.ts\u0000old.ts\u0000");
  assert.deepEqual(records, [
    { indexStatus: "M", worktreeStatus: " ", path: "staged.ts" },
    { indexStatus: " ", worktreeStatus: "M", path: "unstaged.ts" },
    { indexStatus: "?", worktreeStatus: "?", path: "new.ts" },
    { indexStatus: "R", worktreeStatus: " ", path: "renamed.ts", sourcePath: "old.ts" },
  ]);
});

test("classifies current, other-active, and unknown dirty worktrees while preserving every byte", async () => {
  const calls: Array<{ args: readonly string[]; cwd: string }> = [];
  const runner = fakeRunner(
    list(
      worktree("/repo", headMain, "refs/heads/main"),
      worktree("/repo-other", headFeature, "refs/heads/feature"),
      worktree("/repo-orphan", headDetached, undefined, ["detached"]),
    ),
    {
      "/repo": " M src/shared.ts\u0000?? src/new.ts\u0000",
      "/repo-other": "",
      "/repo-orphan": " M src/shared.ts\u0000",
    },
    calls,
  );
  const inventory = await new RepositoryWorktreeCustodyInventory(runner).inspect({
    repositoryPath: "/repo",
    now: () => observedAt,
    bindings: [
      binding({ worktreePath: "/repo", expectedBranchRef: "refs/heads/main", expectedHead: headMain }),
      binding({ worktreePath: "/repo-other", owner: "OTHER_ACTIVE_GOAL", goalId: "other-goal", expectedBranchRef: "refs/heads/feature", expectedHead: headFeature }),
    ],
  });

  assert.equal(inventory.status, "PASS");
  assert.equal(inventory.completeness, "COMPLETE");
  assert.equal(inventory.destructiveActionAttempted, false);
  const current = inventory.worktrees.find(item => item.path === "/repo");
  const other = inventory.worktrees.find(item => item.path === "/repo-other");
  const orphan = inventory.worktrees.find(item => item.path === "/repo-orphan");
  assert.equal(current?.disposition, "PRESERVE_CONTINUE");
  assert.equal(current?.cleanliness, "DIRTY");
  assert.equal(current?.untrackedPaths[0], "src/new.ts");
  assert.equal(other?.disposition, "PRESERVE_ISOLATE");
  assert.equal(other?.cleanliness, "CLEAN");
  assert.equal(orphan?.owner, "UNKNOWN_OWNER");
  assert.equal(orphan?.overlap, "PATH_OVERLAP");
  assert.equal(orphan?.disposition, "RECOVERY_CANDIDATE");
  assert.ok(inventory.worktrees.every(item => item.statusError === null));
  assert.ok(calls.every(call => call.args[0] === "worktree" || call.args[0] === "status"));
  assert.ok(calls.every(call => !["reset", "clean", "stash", "branch", "remove"].includes(call.args[0] ?? "")));
});

test("does not treat detached/null branch observations as duplicate branch identity", async () => {
  const inventory = await new RepositoryWorktreeCustodyInventory(fakeRunner(
    list(
      worktree("/repo-detached-a", headDetached, undefined, ["detached"]),
      worktree("/repo-detached-b", headFeature, undefined, ["detached"]),
    ),
    { "/repo-detached-a": "", "/repo-detached-b": "" },
    [],
  )).inspect({ repositoryPath: "/repo-detached-a" });

  assert.equal(inventory.status, "PASS");
  assert.deepEqual(inventory.worktrees.map(item => item.overlap), ["NONE", "NONE"]);
  assert.ok(inventory.worktrees.every(item => item.branchRef === null && item.detached));
});

test("marks a clean, closed, released, non-overlapping worktree retirement-eligible without retiring it", async () => {
  const calls: Array<{ args: readonly string[]; cwd: string }> = [];
  const inventory = await new RepositoryWorktreeCustodyInventory(fakeRunner(
    list(worktree("/repo-closed", headMain, "refs/heads/closed")),
    { "/repo-closed": "" },
    calls,
  )).inspect({
    repositoryPath: "/repo-closed",
    now: () => observedAt,
    bindings: [binding({
      worktreePath: "/repo-closed",
      owner: "UNKNOWN_OWNER",
      goalId: "closed-goal",
      goalState: "CLOSED",
      writerCustody: "RELEASED",
      expectedBranchRef: "refs/heads/closed",
      expectedHead: headMain,
    })],
  });

  assert.equal(inventory.status, "PASS");
  assert.equal(inventory.worktrees[0]?.retirement, "ELIGIBLE");
  assert.equal(inventory.worktrees[0]?.disposition, "RETIREMENT_ELIGIBLE");
  assert.equal(inventory.destructiveActionAttempted, false);
  assert.equal(calls.length, 2);
});

test("does not promote locked or metadata-invalid worktrees to retirement eligibility", async () => {
  const locked = await new RepositoryWorktreeCustodyInventory(fakeRunner(
    list(worktree("/repo-locked", headMain, "refs/heads/locked", ["locked"])),
    { "/repo-locked": "" },
    [],
  )).inspect({
    repositoryPath: "/repo-locked",
    bindings: [binding({
      worktreePath: "/repo-locked",
      owner: "UNKNOWN_OWNER",
      goalId: "closed-goal",
      goalState: "CLOSED",
      writerCustody: "RELEASED",
      expectedBranchRef: "refs/heads/locked",
      expectedHead: headMain,
    })],
  });
  assert.equal(locked.worktrees[0]?.retirement, "BLOCKED_CUSTODY");

  const metadataInvalid = await new RepositoryWorktreeCustodyInventory(fakeRunner(
    list(`worktree /repo-invalid\u0000HEAD ${headMain}\u0000branch refs/heads/invalid\u0000unknown field`),
    { "/repo-invalid": "" },
    [],
  )).inspect({ repositoryPath: "/repo-invalid" });
  assert.equal(metadataInvalid.status, "PARTIAL");
  assert.equal(metadataInvalid.worktrees[0]?.statusCompleteness, "PARTIAL");
  assert.equal(metadataInvalid.worktrees[0]?.cleanliness, "UNKNOWN");
  assert.equal(metadataInvalid.worktrees[0]?.retirement, "BLOCKED_UNKNOWN");
  assert.match(metadataInvalid.errors.join("\n"), /UNKNOWN_FIELD_unknown/);
});

test("fails closed on truncated status and never infers retirement from incomplete evidence", async () => {
  const calls: Array<{ args: readonly string[]; cwd: string }> = [];
  const inventory = await new RepositoryWorktreeCustodyInventory(fakeRunner(
    list(worktree("/repo", headMain, "refs/heads/main")),
    { "/repo": { stdout: "M  huge.ts", stderr: "", exitCode: null, truncated: true } },
    calls,
  )).inspect({
    repositoryPath: "/repo",
    now: () => observedAt,
    bindings: [binding({ worktreePath: "/repo", expectedBranchRef: "refs/heads/main", expectedHead: headMain })],
  });

  assert.equal(inventory.status, "PARTIAL");
  assert.equal(inventory.completeness, "PARTIAL");
  assert.equal(inventory.worktrees[0]?.cleanliness, "UNKNOWN");
  assert.equal(inventory.worktrees[0]?.retirement, "NOT_APPLICABLE");
  assert.equal(inventory.worktrees[0]?.disposition, "PRESERVE_CONTINUE");
  assert.equal(inventory.worktrees[0]?.statusError, "STATUS_OUTPUT_TRUNCATED");
  assert.match(inventory.errors[0] ?? "", /STATUS_OUTPUT_TRUNCATED/);
  assert.equal(inventory.destructiveActionAttempted, false);
});

test("fails closed for ambiguous duplicate bindings, duplicate worktree paths, and malformed list output", async () => {
  const duplicateBindingCalls: Array<{ args: readonly string[]; cwd: string }> = [];
  await assert.rejects(
    new RepositoryWorktreeCustodyInventory(fakeRunner(
      list(worktree("/repo", headMain, "refs/heads/main")),
      { "/repo": "" },
      duplicateBindingCalls,
    )).inspect({
      repositoryPath: "/repo",
      bindings: [binding({ worktreePath: "/repo" }), binding({ worktreePath: "/repo" })],
    }),
    /duplicate custody binding path/,
  );

  const duplicatePath = await new RepositoryWorktreeCustodyInventory(fakeRunner(
    list(worktree("/repo", headMain, "refs/heads/main"), worktree("/repo", headMain, "refs/heads/main")),
    { "/repo": "" },
    [],
  )).inspect({ repositoryPath: "/repo" });
  assert.equal(duplicatePath.status, "FAIL_CLOSED");
  assert.match(duplicatePath.errors[0] ?? "", /DUPLICATE_WORKTREE_PATH/);

  const malformed = await new RepositoryWorktreeCustodyInventory(fakeRunner("HEAD nope\u0000\u0000", {}, [])).inspect({ repositoryPath: "/repo" });
  assert.equal(malformed.status, "FAIL_CLOSED");
  assert.equal(malformed.destructiveActionAttempted, false);
});
