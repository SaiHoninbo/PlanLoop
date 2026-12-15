import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdtempSync, realpathSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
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

function sha256(value: string | Uint8Array): string {
  return createHash("sha256").update(value).digest("hex");
}

function rawStatusResult(stdoutBytes: Uint8Array): WorktreeInventoryCommandResult {
  const bytes = Buffer.from(stdoutBytes);
  return { stdout: bytes.toString("utf8"), stdoutBytes: bytes, stderr: "", exitCode: 0, truncated: false };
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

test("V2 exposes canonical path identity and the exact porcelain status digest while preserving V1 fields", async () => {
  const repositoryPath = mkdtempSync(join(tmpdir(), "planloop-worktree-inventory-v2-"));
  const canonicalPath = realpathSync(repositoryPath);
  const rawStatus = Buffer.from(
    "M  staged.ts\u0000 M unstaged.ts\u0000?? new.ts\u0000R  renamed.ts\u0000old.ts\u0000",
    "utf8",
  );
  const runner: WorktreeInventoryCommandRunner = async args => args[0] === "worktree"
    ? { stdout: list(worktree(canonicalPath, headMain, "refs/heads/main")), stderr: "", exitCode: 0, truncated: false }
    : rawStatusResult(rawStatus);
  const custodyBinding = binding({
    worktreePath: canonicalPath,
    goalId: "66666666-6666-4666-8666-666666666666",
    expectedBranchRef: "refs/heads/main",
    expectedHead: headMain,
    repositoryBindingId: "88888888-8888-4888-8888-888888888888",
    goalVersionId: "77777777-7777-4777-8777-777777777777",
    custodyRevision: 7,
    writerLeaseId: "writer-lease-1",
    writerEpoch: 3,
    writerFencingToken: 11,
    authorityDigest: "d".repeat(64),
  });

  try {
    const inventory = new RepositoryWorktreeCustodyInventory(runner);
    const v2 = await inventory.inspectV2({
      repositoryPath,
      bindings: [custodyBinding],
      now: () => observedAt,
    });
    const item = v2.worktrees[0];
    const metadata = statSync(canonicalPath, { bigint: true });

    assert.equal(v2.contractVersion, 2);
    assert.equal(v2.status, "PASS");
    assert.equal(v2.completeness, "COMPLETE");
    assert.equal(v2.repositoryPathDigest, sha256(canonicalPath));
    assert.equal(item?.canonicalPathDigest, sha256(canonicalPath));
    assert.equal(item?.device, String(metadata.dev));
    assert.equal(item?.inode, String(metadata.ino));
    assert.equal(item?.identityStatus, "PROVEN");
    assert.equal(item?.rawStatusDigest, sha256(rawStatus));
    assert.equal(item?.head, headMain);
    assert.equal(item?.statusCompleteness, "COMPLETE");
    assert.deepEqual(item?.changedPaths, ["new.ts", "old.ts", "renamed.ts", "staged.ts", "unstaged.ts"]);
    assert.deepEqual(item?.stagedPaths, ["renamed.ts", "staged.ts"]);
    assert.deepEqual(item?.unstagedPaths, ["unstaged.ts"]);
    assert.deepEqual(item?.untrackedPaths, ["new.ts"]);
    assert.equal(item?.owner, "CURRENT_GOAL");
    assert.equal(item?.goalId, "66666666-6666-4666-8666-666666666666");
    assert.equal(item?.goalState, "ACTIVE");
    assert.equal(item?.writerCustody, "ACTIVE");
    assert.deepEqual(item?.binding, {
      repositoryBindingId: "88888888-8888-4888-8888-888888888888",
      goalId: "66666666-6666-4666-8666-666666666666",
      goalVersionId: "77777777-7777-4777-8777-777777777777",
      custodyRevision: 7,
      writerLeaseId: "writer-lease-1",
      writerEpoch: 3,
      writerFencingToken: 11,
      authorityDigest: "d".repeat(64),
    });
    assert.deepEqual(Object.keys(v2).sort(), [
      "completeness",
      "contractVersion",
      "observedAt",
      "repositoryPath",
      "repositoryPathDigest",
      "status",
      "worktrees",
    ]);
    assert.doesNotThrow(() => JSON.stringify(v2));

    const v1 = await inventory.inspect({ repositoryPath, bindings: [custodyBinding], now: () => observedAt });
    assert.equal(v1.contractVersion, 1);
    assert.equal(v1.status, "PASS");
    assert.equal(v1.completeness, "COMPLETE");
    assert.equal("repositoryPathDigest" in v1, false);
    assert.equal("canonicalPathDigest" in (v1.worktrees[0] ?? {}), false);
    assert.equal("rawStatusDigest" in (v1.worktrees[0] ?? {}), false);
  } finally {
    rmSync(repositoryPath, { recursive: true, force: true });
  }
});

test("V2 keeps missing identity and truncated status PARTIAL/NOT_PROVEN", async () => {
  const repositoryPath = mkdtempSync(join(tmpdir(), "planloop-worktree-inventory-v2-partial-"));
  const missingWorktreePath = join(repositoryPath, "missing-worktree");
  const truncatedStatus: WorktreeInventoryCommandResult = {
    stdout: "M  huge.ts\u0000",
    stdoutBytes: Buffer.from("M  huge.ts\u0000", "utf8"),
    stderr: "",
    exitCode: null,
    truncated: true,
  };
  const runner: WorktreeInventoryCommandRunner = async args => args[0] === "worktree"
    ? { stdout: list(worktree(missingWorktreePath, headMain, "refs/heads/main")), stderr: "", exitCode: 0, truncated: false }
    : truncatedStatus;

  try {
    const v2 = await new RepositoryWorktreeCustodyInventory(runner).inspectV2({
      repositoryPath,
      now: () => observedAt,
    });
    const item = v2.worktrees[0];
    assert.equal(v2.status, "PARTIAL");
    assert.equal(v2.completeness, "PARTIAL");
    assert.equal(item?.identityStatus, "NOT_PROVEN");
    assert.equal(item?.canonicalPathDigest, null);
    assert.equal(item?.device, null);
    assert.equal(item?.inode, null);
    assert.equal(item?.statusCompleteness, "PARTIAL");
    assert.equal(item?.rawStatusDigest, null);
    assert.match(item?.statusError ?? "", /STATUS_OUTPUT_TRUNCATED/u);
    assert.equal(item?.binding, undefined);
    assert.deepEqual(Object.keys(v2).sort(), [
      "completeness",
      "contractVersion",
      "observedAt",
      "repositoryPath",
      "repositoryPathDigest",
      "status",
      "worktrees",
    ]);

    const noRawBytesRunner: WorktreeInventoryCommandRunner = async args => args[0] === "worktree"
      ? { stdout: list(worktree(repositoryPath, headMain, "refs/heads/main")), stderr: "", exitCode: 0, truncated: false }
      : { stdout: " M text-only.ts\u0000", stderr: "", exitCode: 0, truncated: false };
    const textOnly = await new RepositoryWorktreeCustodyInventory(noRawBytesRunner).inspectV2({
      repositoryPath,
      now: () => observedAt,
    });
    assert.equal(textOnly.status, "PARTIAL");
    assert.equal(textOnly.completeness, "PARTIAL");
    assert.equal(textOnly.worktrees[0]?.identityStatus, "PROVEN");
    assert.equal(textOnly.worktrees[0]?.rawStatusDigest, null);
    assert.match(textOnly.worktrees[0]?.statusError ?? "", /RAW_STATUS_BYTES_UNAVAILABLE/u);
  } finally {
    rmSync(repositoryPath, { recursive: true, force: true });
  }
});

test("V2 marks lossy UTF-8 status output partial while hashing exact raw bytes", async () => {
  const repositoryPath = mkdtempSync(join(tmpdir(), "planloop-worktree-inventory-v2-lossy-"));
  const canonicalPath = realpathSync(repositoryPath);
  const rawStatus = Buffer.from([0x4d, 0x20, 0x20, 0x70, 0x61, 0x74, 0x68, 0xff, 0x00]);
  const runner: WorktreeInventoryCommandRunner = async args => args[0] === "worktree"
    ? { stdout: list(worktree(canonicalPath, headMain, "refs/heads/main")), stderr: "", exitCode: 0, truncated: false }
    : rawStatusResult(rawStatus);

  try {
    const v2 = await new RepositoryWorktreeCustodyInventory(runner).inspectV2({ repositoryPath, now: () => observedAt });
    assert.equal(v2.status, "PARTIAL");
    assert.equal(v2.completeness, "PARTIAL");
    assert.equal(v2.worktrees[0]?.rawStatusDigest, sha256(rawStatus));
    assert.equal(v2.worktrees[0]?.statusCompleteness, "PARTIAL");
    assert.equal(v2.worktrees[0]?.statusError, "STATUS_OUTPUT_UTF8_LOSSY");
  } finally {
    rmSync(repositoryPath, { recursive: true, force: true });
  }
});
