import test from "node:test";
import assert from "node:assert/strict";
import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { EngineeringIntentCloudError } from "../src/pm/engineeringIntentCloudClient.js";
import { registerManagedRepositoryTools } from "../src/tools/managedRepositoryMcp.js";

type ToolHandler = (input: Record<string, unknown>) => Promise<Record<string, unknown>>;

function registerTools(client: { callManagedRepositoryTool: (...args: any[]) => Promise<unknown> }) {
  const handlers = new Map<string, ToolHandler>();
  const server = {
    registerTool: (name: string, _config: unknown, handler: ToolHandler) => { handlers.set(name, handler); },
  } as unknown as McpServer;
  registerManagedRepositoryTools(server, client as never, "Bearer workspace-test");
  return handlers;
}

test("managed repository adapter exposes only sanitized provenance and keeps its generic message", async () => {
  const requestId = "00000000-0000-4000-8000-000000000006";
  let cloudCalls = 0;
  const handlers = registerTools({
    callManagedRepositoryTool: async () => {
      cloudCalls += 1;
      throw new EngineeringIntentCloudError(
        "MANAGED_REPOSITORY_SESSION_UNAVAILABLE",
        "untrusted Cloud message containing a token and private path",
        409,
        { requestId, failureStage: "SESSION_SELECTION", httpStatus: 409 },
      );
    },
  });
  const call = handlers.get("planloop_engineering_work_status_get");
  assert.ok(call);
  const result = await call({
    workspace_id: "00000000-0000-4000-8000-000000000002",
    repository_alias: "planloop",
    intent_id: "m2c-internal-acceptance-20261119",
  });

  assert.equal(cloudCalls, 1);
  assert.equal(result.isError, true);
  assert.deepEqual(result.structuredContent, {
    error: "MANAGED_REPOSITORY_SESSION_UNAVAILABLE",
    message: "The selected repository needs an active Desktop Goal and a connected managed Tunnel.",
    diagnostic: { requestId, failureStage: "SESSION_SELECTION", httpStatus: 409 },
  });
  assert.deepEqual(JSON.parse((result.content as Array<{ text: string }>)[0]!.text), result.structuredContent);
  assert.doesNotMatch(JSON.stringify(result), /untrusted Cloud message|token|private path/u);
});

test("managed repository adapter preserves legacy status-only error shape", async () => {
  const handlers = registerTools({
    callManagedRepositoryTool: async () => {
      throw new EngineeringIntentCloudError("CONFLICT", "generic conflict", 409);
    },
  });
  const call = handlers.get("planloop_engineering_work_status_get");
  assert.ok(call);
  const result = await call({
    workspace_id: "00000000-0000-4000-8000-000000000002",
    repository_alias: "planloop",
    intent_id: "m2c-internal-acceptance-20261119",
  });

  assert.equal(result.isError, true);
  assert.equal(result.structuredContent, undefined);
  assert.deepEqual(JSON.parse((result.content as Array<{ text: string }>)[0]!.text), {
    error: "CONFLICT",
    message: "The selected repository needs an active Desktop Goal and a connected managed Tunnel.",
  });
});

test("managed repository adapter identifies cleanup uncertainty without claiming revocation", async () => {
  const requestId = "00000000-0000-4000-8000-000000000007";
  const handlers = registerTools({
    callManagedRepositoryTool: async () => {
      throw new EngineeringIntentCloudError(
        "MANAGED_REPOSITORY_CAPABILITY_REVOKE_FAILED",
        "untrusted backend detail must not escape",
        503,
        { requestId, failureStage: "CAPABILITY_CLEANUP", httpStatus: 503 },
      );
    },
  });
  const call = handlers.get("repo_git_snapshot_get");
  assert.ok(call);
  const result = await call({ workspace_id: "00000000-0000-4000-8000-000000000002", repository_alias: "planloop" });
  const structured = result.structuredContent as Record<string, unknown>;
  assert.equal(structured.error, "MANAGED_REPOSITORY_CAPABILITY_REVOKE_FAILED");
  assert.equal(structured.message, "Cloud could not confirm cleanup of the managed-read capability.");
  assert.deepEqual(structured.diagnostic, { requestId, failureStage: "CAPABILITY_CLEANUP", httpStatus: 503 });
  assert.doesNotMatch(JSON.stringify(result), /revoked|untrusted backend detail/u);
});
