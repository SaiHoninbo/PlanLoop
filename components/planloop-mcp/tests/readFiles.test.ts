import test from "node:test";
import { execFile as execFileCallback } from "node:child_process";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import { projectBoundedText } from "../src/boundedTextRead.js";
import { parseConfig } from "../src/config.js";
import { createPolicyContext } from "../src/policy.js";
import { observeReadonlyGit } from "../src/orchestrator/readonlyGitObservation.js";
import { registerReadFileTool } from "../src/tools/readFile.js";
import { registerReadFilesTool } from "../src/tools/readFiles.js";

const execFile = promisify(execFileCallback);

type Handler = (input: Record<string, unknown>) => Promise<{ isError?: boolean; structuredContent: any }>;

function capture(register: (server: never, context: any) => void, context: any): Handler {
  let handler: Handler | undefined;
  const server = { registerTool(_name: string, _definition: unknown, callback: Handler) { handler = callback; } };
  register(server as never, context);
  assert.ok(handler);
  return handler;
}

async function withRoot(run: (root: string, context: any) => Promise<void>): Promise<void> {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "planloop-reader-"));
  try {
    const context = await createPolicyContext(parseConfig(["--root", root]));
    await run(root, context);
  } finally {
    await fs.rm(root, { recursive: true, force: true });
  }
}

test("bounded projection uses 1-based inclusive ranges and valid UTF-8 boundaries", () => {
  const result = projectBoundedText("一行\n第二行\n第三行\n", { startLine: 2, maxLines: 1, maxBytes: 64 });
  assert.equal(result.content, "第二行\n");
  assert.deepEqual(result.range, { requestedStartLine: 2, requestedMaxLines: 1, returnedStartLine: 2, returnedEndLine: 2 });

  const bytes = projectBoundedText("😀😀😀", { maxBytes: 5 });
  assert.equal(bytes.content, "😀");
  assert.ok(bytes.returnedByteLength <= 5);
  const composed = projectBoundedText("第一行\n第二行\n第三行\n", { startLine: 1, maxLines: 3, maxBytes: 8 });
  assert.ok(composed.returnedByteLength <= 8);
  assert.equal(composed.range?.returnedEndLine, 1);
  assert.equal(projectBoundedText("", { startLine: 1, maxLines: 1, maxBytes: 8 }).range?.returnedStartLine, null);
});

test("read_file supports additive range, preview, and byte metadata", async () => {
  await withRoot(async root => {
    await fs.writeFile(path.join(root, "sample.txt"), "one\ntwo\nthree\n", "utf8");
    const context = await createPolicyContext(parseConfig(["--root", root]));
    const readFile = capture(registerReadFileTool, context);
    const result = await readFile({ relative_path: "sample.txt", start_line: 2, max_lines: 1 });
    assert.equal(result.isError, undefined);
    assert.equal(result.structuredContent.data.content, "two\n");
    assert.equal(result.structuredContent.data.byte_length, Buffer.byteLength("one\ntwo\nthree\n"));
    assert.equal(result.structuredContent.data.returned_byte_length, 4);
    assert.deepEqual(result.structuredContent.data.range, { requested_start_line: 2, requested_max_lines: 1, returned_start_line: 2, returned_end_line: 2 });
  });
});

test("bounded read_file and read_files can slice a large text file without widening whole-file reads", async () => {
  await withRoot(async root => {
    const relativePath = "app/Http/Controllers/LargeController.php";
    const absolutePath = path.join(root, relativePath);
    const content = Array.from({ length: 30_000 }, (_, index) => "controller-line-" + (index + 1) + ": 12345678").join("\n") + "\n";
    assert.ok(Buffer.byteLength(content, "utf8") > 256 * 1024);
    assert.ok(Buffer.byteLength(content, "utf8") < 1024 * 1024);
    await fs.mkdir(path.dirname(absolutePath), { recursive: true });
    await fs.writeFile(absolutePath, content, "utf8");

    const context = await createPolicyContext(parseConfig(["--root", root]));
    const readFile = capture(registerReadFileTool, context);
    const readFiles = capture(registerReadFilesTool, context);

    const unbounded = await readFile({ relative_path: relativePath });
    assert.equal(unbounded.isError, true);
    assert.equal(unbounded.structuredContent.errors[0]?.code, "file_too_large");

    const ranged = await readFile({ relative_path: relativePath, start_line: 29_999, max_lines: 2, max_bytes: 64 });
    assert.equal(ranged.isError, undefined);
    assert.equal(ranged.structuredContent.data.content, "controller-line-29999: 12345678\ncontroller-line-30000: 12345678\n");
    assert.equal(ranged.structuredContent.data.byte_length, Buffer.byteLength(content, "utf8"));
    assert.ok(ranged.structuredContent.data.returned_byte_length <= 64);
    assert.deepEqual(ranged.structuredContent.data.range, {
      requested_start_line: 29_999,
      requested_max_lines: 2,
      returned_start_line: 29_999,
      returned_end_line: 30_000,
    });
    const crypto = await import("node:crypto");
    assert.equal(ranged.structuredContent.data.full_source_content_digest, crypto.createHash("sha256").update(content).digest("hex"));

    const batch = await readFiles({ requests: [{
      relative_path: relativePath,
      start_line: 30_000,
      max_lines: 1,
      max_bytes: 64,
    }] });
    const item = batch.structuredContent.data.items[0]!;
    assert.deepEqual(batch.structuredContent.errors, []);
    assert.equal(item.content, "controller-line-30000: 12345678\n");
    assert.equal(item.byte_length, Buffer.byteLength(content, "utf8"));
    assert.ok(item.returned_byte_length <= 64);

    const overLimitPath = path.join(root, "over-limit.txt");
    await fs.writeFile(overLimitPath, Buffer.alloc(1024 * 1024 + 1, 0x61));
    const overLimit = await readFile({
      relative_path: "over-limit.txt",
      start_line: 1,
      max_lines: 1,
      max_bytes: 64,
    });
    assert.equal(overLimit.isError, true);
    assert.equal(overLimit.structuredContent.errors[0]?.code, "file_too_large");
  });
});

