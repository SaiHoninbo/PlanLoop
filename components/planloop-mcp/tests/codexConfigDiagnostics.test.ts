import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { parseConfig } from "../src/config.js";
import { CODEX_CONFIG_DIAGNOSTICS_ALIAS, inspectCodexConfigDiagnosticTarget, loadCodexConfigDiagnosticBinding, readMaskedCodexConfig } from "../src/codexConfigDiagnostics.js";
import { createPolicyContext } from "../src/policy.js";
import { registerListDirTool } from "../src/tools/listDir.js";
import { registerReadFileTool } from "../src/tools/readFile.js";
import { registerReadFilesTool } from "../src/tools/readFiles.js";
import { registerSearchTextTool } from "../src/tools/searchText.js";

type ToolResult = { isError?: boolean; structuredContent?: any };
type ToolHandler = (input: Record<string, unknown>) => Promise<ToolResult>;

test("explicit Codex config file approval returns masked diagnostics without adding .codex as a root", async () => {
  const fixture = await fs.mkdtemp(path.join(os.tmpdir(), "planloop-codex-config-diagnostics-"));
  const codexHome = path.join(fixture, ".codex");
  const dataRoot = path.join(fixture, "engineering-evidence");
  const bindingFile = path.join(fixture, "mcp-codex-config-diagnostics.json");
  const rootsFile = path.join(fixture, "mcp-roots.conf");
  const metadataFile = path.join(fixture, "mcp-project-targets.json");
  const previousCodexHome = process.env.CODEX_HOME;
  const previousRootsFile = process.env.MCP_ROOTS_FILE;
  const previousDiagnosticFile = process.env.MCP_CODEX_CONFIG_DIAGNOSTICS_FILE;
  try {
    await fs.mkdir(codexHome);
    await fs.mkdir(dataRoot);
    await fs.writeFile(path.join(codexHome, "config.toml"), [
      "model = \"MOCK_MODEL_PRIVATE_VALUE\"",
      "model_provider = \"MOCK_PROVIDER_PRIVATE_VALUE\"",
      "approval_policy = \"on-request\"",
      "sandbox_mode = \"workspace-write\"",
      "api_key = \"MOCK_SECRET_SENTINEL\"",
      "[projects.\"/tmp/private-name\"]",
      "trust_level = \"trusted\"",
      "[mcp_servers.secret-name]",
      "command = \"MOCK_COMMAND_PRIVATE_VALUE\"",
      "",
    ].join("\n"), "utf8");
    await fs.writeFile(rootsFile, "# root manager audit fixture\n", "utf8");
    await fs.writeFile(metadataFile, '{"schemaVersion":1,"targets":[]}\n', "utf8");
    process.env.CODEX_HOME = codexHome;
    process.env.MCP_ROOTS_FILE = rootsFile;
    delete process.env.MCP_CODEX_CONFIG_DIAGNOSTICS_FILE;

    const unapprovedContext = await createPolicyContext(parseConfig([
      "--root-map", `engineering=${dataRoot}`,
      "--codex-config-diagnostics-file", bindingFile,
    ]), { kind: "filesystem_fallback", source: "filesystem_fallback" });
    assert.equal(unapprovedContext.codexConfigDiagnosticsState, "ABSENT");
    let unapprovedHandler: ToolHandler | undefined;
    registerReadFileTool({ registerTool(_name: string, _definition: unknown, handler: ToolHandler) { unapprovedHandler = handler; } } as never, unapprovedContext);
    const unapprovedRead = await unapprovedHandler!({ repository_alias: CODEX_CONFIG_DIAGNOSTICS_ALIAS, relative_path: "config.toml", source_scope: "LOCAL_ONLY" });
    assert.equal(unapprovedRead.isError, true);
    assert.equal(unapprovedRead.structuredContent.errors[0]?.code, "codex_diagnostics_unavailable");

    const target = await inspectCodexConfigDiagnosticTarget();
    const fileStat = await fs.lstat(target.canonicalPath);
    execFileSync(process.execPath, [
      path.join(process.cwd(), "scripts", "manage-codex-config-diagnostics.mjs"),
      "grant", bindingFile, rootsFile, metadataFile, target.canonicalPath,
    ], { env: process.env });
    assert.equal(fileStat.isFile(), true);
    const bindingStat = await fs.stat(bindingFile);
    assert.equal(bindingStat.mode & 0o077, 0, "file-level approval is owner-only");
    const auditPath = `${rootsFile}.audit.jsonl`;
    const auditText = await fs.readFile(auditPath, "utf8");
    assert.match(auditText, /CODEX_CONFIG_DIAGNOSTIC_GRANT/u);
    assert.equal(auditText.includes(target.canonicalPath), false, "audit stores only the canonical path digest");

    const context = await createPolicyContext(parseConfig([
      "--root-map", `engineering=${dataRoot}`,
      "--codex-config-diagnostics-file", bindingFile,
    ]), { kind: "filesystem_fallback", source: "filesystem_fallback" });
    assert.equal(context.codexConfigDiagnosticsState, "VALID");
    assert.equal(context.rootByAlias.has(CODEX_CONFIG_DIAGNOSTICS_ALIAS), false);
    assert.equal(context.roots.some(root => root.rootRealPath === codexHome), false);

    const handlers = new Map<string, ToolHandler>();
    const server = {
      registerTool(name: string, _definition: unknown, handler: ToolHandler) { handlers.set(name, handler); },
    } as unknown as McpServer;
    registerListDirTool(server, context);
    registerReadFileTool(server, context);
    registerReadFilesTool(server, context);
    registerSearchTextTool(server, context);
    const call = async (name: string, input: Record<string, unknown>) => {
      const handler = handlers.get(name);
      assert.ok(handler, `missing tool: ${name}`);
      return handler(input);
    };

    const listed = await call("list_dir", { repository_alias: CODEX_CONFIG_DIAGNOSTICS_ALIAS, relative_path: ".", source_scope: "LOCAL_ONLY" });
    assert.equal(listed.isError, undefined);
    assert.deepEqual(listed.structuredContent.data.entries.map((entry: { name: string }) => entry.name), ["config.toml"]);

    const read = await call("read_file", { repository_alias: CODEX_CONFIG_DIAGNOSTICS_ALIAS, relative_path: "config.toml", source_scope: "LOCAL_ONLY" });
    assert.equal(read.isError, undefined);
    assert.equal(read.structuredContent.data.full_source_content_digest, null);
    assert.equal(read.structuredContent.data.digest_basis, "UNAVAILABLE");
    assert.equal(read.structuredContent.data.status_digest, null);
    assert.equal(read.structuredContent.data.read_observation.observation_coherence, "PARTIAL");
    assert.equal(read.structuredContent.warnings.some((warning: { code: string }) => warning.code === "repository_state_not_observed"), true);
    assert.equal(JSON.stringify(read.structuredContent).includes(target.canonicalPath), false);
    const projected = read.structuredContent.data.content;
    assert.match(projected, /"model": true/u);
    assert.match(projected, /"approval_policy": true/u);
    assert.match(projected, /"mcp_server_count": 1/u);
    assert.match(projected, /"secret_like_key_count": 1/u);
    for (const privateValue of ["MOCK_MODEL_PRIVATE_VALUE", "MOCK_PROVIDER_PRIVATE_VALUE", "MOCK_SECRET_SENTINEL", "MOCK_COMMAND_PRIVATE_VALUE", "/tmp/private-name", "secret-name"]) {
      assert.equal(projected.includes(privateValue), false, `masked output leaked ${privateValue}`);
    }

    const sourceFiles = await call("read_files", { repository_alias: CODEX_CONFIG_DIAGNOSTICS_ALIAS, requests: [{ relative_path: "config.toml" }] });
    assert.equal(sourceFiles.isError, true);
    assert.equal(sourceFiles.structuredContent.errors[0]?.code, "codex_diagnostics_read_file_only");
    assert.equal(JSON.stringify(sourceFiles.structuredContent).includes("MOCK_SECRET_SENTINEL"), false);
    const search = await call("search_text", { repository_alias: CODEX_CONFIG_DIAGNOSTICS_ALIAS, query: "MOCK_SECRET_SENTINEL" });
    assert.equal(search.isError, true);
    assert.equal(search.structuredContent.errors[0]?.code, "codex_diagnostics_read_file_only");
    assert.equal(JSON.stringify(search.structuredContent.data.matches).includes("MOCK_SECRET_SENTINEL"), false);

    const replacedPath = path.join(codexHome, "config.old");
    await fs.rename(target.canonicalPath, replacedPath);
    await fs.writeFile(target.canonicalPath, "model = \"REPLACEMENT_PRIVATE_VALUE\"\n", "utf8");
    await assert.rejects(
      () => readMaskedCodexConfig(context.codexConfigDiagnostics!),
      error => error instanceof Error && !error.message.includes(target.canonicalPath),
    );
    await fs.rm(target.canonicalPath, { force: true });
    await assert.rejects(
      () => readMaskedCodexConfig(context.codexConfigDiagnostics!),
      error => error instanceof Error && error.message === "CODEX_CONFIG_DIAGNOSTIC_READ_UNAVAILABLE" && !error.message.includes(codexHome),
      "filesystem read failures must not expose the absolute Codex Home path",
    );

    execFileSync(process.execPath, [
      path.join(process.cwd(), "scripts", "manage-codex-config-diagnostics.mjs"),
      "revoke", bindingFile, rootsFile, metadataFile,
    ], { env: process.env });
    const afterRevoke = await call("read_file", { repository_alias: CODEX_CONFIG_DIAGNOSTICS_ALIAS, relative_path: "config.toml", source_scope: "LOCAL_ONLY" });
    assert.equal(afterRevoke.isError, true);
    assert.equal(afterRevoke.structuredContent.errors[0]?.code, "codex_diagnostics_unavailable");
    const auditRecords = (await fs.readFile(auditPath, "utf8")).trim().split("\n").map(line => JSON.parse(line));
    assert.deepEqual(auditRecords.map((record: { action: string }) => record.action), ["CODEX_CONFIG_DIAGNOSTIC_GRANT", "CODEX_CONFIG_DIAGNOSTIC_REVOKE"]);
  } finally {
    if (previousCodexHome === undefined) delete process.env.CODEX_HOME;
    else process.env.CODEX_HOME = previousCodexHome;
    if (previousRootsFile === undefined) delete process.env.MCP_ROOTS_FILE;
    else process.env.MCP_ROOTS_FILE = previousRootsFile;
    if (previousDiagnosticFile === undefined) delete process.env.MCP_CODEX_CONFIG_DIAGNOSTICS_FILE;
    else process.env.MCP_CODEX_CONFIG_DIAGNOSTICS_FILE = previousDiagnosticFile;
    await fs.rm(fixture, { recursive: true, force: true });
  }
});

