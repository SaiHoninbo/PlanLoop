import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { parseAcc2ShadowAttemptHistoryReadbackV1, type Acc2ShadowAttemptHistoryReadbackV1, type AuthoritativeGoalRepoBindingReadback } from "@planloop/shared-contracts";
import { parseConfig } from "../src/config.js";
import { createPolicyContext } from "../src/policy.js";
import { registerPlanloopSemanticTools } from "../src/tools/planloopSemantic.js";
import { FROZEN_TOOL_NAMES } from "../src/toolSurface.js";

const INTENT_ID = "intent-continuation-1";
const GOAL_ID = "11111111-1111-4111-8111-111111111111";
const WORKSPACE_ID = "22222222-2222-4222-8222-222222222222";
const REPOSITORY_ID = "66666666-6666-4666-8666-666666666666";
const SESSION_ID = "77777777-7777-4777-8777-777777777777";

function git(root: string, args: string[]): void { execFileSync("git", args, { cwd: root, stdio: "ignore" }); }

async function fixture(): Promise<string> {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "planloop-continuation-"));
  await fs.mkdir(path.join(root, "components", "planloop-mcp", "src"), { recursive: true });
  await fs.mkdir(path.join(root, "components", "planloop-mcp", "tests"), { recursive: true });
  await fs.writeFile(path.join(root, "README.md"), "continuation fixture\n", "utf8");
  await fs.writeFile(path.join(root, "components", "planloop-mcp", "src", "fixture.ts"), "export {};\n", "utf8");
  git(root, ["init", "-q", "-b", "main"]); git(root, ["config", "user.name", "PlanLoop Test"]); git(root, ["config", "user.email", "test@example.invalid"]); git(root, ["add", "."]); git(root, ["commit", "-qm", "fixture"]);
  return root;
}

function goalReadback(): AuthoritativeGoalRepoBindingReadback {
  return {
    authority: "CLOUD_AUTHORITATIVE",
    source: "cloud_control_plane",
    goal: { goalId: GOAL_ID, workspaceId: WORKSPACE_ID, organizationId: "33333333-3333-4333-8333-333333333333", codexGoalId: "codex-goal", planloopDisposition: null, providerState: "ACTIVE" },
    goalVersion: { goalVersionId: "44444444-4444-4444-8444-444444444444", goalVersion: 1, contractDigest: "a".repeat(64), contractSchemaVersion: 1 },
    binding: { bindingId: "55555555-5555-4555-8555-555555555555", workspaceId: WORKSPACE_ID, sessionId: SESSION_ID, goalId: GOAL_ID, goalVersionId: "44444444-4444-4444-8444-444444444444", goalVersion: 1, legacyActiveGoalRef: "codex-goal", repositoryId: REPOSITORY_ID, canonicalRemoteIdentity: "https://example.invalid/planloop", branch: "main", inheritedHead: "f".repeat(40), inheritedStatusDigest: "b".repeat(64), authorityRevision: 7, boundAt: "2026-09-14T00:00:00.000Z" },
  };
}

function bootstrap(goalId: string | null = GOAL_ID, authority: "CLOUD_AUTHORITATIVE" | "NOT_PROVEN" = "CLOUD_AUTHORITATIVE"): Record<string, unknown> {
  return { intent: { id: INTENT_ID }, goal: { id: goalId, authority } };
}

function workStatus(decision: string, overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    authority: "CLOUD_AUTHORITATIVE",
    source: "CLOUD_CONTROL_PLANE",
    observedAt: "2026-09-14T00:01:00.000Z",
    contentDigest: "c".repeat(64),
    identity: { workspaceId: WORKSPACE_ID, sessionId: SESSION_ID },
    goal: { goalId: GOAL_ID, intentId: INTENT_ID },
    repository: { repositoryId: REPOSITORY_ID },
    reconciliation: { decision },
    ...overrides,
  };
}

function acc2History(scopeOverrides: Record<string, unknown> = {}): Acc2ShadowAttemptHistoryReadbackV1 {
  return parseAcc2ShadowAttemptHistoryReadbackV1({
    contractVersion: 1,
    authority: "CLOUD_AUTHORITATIVE",
    source: "CLOUD_CONTROL_PLANE",
    scope: {
      organizationId: "33333333-3333-4333-8333-333333333333",
      workspaceId: WORKSPACE_ID,
      sessionId: SESSION_ID,
      membershipId: "88888888-8888-4888-8888-888888888888",
      deviceId: "88888888-8888-4888-8888-888888888888",
      goalId: GOAL_ID,
      goalVersionId: "44444444-4444-4444-8444-444444444444",
      goalVersionDigest: "a".repeat(64),
      repositoryId: REPOSITORY_ID,
      repositoryBindingId: "55555555-5555-4555-8555-555555555555",
      authorityRevision: 7,
      ...scopeOverrides,
    },
    reportedAttemptHistoryV1: {
      contractVersion: 1,
      source: "CLOUD_DEVICE_SIGNED_SHADOW_REPORTS",
      attemptAttribution: "NOT_PROVEN",
      observedThrough: "2026-12-12T12:01:00.000Z",
      reports: [],
      hasMore: false,
      nextBeforeSequence: null,
    },
    executionControl: "NONE",
    enforcement: "DISABLED",
  });
}

