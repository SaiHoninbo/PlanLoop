import assert from "node:assert/strict";
import crypto from "node:crypto";
import fs from "node:fs/promises";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { parseConfig } from "../src/config.js";
import { createReadonlyApp } from "../src/index.js";
import { createPolicyContext } from "../src/policy.js";
import { LEGACY_PROTOCOL_VERSION } from "../src/protocolAdapter.js";
import { registerListDirTool } from "../src/tools/listDir.js";
import { registerReadFileTool } from "../src/tools/readFile.js";
import { registerRepositoryGitSnapshotTool } from "../src/tools/repositoryGitSnapshot.js";
import { registerSearchTextTool } from "../src/tools/searchText.js";

type ToolResult = { isError?: boolean; structuredContent?: any };
type ToolHandler = (input: Record<string, unknown>) => Promise<ToolResult>;

async function directoryMetadata(root: string, alias: string, metadataPath: string): Promise<void> {
  const canonical = await fs.realpath(root);
  const stat = await fs.stat(canonical, { bigint: true });
  const digest = crypto.createHash("sha256").update(canonical, "utf8").digest("hex");
  const target = {
    project_identity: `path:${digest}`,
    display_name: path.basename(canonical),
    selected_parent: path.dirname(canonical),
    alias,
    kind: "directory",
    status: "ACTIVE",
    canonical_path: canonical,
    canonical_path_digest: digest,
    scan_depth: 1,
    scan_status: "SCANNED",
    classification_basis: "explicit_local_root",
    identity: { filesystem_device: stat.dev.toString(), filesystem_inode: stat.ino.toString() },
    reason: "EXPLICIT_DIRECTORY_ROOT",
    discovered_at: new Date().toISOString(),
  };
  await fs.writeFile(metadataPath, `${JSON.stringify({ schemaVersion: 1, targets: [target] })}\n`, { mode: 0o600 });
}

function captureTools(context: Awaited<ReturnType<typeof createPolicyContext>>) {
  const handlers = new Map<string, ToolHandler>();
  const server = {
    registerTool(name: string, _definition: unknown, callback: ToolHandler) {
      handlers.set(name, callback);
    },
  } as unknown as McpServer;
  registerListDirTool(server, context);
  registerReadFileTool(server, context);
  registerSearchTextTool(server, context);
  registerRepositoryGitSnapshotTool(server, context);
  return async (name: string, input: Record<string, unknown>): Promise<ToolResult> => {
    const handler = handlers.get(name);
    assert.ok(handler, `missing tool handler: ${name}`);
    return handler(input);
  };
}

