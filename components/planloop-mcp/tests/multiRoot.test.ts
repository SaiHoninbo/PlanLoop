import test from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import fs from "node:fs/promises";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { parseConfig } from "../src/config.js";
import { createReadonlyApp } from "../src/index.js";
import { createPolicyContext } from "../src/policy.js";
import { canonicalPathDigest, type ProjectTargetRecord } from "../src/projectDiscovery.js";
import { localRepositories } from "../src/tools/repositorySelection.js";
import { registerListDirTool } from "../src/tools/listDir.js";
import { registerReadFileTool } from "../src/tools/readFile.js";
import { registerSearchTextTool } from "../src/tools/searchText.js";

type ToolResult = {
  isError?: boolean;
  structuredContent: {
    root_label: string;
    path_scope: string;
    truncated: boolean;
    warnings: Array<{ code: string; message: string }>;
    errors: Array<{ code: string; message: string }>;
    data: Record<string, unknown>;
  };
};

type ToolHandler = (input: Record<string, string>) => Promise<ToolResult>;

function captureToolHandler(
  register: (server: never, context: Awaited<ReturnType<typeof createPolicyContext>>) => void,
  context: Awaited<ReturnType<typeof createPolicyContext>>,
): ToolHandler {
  let handler: ToolHandler | undefined;
  const server = {
    registerTool(
      _name: string,
      _definition: unknown,
      callback: ToolHandler,
    ): void {
      handler = callback;
    },
  };
  register(server as never, context);
  assert.ok(handler);
  return handler;
}

async function withMultiRoot<T>(
  run: (input: {
    context: Awaited<ReturnType<typeof createPolicyContext>>;
    firstRoot: string;
    secondRoot: string;
  }) => Promise<T>,
  firstRootIsRepository = false,
): Promise<T> {
  const parent = await fs.mkdtemp(path.join(os.tmpdir(), "planloop-multi-root-"));
  const firstRoot = path.join(parent, "first");
  const secondRoot = path.join(parent, "second");
  await fs.mkdir(firstRoot);
  await fs.mkdir(secondRoot);
  await fs.writeFile(path.join(firstRoot, "first.txt"), "first needle\n", "utf8");
  await fs.writeFile(path.join(secondRoot, "second.txt"), "second needle\n", "utf8");
  if (firstRootIsRepository) execFileSync("git", ["init", "-q", firstRoot]);

  const config = parseConfig([
    "--root-map",
    `first=${firstRoot}`,
    "--root-map",
    `second=${secondRoot}`,
  ]);
  const context = await createPolicyContext(config);

  try {
    return await run({ context, firstRoot, secondRoot });
  } finally {
    await fs.rm(parent, { recursive: true, force: true });
  }
}

test("single-root mode preserves legacy unscoped paths", async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "planloop-single-root-"));
  await fs.writeFile(path.join(root, "legacy.txt"), "legacy\n", "utf8");

  try {
    const context = await createPolicyContext(parseConfig(["--root", root]));
    const readFile = captureToolHandler(registerReadFileTool, context);
    const result = await readFile({ relative_path: "legacy.txt" });

    assert.equal(result.isError, undefined);
    assert.equal(result.structuredContent.path_scope, "legacy.txt");
    assert.equal(result.structuredContent.data.content, "legacy\n");
  } finally {
    await fs.rm(root, { recursive: true, force: true });
  }
});

test("list_dir exposes a virtual root and routes an alias-scoped path", async () => {
  await withMultiRoot(async ({ context }) => {
    const listDir = captureToolHandler(registerListDirTool, context);
    const virtualRoot = await listDir({ relative_path: "." });
    const selectedRoot = await listDir({ relative_path: "second" });

    assert.deepEqual(
      (virtualRoot.structuredContent.data.entries as Array<{ name: string }>).map(
        entry => entry.name,
      ),
      ["first", "second"],
    );
    assert.equal(selectedRoot.structuredContent.root_label, "SECOND");
    assert.equal(selectedRoot.structuredContent.path_scope, "second");
  });
});