async function invoke(
  status: Record<string, unknown> | Error | undefined,
  contextOverrides: Record<string, unknown> = {},
  history?: Acc2ShadowAttemptHistoryReadbackV1 | Error,
  maxStructuredContentBytes?: number,
  requestScopedPm = true,
): Promise<{ result: any; toolNames: string[]; acc2HistoryQueries: Record<string, unknown>[]; cleanup: () => Promise<void> }> {
  const root = await fixture();
  const config = parseConfig(["--root-map", `planloop=${root}`, "--port", "18887"]);
  const base = await createPolicyContext(config);
  const context = {
    ...base,
    authority: { sessionId: SESSION_ID, workspaceId: WORKSPACE_ID, deviceId: "88888888-8888-4888-8888-888888888888", repositoryId: REPOSITORY_ID },
    authoritativePmBootstrap: bootstrap(),
    authoritativeGoalReadback: goalReadback(),
    ...contextOverrides,
    ...(maxStructuredContentBytes === undefined ? {} : { config: { ...base.config, maxStructuredContentBytes } }),
  } as any;
  const handlers = new Map<string, (args: Record<string, unknown>) => Promise<unknown>>();
  const acc2HistoryQueries: Record<string, unknown>[] = [];
  const server = {
    registerTool(name: string, _definition: unknown, handler: (args: Record<string, unknown>) => Promise<unknown>) { handlers.set(name, handler); },
  };
  registerPlanloopSemanticTools(server as never, context, {
    capabilityToken: "bounded-capability",
    controlPlaneClient: {
      getEngineeringWorkStatus: async () => {
        if (status instanceof Error) throw status;
        if (!status) throw new Error("unavailable");
        return status;
      },
      ...(history ? { getAcc2ShadowAttemptHistory: async (_token: string, query: Record<string, unknown>) => {
        acc2HistoryQueries.push({ ...query });
        if (history instanceof Error) throw history;
        return history;
      } } : {}),
    } as any,
  });
  const response = await handlers.get("planloop_context_get")!(
    requestScopedPm ? { intent_id: INTENT_ID, workspace_id: WORKSPACE_ID } : { repository_alias: "planloop" },
  ) as { structuredContent?: unknown };
  return { result: response.structuredContent, toolNames: [...handlers.keys()], acc2HistoryQueries, cleanup: async () => fs.rm(root, { recursive: true, force: true }) };
}

test("authoritative continuation decisions project without granting execution", async () => {
  for (const decision of ["CONTINUE_ALLOWED", "RECONCILE_AND_CONTINUE", "PM_DECISION_REQUIRED"]) {
    const run = await invoke(workStatus(decision));
    try {
      assert.equal(run.result.data.engineering_context_matrix.continuationDecision, decision);
      assert.equal(run.result.data.engineering_context_matrix.projectionAuthority.canGrantExecution, false);
      assert.equal(run.result.authority, "NOT_PROVEN");
    } finally { await run.cleanup(); }
  }
});

test("missing or mismatched continuation correlation fails closed and preserves other context", async () => {
  const cases: Array<{ status: Record<string, unknown> | undefined; context?: Record<string, unknown> }> = [
    { status: undefined },
    { status: workStatus("CONTINUE_ALLOWED", { identity: { workspaceId: "99999999-9999-4999-8999-999999999999", sessionId: SESSION_ID } }) },
    { status: workStatus("CONTINUE_ALLOWED", { goal: { goalId: GOAL_ID, intentId: "other-intent" } }) },
    { status: workStatus("CONTINUE_ALLOWED", { repository: { repositoryId: "99999999-9999-4999-8999-999999999999" } }) },
    { status: workStatus("CONTINUE_ALLOWED", { goal: { goalId: "99999999-9999-4999-8999-999999999999", intentId: INTENT_ID } }) },
    { status: workStatus("CONTINUE_ALLOWED"), context: { authoritativePmBootstrap: bootstrap(GOAL_ID, "NOT_PROVEN") } },
    { status: workStatus("CONTINUE_ALLOWED"), context: { authoritativeGoalReadback: undefined } },
  ];
  for (const current of cases) {
    const run = await invoke(current.status, current.context);
    try {
      const matrix = run.result.data.engineering_context_matrix;
      assert.equal(matrix.continuationDecision, "NOT_PROVEN");
      assert.ok(run.result.data.cloud_pm_context);
      assert.equal(matrix.runtimeCapability.value, "RESTRICTED");
      assert.equal(matrix.repositoryReality.worktreeIdentity, "PROVEN");
    } finally { await run.cleanup(); }
  }
});

