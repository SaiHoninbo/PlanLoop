import test from "node:test";
import assert from "node:assert/strict";
import { execFile as execFileCallback } from "node:child_process";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { createHash } from "node:crypto";
import { realpathSync, statSync } from "node:fs";
import { promisify } from "node:util";
import { parseConfig } from "../src/config.js";
import { createControlledPolicyContext, createPolicyContext } from "../src/policy.js";
import type { ControlAuthoritySnapshot } from "@planloop/shared-contracts";
import { computeMappingFingerprint } from "../src/localRootApprovals.js";
import { registerRepositoryGitSnapshotTool, warningsForReadonlyGitSnapshot } from "../src/tools/repositoryGitSnapshot.js";
import { GitObservationPhaseError, observeReadonlyGit, statusDerivedDiff, type CommandProjection, type ReadonlyGitSnapshot, type RecordsProjection, type StatusPathRecord } from "../src/orchestrator/readonlyGitObservation.js";

const execFile = promisify(execFileCallback);
type Handler = (input: Record<string, unknown>) => Promise<{ structuredContent: Record<string, any>; isError?: boolean }>;

function captureHandler(context: Awaited<ReturnType<typeof createPolicyContext>>, observe: typeof observeReadonlyGit = observeReadonlyGit): Handler {
  let handler: Handler | undefined;
  const server = { registerTool(_name: string, _definition: unknown, callback: Handler) { handler = callback; } };
  registerRepositoryGitSnapshotTool(server as never, context, observe);
  assert.ok(handler);
  return handler;
}

async function git(root: string, args: string[]): Promise<void> {
  await execFile("git", ["-C", root, ...args]);
}

async function makeRepository(): Promise<string> {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "planloop-repo-git-snapshot-"));
  await git(root, ["init", "-q", "-b", "main"]);
  await git(root, ["config", "user.name", "PlanLoop Test"]);
  await git(root, ["config", "user.email", "test@example.invalid"]);
  await fs.writeFile(path.join(root, "README.md"), "fixture\n", "utf8");
  await git(root, ["add", "README.md"]);
  await git(root, ["commit", "-q", "-m", "fixture"]);
  await git(root, ["update-ref", "refs/remotes/origin/main", "HEAD"]);
  return root;
}

function pathDigest(root: string): string {
  return createHash("sha256").update(realpathSync(root)).digest("hex");
}

function controlledAuthority(root: string): ControlAuthoritySnapshot {
  return {
    snapshotVersion: 1,
    sessionId: "session-1",
    workspaceId: "workspace-1",
    deviceId: "device-1",
    repositoryId: "repo-1",
    canonicalAlias: "external-repo",
    canonicalRepoPathHash: pathDigest(root),
    locationRevision: 1,
    registryRevision: 1,
    activeGoalRef: "goal-1",
    authorityRevision: 1,
    scope: ["readonly_filesystem"],
    expiresAt: "2099-07-19T00:05:00.000Z",
  };
}

async function makeControlledContext(root: string) {
  const mappings = path.join(root, "..", "mappings.json");
  const mapping = {
    deviceId: "device-1",
    workspaceId: "workspace-1",
    logicalRepoId: "repo-1",
    alias: "external-repo",
    absolutePath: root,
    status: "ACTIVE",
    updatedAt: "2026-07-19T00:00:00.000Z",
    canonicalRepoPathHash: pathDigest(root),
    locationRevision: 1,
    registryRevision: 1,
    filesystemDeviceId: statSync(realpathSync(root), { bigint: true }).dev.toString(),
    filesystemInode: statSync(realpathSync(root), { bigint: true }).ino.toString(),
  };
  await fs.writeFile(mappings, JSON.stringify({ schemaVersion: 1, mappings: [mapping] }), "utf8");
  const approvals = path.join(root, "..", "local-root-approvals.json");
  await fs.writeFile(approvals, JSON.stringify({ schemaVersion: 1, approvals: [{
    deviceId: mapping.deviceId,
    workspaceId: mapping.workspaceId,
    logicalRepoId: mapping.logicalRepoId,
    alias: mapping.alias,
    mappingFingerprint: computeMappingFingerprint(mapping as never),
    mappingUpdatedAt: new Date(mapping.updatedAt).toISOString(),
    approvedAt: "2026-07-19T00:00:01.000Z",
    approvalSource: "DEVICE_LOCAL_STARTUP_DECLARATION",
    approvalStatus: "APPROVED",
  }] }), "utf8");
  const config = parseConfig([
    "--root", root,
    "--controlled",
    "--device-repo-mappings-file", mappings,
    "--local-root-approvals-file", approvals,
    "--control-plane-url", "https://cloud.example",
  ]);
  return createControlledPolicyContext(config, controlledAuthority(root));
}

