import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { projectBoundedText } from "../src/boundedTextRead.js";
import { parseConfig } from "../src/config.js";
import { createPolicyContext } from "../src/policy.js";
import { registerReadFileTool } from "../src/tools/readFile.js";
import { registerReadFilesTool } from "../src/tools/readFiles.js";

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
    assert.equal(result.structuredContent.data.items[1].errors[0].code, "not_found");
    assert.equal(result.structuredContent.data.items[2].errors[0].code, "deny_pattern");
    assert.equal(result.structuredContent.data.items[2].content, "");
    assert.equal(result.structuredContent.data.items[3].content, "ok\n");
    const tooMany = await readFiles({ requests: Array.from({ length: 9 }, () => ({ relative_path: "ok.txt" })) });
    assert.equal(tooMany.isError, true);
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