test("read_file exposes complete-source and returned-projection identities without conflating them", async () => {
  await withRoot(async root => {
    const source = "第一行\n第二行\n第三行\n";
    await fs.writeFile(path.join(root, "identity.txt"), source, "utf8");
    const context = await createPolicyContext(parseConfig(["--root", root]));
    const readFile = capture(registerReadFileTool, context);
    const result = await readFile({ relative_path: "identity.txt", start_line: 2, max_lines: 1 });
    const data = result.structuredContent.data;
    const crypto = await import("node:crypto");
    assert.equal(data.full_source_content_digest, crypto.createHash("sha256").update(Buffer.from(source, "utf8")).digest("hex"));
    assert.equal(data.digest_basis, "COMPLETE_SOURCE_BYTES");
    assert.equal(data.returned_projection_digest, crypto.createHash("sha256").update(Buffer.from(data.content, "utf8")).digest("hex"));
    assert.notEqual(data.full_source_content_digest, data.returned_projection_digest);
    assert.equal(data.read_observation.observation_coherence, "PARTIAL");
    assert.equal(data.read_observation.git_probe_status, "NOT_REQUESTED");
    assert.equal(data.read_observation.worktree_identity.status, "PROVEN");
    assert.equal(data.read_observation.head_anchor, null);
    assert.equal(data.read_observation.status_digest, null);
    assert.equal(result.structuredContent.warnings.some((warning: { code: string }) => warning.code === "repository_state_not_observed"), true);
  });
});

test("read_file rejects a changed search identity before evidence can be consumed", async () => {
  await withRoot(async root => {
    const file = path.join(root, "drift.txt");
    await fs.writeFile(file, "before\n", "utf8");
    const context = await createPolicyContext(parseConfig(["--root", root]));
    const readFile = capture(registerReadFileTool, context);
    const first = await readFile({ relative_path: "drift.txt" });
    const digest = first.structuredContent.data.full_source_content_digest;
    await fs.writeFile(file, "after\n", "utf8");
    const drifted = await readFile({ relative_path: "drift.txt", expected_content_digest: digest });
    assert.equal(drifted.isError, true);
    assert.equal(drifted.structuredContent.errors[0]?.code, "OBSERVATION_DRIFT");
    assert.equal(drifted.structuredContent.data.content, "");
  });
});