test("repo_git_snapshot_get reuses bounded readonly Git observation", async () => {
  const root = await makeRepository();
  try {
    const context = await createPolicyContext(parseConfig(["--root-map", `planloop=${root}`]));
    const result = await captureHandler(context)({ repository_alias: "planloop", comparison_ref: "HEAD" });
    const output = result.structuredContent;
    assert.equal(result.isError, undefined);
    assert.equal(output.tool, "repo_git_snapshot_get");
    assert.equal(output.repository_alias, "planloop");
    assert.equal(output.branch, "main");
    assert.match(output.head, /^[a-f0-9]{40}$/);
    assert.equal(output.comparison_commit, output.head);
    assert.equal(output.completeness, "COMPLETE");
    assert.equal(output.untracked_status_granularity, "FILE_LEVEL");
    assert.equal(output.observation_completeness, "COMPLETE");
    assert.ok(output.git_observation_elapsed_ms > 0);
    assert.ok(output.git_phase_timings.some((phase: { phase: string }) => phase.phase === "git_worktree_check"));
    assert.ok(output.git_phase_timings.some((phase: { phase: string }) => phase.phase === "branch"));
    assert.ok(output.git_phase_timings.some((phase: { phase: string }) => phase.phase === "head_before"));
    assert.ok(output.git_phase_timings.some((phase: { phase: string }) => phase.phase === "head_after"));
    assert.equal(output.truncated, false);
    assert.equal(output.cleanliness, "CLEAN");
    assert.equal(output.alignment, "EQUAL");
    assert.equal(output.network_refresh_performed, false);
    assert.deepEqual(output.status.paths, []);
    assert.equal(JSON.stringify(output).includes(root), false);
  } finally {
    await fs.rm(root, { recursive: true, force: true });
  }
});

test("readonly Git observation reuses only the exact HEAD ref and preserves non-HEAD comparison semantics", async () => {
  const root = await makeRepository();
  try {
    const atHead = await observeReadonlyGit({ rootPath: root, comparisonRef: "HEAD" });
    assert.equal(atHead.completeness, "COMPLETE");
    assert.ok(atHead.observationElapsedMs !== undefined && atHead.observationElapsedMs >= 0);
    assert.equal(atHead.gitPhaseTimings?.some(item => item.phase === "git_worktree_check"), true);
    assert.equal(atHead.gitPhaseTimings?.some(item => item.phase === "git_top_level"), true);
    assert.equal(atHead.gitPhaseTimings?.some(item => item.phase === "commit_relationship"), false);
    assert.equal(atHead.untrackedStatusGranularity, "FILE_LEVEL");
    assert.equal(atHead.unstagedDiff.source, "STATUS_DERIVED");
    assert.equal(atHead.stagedDiff.source, "STATUS_DERIVED");
    assert.equal(atHead.headStability, "STABLE");
    assert.equal(atHead.comparisonRefStability, "STABLE");
    assert.equal(atHead.alignment, "EQUAL");
    assert.equal(atHead.localVsComparisonRef, "ALIGNED");
    assert.equal(atHead.headBefore.stdout.toString("utf8"), atHead.comparisonBefore.stdout.toString("utf8"));
    assert.equal(atHead.headAfter.stdout.toString("utf8"), atHead.comparisonAfter.stdout.toString("utf8"));

    await fs.writeFile(path.join(root, "second.txt"), "second commit\n", "utf8");
    await git(root, ["add", "second.txt"]);
    await git(root, ["commit", "-q", "-m", "second fixture"]);
    const againstParent = await observeReadonlyGit({ rootPath: root, comparisonRef: "HEAD^" });
    assert.equal(againstParent.completeness, "COMPLETE");
    assert.equal(againstParent.gitPhaseTimings?.some(item => item.phase === "comparison_ref_before"), true);
    assert.equal(againstParent.gitPhaseTimings?.some(item => item.phase === "comparison_ref_after"), true);
    assert.equal(againstParent.gitPhaseTimings?.some(item => item.phase === "commit_relationship"), true);
    assert.equal(againstParent.unstagedDiff.source, "STATUS_DERIVED");
    assert.equal(againstParent.stagedDiff.source, "STATUS_DERIVED");
    assert.equal(againstParent.headStability, "STABLE");
    assert.equal(againstParent.comparisonRefStability, "STABLE");
    assert.equal(againstParent.alignment, "DIFFERENT");
    assert.equal(againstParent.localVsComparisonRef, "AHEAD");
  } finally {
    await fs.rm(root, { recursive: true, force: true });
  }
});