test("Codex masked diagnostic binding rejects a replaced or symlinked config file", async () => {
  const fixture = await fs.mkdtemp(path.join(os.tmpdir(), "planloop-codex-config-identity-"));
  const codexHome = path.join(fixture, ".codex");
  const bindingFile = path.join(fixture, "mcp-codex-config-diagnostics.json");
  const previousCodexHome = process.env.CODEX_HOME;
  const previousRootsFile = process.env.MCP_ROOTS_FILE;
  const previousDiagnosticFile = process.env.MCP_CODEX_CONFIG_DIAGNOSTICS_FILE;
  try {
    await fs.mkdir(codexHome);
    const configPath = path.join(codexHome, "config.toml");
    await fs.writeFile(configPath, "model = \"safe\"\n", "utf8");
    const rootsFile = path.join(fixture, "mcp-roots.conf");
    const metadataFile = path.join(fixture, "mcp-project-targets.json");
    await fs.writeFile(rootsFile, "# roots\n", "utf8");
    await fs.writeFile(metadataFile, '{"schemaVersion":1,"targets":[]}\n', "utf8");
    process.env.CODEX_HOME = codexHome;
    process.env.MCP_ROOTS_FILE = rootsFile;
    delete process.env.MCP_CODEX_CONFIG_DIAGNOSTICS_FILE;
    const target = await inspectCodexConfigDiagnosticTarget();
    execFileSync(process.execPath, [path.join(process.cwd(), "scripts", "manage-codex-config-diagnostics.mjs"), "grant", bindingFile, rootsFile, metadataFile, target.canonicalPath], { env: process.env });
    const oldPath = path.join(codexHome, "config.old");
    await fs.rename(configPath, oldPath);
    await fs.writeFile(configPath, "model = \"replacement\"\n", "utf8");
    const context = await createPolicyContext(parseConfig([
      "--root-map", `safe=${fixture}`,
      "--codex-config-diagnostics-file", bindingFile,
    ]), { kind: "filesystem_fallback", source: "filesystem_fallback" });
    assert.equal(context.codexConfigDiagnosticsState, "INVALID");
    await fs.rm(configPath, { force: true });
    await fs.symlink(oldPath, configPath);
    assert.equal((await loadCodexConfigDiagnosticBinding(bindingFile)).state, "INVALID");
  } finally {
    if (previousCodexHome === undefined) delete process.env.CODEX_HOME;
    else process.env.CODEX_HOME = previousCodexHome;
    if (previousRootsFile === undefined) delete process.env.MCP_ROOTS_FILE;
    else process.env.MCP_ROOTS_FILE = previousRootsFile;
    if (previousDiagnosticFile === undefined) delete process.env.MCP_CODEX_CONFIG_DIAGNOSTICS_FILE;
    else process.env.MCP_CODEX_CONFIG_DIAGNOSTICS_FILE = previousDiagnosticFile;
    await fs.rm(fixture, { recursive: true, force: true });
  }
});
