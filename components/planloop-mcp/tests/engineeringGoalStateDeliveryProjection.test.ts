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
import {
  aggregateGoalCriterionProgress,
  projectEngineeringGoalStateDelivery,
  type CriterionStatus,
  type GoalCriterionProgressInput,
  type GoalProgressStage,
} from "../src/semantic/engineeringGoalStateDeliveryProjection.js";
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
  assert.equal(first.runtimeSelection.formal.classification, "NOT_PROVEN");
  assert.equal(first.runtimeSelection.legacyDiagnostic.classification, "NOT_PROVEN");
  assert.equal(first.runtimeSelection.fallbackAllowed, false);
});

test("delivery projects formal 8888 and legacy 8787 lanes without fallback", () => {
  const projected = projectEngineeringGoalStateDelivery(matrix(), {
    mcpRuntime: {
      formal: {
        port: 8888,
        present: true,
        health: "PASS",
        managedRuntime: true,
        pluginAuthMode: "human_bearer",
        oauthIssuer: "https://login.planloop.example",
        managedAuthority: "PROVEN",
        bindingCoherent: true,
      },
      legacyDiagnostic: { port: 8787, present: true, health: "PASS", pluginAuthMode: "cloudflare_access" },
    },
  });
  assert.equal(projected.runtimeSelection.formal.classification, "FORMAL_DESKTOP_PLUGIN");
  assert.equal(projected.runtimeSelection.formal.formalEligible, true);
  assert.equal(projected.runtimeSelection.legacyDiagnostic.classification, "LEGACY_DIAGNOSTIC");
  assert.equal(projected.runtimeSelection.fallbackAllowed, false);
  assert.equal(projected.projectionAuthority.canGrantExecution, false);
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

let criterionCounter = 0;
function criterion(status: CriterionStatus, stage: GoalProgressStage = "LOCAL", overrides: Partial<GoalCriterionProgressInput> = {}): GoalCriterionProgressInput {
  criterionCounter += 1;
  return {
    criterionId: `${stage.toLowerCase()}-${status.toLowerCase()}-${criterionCounter}`,
    stage,
    status,
    applicability: "APPLICABLE",
    evidenceRefs: [],
    evidenceRefsValidated: status === "PENDING" || status === "PASS",
    verifiedEvidenceRefs: status === "PASS" ? ["verified-evidence"] : [],
    ...overrides,
  };
}

test("Goal criterion aggregation is closed over PENDING and fail-closed for unknown truth", () => {
  const cases: Array<[string, CriterionStatus[], string]> = [
    ["blocked wins", ["PASS", "PASS", "BLOCKED"], "BLOCKED"],
    ["unknown normalizes", ["PASS", "PASS", "UNKNOWN"], "NOT_PROVEN"],
    ["not proven wins", ["PASS", "NOT_PROVEN"], "NOT_PROVEN"],
    ["pending is reachable", ["PASS", "PASS", "PENDING"], "IN_PROGRESS"],
    ["pending only is in progress", ["PENDING", "PENDING"], "IN_PROGRESS"],
    ["all pass closes", ["PASS", "PASS", "PASS"], "PASS"],
  ];
  for (const [label, statuses, expected] of cases) {
    const projected = aggregateGoalCriterionProgress(statuses.map((status, index) => criterion(status, "LOCAL", { criterionId: `${label}-${index}` })));
    assert.equal(projected.status, expected, label);
  }
  const incomplete = aggregateGoalCriterionProgress([
    criterion("PASS", "LOCAL", { criterionId: "local-1" }),
    criterion("UNKNOWN", "LOCAL", { criterionId: "local-2", evidenceRefsValidated: false, evidenceRefs: null }),
  ]);
  assert.equal(incomplete.status, "NOT_PROVEN");
  assert.equal(incomplete.percent, null);
  assert.equal(incomplete.total, null);
});

test("Goal criterion aggregation excludes authoritative N/A stages and computes complete denominator", () => {
  const projected = aggregateGoalCriterionProgress([
    ...Array.from({ length: 3 }, (_, index) => criterion("PASS", "LOCAL", { criterionId: `local-${index}` })),
    criterion("PASS", "LIVE", { criterionId: "live-1" }),
    criterion("PENDING", "LIVE", { criterionId: "live-2" }),
    criterion("PENDING", "LIVE", { criterionId: "live-3" }),
    criterion("PENDING", "LIVE", { criterionId: "live-4" }),
  ], ["DELIVERY"]);
  assert.equal(projected.status, "IN_PROGRESS");
  assert.equal(projected.completed, 4);
  assert.equal(projected.total, 7);
  assert.equal(projected.percent, 57.14);
  assert.equal(projected.stages.DELIVERY.status, "N/A");
  assert.equal(projected.stages.DELIVERY.total, null);
});

test("N/A is emitted only when every stage is authoritatively not applicable", () => {
  const projected = aggregateGoalCriterionProgress([], ["LOCAL", "LIVE", "DELIVERY"]);
  assert.equal(projected.status, "N/A");
  assert.equal(projected.percent, null);
  assert.equal(aggregateGoalCriterionProgress([], ["DELIVERY"]).status, "NOT_PROVEN");
  const malformed = aggregateGoalCriterionProgress([{ ...criterion("PASS"), stage: "OTHER" as GoalProgressStage }]);
  assert.equal(malformed.status, "NOT_PROVEN");
  assert.equal(malformed.percent, null);
});

test("PENDING requires an evidenceRefs contract while PASS requires verified evidence", () => {
  const pendingWithoutContract = aggregateGoalCriterionProgress([
    criterion("PENDING", "LOCAL", { evidenceRefs: null, evidenceRefsValidated: false }),
  ]);
  assert.equal(pendingWithoutContract.status, "NOT_PROVEN");
  assert.equal(pendingWithoutContract.percent, null);

  const passWithoutVerifiedEvidence = aggregateGoalCriterionProgress([
    criterion("PASS", "LOCAL", { verifiedEvidenceRefs: [] }),
  ]);
  assert.equal(passWithoutVerifiedEvidence.status, "NOT_PROVEN");
  assert.equal(passWithoutVerifiedEvidence.percent, null);
});

test("Material Gate NONE requires an authoritative positive observation", () => {
  const source = matrix();
  assert.equal(projectEngineeringGoalStateDelivery(source).materialGate, "NOT_PROVEN");
  assert.equal(projectEngineeringGoalStateDelivery(source, { materialGate: { status: "NONE", authoritative: false } }).materialGate, "NOT_PROVEN");
  assert.equal(projectEngineeringGoalStateDelivery(source, { materialGate: { status: "NONE", authoritative: true } }).materialGate, "NONE");
  assert.equal(projectEngineeringGoalStateDelivery(source, { materialGate: { status: "BLOCKED", authoritative: true } }).materialGate, "BLOCKED");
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
    assert.equal(delivery.engineeringRealityGovernance.state, "NOT_PROVEN");
    assert.equal(delivery.engineeringRealityGovernance.projectionAuthority.canGrantExecution, false);
    assert.equal(delivery.state, "NOT_PROVEN");
    assert.equal(JSON.stringify(delivery).includes(root), false);
    assert.ok([...handlers.keys()].every(name => (FROZEN_TOOL_NAMES as readonly string[]).includes(name)));
  } finally {
    await fs.rm(root, { recursive: true, force: true });
  }
});

test("planloop_context_get reconciles supplied claim and lifecycle inputs before delivery", async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "planloop-governance-callsite-"));
  try {
    await fs.mkdir(path.join(root, "components", "planloop-mcp"), { recursive: true });
    await fs.writeFile(path.join(root, "README.md"), "fixture\n", "utf8");
    git(root, ["init", "-q", "-b", "main"]);
    git(root, ["config", "user.name", "PlanLoop Test"]);
    git(root, ["config", "user.email", "test@example.invalid"]);
    git(root, ["add", "."]);
    git(root, ["commit", "-qm", "fixture"]);
    const context = await createPolicyContext(parseConfig(["--root-map", `planloop=${root}`, "--port", "18888"]));
    const handlers = new Map<string, (args: Record<string, unknown>) => Promise<unknown>>();
    const server = { registerTool(name: string, _definition: unknown, handler: (args: Record<string, unknown>) => Promise<unknown>) { handlers.set(name, handler); } };
    registerPlanloopSemanticTools(server as never, context, {
      engineeringRealityGovernance: {
        claim: {
          claim: {
            claimId: "callsite-claim",
            domain: "LOCAL",
            kind: "FACT",
            subject: "callsite-governance",
            goalId: "goal-1",
            goalVersionId: "version-1",
            repositoryBindingId: "binding-1",
          },
          evidence: [{
            evidenceId: "callsite-evidence",
            claim: {
              claimId: "callsite-claim",
              domain: "LOCAL",
              kind: "FACT",
              subject: "callsite-governance",
              goalId: "goal-1",
              goalVersionId: "version-1",
              repositoryBindingId: "binding-1",
            },
            source: { domain: "LOCAL", reference: "callsite-test", revision: 1 },
            authority: "AUTHORITATIVE",
            status: "PROVEN",
            observedAt: "2026-09-17T05:00:00.000Z",
            payloadDigest: "a".repeat(64),
            supersedes: [],
          }],
        },
        repositoryLifecycle: {
          repositoryId: "repo-1",
          observations: [{
            observationId: "callsite-observation",
            repositoryId: "repo-1",
            branchRef: "refs/heads/main",
            worktreePathDigest: "b".repeat(64),
            head: "c".repeat(40),
            goalId: "goal-1",
            goalVersionId: "version-1",
            goalState: "ACTIVE",
            custodyState: "OPEN",
            writerState: "ACTIVE",
            worktreeState: "DIRTY",
            uniqueCommits: ["c".repeat(40)],
          }],
        },
      },
    });
    const output = await handlers.get("planloop_context_get")!({}) as any;
    const delivery = output.structuredContent.data.engineering_goal_state_delivery;
    assert.equal(delivery.engineeringRealityGovernance.state, "PROVEN");
    assert.equal(delivery.engineeringRealityGovernance.claimReconciliation.state, "PROVEN");
    assert.equal(delivery.engineeringRealityGovernance.repositoryLifecycle.nextAction, "CONTINUE_ALLOWED");
    assert.equal(delivery.engineeringRealityGovernance.projectionAuthority.canGrantExecution, false);
  } finally {
    await fs.rm(root, { recursive: true, force: true });
  }
});
