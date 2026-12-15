import assert from "node:assert/strict";
import crypto from "node:crypto";
import { execFileSync } from "node:child_process";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { parseConfig } from "../src/config.js";
import { createPolicyContext } from "../src/policy.js";
import { registerReadFileTool } from "../src/tools/readFile.js";

type ToolResult = { isError?: boolean; structuredContent?: any };
type ToolHandler = (input: Record<string, unknown>) => Promise<ToolResult>;

test("8787 repository roots fail closed when origin identity changes after authorization", async () => {
  const fixture = await fs.mkdtemp(path.join(os.tmpdir(), "planloop-repository-identity-drift-"));
  const root = path.join(fixture, "repo");
  const configPath = path.join(fixture, "mcp-roots.conf");
  const metadataPath = path.join(fixture, "mcp-project-targets.json");
  const initialRemote = "https://example.invalid/planloop.git";
  const changedRemote = "https://example.invalid/replacement.git";
  const digest = (value: string) => crypto.createHash("sha256").update(value, "utf8").digest("hex");
  try {
    await fs.mkdir(root);
    execFileSync("git", ["init", "-q", root]);
    execFileSync("git", ["-C", root, "config", "user.name", "PlanLoop Test"]);
    execFileSync("git", ["-C", root, "config", "user.email", "planloop-test@example.invalid"]);
    execFileSync("git", ["-C", root, "remote", "add", "origin", initialRemote]);
    await fs.writeFile(path.join(root, "README.md"), "REMOTE_IDENTITY_MARKER\n", "utf8");
    execFileSync("git", ["-C", root, "add", "README.md"]);
    execFileSync("git", ["-C", root, "commit", "-qm", "fixture"]);

    const canonical = await fs.realpath(root);
    const stat = await fs.stat(canonical, { bigint: true });
    const remoteDigest = digest(initialRemote);
    const target = {
      project_identity: `remote:${remoteDigest}`,
      display_name: "repo",
      selected_parent: fixture,
      alias: "repo",
      kind: "repository",
      status: "ACTIVE",
      canonical_path: canonical,
      canonical_path_digest: digest(canonical),
      scan_depth: 1,
      scan_status: "SCANNED",
      classification_basis: "git_top_level",
      identity: {
        remote: initialRemote,
        filesystem_device: stat.dev.toString(),
        filesystem_inode: stat.ino.toString(),
      },
      reason: "GIT_TOP_LEVEL",
      discovered_at: new Date().toISOString(),
    };
    await fs.writeFile(configPath, `repo=${canonical}\n`, { mode: 0o600 });
    await fs.writeFile(metadataPath, `${JSON.stringify({ schemaVersion: 1, targets: [target] })}\n`, { mode: 0o600 });

    const context = await createPolicyContext(parseConfig([
      "--root-map", `repo=${canonical}`,
      "--project-targets-file", metadataPath,
    ]));
    let handler: ToolHandler | undefined;
    registerReadFileTool({ registerTool(_name: string, _definition: unknown, callback: ToolHandler) { handler = callback; } } as never, context);
    const initialRead = await handler!({ repository_alias: "repo", relative_path: "README.md", source_scope: "LOCAL_ONLY" });
    assert.equal(initialRead.isError, undefined);
    assert.equal(initialRead.structuredContent.data.content, "REMOTE_IDENTITY_MARKER\n");

    execFileSync("git", ["-C", canonical, "remote", "set-url", "origin", changedRemote]);
    const changedRead = await handler!({ repository_alias: "repo", relative_path: "README.md", source_scope: "LOCAL_ONLY" });
    assert.equal(changedRead.isError, true);
    assert.equal(changedRead.structuredContent.errors[0]?.code, "root_identity_changed");

    const listing = execFileSync(process.execPath, [
      path.join(process.cwd(), "scripts", "list-mcp-roots.mjs"), configPath, metadataPath,
    ], { encoding: "utf8" });
    assert.match(listing, /repo\s+REPOSITORY\s+[^\t]+\s+STALE\s+UNAVAILABLE\s+UNAVAILABLE\s+FAIL/u);
  } finally {
    await fs.rm(fixture, { recursive: true, force: true });
  }
});