test("repo_git_snapshot_get validates the external controlled alias but reads the bound root", async () => {
  const root = await makeRepository();
  try {
    const context = await makeControlledContext(root);
    const handler = captureHandler(context);
    const valid = await handler({ repository_alias: "external-repo", comparison_ref: "HEAD" });
    assert.equal(valid.isError, undefined);
    assert.equal(valid.structuredContent.repository_alias, "external-repo");
    assert.equal(valid.structuredContent.head !== null, true);

    const mismatch = await handler({ repository_alias: "bound", comparison_ref: "HEAD" });
    assert.equal(mismatch.isError, true);
    assert.equal(mismatch.structuredContent.errors[0]?.code, "REPOSITORY_ALIAS_MISMATCH");
  } finally {
    await fs.rm(root, { recursive: true, force: true });
    await fs.rm(path.join(root, "..", "mappings.json"), { force: true });
    await fs.rm(path.join(root, "..", "local-root-approvals.json"), { force: true });
  }
});

test("repo_git_snapshot_get rejects an explicitly read-only directory scope", async () => {
  const root = await makeRepository();
  const metadata = path.join(root, "targets.json");
  try {
    const canonicalRoot = realpathSync(root);
    await fs.writeFile(metadata, JSON.stringify({ schemaVersion: 1, targets: [{
      project_identity: `path:${pathDigest(root)}`,
      display_name: "Explicit Directory Scope",
      selected_parent: canonicalRoot,
      alias: "planloop",
      kind: "directory",
      status: "ACTIVE",
      canonical_path: canonicalRoot,
      canonical_path_digest: pathDigest(root),
      scan_depth: 1,
      scan_status: "SCANNED",
      classification_basis: "explicit_directory_scope",
      identity: { filesystem_device: "1", filesystem_inode: "2" },
      reason: "EXPLICIT_DIRECTORY_SCOPE",
      discovered_at: "2026-08-01T00:00:00.000Z",
    }] }), "utf8");
    const context = await createPolicyContext(parseConfig([
      "--root-map", `planloop=${root}`,
      "--project-targets-file", metadata,
    ]));
    const output = (await captureHandler(context)({ repository_alias: "planloop", comparison_ref: "HEAD" })).structuredContent;
    assert.equal(output.errors[0]?.code, "REPOSITORY_NOT_ELIGIBLE");
  } finally {
    await fs.rm(root, { recursive: true, force: true });
  }
});

