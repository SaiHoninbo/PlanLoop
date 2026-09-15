import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import type { AuthoritativeGoalRepoBindingReadback } from "@planloop/shared-contracts";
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

async function invoke(
  status: Record<string, unknown> | Error | undefined,
  contextOverrides: Record<string, unknown> = {},
): Promise<{ result: any; toolNames: string[]; cleanup: () => Promise<void> }> {
  const root = await fixture();
  const config = parseConfig(["--root-map", `planloop=${root}`, "--port", "18887"]);
  const base = await createPolicyContext(config);
  const context = {
    ...base,
    authority: { sessionId: SESSION_ID, workspaceId: WORKSPACE_ID, deviceId: "88888888-8888-4888-8888-888888888888", repositoryId: REPOSITORY_ID },
    authoritativePmBootstrap: bootstrap(),
    authoritativeGoalReadback: goalReadback(),
    ...contextOverrides,
  } as any;
  const handlers = new Map<string, (args: Record<string, unknown>) => Promise<unknown>>();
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
    } as any,
  });
  const response = await handlers.get("planloop_context_get")!({ intent_id: INTENT_ID, workspace_id: WORKSPACE_ID }) as { structuredContent?: unknown };
  return { result: response.structuredContent, toolNames: [...handlers.keys()], cleanup: async () => fs.rm(root, { recursive: true, force: true }) };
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
