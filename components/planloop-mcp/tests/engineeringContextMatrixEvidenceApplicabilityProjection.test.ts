import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import fs from "node:fs/promises";
import { createHash } from "node:crypto";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import {
  engineeringReconciliationDigest,
  engineeringEvidenceApplicabilityDigest,
  parseEngineeringContextMatrix,
  type AuthoritativeGoalRepoBindingReadback,
  type EngineeringEvidenceApplicabilityResult,
} from "@planloop/shared-contracts";
import { parseConfig } from "../src/config.js";
import { createPolicyContext } from "../src/policy.js";
import { LocalArtifactSemanticProvider } from "../src/semantic/localArtifactSemanticProvider.js";
import {
  projectEngineeringContextMatrix,
  type EngineeringContextEvidenceApplicabilityObservation,
} from "../src/semantic/engineeringContextMatrixProjection.js";
import { registerPlanloopSemanticTools } from "../src/tools/planloopSemantic.js";

const INTENT_ID = "intent-evidence-1";
const GOAL_ID = "11111111-1111-4111-8111-111111111111";
const WORKSPACE_ID = "22222222-2222-4222-8222-222222222222";
const REPOSITORY_ID = "66666666-6666-4666-8666-666666666666";
const SESSION_ID = "77777777-7777-4777-8777-777777777777";

function git(root: string, args: string[]): void {
  execFileSync("git", args, { cwd: root, stdio: "ignore" });
}

async function fixture(): Promise<{ root: string; cleanup: () => Promise<void> }> {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "planloop-matrix-evidence-"));
  await fs.mkdir(path.join(root, "components", "planloop-mcp"), { recursive: true });
  await fs.writeFile(path.join(root, "README.md"), "baseline\n", "utf8");
  git(root, ["init", "-q", "-b", "main"]);
  git(root, ["config", "user.name", "PlanLoop Test"]);
  git(root, ["config", "user.email", "test@example.invalid"]);
  git(root, ["add", "."]);
  git(root, ["commit", "-qm", "baseline"]);
  return { root, cleanup: () => fs.rm(root, { recursive: true, force: true }) };
}

function provider(root: string): LocalArtifactSemanticProvider {
  return new LocalArtifactSemanticProvider({
    repositoryRoot: root,
    artifactRoot: path.join(root, "components", "planloop-mcp"),
    rootLabel: "PLANLOOP",
  });
}

