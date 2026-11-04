import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { parseConfig } from "../src/config.js";
import {
  createPolicyContext,
  DENY_PATTERNS,
  ripgrepDenyGlobArgs,
} from "../src/policy.js";
import { registerReadFileTool } from "../src/tools/readFile.js";
import { registerReadFilesTool } from "../src/tools/readFiles.js";
import { registerSearchTextTool } from "../src/tools/searchText.js";

type ToolResult = { isError?: boolean; structuredContent?: unknown };
type ToolHandler = (input: never) => Promise<ToolResult>;

function asRecord(value: unknown): Record<string, unknown> {
  assert.ok(value && typeof value === "object" && !Array.isArray(value));
  return value as Record<string, unknown>;
}

function firstErrorCode(value: unknown): string | undefined {
  const errors = asRecord(value).errors;
  assert.ok(Array.isArray(errors));
  const error = errors[0];
  return error ? String(asRecord(error).code) : undefined;
}

function captureHandlers(context: Awaited<ReturnType<typeof createPolicyContext>>) {
  const handlers = new Map<string, ToolHandler>();
  const server = {
    registerTool(name: string, _definition: unknown, callback: ToolHandler) {
      handlers.set(name, callback);
    },
  };
  registerReadFileTool(server as never, context);
  registerReadFilesTool(server as never, context);
  registerSearchTextTool(server as never, context);
  return async (name: string, args: Record<string, unknown>): Promise<ToolResult> => {
    const handler = handlers.get(name);
    assert.ok(handler, `missing registered tool ${name}`);
    return handler(args as never);
  };
}