test("explicit non-Git DIRECTORY roots support list/read/search and do not get Git snapshots", async () => {
  const fixture = await fs.mkdtemp(path.join(os.tmpdir(), "planloop-directory-root-"));
  const root = path.join(fixture, "engineering-evidence");
  const metadataPath = path.join(fixture, "mcp-project-targets.json");
  try {
    await fs.mkdir(root);
    await fs.writeFile(path.join(root, "proof.md"), "DIRECTORY_READ_MARKER\n", "utf8");
    await directoryMetadata(root, "engineering", metadataPath);
    const context = await createPolicyContext(parseConfig([
      "--root-map", `engineering=${root}`,
      "--project-targets-file", metadataPath,
    ]));
    const call = captureTools(context);
    const local = { repository_alias: "engineering", source_scope: "LOCAL_ONLY" };

    const listing = await call("list_dir", { ...local, relative_path: "." });
    assert.equal(listing.isError, undefined);
    assert.ok(listing.structuredContent.data.entries.some((entry: { name: string }) => entry.name === "proof.md"));

    const read = await call("read_file", { ...local, relative_path: "proof.md" });
    assert.equal(read.isError, undefined);
    assert.equal(read.structuredContent.data.content, "DIRECTORY_READ_MARKER\n");

    const search = await call("search_text", { ...local, relative_path: "proof.md", query: "DIRECTORY_READ_MARKER" });
    assert.equal(search.isError, undefined);
    assert.ok(search.structuredContent.data.matches.length > 0);

    const snapshot = await call("repo_git_snapshot_get", {
      repository_alias: "engineering",
      comparison_ref: "HEAD",
    });
    assert.equal(snapshot.isError, true);
    assert.equal(snapshot.structuredContent.errors[0]?.code, "REPOSITORY_NOT_ELIGIBLE");
    assert.equal(snapshot.structuredContent.cleanliness, "UNKNOWN");

    const unclassifiedContext = await createPolicyContext(parseConfig(["--root-map", `engineering=${root}`]));
    const unclassifiedSnapshot = await captureTools(unclassifiedContext)("repo_git_snapshot_get", {
      repository_alias: "engineering",
      comparison_ref: "HEAD",
    });
    assert.equal(unclassifiedSnapshot.isError, true);
    assert.equal(unclassifiedSnapshot.structuredContent.errors[0]?.code, "REPOSITORY_NOT_ELIGIBLE");

    const noGitBin = path.join(fixture, "no-git-bin");
    await fs.mkdir(noGitBin);
    const previousPath = process.env.PATH;
    let noGitContext;
    try {
      process.env.PATH = noGitBin;
      noGitContext = await createPolicyContext(
        parseConfig(["--root-map", `engineering=${root}`, "--project-targets-file", metadataPath]),
        { kind: "filesystem_fallback", source: "filesystem_fallback" },
      );
    } finally {
      if (previousPath === undefined) delete process.env.PATH;
      else process.env.PATH = previousPath;
    }
    const noGitRead = await captureTools(noGitContext)("read_file", { ...local, relative_path: "proof.md" });
    assert.equal(noGitRead.isError, true);
    assert.equal(noGitRead.structuredContent.errors[0]?.code, "root_identity_unavailable");

    const oldRoot = `${root}-old`;
    await fs.rename(root, oldRoot);
    await fs.mkdir(root);
    await fs.writeFile(path.join(root, "proof.md"), "REPLACED_ROOT_MARKER\n", "utf8");
    const changedIdentityRead = await call("read_file", { ...local, relative_path: "proof.md" });
    assert.equal(changedIdentityRead.isError, true);
    assert.equal(changedIdentityRead.structuredContent.errors[0]?.code, "root_identity_changed");
  } finally {
    await fs.rm(fixture, { recursive: true, force: true });
  }
});