test("continuation projection keeps authority boundary and frozen tool surface", async () => {
  const run = await invoke(workStatus("CONTINUE_ALLOWED"));
  try {
    const matrix = run.result.data.engineering_context_matrix;
    assert.deepEqual(matrix.authoritySummary.value, { pm: "NOT_PROVEN", goal: "NOT_PROVEN", writer: "NOT_PROVEN", reviewer: "NOT_PROVEN", runtime: "NOT_PROVEN", observedExecutionAuthorization: "NOT_PROVEN" });
    assert.equal(matrix.pmAcceptance.status, "NOT_PROVEN");
    assert.equal(JSON.stringify(run.result).includes("/private/tmp/"), false);
    assert.equal(run.toolNames.includes("planloop_engineering_work_status_get"), false);
    assert.ok(run.toolNames.every(name => (FROZEN_TOOL_NAMES as readonly string[]).includes(name)));
  } finally { await run.cleanup(); }
});

test("nested PM context carries only exact ACC-2 history as a separate observation", async () => {
  const membershipId = "88888888-8888-4888-8888-888888888888";
  const goalVersionId = "44444444-4444-4444-8444-444444444444";
  const repositoryBindingId = "55555555-5555-4555-8555-555555555555";
  const exactStatus = workStatus("CONTINUE_ALLOWED", {
    identity: { organizationId: "33333333-3333-4333-8333-333333333333", workspaceId: WORKSPACE_ID, sessionId: SESSION_ID, deviceId: "88888888-8888-4888-8888-888888888888", membershipId, authorityRevision: 7 },
    goal: { goalId: GOAL_ID, intentId: INTENT_ID, goalVersionId, goalVersion: 1 },
    repository: { repositoryId: REPOSITORY_ID, repositoryBindingId },
  });
  const exactHistory = acc2History();
  const exact = await invoke(exactStatus, {}, exactHistory);
  try {
    assert.deepEqual(exact.result.data.cloud_acc2_shadow_attempt_history_v1, exactHistory);
    assert.deepEqual(exact.acc2HistoryQueries, [{ workspaceId: WORKSPACE_ID, sessionId: SESSION_ID, deviceId: "88888888-8888-4888-8888-888888888888", goalId: GOAL_ID, limit: 16 }]);
    assert.equal(exact.result.data.engineering_context_matrix.continuationDecision, "CONTINUE_ALLOWED");
    assert.equal(exact.result.authority, "NOT_PROVEN");
    assert.equal(exact.result.data.cloud_acc2_shadow_attempt_history_v1.executionControl, "NONE");
    assert.equal(exact.result.data.cloud_acc2_shadow_attempt_history_v1.enforcement, "DISABLED");
  } finally { await exact.cleanup(); }

  const scopeMismatches: Array<{ name: string; scope: Record<string, unknown> }> = [
    { name: "organization", scope: { organizationId: "99999999-9999-4999-8999-999999999999" } },
    { name: "workspace", scope: { workspaceId: "99999999-9999-4999-8999-999999999999" } },
    { name: "session", scope: { sessionId: "99999999-9999-4999-8999-999999999999" } },
    { name: "membership", scope: { membershipId: "99999999-9999-4999-8999-999999999999" } },
    { name: "device", scope: { deviceId: "99999999-9999-4999-8999-999999999999" } },
    { name: "goal", scope: { goalId: "99999999-9999-4999-8999-999999999999" } },
    { name: "GoalVersion ID", scope: { goalVersionId: "99999999-9999-4999-8999-999999999999" } },
    { name: "GoalVersion digest", scope: { goalVersionDigest: "f".repeat(64) } },
    { name: "repository", scope: { repositoryId: "99999999-9999-4999-8999-999999999999" } },
    { name: "repository binding", scope: { repositoryBindingId: "99999999-9999-4999-8999-999999999999" } },
    { name: "authority revision", scope: { authorityRevision: 8 } },
  ];
  for (const mismatch of scopeMismatches) {
    const result = await invoke(exactStatus, {}, acc2History(mismatch.scope));
    try {
      assert.equal(result.result.data.cloud_acc2_shadow_attempt_history_v1, undefined, mismatch.name);
      assert.ok(result.result.warnings.some((warning: { code: string }) => warning.code === "ACC2_SHADOW_HISTORY_SCOPE_MISMATCH"), mismatch.name);
    } finally { await result.cleanup(); }
  }

  const unavailable = await invoke(exactStatus, {}, new Error("history source unavailable"));
  try {
    assert.equal(unavailable.result.data.cloud_acc2_shadow_attempt_history_v1, undefined);
    assert.equal(unavailable.result.data.engineering_context_matrix.continuationDecision, "CONTINUE_ALLOWED");
    assert.ok(unavailable.result.warnings.some((warning: { code: string }) => warning.code === "ACC2_SHADOW_HISTORY_UNAVAILABLE"));
  } finally { await unavailable.cleanup(); }

  const budgeted = await invoke(exactStatus, {}, exactHistory, 1_024);
  try {
    assert.equal(budgeted.result.data.cloud_acc2_shadow_attempt_history_v1, undefined);
    assert.ok(budgeted.result.warnings.some((warning: { code: string }) => warning.code === "ACC2_SHADOW_HISTORY_OUTPUT_BUDGET"));
    assert.ok(budgeted.result.data.cloud_pm_context);
  } finally { await budgeted.cleanup(); }
});