test("repo_git_snapshot_get enforces the structured-content byte budget with explicit truncation", async () => {
  const root = await makeRepository();
  try {
    for (let index = 0; index < 20; index += 1) {
      await fs.writeFile(path.join(root, `untracked-${"x".repeat(180)}-${index}.txt`), "fixture\n", "utf8");
    }
    const context = await createPolicyContext(parseConfig(["--root-map", `planloop=${root}`]));
    const budget = 2_048;
    context.config = { ...context.config, maxStructuredContentBytes: budget };
    const output = (await captureHandler(context)({ repository_alias: "planloop", comparison_ref: "HEAD" })).structuredContent;
    assert.equal(output.truncated, true);
    assert.equal(output.completeness, "PARTIAL");
    assert.equal(output.observation_completeness, "COMPLETE");
    assert.equal(output.status.total_count, 20);
    assert.equal(output.status.returned_count, output.status.paths.length);
    assert.equal(output.status.omitted_count, 20 - output.status.returned_count);
    assert.equal(output.status.truncated, output.status.returned_count < output.status.total_count);
    assert.equal(output.status.has_more, output.status.truncated);
    assert.equal(output.warnings.some((warning: { code: string }) => warning.code === "structured_content_budget"), true);
    assert.ok(Buffer.byteLength(JSON.stringify(output), "utf8") <= budget);
  } finally {
    await fs.rm(root, { recursive: true, force: true });
  }
});

test("repo_git_snapshot_get reports path-count truncation and preserves the observed total", async () => {
  const root = await makeRepository();
  try {
    for (let index = 0; index < 120; index += 1) {
      await fs.writeFile(path.join(root, `untracked-${String(index).padStart(3, "0")}.txt`), "fixture\n", "utf8");
    }
    const context = await createPolicyContext(parseConfig(["--root-map", `planloop=${root}`]));
    context.config = { ...context.config, maxSearchResults: 50 };
    const output = (await captureHandler(context)({ repository_alias: "planloop", comparison_ref: "HEAD" })).structuredContent;

    assert.equal(output.observation_completeness, "COMPLETE");
    assert.equal(output.completeness, "PARTIAL");
    assert.equal(output.truncated, true);
    assert.equal(output.status.total_count, 120);
    assert.equal(output.status.returned_count, 50);
    assert.equal(output.status.omitted_count, 70);
    assert.equal(output.status.truncated, true);
    assert.equal(output.status.has_more, true);
    assert.equal(output.warnings.some((warning: { code: string }) => warning.code === "path_count_limit"), true);
    assert.equal(output.staged_diff.total_count, 0);
    assert.equal(output.staged_diff.has_more, false);
  } finally {
    await fs.rm(root, { recursive: true, force: true });
  }
});

