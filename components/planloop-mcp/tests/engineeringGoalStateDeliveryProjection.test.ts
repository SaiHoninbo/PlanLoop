import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import {
  buildEngineeringContextMatrix,
  type EngineeringContextMatrix,
  type EngineeringContextMatrixInput,
} from "@planloop/shared-contracts";
import { parseConfig } from "../src/config.js";
import { createPolicyContext } from "../src/policy.js";
import { projectEngineeringGoalStateDelivery } from "../src/semantic/engineeringGoalStateDeliveryProjection.js";
import { registerPlanloopSemanticTools } from "../src/tools/planloopSemantic.js";
import { FROZEN_TOOL_NAMES } from "../src/toolSurface.js";

const PROVENANCE = { sourceReference: "test", sourceRevision: 1, observedAt: "2026-09-14T00:00:00.000Z", payloadDigest: "a".repeat(64) };

function matrix(overrides: Partial<EngineeringContextMatrixInput> = {}): EngineeringContextMatrix {
  return buildEngineeringContextMatrix({
    workIdentity: { status: "PROVEN", value: { goalId: "goal-1", goalVersionId: "version-1", repositoryBindingId: "binding-1" }, provenance: PROVENANCE },
    lifecyclePhase: { status: "PROVEN", value: "EXECUTION", provenance: PROVENANCE },
    engineeringVisibility: { status: "PROVEN", value: "FRESH_READ", provenance: PROVENANCE },
    evidenceSummary: { status: "PARTIAL", value: { provenance: "PROVEN", freshness: "FRESH", coverage: "COMPLETE", applicability: "PROVEN", verification: "NOT_PROVEN", runtimeExecution: "NOT_PROVEN" }, provenance: PROVENANCE },
    authoritySummary: { status: "NOT_PROVEN", value: { pm: "NOT_PROVEN", goal: "NOT_PROVEN", writer: "NOT_PROVEN", reviewer: "NOT_PROVEN", runtime: "NOT_PROVEN", observedExecutionAuthorization: "NOT_PROVEN" }, provenance: null },
    runtimeCapability: { status: "PROVEN", value: "RESTRICTED", provenance: PROVENANCE, details: { desktopInstalled: null, desktopRunning: null, mcpReachable: true, providerChatBound: null, localEngineeringServiceAvailable: true } },
    environmentBinding: { status: "PARTIAL", value: { branch: "main", head: "a".repeat(40) }, provenance: PROVENANCE },
    repositoryReality: { observationCoherence: "COHERENT", worktreeIdentity: "PROVEN", goalWorktreeBinding: "PROVEN" },
    existingContinuationResult: { state: "CONTINUE_ALLOWED", provenance: PROVENANCE },
    ...overrides,
  });
}

test("fresh coherent Matrix produces deterministic readonly resume delivery", () => {
  const source = matrix();
  const first = projectEngineeringGoalStateDelivery(source);
  const second = projectEngineeringGoalStateDelivery(source);
  assert.deepEqual(first, second);
  assert.equal(first.state, "READY_FOR_RESUME");
  assert.equal(first.nextAction, "CONTINUE_ALLOWED");
  assert.deepEqual(first.goal, { status: "PROVEN", goalId: "goal-1", goalVersionId: "version-1", repositoryBindingId: "binding-1" });
  assert.equal(first.decision.continuation, "CONTINUE_ALLOWED");
  assert.equal(first.projectionAuthority.canGrantExecution, false);
  assert.ok(first.contentDigest.length === 64);
  assert.ok(first.provenance.length > 0);
});

test("stale or partial evidence lowers safe next action without inventing identity", () => {
  const stale = matrix({
    evidenceSummary: { status: "PARTIAL", value: { provenance: "PARTIAL", freshness: "STALE", coverage: "COMPLETE", applicability: "NOT_PROVEN", verification: "NOT_PROVEN", runtimeExecution: "NOT_PROVEN" }, provenance: PROVENANCE },
  });
  const staleDelivery = projectEngineeringGoalStateDelivery(stale);
  assert.equal(staleDelivery.state, "NOT_PROVEN");
  assert.equal(staleDelivery.nextAction, "NOT_PROVEN");
  assert.ok(staleDelivery.blockers.includes("EVIDENCE_STALE"));
  assert.equal(staleDelivery.claimCeiling, "PARTIAL_REPO_EVIDENCE");

  const missingIdentity = matrix({
    workIdentity: { status: "NOT_PROVEN", value: null, provenance: null },
  });
  const missingDelivery = projectEngineeringGoalStateDelivery(missingIdentity);
  assert.equal(missingDelivery.state, "NOT_PROVEN");
  assert.equal(missingDelivery.nextAction, "NOT_PROVEN");
  assert.equal(missingDelivery.goal.goalId, null);
  assert.ok(missingDelivery.blockers.includes("GOAL_IDENTITY_NOT_PROVEN"));
});

test("PM decision and reconciliation remain explicit in delivery projection", () => {
  for (const state of ["PM_DECISION_REQUIRED", "RECONCILE_AND_CONTINUE"] as const) {
    const projected = projectEngineeringGoalStateDelivery(matrix({ existingContinuationResult: { state, provenance: PROVENANCE } }));
    assert.equal(projected.state, state === "PM_DECISION_REQUIRED" ? "PM_DECISION_REQUIRED" : "RECONCILIATION_REQUIRED");
    assert.equal(projected.nextAction, state);
    assert.ok(projected.blockers.includes(state === "PM_DECISION_REQUIRED" ? "PM_DECISION_REQUIRED" : "CONTINUATION_RECONCILIATION_REQUIRED"));
    assert.equal(projected.projectionAuthority.canGrantExecution, false);
  }
});

function git(root: string, args: string[]): void { execFileSync("git", args, { cwd: root, stdio: "ignore" }); }

test("existing planloop_context_get surface carries bounded delivery without a new tool", async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "planloop-goal-delivery-"));
  try {
    await fs.mkdir(path.join(root, "components", "planloop-mcp"), { recursive: true });
    await fs.writeFile(path.join(root, "README.md"), "fixture\n", "utf8");
    git(root, ["init", "-q", "-b", "main"]);
    git(root, ["config", "user.name", "PlanLoop Test"]);
    git(root, ["config", "user.email", "test@example.invalid"]);
    git(root, ["add", "."]);
    git(root, ["commit", "-qm", "fixture"]);
    const context = await createPolicyContext(parseConfig(["--root-map", `planloop=${root}`, "--port", "18887"]));
    const handlers = new Map<string, (args: Record<string, unknown>) => Promise<unknown>>();
    const server = { registerTool(name: string, _definition: unknown, handler: (args: Record<string, unknown>) => Promise<unknown>) { handlers.set(name, handler); } };
    registerPlanloopSemanticTools(server as never, context);
    const output = await handlers.get("planloop_context_get")!({}) as any;
    const delivery = output.structuredContent.data.engineering_goal_state_delivery;
    assert.ok(delivery);
    assert.equal(delivery.projectionAuthority.canGrantExecution, false);
    assert.equal(delivery.state, "NOT_PROVEN");
    assert.equal(JSON.stringify(delivery).includes(root), false);
    assert.ok([...handlers.keys()].every(name => (FROZEN_TOOL_NAMES as readonly string[]).includes(name)));
  } finally {
    await fs.rm(root, { recursive: true, force: true });
  }
});