test("MCP SDK tools/call exposes nested ACC-2 history to the request-scoped PM caller", async () => {
  const root = await fixture();
  const config = parseConfig(["--root-map", `planloop=${root}`, "--port", "18887"]);
  const base = await createPolicyContext(config);
  const context = {
    ...base,
    authority: { sessionId: SESSION_ID, workspaceId: WORKSPACE_ID, deviceId: "88888888-8888-4888-8888-888888888888", repositoryId: REPOSITORY_ID },
    authoritativePmBootstrap: bootstrap(),
    authoritativeGoalReadback: goalReadback(),
  } as any;
  const history = acc2History();
  const server = new McpServer({ name: "planloop-semantic-acc2-test", version: "1.0.0" });
  registerPlanloopSemanticTools(server, context, {
    capabilityToken: "bounded-capability",
    controlPlaneClient: {
      getEngineeringWorkStatus: async () => workStatus("CONTINUE_ALLOWED", {
        identity: { organizationId: "33333333-3333-4333-8333-333333333333", workspaceId: WORKSPACE_ID, sessionId: SESSION_ID, deviceId: context.authority.deviceId, membershipId: "88888888-8888-4888-8888-888888888888", authorityRevision: 7 },
        goal: { goalId: GOAL_ID, intentId: INTENT_ID, goalVersionId: "44444444-4444-4444-8444-444444444444", goalVersion: 1 },
        repository: { repositoryId: REPOSITORY_ID, repositoryBindingId: "55555555-5555-4555-8555-555555555555" },
      }),
      getAcc2ShadowAttemptHistory: async () => history,
    } as any,
  });
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  const client = new Client({ name: "planloop-semantic-acc2-caller", version: "1.0.0" });
  await server.connect(serverTransport);
  await client.connect(clientTransport);
  try {
    const result = await client.callTool({
      name: "planloop_context_get",
      arguments: { intent_id: INTENT_ID, workspace_id: WORKSPACE_ID },
    });
    const structured = result.structuredContent as { data?: Record<string, any>; authority?: string };
    assert.equal(result.isError, undefined);
    assert.deepEqual(structured.data?.cloud_acc2_shadow_attempt_history_v1, history);
    assert.equal(structured.data?.engineering_context_matrix?.continuationDecision, "CONTINUE_ALLOWED");
    assert.equal(structured.authority, "NOT_PROVEN");
    assert.equal(structured.data?.cloud_acc2_shadow_attempt_history_v1.executionControl, "NONE");
    assert.equal(structured.data?.cloud_acc2_shadow_attempt_history_v1.enforcement, "DISABLED");
  } finally {
    await client.close();
    await server.close();
    await fs.rm(root, { recursive: true, force: true });
  }
});

test("local semantic context never reads ambient Cloud ACC-2 history", async () => {
  const history = acc2History();
  const local = await invoke(undefined, {}, history, undefined, false);
  try {
    assert.deepEqual(local.acc2HistoryQueries, []);
    assert.equal(local.result.data.cloud_acc2_shadow_attempt_history_v1, undefined);
    assert.equal(local.result.data.cloud_pm_context, undefined);
    assert.deepEqual(local.result.errors, []);
    assert.equal(local.result.authority, "NOT_PROVEN");
  } finally { await local.cleanup(); }
});