test("list_dir exposes authorized directory scopes as directories, not repositories", async () => {
  await withMultiRoot(async ({ context, firstRoot, secondRoot }) => {
    const firstRealPath = await fs.realpath(firstRoot);
    const secondRealPath = await fs.realpath(secondRoot);
    const firstStat = await fs.stat(firstRealPath, { bigint: true });
    const secondStat = await fs.stat(secondRealPath, { bigint: true });
    const makeTarget = (
      alias: string,
      realPath: string,
      kind: ProjectTargetRecord["kind"],
      classificationBasis: NonNullable<ProjectTargetRecord["classification_basis"]>,
      stat: typeof firstStat,
      reason: string,
    ): ProjectTargetRecord => {
      const pathDigest = canonicalPathDigest(realPath);
      return {
        project_identity: `path:${pathDigest}`,
        display_name: alias,
        selected_parent: path.dirname(realPath),
        alias,
        kind,
        status: "ACTIVE",
        canonical_path: realPath,
        canonical_path_digest: pathDigest,
        scan_depth: 1,
        scan_status: "SCANNED",
        classification_basis: classificationBasis,
        identity: { filesystem_device: stat.dev.toString(), filesystem_inode: stat.ino.toString() },
        reason,
        discovered_at: new Date(0).toISOString(),
      };
    };
    context.projectTargets = {
      schemaVersion: 1,
      targets: [
        makeTarget("first", firstRealPath, "repository", "explicit_local_root", firstStat, "EXPLICIT_LOCAL_ROOT"),
        makeTarget("second", secondRealPath, "directory", "explicit_directory_scope", secondStat, "EXPLICIT_DIRECTORY_SCOPE"),
      ],
    };
    context.projectTargetsState = "VALID";

    const listDir = captureToolHandler(registerListDirTool, context);
    const virtualRoot = await listDir({ relative_path: "." });
    const entries = virtualRoot.structuredContent.data.entries as Array<{ name: string; target_kind?: string }>;
    assert.equal(entries.find(entry => entry.name === "first")?.target_kind, "repository");
    assert.equal(entries.find(entry => entry.name === "second")?.target_kind, "directory");
    assert.deepEqual(localRepositories(context).map(repository => repository.repository_alias), ["first"]);
  }, true);
});

test("read_file routes an alias-scoped path", async () => {
  await withMultiRoot(async ({ context }) => {
    const readFile = captureToolHandler(registerReadFileTool, context);
    const result = await readFile({ relative_path: "second/second.txt" });

    assert.equal(result.isError, undefined);
    assert.equal(result.structuredContent.root_label, "SECOND");
    assert.equal(result.structuredContent.path_scope, "second/second.txt");
    assert.equal(result.structuredContent.data.content, "second needle\n");
  });
});

test("search_text routes an alias-scoped path", async () => {
  await withMultiRoot(async ({ context }) => {
    const searchText = captureToolHandler(registerSearchTextTool, context);
    const result = await searchText({
      query: "needle",
      relative_path: "first",
    });
    const matches = result.structuredContent.data.matches as Array<{ path: string }>;

    assert.equal(result.isError, undefined);
    assert.deepEqual(matches.map(match => match.path), ["first/first.txt"]);
  });
});

test("multi-root tools reject missing and unknown aliases", async () => {
  await withMultiRoot(async ({ context }) => {
    const listDir = captureToolHandler(registerListDirTool, context);
    const readFile = captureToolHandler(registerReadFileTool, context);
    const searchText = captureToolHandler(registerSearchTextTool, context);
    const missingListAlias = await listDir({ relative_path: "nested" });
    const missingAlias = await readFile({ relative_path: "first.txt" });
    const unknownAlias = await readFile({ relative_path: "unknown/file.txt" });
    const missingSearchAlias = await searchText({
      query: "needle",
      relative_path: ".",
    });

    assert.equal(missingListAlias.structuredContent.errors[0]?.code, "missing_root_alias");
    assert.equal(missingAlias.isError, true);
    assert.equal(missingAlias.structuredContent.errors[0]?.code, "missing_root_alias");
    assert.equal(unknownAlias.isError, true);
    assert.equal(unknownAlias.structuredContent.errors[0]?.code, "unknown_root_alias");
    assert.equal(missingSearchAlias.isError, true);
    assert.equal(
      missingSearchAlias.structuredContent.errors[0]?.code,
      "missing_root_alias",
    );
  });
});

test("explicit repository alias is anchored to the selected root", async () => {
  await withMultiRoot(async ({ context }) => {
    const readFile = captureToolHandler(registerReadFileTool, context);
    const selected = await readFile({ repository_alias: "first", relative_path: "first/first.txt", source_scope: "LOCAL_ONLY" });
    const mismatch = await readFile({ repository_alias: "first", relative_path: "second/second.txt", source_scope: "LOCAL_ONLY" });

    assert.equal(selected.isError, undefined);
    assert.equal(selected.structuredContent.data.content, "first needle\n");
    assert.equal(mismatch.isError, true);
    assert.equal(mismatch.structuredContent.errors[0]?.code, "REPOSITORY_ALIAS_MISMATCH");
  });
});

test("read_file rejects a symlink that escapes its selected root", async t => {
  await withMultiRoot(async ({ context, firstRoot }) => {
    const outside = await fs.mkdtemp(path.join(os.tmpdir(), "planloop-outside-"));
    await fs.writeFile(path.join(outside, "secret.txt"), "secret\n", "utf8");
    try {
      await fs.symlink(path.join(outside, "secret.txt"), path.join(firstRoot, "escape.txt"));
    } catch (error) {
      t.skip(`Symlink creation unavailable: ${String(error)}`);
      await fs.rm(outside, { recursive: true, force: true });
      return;
    }

    try {
      const readFile = captureToolHandler(registerReadFileTool, context);
      const result = await readFile({ relative_path: "first/escape.txt" });

      assert.equal(result.isError, true);
      assert.equal(result.structuredContent.errors[0]?.code, "symlink_escape");
    } finally {
      await fs.rm(outside, { recursive: true, force: true });
    }
  });
});

