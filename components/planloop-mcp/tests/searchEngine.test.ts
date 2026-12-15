import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { parseConfig } from "../src/config.js";
import { createPolicyContext } from "../src/policy.js";
import { resolveSearchEngine } from "../src/searchEngine.js";
import { registerSearchTextTool } from "../src/tools/searchText.js";
import { registerReadFileTool } from "../src/tools/readFile.js";

async function withExecutable(
  run: (root: string) => Promise<void>,
): Promise<void> {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "planloop-search-engine-"));
  try {
    await run(root);
  } finally {
    await fs.rm(root, { recursive: true, force: true });
  }
}

async function makeExecutable(target: string): Promise<void> {
  await fs.symlink(process.execPath, target);
}

test("search engine resolver prefers MCP_RG_BIN over bundled and PATH candidates", async () => {
  await withExecutable(async root => {
    const bundled = path.join(root, "bundled", "rg");
    const system = path.join(root, "system", "rg");
    const explicit = path.join(root, "explicit", "rg");
    await fs.mkdir(path.dirname(bundled), { recursive: true });
    await fs.mkdir(path.dirname(system), { recursive: true });
    await fs.mkdir(path.dirname(explicit), { recursive: true });
    await makeExecutable(bundled);
    await makeExecutable(system);
    await makeExecutable(explicit);

    const probed: string[] = [];
    const result = await resolveSearchEngine({
      env: { MCP_RG_BIN: explicit, PATH: path.dirname(system) },
      execPath: path.join(root, "node"),
      probe: async candidate => {
        probed.push(candidate);
        return true;
      },
    });

    assert.deepEqual(result, {
      kind: "ripgrep",
      source: "explicit_env",
      executablePath: explicit,
    });
    assert.deepEqual(probed, [explicit]);
  });
});

test("search engine resolver selects the bundled sibling before PATH", async () => {
  await withExecutable(async root => {
    const runtime = path.join(root, "runtime");
    const bundled = path.join(runtime, "rg");
    const system = path.join(root, "system", "rg");
    await fs.mkdir(runtime, { recursive: true });
    await fs.mkdir(path.dirname(system), { recursive: true });
    await makeExecutable(bundled);
    await makeExecutable(system);

    const result = await resolveSearchEngine({
      env: { PATH: path.dirname(system) },
      execPath: path.join(runtime, "node"),
      probe: async candidate => candidate === bundled,
    });

    assert.deepEqual(result, {
      kind: "ripgrep",
      source: "bundled_runtime",
      executablePath: bundled,
    });
  });
});

test("search engine resolver scans PATH and fails closed to filesystem fallback", async () => {
  await withExecutable(async root => {
    const system = path.join(root, "system", "rg");
    await fs.mkdir(path.dirname(system), { recursive: true });
    await makeExecutable(system);

    const systemResult = await resolveSearchEngine({
      env: { PATH: path.dirname(system) },
      execPath: path.join(root, "missing-node"),
      probe: async candidate => candidate === system,
    });
    assert.deepEqual(systemResult, {
      kind: "ripgrep",
      source: "system_path",
      executablePath: system,
    });

    const fallbackResult = await resolveSearchEngine({
      env: { PATH: path.join(root, "missing-bin") },
      execPath: path.join(root, "missing-node"),
      probe: async () => false,
    });
    assert.deepEqual(fallbackResult, {
      kind: "filesystem_fallback",
      source: "filesystem_fallback",
    });
  });
});

test("search_text uses the bounded filesystem fallback when startup has no rg", async () => {
  await withExecutable(async root => {
    await fs.writeFile(path.join(root, "needle.txt"), "needle\n", "utf8");
    const context = await createPolicyContext(parseConfig(["--root", root]), {
      kind: "filesystem_fallback",
      source: "filesystem_fallback",
    });
    let handler:
      | ((input: { query: string; relative_path?: string }) => Promise<{
          structuredContent: {
            data: { matches: Array<{ path: string }> };
            warnings: Array<{ code: string }>;
          };
        }>)
      | undefined;

    const server = {
      registerTool(
        _name: string,
        _definition: unknown,
        callback: typeof handler,
      ): void {
        handler = callback;
      },
    };
    registerSearchTextTool(server as never, context);
    assert.ok(handler);

    const result = await handler({ query: "needle", relative_path: "." });
    assert.deepEqual(result.structuredContent.data.matches.map(match => match.path), [
      "needle.txt",
    ]);
    assert.match(result.structuredContent.data.matches[0]?.content_digest ?? "", /^[a-f0-9]{64}$/u);
    assert.equal(result.structuredContent.data.scope_complete, false);
    assert.equal(result.structuredContent.data.scope_content_identity, "PARTIAL");
    assert.equal(result.structuredContent.warnings[0]?.code, "rg_unavailable");
  });
});