test("non-Git DIRECTORY roots serve list/read/search over MCP HTTP on an ephemeral localhost port", async t => {
  const fixture = await fs.mkdtemp(path.join(os.tmpdir(), "planloop-directory-http-"));
  const root = path.join(fixture, "engineering-evidence");
  const metadataPath = path.join(fixture, "mcp-project-targets.json");
  let server: http.Server | undefined;
  try {
    await fs.mkdir(root);
    await fs.writeFile(path.join(root, "proof.md"), "HTTP_DIRECTORY_PROOF_MARKER\n", "utf8");
    await directoryMetadata(root, "engineering", metadataPath);
    const context = await createPolicyContext(parseConfig([
      "--root-map", `engineering=${root}`,
      "--project-targets-file", metadataPath,
    ]));
    const app = createReadonlyApp(context);
    try {
      server = await new Promise<http.Server>((resolve, reject) => {
        const candidate = app.listen(0, "127.0.0.1", () => resolve(candidate));
        candidate.once("error", reject);
      });
    } catch (error) {
      const code = (error as NodeJS.ErrnoException).code;
      if (code === "EPERM" || code === "EACCES") {
        t.skip("this environment denies ephemeral localhost listeners");
        return;
      }
      throw error;
    }
    const address = server.address();
    if (!address || typeof address !== "object") {
      t.skip("this environment does not expose an ephemeral localhost listener");
      return;
    }
    const endpoint = `http://127.0.0.1:${address.port}/mcp`;
    const post = async (payload: Record<string, unknown>) => {
      const response = await fetch(endpoint, {
        method: "POST",
        headers: { accept: "application/json, text/event-stream", "content-type": "application/json" },
        body: JSON.stringify(payload),
      });
      return { status: response.status, body: await response.text() };
    };
    const events = (body: string): Array<Record<string, any>> => body.split(/\r?\n/u)
      .filter(line => line.startsWith("data:"))
      .map(line => {
        try { return JSON.parse(line.slice("data:".length).trim()) as Record<string, any>; }
        catch { return undefined; }
      })
      .filter((event): event is Record<string, any> => Boolean(event));

    const initialized = await post({
      jsonrpc: "2.0",
      id: 1,
      method: "initialize",
      params: {
        protocolVersion: LEGACY_PROTOCOL_VERSION,
        capabilities: {},
        clientInfo: { name: "directory-root-http-test", version: "1.0.0" },
      },
    });
    assert.equal(initialized.status, 200);
    assert.ok(initialized.body.includes(LEGACY_PROTOCOL_VERSION));

    const call = async (id: number, name: string, arguments_: Record<string, unknown>) => {
      const response = await post({
        jsonrpc: "2.0",
        id,
        method: "tools/call",
        params: { name, arguments: arguments_ },
      });
      assert.equal(response.status, 200, `${name} should return an MCP response`);
      const event = events(response.body).find(item => item.id === id);
      assert.ok(event?.result, `${name} should produce a JSON-RPC result`);
      assert.equal(event.result.isError, undefined, `${name} should succeed for the explicitly authorized DIRECTORY`);
      return event.result.structuredContent;
    };
    const common = { repository_alias: "engineering", source_scope: "LOCAL_ONLY" };
    const listing = await call(2, "list_dir", { ...common, relative_path: "." });
    assert.ok(listing.data.entries.some((entry: { name: string }) => entry.name === "proof.md"));
    const read = await call(3, "read_file", { ...common, relative_path: "proof.md" });
    assert.equal(read.data.content, "HTTP_DIRECTORY_PROOF_MARKER\n");
    const search = await call(4, "search_text", { ...common, relative_path: "proof.md", query: "HTTP_DIRECTORY_PROOF_MARKER" });
    assert.ok(search.data.matches.length > 0);
  } finally {
    if (server?.listening) await new Promise<void>(resolve => server!.close(() => resolve()));
    await fs.rm(fixture, { recursive: true, force: true });
  }
});

test("non-controlled isolated local ports keep root identity drift fail-closed", async () => {
  const fixture = await fs.mkdtemp(path.join(os.tmpdir(), "planloop-directory-isolated-port-"));
  const root = path.join(fixture, "engineering-evidence");
  const metadataPath = path.join(fixture, "mcp-project-targets.json");
  try {
    await fs.mkdir(root);
    await fs.writeFile(path.join(root, "proof.md"), "AUTHORIZED_ROOT_MARKER\n", "utf8");
    await directoryMetadata(root, "engineering", metadataPath);
    const context = await createPolicyContext(parseConfig([
      "--port", "18787",
      "--root-map", `engineering=${root}`,
      "--project-targets-file", metadataPath,
    ]));
    assert.equal(context.roots[0]?.identityStatus, "VALID");
    const call = captureTools(context);
    const beforeReplacement = await call("read_file", { repository_alias: "engineering", relative_path: "proof.md", source_scope: "LOCAL_ONLY" });
    assert.equal(beforeReplacement.isError, undefined);
    assert.equal(beforeReplacement.structuredContent.data.content, "AUTHORIZED_ROOT_MARKER\n");

    const oldRoot = `${root}-authorized`;
    await fs.rename(root, oldRoot);
    await fs.mkdir(root);
    await fs.writeFile(path.join(root, "proof.md"), "REPLACEMENT_ROOT_SENTINEL\n", "utf8");
    const afterReplacement = await call("read_file", { repository_alias: "engineering", relative_path: "proof.md", source_scope: "LOCAL_ONLY" });
    assert.equal(afterReplacement.isError, true);
    assert.equal(afterReplacement.structuredContent.errors[0]?.code, "root_identity_changed");
    assert.equal(JSON.stringify(afterReplacement.structuredContent).includes("REPLACEMENT_ROOT_SENTINEL"), false);
  } finally {
    await fs.rm(fixture, { recursive: true, force: true });
  }
});