test("repo_git_snapshot_get surfaces the failing Git phase and preserves timeout semantics", async () => {
  const root = await makeRepository();
  try {
    const context = await createPolicyContext(parseConfig(["--root-map", `planloop=${root}`]));
    const resolved = (stdout = Buffer.alloc(0)): CommandProjection => ({
      primaryOutcome: "SUCCESS", semanticOutcome: "RESOLVED", elapsedMs: 3,
      stdout, stderr: Buffer.alloc(0), exitCode: 0, terminationSignal: null,
      stdoutLimitExceeded: false, stderrLimitExceeded: false, timeoutTriggered: false, semanticOutputUsable: true,
    });
    const timedOut: CommandProjection = {
      primaryOutcome: "TIMED_OUT", semanticOutcome: "COMMAND_TIMED_OUT", elapsedMs: 15_000,
      stdout: Buffer.alloc(0), stderr: Buffer.alloc(0), exitCode: null, terminationSignal: "SIGTERM",
      stdoutLimitExceeded: false, stderrLimitExceeded: false, timeoutTriggered: true, semanticOutputUsable: false,
    };
    const status: RecordsProjection<StatusPathRecord> = {
      ...timedOut,
      source: "GIT_STATUS_AND_LS_FILES",
      records: null,
      componentOutcomes: [
        { phase: "tracked_status", primaryOutcome: "TIMED_OUT", semanticOutcome: "COMMAND_TIMED_OUT", elapsedMs: 15_000, terminationSignal: "SIGTERM", timeoutTriggered: true, semanticOutputUsable: false },
        { phase: "untracked_paths", primaryOutcome: "SUCCESS", semanticOutcome: "RESOLVED", elapsedMs: 11, terminationSignal: null, timeoutTriggered: false, semanticOutputUsable: true },
      ],
    };
    const head = resolved(Buffer.from(`${"a".repeat(40)}\n`));
    const snapshot: ReadonlyGitSnapshot = {
      rootPath: root,
      comparisonRef: "HEAD",
      branch: resolved(Buffer.from("master\n")),
      headBefore: head,
      comparisonBefore: head,
      status,
      unstagedDiff: statusDerivedDiff(status, "worktreeStatus"),
      stagedDiff: statusDerivedDiff(status, "indexStatus"),
      headAfter: head,
      comparisonAfter: head,
      relationship: timedOut,
      completeness: "PARTIAL",
      untrackedStatusGranularity: "UNAVAILABLE",
      cleanliness: "UNKNOWN",
      headStability: "STABLE",
      comparisonRefStability: "STABLE",
      alignment: "EQUAL",
    };
    const output = (await captureHandler(context, async () => snapshot)({ repository_alias: "planloop", comparison_ref: "HEAD" })).structuredContent;

    assert.equal(output.errors.length, 0);
    assert.equal(output.completeness, "PARTIAL");
    assert.equal(output.observation_completeness, "PARTIAL");
    assert.equal(output.status.state, "INCOMPLETE");
    assert.equal(output.status.command_status.some((value: string) => value.includes("component tracked_status: primary=TIMED_OUT")), true);
    assert.equal(output.unstaged_diff.state, "INCOMPLETE");
    assert.equal(output.unstaged_diff.command_status.some((value: string) => value.includes("semantic_outcome: COMMAND_TIMED_OUT")), true);
    assert.equal(output.staged_diff.state, "INCOMPLETE");
    assert.equal(output.warnings.some((warning: { code: string; phase?: string; message: string }) =>
      warning.code === "git_command_timeout" && warning.phase === "tracked_status" && warning.message.includes("SIGTERM") && warning.message.includes("elapsed_ms=15000")), true);
    assert.equal(output.warnings.some((warning: { code: string; phase?: string }) =>
      warning.code === "git_command_timeout" && warning.phase === "commit_relationship"), true);

    const invalidStatus: RecordsProjection<StatusPathRecord> = {
      ...resolved(),
      source: "GIT_STATUS_AND_LS_FILES",
      records: [{ kind: "STATUS", indexStatus: "Z", worktreeStatus: " ", pathBytes: Buffer.from("invalid-status") }],
      componentOutcomes: [],
    };
    const invalidSnapshot: ReadonlyGitSnapshot = {
      ...snapshot,
      status: invalidStatus,
      unstagedDiff: statusDerivedDiff(invalidStatus, "worktreeStatus"),
      stagedDiff: statusDerivedDiff(invalidStatus, "indexStatus"),
    };
    const invalidWarnings = warningsForReadonlyGitSnapshot(invalidSnapshot);
    assert.equal(invalidWarnings.some((warning: { phase?: string; code: string }) =>
      warning.phase === "staged_diff_derivation" && warning.code === "git_observation_incomplete"), true);
  } finally {
    await fs.rm(root, { recursive: true, force: true });
  }
});

test("repo_git_snapshot_get retains a failing Git preflight phase instead of returning a generic-only error", async () => {
  const root = await makeRepository();
  try {
    const context = await createPolicyContext(parseConfig(["--root-map", `planloop=${root}`]));
    const phaseResult: CommandProjection = {
      primaryOutcome: "TIMED_OUT", semanticOutcome: "COMMAND_TIMED_OUT", elapsedMs: 5_000,
      stdout: Buffer.alloc(0), stderr: Buffer.alloc(0), exitCode: null, terminationSignal: "SIGTERM",
      stdoutLimitExceeded: false, stderrLimitExceeded: false, timeoutTriggered: true, semanticOutputUsable: false,
    };
    const output = await captureHandler(context, async () => {
      throw new GitObservationPhaseError("git_worktree_check", phaseResult, 5_000);
    })({ repository_alias: "planloop", comparison_ref: "HEAD" });

    assert.equal(output.isError, true);
    assert.equal(output.structuredContent.completeness, "PARTIAL");
    assert.equal(output.structuredContent.status.state, "INCOMPLETE");
    assert.equal(output.structuredContent.errors[0]?.code, "REPOSITORY_GIT_OBSERVATION_UNAVAILABLE");
    assert.equal(output.structuredContent.git_observation_elapsed_ms, 5_000);
    assert.equal(output.structuredContent.git_phase_timings[0]?.phase, "git_worktree_check");
    assert.equal(output.structuredContent.warnings.some((warning: { code: string; phase?: string; message: string }) =>
      warning.code === "git_command_timeout" && warning.phase === "git_worktree_check" && warning.message.includes("elapsed_ms=5000")), true);
  } finally {
    await fs.rm(root, { recursive: true, force: true });
  }
});