test("search_text searches an explicitly selected large text file within the bounded single-file cap", async () => {
  await withExecutable(async root => {
    const relativePath = "app/Http/Controllers/LargeController.php";
    const absolutePath = path.join(root, relativePath);
    const lines = Array.from({ length: 30_000 }, (_, index) => "controller-line-" + (index + 1) + ": 12345678");
    lines[24_999] = "payment-provider-binding-marker";
    const content = lines.join("\n") + "\n";
    assert.ok(Buffer.byteLength(content, "utf8") > 256 * 1024);
    assert.ok(Buffer.byteLength(content, "utf8") < 1024 * 1024);
    await fs.mkdir(path.dirname(absolutePath), { recursive: true });
    await fs.writeFile(absolutePath, content, "utf8");
    const context = await createPolicyContext(parseConfig(["--root", root]));
    let handler: ((input: { query: string; relative_path?: string }) => Promise<{ structuredContent: { data: { matches: Array<{ line: number; content_digest?: string | null }>; total_matches: number; scope_complete: boolean; scope_content_identity: string; scope_content_digest: string | null }; truncated: boolean } }>) | undefined;
    const server = { registerTool(_name: string, _definition: unknown, callback: typeof handler): void { handler = callback; } };
    registerSearchTextTool(server as never, context);
    assert.ok(handler);

    const result = await handler({ query: "payment-provider-binding-marker", relative_path: relativePath });
    assert.equal(result.structuredContent.data.matches.length, 1);
    assert.equal(result.structuredContent.data.matches[0]?.line, 25_000);
    assert.equal(result.structuredContent.data.total_matches, 1);
    assert.equal(result.structuredContent.data.scope_complete, true);
    assert.equal(result.structuredContent.data.scope_content_identity, "PROVEN");
    assert.match(result.structuredContent.data.matches[0]?.content_digest ?? "", /^[a-f0-9]{64}$/u);
    assert.match(result.structuredContent.data.scope_content_digest ?? "", /^[a-f0-9]{64}$/u);
  });
});

test("search_text zero hits remain informational without complete scope content identity", async () => {
  await withExecutable(async root => {
    await fs.writeFile(path.join(root, "quiet.txt"), "no matching term\n", "utf8");
    const context = await createPolicyContext(parseConfig(["--root", root]), {
      kind: "filesystem_fallback",
      source: "filesystem_fallback",
    });
    let handler: ((input: { query: string; relative_path?: string }) => Promise<{ structuredContent: { data: { matches: unknown[]; scope_complete: boolean; scope_content_identity: string } } }>) | undefined;
    const server = { registerTool(_name: string, _definition: unknown, callback: typeof handler): void { handler = callback; } };
    registerSearchTextTool(server as never, context);
    assert.ok(handler);
    const result = await handler({ query: "absent-term", relative_path: "." });
    assert.equal(result.structuredContent.data.matches.length, 0);
    assert.equal(result.structuredContent.data.scope_complete, false);
    assert.equal(result.structuredContent.data.scope_content_identity, "NOT_PROVEN");
  });
});

test("search_text single-file scope binds matches and zero hits to one read snapshot", async () => {
  await withExecutable(async root => {
    await fs.writeFile(path.join(root, "target.txt"), "needle\nquiet\n", "utf8");
    const context = await createPolicyContext(parseConfig(["--root", root]), {
      kind: "filesystem_fallback",
      source: "filesystem_fallback",
    });
    let handler:
      | ((input: { query: string; relative_path?: string }) => Promise<{
          structuredContent: {
            data: {
              matches: Array<{ content_digest?: string | null; digest_basis?: string; observed_at?: string }>;
              scope_complete: boolean;
              scope_content_identity: string;
              observed_at: string | null;
            };
            warnings: Array<{ code: string }>;
          };
        }>)
      | undefined;
    const server = { registerTool(_name: string, _definition: unknown, callback: typeof handler): void { handler = callback; } };
    registerSearchTextTool(server as never, context);
    assert.ok(handler);

    const hit = await handler({ query: "needle", relative_path: "target.txt" });
    assert.equal(hit.structuredContent.data.matches.length, 1);
    assert.match(hit.structuredContent.data.matches[0]?.content_digest ?? "", /^[a-f0-9]{64}$/u);
    assert.equal(hit.structuredContent.data.matches[0]?.digest_basis, "COMPLETE_SOURCE_BYTES");
    assert.equal(hit.structuredContent.data.scope_complete, true);
    assert.equal(hit.structuredContent.data.scope_content_identity, "PROVEN");
    assert.equal(hit.structuredContent.warnings.some(warning => warning.code === "repository_state_not_observed"), true);
    assert.match(hit.structuredContent.data.scope_content_digest ?? "", /^[a-f0-9]{64}$/u);
    assert.ok(hit.structuredContent.data.observed_at);

    const miss = await handler({ query: "absent", relative_path: "target.txt" });
    assert.equal(miss.structuredContent.data.matches.length, 0);
    assert.equal(miss.structuredContent.data.scope_complete, true);
    assert.equal(miss.structuredContent.data.scope_content_identity, "PROVEN");
    assert.equal(miss.structuredContent.warnings.some(warning => warning.code === "repository_state_not_observed"), true);
    assert.match(miss.structuredContent.data.scope_content_digest ?? "", /^[a-f0-9]{64}$/u);
    assert.ok(miss.structuredContent.data.observed_at);
  });
});