test("credential leaves are denied across list/read/search while PM evidence remains readable", async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "planloop-secret-boundary-"));
  try {
    await fs.mkdir(path.join(root, "cloudflared"), { recursive: true });
    await fs.mkdir(path.join(root, ".mcp-runtime", "accepted-bundle"), { recursive: true });
    await fs.writeFile(path.join(root, "cloudflared", "tunnel-token.txt"), "never-expose-sentinel\n", "utf8");
    await fs.writeFile(path.join(root, "cloudflared", "credentials.json"), "never-expose-sentinel\n", "utf8");
    await fs.writeFile(path.join(root, ".mcp-runtime", "cloudflared-token.txt"), "never-expose-sentinel\n", "utf8");
    await fs.writeFile(path.join(root, ".mcp-runtime", "accepted-bundle", "PM_READONLY_HANDOFF.yaml"), "result: READY_FOR_PM_READONLY_ACCEPTANCE\n", "utf8");
    for (const searchEngine of [undefined, { kind: "filesystem_fallback" as const, source: "filesystem_fallback" as const }]) {
      const context = await createPolicyContext(parseConfig(["--root", root]), searchEngine);
      const listDir = captureToolHandler(registerListDirTool, context);
      const readFile = captureToolHandler(registerReadFileTool, context);
      const searchText = captureToolHandler(registerSearchTextTool, context);
      const rootList = await listDir({ relative_path: "." });
      const cloudflaredList = await listDir({ relative_path: "cloudflared" });
      const blockedToken = await readFile({ relative_path: "cloudflared/tunnel-token.txt" });
      const blockedRuntimeToken = await readFile({ relative_path: ".mcp-runtime/cloudflared-token.txt" });
      const blockedCredentials = await readFile({ relative_path: "cloudflared/credentials.json" });
      const evidence = await readFile({ relative_path: ".mcp-runtime/accepted-bundle/PM_READONLY_HANDOFF.yaml" });
      const search = await searchText({ query: "never-expose-sentinel", relative_path: "." });
      assert.equal((rootList.structuredContent.data.entries as Array<{ name: string }>).some(entry => entry.name === ".mcp-runtime"), true);
      assert.equal((cloudflaredList.structuredContent.data.entries as Array<{ name: string }>).some(entry => entry.name === "tunnel-token.txt"), false);
      assert.equal(blockedToken.isError, true);
      assert.equal(blockedRuntimeToken.isError, true);
      assert.equal(blockedCredentials.isError, true);
      assert.match(String(evidence.structuredContent.data.content), /READY_FOR_PM_READONLY_ACCEPTANCE/);
      assert.equal(JSON.stringify(search.structuredContent.data.matches).includes("never-expose-sentinel"), false);
    }
  } finally {
    await fs.rm(root, { recursive: true, force: true });
  }
});

test("list_dir bounds large directory work and structured output", async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "planloop-large-directory-"));
  try {
    await Promise.all(Array.from({ length: 600 }, async (_, index) => {
      await fs.writeFile(path.join(root, `entry-${String(index).padStart(4, "0")}.txt`), "x\n", "utf8");
    }));
    const context = await createPolicyContext(parseConfig(["--root", root]));
    const listDir = captureToolHandler(registerListDirTool, context);
    const result = await listDir({ relative_path: "." });
    assert.equal(result.structuredContent.truncated, true);
    assert.ok((result.structuredContent.data.entries as unknown[]).length <= 500);
    assert.ok(Buffer.byteLength(JSON.stringify(result.structuredContent), "utf8") <= context.config.maxStructuredContentBytes);
  } finally {
    await fs.rm(root, { recursive: true, force: true });
  }
});

async function requestHealth(port: number, hostHeader: string): Promise<number> {
  return new Promise((resolve, reject) => {
    const request = http.request(
      {
        host: "127.0.0.1",
        port,
        path: "/health",
        headers: { host: hostHeader },
      },
      response => {
        response.resume();
        response.on("end", () => resolve(response.statusCode ?? 0));
      },
    );
    request.on("error", reject);
    request.end();
  });
}

test("HTTP app accepts configured hosts and rejects unknown hosts", async () => {
  await withMultiRoot(async ({ context }) => {
    context.config.allowedHosts = ["mcp.example.test"];
    const app = createReadonlyApp(context);
    const server = await new Promise<http.Server>(resolve => {
      const listening = app.listen(0, "127.0.0.1", () => resolve(listening));
    });

    try {
      const address = server.address();
      assert.ok(address && typeof address !== "string");
      assert.equal(await requestHealth(address.port, "mcp.example.test"), 200);
      assert.equal(await requestHealth(address.port, "unknown.example.test"), 403);
    } finally {
      await new Promise<void>((resolve, reject) => {
        server.close(error => (error ? reject(error) : resolve()));
      });
    }
  });
});