test("dirty worktree content drift is rejected even when HEAD and status classification stay unchanged", async () => {
  await withRoot(async root => {
    const file = path.join(root, "dirty.txt");
    await execFile("git", ["init", "-q"], { cwd: root });
    await execFile("git", ["config", "user.name", "PlanLoop Test"], { cwd: root });
    await execFile("git", ["config", "user.email", "planloop-test@example.invalid"], { cwd: root });
    await fs.writeFile(file, "base\n", "utf8");
    await execFile("git", ["add", "dirty.txt"], { cwd: root });
    await execFile("git", ["commit", "-qm", "fixture"], { cwd: root });
    const cleanSnapshot = await observeReadonlyGit({ rootPath: root, comparisonRef: "HEAD" });
    assert.equal(cleanSnapshot.completeness, "COMPLETE");
    assert.equal(cleanSnapshot.cleanliness, "CLEAN");
    await fs.writeFile(file, "dirty-A\n", "utf8");

    const context = await createPolicyContext(parseConfig(["--root", root]));
    const readFile = capture(registerReadFileTool, context);
    const first = await readFile({ relative_path: "dirty.txt" });
    const before = first.structuredContent.data;
    await fs.writeFile(file, "dirty-B\n", "utf8");
    const second = await readFile({ relative_path: "dirty.txt" });
    const after = second.structuredContent.data;

    assert.notEqual(before.full_source_content_digest, after.full_source_content_digest);
    assert.equal(before.read_observation.observation_coherence, "PARTIAL");
    assert.equal(before.head_anchor, null);
    assert.equal(before.status_digest, null);
    assert.equal(after.head_anchor, null);
    assert.equal(after.status_digest, null);
    assert.equal(first.structuredContent.warnings.some((warning: { code: string }) => warning.code === "repository_state_not_observed"), true);
    const dirtySnapshot = await observeReadonlyGit({ rootPath: root, comparisonRef: "HEAD" });
    assert.equal(dirtySnapshot.completeness, "COMPLETE");
    assert.equal(dirtySnapshot.cleanliness, "DIRTY");
    const missingComparison = await observeReadonlyGit({ rootPath: root, comparisonRef: "missing-ref" });
    assert.equal(missingComparison.completeness, "PARTIAL");
    assert.equal(missingComparison.cleanliness, "UNKNOWN");
    await fs.writeFile(file, "base\n", "utf8");
    const unknownSnapshot = await observeReadonlyGit({ rootPath: root, comparisonRef: "missing-ref" });
    assert.equal(unknownSnapshot.completeness, "PARTIAL");
    assert.equal(unknownSnapshot.cleanliness, "UNKNOWN");
    const rejected = await readFile({ relative_path: "dirty.txt", expected_content_digest: before.full_source_content_digest });
    assert.equal(rejected.isError, true);
    assert.equal(rejected.structuredContent.errors[0]?.code, "OBSERVATION_DRIFT");
    assert.equal(rejected.structuredContent.data.content, "");
  });
});

test("read_file and read_files bound a disappearing file race without path disclosure", async () => {
  await withRoot(async root => {
    const racePath = path.join(root, "race.txt");
    await fs.writeFile(racePath, "race\n", "utf8");
    const context = await createPolicyContext(parseConfig(["--root", root]));
    const readFile = capture(registerReadFileTool, context);
    const readFiles = capture(registerReadFilesTool, context);
    const originalReadFile = fs.readFile;
    const fsMock = fs as typeof fs & { readFile: (...args: any[]) => Promise<any> };
    let failNextRead = true;
    fsMock.readFile = async (...args: any[]) => {
      if (failNextRead) {
        failNextRead = false;
        const error = new Error("simulated disappearance") as NodeJS.ErrnoException;
        error.code = "ENOENT";
        throw error;
      }
      return originalReadFile(...args);
    };
    try {
      const one = await readFile({ relative_path: "race.txt" });
      assert.equal(one.structuredContent.errors[0]?.code, "not_found");
      assert.doesNotMatch(one.structuredContent.errors[0]?.message ?? "", /race\.txt|planloop-reader/u);
      failNextRead = true;
      const batch = await readFiles({ requests: [{ relative_path: "race.txt" }] });
      assert.equal(batch.structuredContent.data.items[0].errors[0]?.code, "not_found");
      assert.doesNotMatch(batch.structuredContent.data.items[0].errors[0]?.message ?? "", /race\.txt|planloop-reader/u);
    } finally {
      fsMock.readFile = originalReadFile;
    }
  });
});

test("read_files returns ordered partial item results and enforces batch size", async () => {
  await withRoot(async root => {
    await fs.writeFile(path.join(root, "ok.txt"), "ok\n", "utf8");
    await fs.writeFile(path.join(root, ".env"), "hidden\n", "utf8");
    const context = await createPolicyContext(parseConfig(["--root", root]));
    const readFiles = capture(registerReadFilesTool, context);
    const result = await readFiles({ requests: [
      { relative_path: "ok.txt" },
      { relative_path: "missing.txt" },
      { relative_path: ".env" },
      { relative_path: "ok.txt", start_line: 1, max_lines: 1 },
    ] });
    assert.equal(result.isError, undefined);
    assert.equal(result.structuredContent.data.items.length, 4);
    assert.equal(result.structuredContent.data.items[0].content, "ok\n");
    assert.equal(result.structuredContent.data.items[0].read_observation.observation_coherence, "PARTIAL");
    assert.equal(result.structuredContent.data.items[0].status_digest, null);
    assert.equal(result.structuredContent.data.items[0].warnings.some((warning: { code: string }) => warning.code === "repository_state_not_observed"), true);
    assert.equal(result.structuredContent.data.items[1].errors[0].code, "not_found");
    assert.equal(result.structuredContent.data.items[2].errors[0].code, "deny_pattern");
    assert.equal(result.structuredContent.data.items[2].content, "");
    assert.equal(result.structuredContent.data.items[3].content, "ok\n");
    const tooMany = await readFiles({ requests: Array.from({ length: 9 }, () => ({ relative_path: "ok.txt" })) });
    assert.equal(tooMany.isError, true);
  });
});