function evidence(applicability: EngineeringEvidenceApplicabilityResult["applicability"]): EngineeringContextEvidenceApplicabilityObservation {
  const result = {
    applicability,
    reasons: [applicability === "REUSABLE" ? "DECLARED_DEPENDENCIES_MATCH" : `TEST_${applicability}`],
    contentDigest: "",
  } as EngineeringEvidenceApplicabilityResult;
  result.contentDigest = engineeringEvidenceApplicabilityDigest(result);
  return {
    result,
    sourceRevision: 11,
    observedAt: "2026-09-14T00:00:00.000Z",
  };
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

function fullWorkStatus(applicability: EngineeringEvidenceApplicabilityResult["applicability"], overrides: Record<string, unknown> = {}): Record<string, unknown> {
  const evidenceResult = evidence(applicability).result;
  const reconciliation = { decision: "CONTINUE_ALLOWED" as const, reasons: [], contentDigest: "" };
  reconciliation.contentDigest = engineeringReconciliationDigest(reconciliation);
  const value: Record<string, unknown> = {
    contractVersion: 1,
    authority: "CLOUD_AUTHORITATIVE",
    source: "CLOUD_CONTROL_PLANE",
    observedAt: "2026-09-14T00:01:00.000Z",
    freshness: "FRESH",
    identity: { organizationId: "33333333-3333-4333-8333-333333333333", workspaceId: WORKSPACE_ID, sessionId: SESSION_ID, deviceId: "88888888-8888-4888-8888-888888888888", membershipId: null, authorityRevision: 7, sessionStatus: "ACTIVE" },
    goal: { goalId: GOAL_ID, goalRef: "codex-goal", goalVersionId: "44444444-4444-4444-8444-444444444444", goalVersion: 1, intentId: INTENT_ID, intentRevision: 1, intentRevisionId: "99999999-9999-4999-8999-999999999999", intentState: "ACTIVE", frozenScopeDigest: "c".repeat(64), terminal: false },
    providerThread: null,
    repositoryExecutions: [],
    repositoryExecutionCoverage: { completeness: "COMPLETE", returnedCount: 0, truncated: false },
    repository: { repositoryId: REPOSITORY_ID, repositoryBindingId: "55555555-5555-4555-8555-555555555555", canonicalRemoteIdentity: "https://example.invalid/planloop", branch: "main", inheritedHead: "f".repeat(40), inheritedStatusDigest: "b".repeat(64), currentBranch: "main", currentHead: "f".repeat(40), currentStatusDigest: "b".repeat(64) },
    writer: { status: "UNPROVEN", writerAuthority: "UNPROVEN", leaseId: null, epoch: null, fencingToken: null, expiresAt: null, reason: "not observed" },
    authorityRevision: { value: 7, status: "MATCH", reason: "matched" },
    runtime: { status: "NOT_PROVEN", reason: "not observed" },
    localObservationAttestation: { status: "NOT_PROVEN", requestId: null, issuedAt: null, reason: "not observed" },
    evidence: evidenceResult,
    evidenceCeiling: { level: "FRESH_REPO_EVIDENCE", reason: "correlated" },
    reconciliation,
    provenance: [],
    executionAuthority: false,
    automaticContinuation: false,
  };
  Object.assign(value, overrides);
  const { contentDigest: _ignored, ...withoutDigest } = value;
  return { ...value, contentDigest: createHash("sha256").update(JSON.stringify(withoutDigest)).digest("hex") };
}

async function invokeRequestScopedStatus(status: Record<string, unknown> | Error): Promise<{ matrix: any; cleanup: () => Promise<void> }> {
  const run = await fixture();
  const config = parseConfig(["--root-map", `planloop=${run.root}`, "--port", "18887"]);
  const base = await createPolicyContext(config);
  const context = {
    ...base,
    authority: { sessionId: SESSION_ID, workspaceId: WORKSPACE_ID, deviceId: "88888888-8888-4888-8888-888888888888", repositoryId: REPOSITORY_ID },
    authoritativePmBootstrap: { intent: { id: INTENT_ID }, goal: { id: GOAL_ID, authority: "CLOUD_AUTHORITATIVE" } },
    authoritativeGoalReadback: goalReadback(),
  } as any;
  const handlers = new Map<string, (args: Record<string, unknown>) => Promise<unknown>>();
  const server = { registerTool(name: string, _definition: unknown, handler: (args: Record<string, unknown>) => Promise<unknown>) { handlers.set(name, handler); } };
  registerPlanloopSemanticTools(server as never, context, {
    capabilityToken: "bounded-capability",
    controlPlaneClient: { getEngineeringWorkStatus: async () => { if (status instanceof Error) throw status; return status; } } as any,
  });
  const result = await handlers.get("planloop_context_get")!({ intent_id: INTENT_ID, workspace_id: WORKSPACE_ID }) as any;
  return { matrix: result.structuredContent.data.engineering_context_matrix, cleanup: run.cleanup };
}

test("REUSABLE correlated evidence projects fresh applicability without authority", async () => {
  const run = await fixture();
  try {
    const matrix = await projectEngineeringContextMatrix(provider(run.root), { evidenceApplicability: evidence("REUSABLE") });
    assert.equal(matrix.evidenceSummary.value?.freshness, "FRESH");
    assert.equal(matrix.evidenceSummary.value?.applicability, "PROVEN");
    assert.equal(matrix.evidenceSummary.value?.provenance, "PROVEN");
    assert.equal(matrix.evidenceSummary.provenance?.sourceReference, "cloud_engineering_work_status_evidence");
    assert.equal(matrix.evidenceSummary.provenance?.payloadDigest, evidence("REUSABLE").result.contentDigest);
    assert.equal(matrix.projectionAuthority.canGrantExecution, false);
    assert.doesNotThrow(() => parseEngineeringContextMatrix(matrix));
  } finally {
    await run.cleanup();
  }
});

test("STALE evidence lowers freshness and never projects reusable applicability", async () => {
  const run = await fixture();
  try {
    const matrix = await projectEngineeringContextMatrix(provider(run.root), { evidenceApplicability: evidence("STALE") });
    assert.equal(matrix.evidenceSummary.value?.freshness, "STALE");
    assert.equal(matrix.evidenceSummary.value?.applicability, "NOT_PROVEN");
    assert.equal(matrix.claimCeiling, "PARTIAL_REPO_EVIDENCE");
    assert.doesNotThrow(() => parseEngineeringContextMatrix(matrix));
  } finally {
    await run.cleanup();
  }
});

test("INAPPLICABLE and NOT_PROVEN evidence fail closed while local facts remain visible", async () => {
  const run = await fixture();
  try {
    const baseline = await projectEngineeringContextMatrix(provider(run.root));
    for (const applicability of ["INAPPLICABLE", "NOT_PROVEN"] as const) {
      const matrix = await projectEngineeringContextMatrix(provider(run.root), { evidenceApplicability: evidence(applicability) });
      assert.equal(matrix.evidenceSummary.value?.freshness, "NOT_PROVEN");
      assert.equal(matrix.evidenceSummary.value?.applicability, "NOT_PROVEN");
      assert.equal(matrix.engineeringVisibility.value, baseline.engineeringVisibility.value);
      assert.equal(matrix.environmentBinding.value?.head, baseline.environmentBinding.value?.head);
      assert.equal(matrix.projectionAuthority.canGrantExecution, false);
    }
  } finally {
    await run.cleanup();
  }
});

test("missing or digest-invalid evidence does not consume payload content", async () => {
  const run = await fixture();
  try {
    const baseline = await projectEngineeringContextMatrix(provider(run.root));
    const invalid = {
      result: {
        applicability: "REUSABLE",
        reasons: ["DECLARED_DEPENDENCIES_MATCH"],
        contentDigest: "f".repeat(64),
      },
      sourceRevision: 99,
    } as unknown as EngineeringContextEvidenceApplicabilityObservation;
    for (const option of [null, invalid] as const) {
      const matrix = await projectEngineeringContextMatrix(provider(run.root), { evidenceApplicability: option });
      assert.equal(matrix.evidenceSummary.value?.freshness, "NOT_PROVEN");
      assert.equal(matrix.evidenceSummary.value?.applicability, "NOT_PROVEN");
      assert.equal(matrix.evidenceSummary.value?.coverage, baseline.evidenceSummary.value?.coverage);
      assert.equal(matrix.engineeringVisibility.value, "FRESH_READ");
      assert.equal(matrix.projectionAuthority.canGrantExecution, false);
    }
  } finally {
    await run.cleanup();
  }
});

test("request-scoped Cloud status composes only fully correlated evidence", async () => {
  for (const applicability of ["REUSABLE", "STALE", "INAPPLICABLE", "NOT_PROVEN"] as const) {
    const run = await invokeRequestScopedStatus(fullWorkStatus(applicability));
    try {
      assert.equal(run.matrix.evidenceSummary.value?.freshness, applicability === "REUSABLE" ? "FRESH" : applicability === "STALE" ? "STALE" : "NOT_PROVEN");
      assert.equal(run.matrix.evidenceSummary.value?.applicability, applicability === "REUSABLE" ? "PROVEN" : "NOT_PROVEN");
      assert.equal(run.matrix.projectionAuthority.canGrantExecution, false);
    } finally {
      await run.cleanup();
    }
  }
  const mismatched = await invokeRequestScopedStatus(fullWorkStatus("REUSABLE", {
    identity: { organizationId: "33333333-3333-4333-8333-333333333333", workspaceId: "99999999-9999-4999-8999-999999999999", sessionId: SESSION_ID, deviceId: "88888888-8888-4888-8888-888888888888", membershipId: null, authorityRevision: 7, sessionStatus: "ACTIVE" },
  }));
  try {
    assert.equal(mismatched.matrix.evidenceSummary.value?.freshness, "NOT_PROVEN");
    assert.equal(mismatched.matrix.evidenceSummary.value?.applicability, "NOT_PROVEN");
    assert.equal(mismatched.matrix.engineeringVisibility.value, "FRESH_READ");
  } finally {
    await mismatched.cleanup();
  }
  const unavailable = await invokeRequestScopedStatus(new Error("unavailable"));
  try {
    assert.equal(unavailable.matrix.evidenceSummary.value?.freshness, "NOT_PROVEN");
    assert.equal(unavailable.matrix.evidenceSummary.value?.applicability, "NOT_PROVEN");
    assert.equal(unavailable.matrix.projectionAuthority.canGrantExecution, false);
  } finally {
    await unavailable.cleanup();
  }
});
