import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { parseConfig } from "../src/config.js";
import { createPolicyContext } from "../src/policy.js";
import { resolveSearchEngine } from "../src/searchEngine.js";
import { registerSearchTextTool } from "../src/tools/searchText.js";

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
    assert.equal(result.structuredContent.warnings[0]?.code, "rg_unavailable");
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