test("search_text does not claim complete identity for a binary single-file scope", async () => {
  await withExecutable(async root => {
    await fs.writeFile(path.join(root, "binary.dat"), Buffer.from([0, 1, 2, 3]));
    const context = await createPolicyContext(parseConfig(["--root", root]), {
      kind: "filesystem_fallback",
      source: "filesystem_fallback",
    });
    let handler: ((input: { query: string; relative_path?: string }) => Promise<{ structuredContent: { data: { matches: unknown[]; scope_complete: boolean; scope_content_identity: string } } }>) | undefined;
    const server = { registerTool(_name: string, _definition: unknown, callback: typeof handler): void { handler = callback; } };
    registerSearchTextTool(server as never, context);
    assert.ok(handler);
    const result = await handler({ query: "absent", relative_path: "binary.dat" });
    assert.equal(result.structuredContent.data.matches.length, 0);
    assert.equal(result.structuredContent.data.scope_complete, false);
    assert.equal(result.structuredContent.data.scope_content_identity, "NOT_PROVEN");
  });
});

test("single-file zero-hit evidence is invalidated when the same dirty path changes", async () => {
  await withExecutable(async root => {
    const file = path.join(root, "dirty-zero.txt");
    await fs.writeFile(file, "quiet\n", "utf8");
    const context = await createPolicyContext(parseConfig(["--root", root]));
    let searchHandler: ((input: { query: string; relative_path?: string }) => Promise<{ structuredContent: { data: { matches: unknown[]; scope_complete: boolean; scope_content_identity: string; scope_content_digest: string | null } } }>) | undefined;
    let readHandler: ((input: { relative_path: string; expected_content_digest?: string | null }) => Promise<{ isError?: boolean; structuredContent: { errors: Array<{ code: string }>; data: { content: string } } }>) | undefined;
    const server = {
      registerTool(_name: string, _definition: unknown, callback: typeof searchHandler): void { searchHandler = callback; },
    };
    registerSearchTextTool(server as never, context);
    const readServer = {
      registerTool(_name: string, _definition: unknown, callback: typeof readHandler): void { readHandler = callback; },
    };
    registerReadFileTool(readServer as never, context);
    assert.ok(searchHandler);
    assert.ok(readHandler);

    const zero = await searchHandler({ query: "needle", relative_path: "dirty-zero.txt" });
    assert.equal(zero.structuredContent.data.matches.length, 0);
    assert.equal(zero.structuredContent.data.scope_complete, true);
    assert.equal(zero.structuredContent.data.scope_content_identity, "PROVEN");
    assert.match(zero.structuredContent.data.scope_content_digest ?? "", /^[a-f0-9]{64}$/u);
    await fs.writeFile(file, "needle\n", "utf8");
    const stale = await readHandler({ relative_path: "dirty-zero.txt", expected_content_digest: zero.structuredContent.data.scope_content_digest });
    assert.equal(stale.isError, true);
    assert.equal(stale.structuredContent.errors[0]?.code, "OBSERVATION_DRIFT");
    assert.equal(stale.structuredContent.data.content, "");
  });
});

test("search_text fallback treats regex-looking queries as literal text", async () => {
  await withExecutable(async root => {
    await fs.writeFile(path.join(root, "literal.txt"), "safePath(\n[a-z]\n.*\n--leading\n", "utf8");
    const context = await createPolicyContext(parseConfig(["--root", root]), {
      kind: "filesystem_fallback",
      source: "filesystem_fallback",
    });
    let handler: ((input: { query: string; relative_path?: string }) => Promise<{ structuredContent: { data: { matches: unknown[] } } }>) | undefined;
    const server = { registerTool(_name: string, _definition: unknown, callback: typeof handler): void { handler = callback; } };
    registerSearchTextTool(server as never, context);
    assert.ok(handler);
    for (const query of ["safePath(", "[a-z]", ".*", "--leading"]) {
      const result = await handler({ query, relative_path: "." });
      assert.equal(result.structuredContent.data.matches.length, 1, query);
    }
  });
});