test("repo_git_snapshot_get reports dirty and untracked state without patch contents", async () => {
  const root = await makeRepository();
  try {
    await fs.writeFile(path.join(root, "README.md"), "changed\n", "utf8");
    await fs.writeFile(path.join(root, "rename-source.txt"), "rename fixture\n", "utf8");
    await git(root, ["add", "rename-source.txt"]);
    await git(root, ["commit", "-q", "-m", "rename fixture"]);
    await git(root, ["mv", "rename-source.txt", "rename-target.txt"]);
    await fs.writeFile(path.join(root, "staged.txt"), "staged content\n", "utf8");
    await git(root, ["add", "staged.txt"]);
    await fs.writeFile(path.join(root, "untracked.txt"), "secret-looking content\n", "utf8");
    await fs.mkdir(path.join(root, "untracked-dir", "nested"), { recursive: true });
    await fs.writeFile(path.join(root, "untracked-dir", "nested", "child.txt"), "untracked child\n", "utf8");
    const context = await createPolicyContext(parseConfig(["--root-map", `planloop=${root}`]));
    const output = (await captureHandler(context)({ repository_alias: "planloop", comparison_ref: "HEAD" })).structuredContent;
    assert.equal(output.cleanliness, "DIRTY");
    assert.equal(output.completeness, "PARTIAL");
    assert.equal(output.untracked_status_granularity, "DIRECTORY_ROLLUP");
    assert.equal(output.status.paths.some((value: string) => value.includes("README.md")), true);
    assert.equal(output.status.paths.some((value: string) => value.includes("untracked.txt")), true);
    assert.equal(output.status.paths.some((value: string) => value.includes("untracked-dir/")), true);
    assert.equal(output.status.paths.some((value: string) => value.includes("untracked-dir/nested/child.txt")), false);
    assert.equal(output.unstaged_diff.paths.some((value: string) => value.includes("README.md")), true);
    assert.equal(output.staged_diff.paths.some((value: string) => value.includes("staged.txt")), true);
    assert.equal(output.staged_diff.paths.some((value: string) => value.includes("R100") && value.includes("rename-source.txt") && value.includes("rename-target.txt")), true);
    assert.equal(output.warnings.some((warning: { code: string }) => warning.code === "untracked_directory_rollup"), true);
    assert.equal(JSON.stringify(output).includes("secret-looking content"), false);
    assert.equal(JSON.stringify(output).includes("untracked child"), false);
  } finally {
    await fs.rm(root, { recursive: true, force: true });
  }
});

test("repo_git_snapshot_get fails closed for unknown aliases and absolute refs", async () => {
  const root = await makeRepository();
  try {
    const context = await createPolicyContext(parseConfig(["--root-map", `planloop=${root}`]));
    const handler = captureHandler(context);
    const unknown = await handler({ repository_alias: "missing", comparison_ref: "HEAD" });
    assert.equal(unknown.isError, true);
    assert.equal(unknown.structuredContent.errors[0].code, "REPOSITORY_ALIAS_NOT_FOUND");
    const absolute = await handler({ repository_alias: "planloop", comparison_ref: "/tmp/ref" });
    assert.equal(absolute.isError, true);
    assert.equal(absolute.structuredContent.errors[0].code, "COMPARISON_REF_INVALID");
    assert.equal(absolute.structuredContent.comparison_ref, "[invalid]");
    assert.equal(JSON.stringify(absolute.structuredContent).includes("/tmp/ref"), false);
  } finally {
    await fs.rm(root, { recursive: true, force: true });
  }
});
