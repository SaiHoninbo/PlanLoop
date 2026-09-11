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
import { registerRepositoryGitSnapshotTool } from "../src/tools/repositoryGitSnapshot.js";

const execFile = promisify(execFileCallback);
type Handler = (input: Record<string, unknown>) => Promise<{ structuredContent: Record<string, any>; isError?: boolean }>;

function captureHandler(context: Awaited<ReturnType<typeof createPolicyContext>>): Handler {
  let handler: Handler | undefined;
  const server = { registerTool(_name: string, _definition: unknown, callback: Handler) { handler = callback; } };
  registerRepositoryGitSnapshotTool(server as never, context);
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
    assert.equal(output.truncated, false);
    assert.equal(output.cleanliness, "CLEAN");
    assert.equal(output.alignment, "EQUAL");
    assert.equal(output.network_refresh_performed, false);
    assert.equal(output.observation_source, "LOCAL_READONLY_GIT");
    assert.equal(output.observation_coherence, "COHERENT");
    assert.match(output.observation_id, /^[a-f0-9]{64}$/i);
    assert.match(output.observed_at, /^\d{4}-\d{2}-\d{2}T/u);
    assert.match(output.status_digest, /^[a-f0-9]{64}$/i);
    assert.equal(output.comparison_ref_kind, "LOCAL_REF");
    assert.equal(output.local_vs_tracking_ref, "NOT_PROVEN");
    assert.equal(output.local_vs_live_remote, "NOT_PROVEN");
    assert.equal(output.live_remote.status, "NOT_PROVEN");
    assert.equal(output.repository_identity.status, "NOT_PROVEN");
    assert.equal(output.worktree_identity.status, "PROVEN");
    assert.match(output.worktree_identity.path_digest, /^[a-f0-9]{64}$/i);
    assert.equal(output.goal_worktree_binding.status, "NOT_PROVEN");
    assert.equal(output.goal_worktree_binding.freshness, "NOT_PROVEN");
    assert.deepEqual(output.status.paths, []);
    assert.equal(JSON.stringify(output).includes(root), false);
  } finally {
    await fs.rm(root, { recursive: true, force: true });
  }
});

test("repo_git_snapshot_get distinguishes local tracking refs from live remote state", async () => {
  const root = await makeRepository();
  try {
    const context = await createPolicyContext(parseConfig(["--root-map", `planloop=${root}`]));
    const output = (await captureHandler(context)({ repository_alias: "planloop", comparison_ref: "origin/main" })).structuredContent;
    assert.equal(output.comparison_ref_kind, "LOCAL_TRACKING_REF");
    assert.equal(output.tracking_ref.kind, "LOCAL_TRACKING_REF");
    assert.equal(output.tracking_ref.freshness, "NOT_PROVEN");
    assert.equal(output.tracking_ref.provenance, "LOCAL_GIT_REF");
    assert.equal(output.local_vs_tracking_ref, "ALIGNED");
    assert.equal(output.local_vs_live_remote, "NOT_PROVEN");
    assert.equal(output.live_remote.provenance, "NO_LIVE_REMOTE_READBACK");
    assert.equal(output.network_refresh_performed, false);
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
    assert.equal(valid.structuredContent.repository_identity.status, "PROVEN");
    assert.equal(valid.structuredContent.repository_identity.provenance, "CONTROLLED_BOUND_AUTHORITY");

    const mismatch = await handler({ repository_alias: "bound", comparison_ref: "HEAD" });
    assert.equal(mismatch.isError, true);
    assert.equal(mismatch.structuredContent.errors[0]?.code, "REPOSITORY_ALIAS_MISMATCH");
  } finally {
    await fs.rm(root, { recursive: true, force: true });
    await fs.rm(path.join(root, "..", "mappings.json"), { force: true });
    await fs.rm(path.join(root, "..", "local-root-approvals.json"), { force: true });
  }
});

test("repo_git_snapshot_get rejects a configured root classified as a non-repository target", async () => {
  const root = await makeRepository();
  const metadata = path.join(root, "targets.json");
  try {
    const canonicalRoot = realpathSync(root);
    await fs.writeFile(metadata, JSON.stringify({ schemaVersion: 1, targets: [{
      project_identity: `path:${pathDigest(root)}`,
      display_name: "Evidence",
      selected_parent: canonicalRoot,
      kind: "evidence",
      status: "ACTIVE",
      canonical_path: canonicalRoot,
      canonical_path_digest: pathDigest(root),
      scan_depth: 1,
      scan_status: "SCANNED",
      classification_basis: "evidence_signal",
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
    assert.equal(output.warnings.some((warning: { code: string }) => warning.code === "structured_content_budget"), true);
    assert.ok(Buffer.byteLength(JSON.stringify(output), "utf8") <= budget);
  } finally {
    await fs.rm(root, { recursive: true, force: true });
  }
});

test("repo_git_snapshot_get reports dirty and untracked state without patch contents", async () => {
  const root = await makeRepository();
  try {
    await fs.writeFile(path.join(root, "README.md"), "changed\n", "utf8");
    await fs.writeFile(path.join(root, "untracked.txt"), "secret-looking content\n", "utf8");
    const context = await createPolicyContext(parseConfig(["--root-map", `planloop=${root}`]));
    const output = (await captureHandler(context)({ repository_alias: "planloop", comparison_ref: "HEAD" })).structuredContent;
    assert.equal(output.cleanliness, "DIRTY");
    assert.equal(output.status.paths.some((value: string) => value.includes("README.md")), true);
    assert.equal(output.status.paths.some((value: string) => value.includes("untracked.txt")), true);
    assert.equal(JSON.stringify(output).includes("secret-looking content"), false);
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
