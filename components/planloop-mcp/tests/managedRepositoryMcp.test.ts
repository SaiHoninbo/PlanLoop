import test from "node:test";
import assert from "node:assert/strict";
import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { EngineeringIntentCloudError } from "../src/pm/engineeringIntentCloudClient.js";
import { EXECUTION_RECOVERY_READBACK_TOOL_NAME, registerExecutionRecoveryReadbackTool, registerManagedRepositoryTools } from "../src/tools/managedRepositoryMcp.js";
import { MANAGED_REPOSITORY_TOOLS } from "@planloop/shared-contracts";

type ToolHandler = (input: Record<string, unknown>) => Promise<Record<string, unknown>>;

function registerTools(client: Record<string, (...args: any[]) => Promise<any>>) {
  const handlers = new Map<string, ToolHandler>();
  const configs = new Map<string, Record<string, unknown>>();
  const server = {
    registerTool: (name: string, config: Record<string, unknown>, handler: ToolHandler) => { handlers.set(name, handler); configs.set(name, config); },
  } as unknown as McpServer;
  registerManagedRepositoryTools(server, client as never, "Bearer workspace-test");
  registerExecutionRecoveryReadbackTool(server, client as never, "Bearer workspace-test");
  return { handlers, configs };
}

test("managed repository adapter exposes only sanitized provenance and keeps its generic message", async () => {
  const requestId = "00000000-0000-4000-8000-000000000006";
  let cloudCalls = 0;
  const { handlers } = registerTools({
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
  const { handlers } = registerTools({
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
  const { handlers } = registerTools({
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

test("Native Recovery tool is read-only, workspace-scoped and requests only the exact Cloud Job and Run", async () => {
  assert.equal(MANAGED_REPOSITORY_TOOLS.includes(EXECUTION_RECOVERY_READBACK_TOOL_NAME as never), false, "the Cloud-only Recovery tool must not enter the shared local 8787 tool catalog");
  const calls: Array<{ bearer: string; input: Record<string, unknown> }> = [];
  const { handlers, configs } = registerTools({
    callManagedRepositoryTool: async () => ({}),
    readExecutionRecoveryReadback: async (bearer, input) => {
      calls.push({ bearer, input });
      return { messageType: "execution.run.recovery.readback", admission: { requestId: "00000000-0000-4000-8000-000000000101" }, executionAuthority: false };
    },
    readExecutionRecoveryDiagnostics: async () => { throw new Error("diagnostics must not be called on a successful strict readback"); },
  });
  const handler = handlers.get(EXECUTION_RECOVERY_READBACK_TOOL_NAME);
  assert.ok(handler);
  const workspaceId = "00000000-0000-4000-8000-000000000002";
  const sessionId = "00000000-0000-4000-8000-000000000003";
  const jobId = "00000000-0000-4000-8000-000000000004";
  const executionRunId = "00000000-0000-4000-8000-000000000005";
  const result = await handler({ workspace_id: workspaceId, session_id: sessionId, job_id: jobId, execution_run_id: executionRunId, repository_alias: "planloop" });
  assert.deepEqual(calls, [{ bearer: "Bearer workspace-test", input: { workspaceId, sessionId, jobId, executionRunId } }]);
  assert.deepEqual(result.structuredContent, {
    authority: "CLOUD_AUTHORITATIVE", source: "CLOUD_CONTROL_PLANE", executionAuthority: false,
    automaticContinuation: false, originalAdmissionRequestId: "00000000-0000-4000-8000-000000000101",
    readback: { messageType: "execution.run.recovery.readback", admission: { requestId: "00000000-0000-4000-8000-000000000101" }, executionAuthority: false },
  });
  assert.deepEqual(configs.get(EXECUTION_RECOVERY_READBACK_TOOL_NAME)?.annotations, {
    readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false,
  });
  assert.deepEqual((configs.get(EXECUTION_RECOVERY_READBACK_TOOL_NAME)?._meta as Record<string, unknown>).securitySchemes, [
    { type: "oauth2", scopes: ["planloop.workspace"] },
  ]);
});

test("Native Recovery tool falls back only for exact binding blockers and diagnostics never grant authority", async () => {
  const diagnostic = {
    authority: "NOT_PROVEN", source: "cloud_control_plane", executionAuthority: false, automaticContinuation: false,
    diagnosticRequestId: null, diagnosticObservedAt: null,
    jobId: "00000000-0000-4000-8000-000000000004", executionRunId: "00000000-0000-4000-8000-000000000005",
    observedAt: null, primaryFailureCode: "RECOVERY_SESSION_BINDING_MISMATCH", goalAuthorityFailureCode: null,
    staleBindingReason: "STALE_AUTHORITY_REVISION",
    coverage: { jobsTruncated: null, writerScope: null, runningJobsTruncated: false, bindingScope: "RETURNED_SESSION_REPOSITORY_BINDINGS_ONLY" },
    matchingRunCount: 0, run: null,
  };
  const calls: Array<Record<string, unknown>> = [];
  const { handlers } = registerTools({
    callManagedRepositoryTool: async () => ({}),
    readExecutionRecoveryReadback: async () => { throw new EngineeringIntentCloudError("FORBIDDEN", "private detail", 403, undefined, "RECOVERY_SESSION_BINDING_MISMATCH"); },
    readExecutionRecoveryDiagnostics: async (_bearer, input) => { calls.push(input); return diagnostic; },
  });
  const handler = handlers.get(EXECUTION_RECOVERY_READBACK_TOOL_NAME);
  assert.ok(handler);
  const workspaceId = "00000000-0000-4000-8000-000000000002";
  const sessionId = "00000000-0000-4000-8000-000000000003";
  const jobId = "00000000-0000-4000-8000-000000000004";
  const executionRunId = "00000000-0000-4000-8000-000000000005";
  const result = await handler({ workspace_id: workspaceId, session_id: sessionId, job_id: jobId, execution_run_id: executionRunId, repository_alias: "planloop" });
  assert.deepEqual(calls, [{ workspaceId, sessionId, jobId, executionRunId, repositoryAlias: "planloop", primaryFailureCode: "RECOVERY_SESSION_BINDING_MISMATCH" }]);
  assert.deepEqual(result.structuredContent, diagnostic);
  assert.equal(result.isError, undefined);
  assert.doesNotMatch(JSON.stringify(result), /private detail/u);

  const noFallback = registerTools({
    callManagedRepositoryTool: async () => ({}),
    readExecutionRecoveryReadback: async () => { throw new EngineeringIntentCloudError("FORBIDDEN", "generic deny", 403); },
    readExecutionRecoveryDiagnostics: async () => { throw new Error("must not fall back without a recognized authority blocker"); },
  }).handlers.get(EXECUTION_RECOVERY_READBACK_TOOL_NAME);
  assert.ok(noFallback);
  const denied = await noFallback({ workspace_id: workspaceId, session_id: sessionId, job_id: jobId, execution_run_id: executionRunId, repository_alias: "planloop" });
  assert.equal(denied.isError, true);
  assert.equal((denied.structuredContent as Record<string, unknown>).error, "FORBIDDEN");
});