test("search_text fallback columns use UTF-8 byte offsets like ripgrep", async () => {
  await withExecutable(async root => {
    await fs.writeFile(path.join(root, "unicode.txt"), "😀needle\n", "utf8");
    const context = await createPolicyContext(parseConfig(["--root", root]), {
      kind: "filesystem_fallback",
      source: "filesystem_fallback",
    });
    let handler: ((input: { query: string; relative_path?: string }) => Promise<{ structuredContent: { data: { matches: Array<{ column: number }> } } }>) | undefined;
    const server = { registerTool(_name: string, _definition: unknown, callback: typeof handler): void { handler = callback; } };
    registerSearchTextTool(server as never, context);
    assert.ok(handler);
    const result = await handler({ query: "needle", relative_path: "." });
    assert.equal(result.structuredContent.data.matches[0]?.column, 5);
  });
});

test("search_text enforces one global ripgrep result and capture budget across files", async t => {
  await withExecutable(async root => {
    const searchEngine = await resolveSearchEngine();
    if (searchEngine.kind !== "ripgrep") {
      t.skip("ripgrep unavailable");
      return;
    }
    for (let index = 0; index < 75; index += 1) {
      await fs.writeFile(path.join(root, `match-${String(index).padStart(3, "0")}.txt`), "global-budget-needle\n", "utf8");
    }
    const context = await createPolicyContext(parseConfig(["--root", root]), searchEngine);
    let handler:
      | ((input: { query: string; relative_path?: string }) => Promise<{
          structuredContent: {
            truncated: boolean;
            data: { matches: Array<{ path: string }>; total_matches: number };
            warnings: Array<{ code: string }>;
          };
        }>)
      | undefined;
    const server = {
      registerTool(_name: string, _definition: unknown, callback: typeof handler): void { handler = callback; },
    };
    registerSearchTextTool(server as never, context);
    assert.ok(handler);

    const result = await handler({ query: "global-budget-needle", relative_path: "." });
    assert.equal(result.structuredContent.data.matches.length, context.config.maxSearchResults);
    assert.equal(result.structuredContent.data.total_matches, context.config.maxSearchResults);
    assert.equal(result.structuredContent.truncated, true);
    assert.equal(result.structuredContent.warnings.some(warning => warning.code === "max_search_results"), true);
  });
});

test("filesystem fallback stops at a bounded traversal depth when no match exists", async () => {
  await withExecutable(async root => {
    let cursor = root;
    for (let depth = 0; depth < 40; depth += 1) {
      cursor = path.join(cursor, `level-${depth}`);
      await fs.mkdir(cursor);
      await fs.writeFile(path.join(cursor, "noise.txt"), "no match here\n", "utf8");
    }
    const context = await createPolicyContext(parseConfig(["--root", root]), {
      kind: "filesystem_fallback",
      source: "filesystem_fallback",
    });
    let handler: ((input: { query: string; relative_path?: string }) => Promise<{ structuredContent: { truncated: boolean; warnings: Array<{ code: string }>; data: { matches: unknown[] } } }>) | undefined;
    const server = { registerTool(_name: string, _definition: unknown, callback: typeof handler): void { handler = callback; } };
    registerSearchTextTool(server as never, context);
    assert.ok(handler);
    const result = await handler({ query: "absent-needle", relative_path: "." });
    assert.equal(result.structuredContent.data.matches.length, 0);
    assert.equal(result.structuredContent.truncated, true);
    assert.equal(result.structuredContent.warnings.some(warning => warning.code === "search_work_budget"), true);
  });
});

test("ripgrep subprocess is terminated at the request deadline even when it emits nothing", async () => {
  await withExecutable(async root => {
    const fakeRg = path.join(root, "fake-rg");
    await fs.writeFile(fakeRg, `#!${process.execPath}\nsetTimeout(() => {}, 30000);\n`, "utf8");
    await fs.chmod(fakeRg, 0o755);
    const context = await createPolicyContext(parseConfig(["--root", root]), {
      kind: "ripgrep",
      source: "explicit_env",
      executablePath: fakeRg,
    });
    let handler: ((input: { query: string; relative_path?: string }) => Promise<{ structuredContent: { truncated: boolean; warnings: Array<{ code: string }>; data: { matches: unknown[] } } }>) | undefined;
    const server = { registerTool(_name: string, _definition: unknown, callback: typeof handler): void { handler = callback; } };
    registerSearchTextTool(server as never, context);
    assert.ok(handler);
    const started = Date.now();
    const result = await handler({ query: "absent-needle", relative_path: "." });
    assert.ok(Date.now() - started < 8_000);
    assert.equal(result.structuredContent.data.matches.length, 0);
    assert.equal(result.structuredContent.truncated, true);
    assert.equal(result.structuredContent.warnings.some(warning => warning.code === "search_timeout"), true);
  });
});