test("sensitive filenames are denied across read and search tools, including case and symlink variants", async () => {
  const fixtureBase = await fs.mkdtemp(path.join(os.tmpdir(), "planloop-sensitive-file-deny-"));
  const root = path.join(fixtureBase, "root");
  const outside = path.join(fixtureBase, "outside");
  const deniedFixtures = [
    ".env",
    ".ENV.production",
    "certs/apns.pem",
    "certs/APNS.P12",
    "certs/deployment_cert.DER",
    "certs/upload-key.jks 1",
    "certs/upload-key.JKS 1",
    "auth.json",
    "Auth.JSON",
    "nested/credentials.json",
    "nested/CONFIG.TOML",
    "nested/access.token",
    "nested/token.txt",
    "nested/secrets.json",
    "nested/password.txt",
    "nested/Passwords.JSON",
    "nested/api_key.txt",
    "nested/API-KEY.JSON",
    "nested/secret.txt",
    "firebase.json",
    "Firebase.JSON",
    "android/app/google-services.json",
    "android/app/GOOGLE-SERVICES.JSON",
    "ios/Runner/GoogleService-Info.plist",
    "ios/Runner/GoogleService-Info.PLIST",
  ];
  const previousTargetsFile = process.env.MCP_PROJECT_TARGETS_FILE;
  const previousRootsFile = process.env.MCP_ROOTS_FILE;
  delete process.env.MCP_PROJECT_TARGETS_FILE;
  delete process.env.MCP_ROOTS_FILE;

  try {
    await fs.mkdir(root, { recursive: true });
    await fs.mkdir(outside, { recursive: true });
    for (const relativePath of deniedFixtures) {
      const absolutePath = path.join(root, relativePath);
      await fs.mkdir(path.dirname(absolutePath), { recursive: true });
      await fs.writeFile(absolutePath, "MOCK_SECRET_SENTINEL_ONLY\n", "utf8");
    }
    await fs.mkdir(path.join(root, "aliases"), { recursive: true });
    await fs.writeFile(path.join(root, "README.md"), "SAFE_READ_MARKER\n", "utf8");
    const outsideSecret = path.join(outside, "outside-secret.txt");
    await fs.writeFile(outsideSecret, "MOCK_OUTSIDE_SENTINEL_ONLY\n", "utf8");
    await fs.symlink("../certs/APNS.P12", path.join(root, "aliases", "secret-link.txt"));
    await fs.symlink(outsideSecret, path.join(root, "aliases", "outside-link.txt"));

    const context = await createPolicyContext(parseConfig(["--root", root]));
    const callTool = captureHandlers(context);
    const deniedRequests = [...deniedFixtures, "android\\app\\GOOGLE-SERVICES.JSON"];

    assert.ok(DENY_PATTERNS.length > 0);
    assert.ok(ripgrepDenyGlobArgs().includes("--glob-case-insensitive"));

    const safeRead = await callTool("read_file", { relative_path: "README.md" });
    assert.equal(asRecord(asRecord(safeRead.structuredContent).data).content, "SAFE_READ_MARKER\n");
    const safeBatch = await callTool("read_files", {
      requests: [{ relative_path: "README.md" }],
    });
    const safeItems = asRecord(asRecord(safeBatch.structuredContent).data).items;
    assert.ok(Array.isArray(safeItems));
    assert.equal(asRecord(safeItems[0]).content, "SAFE_READ_MARKER\n");
    const safeSearch = await callTool("search_text", {
      query: "SAFE_READ_MARKER",
      relative_path: ".",
    });
    const safeMatches = asRecord(asRecord(safeSearch.structuredContent).data).matches;
    assert.ok(Array.isArray(safeMatches));
    assert.ok(safeMatches.some(match => String(asRecord(match).path).endsWith("README.md")));

    for (const relativePath of deniedRequests) {
      const single = await callTool("read_file", { relative_path: relativePath });
      assert.equal(single.isError, true, `read_file should reject ${relativePath}`);
      assert.equal(firstErrorCode(single.structuredContent), "deny_pattern", relativePath);

      const batch = await callTool("read_files", {
        requests: [{ relative_path: relativePath }],
      });
      const batchData = asRecord(asRecord(batch.structuredContent).data);
      assert.ok(Array.isArray(batchData.items));
      const item = asRecord(batchData.items[0]);
      assert.equal(firstErrorCode(item), "deny_pattern", `read_files: ${relativePath}`);

      const search = await callTool("search_text", {
        query: "MOCK_SECRET_SENTINEL_ONLY",
        relative_path: relativePath,
      });
      assert.equal(search.isError, true, `search_text should reject ${relativePath}`);
      assert.equal(firstErrorCode(search.structuredContent), "deny_pattern", `search_text: ${relativePath}`);
    }

    for (const toolName of ["read_file", "read_files", "search_text"]) {
      const request = toolName === "read_files"
        ? { requests: [{ relative_path: "aliases/secret-link.txt" }] }
        : { relative_path: "aliases/secret-link.txt", query: "MOCK_SECRET_SENTINEL_ONLY" };
      const result = await callTool(toolName, request);
      const code = toolName === "read_files"
        ? firstErrorCode(asRecord(asRecord(result.structuredContent).data).items instanceof Array
          ? (asRecord(result.structuredContent).data.items as unknown[])[0]
          : undefined)
        : firstErrorCode(result.structuredContent);
      assert.equal(code, "deny_pattern", `${toolName} should reject a symlink to a denied file`);

      const outsideRequest = toolName === "read_files"
        ? { requests: [{ relative_path: "aliases/outside-link.txt" }] }
        : { relative_path: "aliases/outside-link.txt", query: "MOCK_OUTSIDE_SENTINEL_ONLY" };
      const outsideResult = await callTool(toolName, outsideRequest);
      const outsideCode = toolName === "read_files"
        ? firstErrorCode(asRecord(asRecord(outsideResult.structuredContent).data).items instanceof Array
          ? (asRecord(outsideResult.structuredContent).data.items as unknown[])[0]
          : undefined)
        : firstErrorCode(outsideResult.structuredContent);
      assert.equal(outsideCode, "symlink_escape", `${toolName} should reject a symlink escaping the root`);
    }

    const recursiveSearch = await callTool("search_text", {
      query: "MOCK_SECRET_SENTINEL_ONLY",
      relative_path: ".",
    });
    const recursiveData = asRecord(asRecord(recursiveSearch.structuredContent).data);
    assert.deepEqual(recursiveData.matches, [], "recursive search must not return denied fixture contents");

    const fallbackContext = await createPolicyContext(parseConfig(["--root", root]), {
      kind: "filesystem_fallback",
      source: "filesystem_fallback",
    });
    const fallbackTool = captureHandlers(fallbackContext);
    const fallbackSearch = await fallbackTool("search_text", {
      query: "MOCK_SECRET_SENTINEL_ONLY",
      relative_path: ".",
    });
    const fallbackData = asRecord(asRecord(fallbackSearch.structuredContent).data);
    assert.deepEqual(fallbackData.matches, [], "filesystem fallback must not return denied fixture contents");

    for (const toolName of ["read_file", "read_files", "search_text"]) {
      const traversalRequest = toolName === "read_files"
        ? { requests: [{ relative_path: "../outside/outside-secret.txt" }] }
        : { relative_path: "../outside/outside-secret.txt", query: "MOCK_OUTSIDE_SENTINEL_ONLY" };
      const traversal = await callTool(toolName, traversalRequest);
      const traversalCode = toolName === "read_files"
        ? firstErrorCode(asRecord(asRecord(traversal.structuredContent).data).items instanceof Array
          ? (asRecord(traversal.structuredContent).data.items as unknown[])[0]
          : undefined)
        : firstErrorCode(traversal.structuredContent);
      assert.equal(traversalCode, "path_traversal", `${toolName} should reject parent traversal`);
    }
  } finally {
    await fs.rm(fixtureBase, { recursive: true, force: true });
    if (previousTargetsFile === undefined) delete process.env.MCP_PROJECT_TARGETS_FILE;
    else process.env.MCP_PROJECT_TARGETS_FILE = previousTargetsFile;
    if (previousRootsFile === undefined) delete process.env.MCP_ROOTS_FILE;
    else process.env.MCP_ROOTS_FILE = previousRootsFile;
  }
});