test("read_files reuses one exact read identity for duplicate paths within one chain", async () => {
  await withRoot(async root => {
    await fs.writeFile(path.join(root, "duplicate.txt"), "same bytes\n", "utf8");
    const context = await createPolicyContext(parseConfig(["--root", root]));
    const readFiles = capture(registerReadFilesTool, context);
    const originalOpen = fs.open;
    const fsMock = fs as typeof fs & { open: (...args: any[]) => Promise<any> };
    let openCount = 0;
    fsMock.open = async (...args: any[]) => {
      openCount += 1;
      return originalOpen(...args);
    };
    try {
      const result = await readFiles({ requests: [
        { relative_path: "duplicate.txt", max_bytes: 8_192 },
        { relative_path: "duplicate.txt", max_bytes: 8_192 },
      ] });
      assert.equal(result.structuredContent.data.items.length, 2);
      assert.equal(result.structuredContent.data.items[0].full_source_content_digest, result.structuredContent.data.items[1].full_source_content_digest);
      assert.equal(result.structuredContent.data.items[0].content, result.structuredContent.data.items[1].content);
      assert.equal(openCount, 1);
    } finally {
      fsMock.open = originalOpen;
    }
  });
});

test("read_file and read_files deny symlinks whose resolved target matches a secret pattern", async t => {
  await withRoot(async root => {
    await fs.writeFile(path.join(root, ".env"), "TOPSECRET\n", "utf8");
    try {
      await fs.symlink(path.join(root, ".env"), path.join(root, "public.txt"));
    } catch (error) {
      t.skip(`Symlink creation unavailable: ${String(error)}`);
      return;
    }
    const context = await createPolicyContext(parseConfig(["--root", root]));
    const readFile = capture(registerReadFileTool, context);
    const readFiles = capture(registerReadFilesTool, context);
    const one = await readFile({ relative_path: "public.txt" });
    assert.equal(one.structuredContent.errors[0]?.code, "deny_pattern");
    assert.equal(one.structuredContent.data.content, "");
    const batch = await readFiles({ requests: [{ relative_path: "public.txt" }] });
    assert.equal(batch.structuredContent.data.items[0].errors[0]?.code, "deny_pattern");
    assert.equal(batch.structuredContent.data.items[0].content, "");
  });
});

test("read_files aggregate output is bounded and per-item hard limit is fail-closed", async () => {
  await withRoot(async root => {
    const large = "x".repeat(16 * 1024);
    for (let index = 0; index < 8; index += 1) await fs.writeFile(path.join(root, `large-${index}.txt`), large, "utf8");
    const context = await createPolicyContext(parseConfig(["--root", root]));
    const readFiles = capture(registerReadFilesTool, context);
    const result = await readFiles({ requests: Array.from({ length: 8 }, (_, index) => ({ relative_path: `large-${index}.txt`, max_bytes: 16 * 1024 })) });
    assert.ok(Buffer.byteLength(JSON.stringify(result.structuredContent), "utf8") <= context.config.maxStructuredContentBytes);
    const rejected = await readFiles({ requests: [{ relative_path: "large-0.txt", max_bytes: 16 * 1024 + 1 }] });
    assert.equal(rejected.structuredContent.data.items[0].errors[0].code, "max_bytes_exceeds_item_limit");
    assert.equal(rejected.structuredContent.data.items[0].content, "");
  });
});

test("read_files rejects mixed aliases in a multi-root batch", async () => {
  const parent = await fs.mkdtemp(path.join(os.tmpdir(), "planloop-reader-roots-"));
  const first = path.join(parent, "first");
  const second = path.join(parent, "second");
  await fs.mkdir(first);
  await fs.mkdir(second);
  await fs.writeFile(path.join(first, "one.txt"), "one\n", "utf8");
  await fs.writeFile(path.join(second, "two.txt"), "two\n", "utf8");
  try {
    const context = await createPolicyContext(parseConfig(["--root-map", `first=${first}`, "--root-map", `second=${second}`]));
    const readFiles = capture(registerReadFilesTool, context);
    const result = await readFiles({ requests: [{ relative_path: "first/one.txt" }, { relative_path: "second/two.txt" }] });
    assert.equal(result.isError, true);
    assert.equal(result.structuredContent.errors[0].code, "REPOSITORY_ALIAS_MISMATCH");
    const unknown = await readFiles({ repository_alias: "bogus", requests: [{ relative_path: "one.txt" }] });
    assert.equal(unknown.isError, true);
    assert.equal(unknown.structuredContent.errors[0].code, "REPOSITORY_ALIAS_NOT_FOUND");
  } finally {
    await fs.rm(parent, { recursive: true, force: true });
  }
});
