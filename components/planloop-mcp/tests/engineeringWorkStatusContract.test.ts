import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import {
  engineeringEvidenceApplicabilityDigest,
  engineeringReconciliationDigest,
} from "@planloop/shared-contracts";
import { parseEngineeringWorkStatusReadback } from "../src/engineeringWorkStatusContract.js";
import { fitEngineeringWorkStatusOutput } from "../src/tools/engineeringWorkStatus.js";

function readback(repositoryExecutions: unknown[] = []): Record<string, unknown> {
  const evidence = { applicability: "NOT_PROVEN" as const, reasons: ["DEPENDENCY_METADATA_MISSING"], contentDigest: "" };
  evidence.contentDigest = engineeringEvidenceApplicabilityDigest(evidence);
  const reconciliation = { decision: "PM_DECISION_REQUIRED" as const, reasons: ["REQUIRED_FACT_NOT_PROVEN"], contentDigest: "" };
  reconciliation.contentDigest = engineeringReconciliationDigest(reconciliation);
  const value = {
    contractVersion: 1,
    authority: "CLOUD_AUTHORITATIVE",
    source: "CLOUD_CONTROL_PLANE",
    observedAt: "2026-09-14T00:00:00.000Z",
    freshness: "PARTIAL",
    identity: { organizationId: "org", workspaceId: "workspace", sessionId: "session", deviceId: "device", membershipId: null, authorityRevision: 1, sessionStatus: "ACTIVE" },
    goal: { goalId: null, goalRef: "goal", goalVersionId: null, goalVersion: null, intentId: "intent", intentRevision: 1, intentRevisionId: "revision", intentState: "ACTIVE", frozenScopeDigest: null, terminal: null },
    providerThread: null,
    repositoryExecutions,
    repositoryExecutionCoverage: { completeness: "COMPLETE", returnedCount: repositoryExecutions.length, truncated: false },
    repository: { repositoryId: "repo", repositoryBindingId: null, canonicalRemoteIdentity: null, branch: null, inheritedHead: null, inheritedStatusDigest: null, currentBranch: null, currentHead: null, currentStatusDigest: null },
    writer: { status: "UNPROVEN", writerAuthority: "UNPROVEN", leaseId: null, epoch: null, fencingToken: null, expiresAt: null, reason: "not observed" },
    authorityRevision: { value: 1, status: "MATCH", reason: "matched" },
    runtime: { status: "NOT_PROVEN", reason: "not observed" },
    localObservationAttestation: { status: "NOT_PROVEN", requestId: null, issuedAt: null, reason: "not observed" },
    localObservation: { observationId: null, observedAt: null, source: "DESKTOP_READONLY_OBSERVATION", coherence: "NOT_PROVEN", worktreeIdentity: "NOT_PROVEN", goalWorktreeBinding: "NOT_PROVEN", statusDigest: null },
    evidence,
    evidenceCeiling: { level: "IDENTIFIED_ONLY", reason: "identified" },
    reconciliation,
    provenance: [],
    executionAuthority: false,
    automaticContinuation: false,
  };
  const { contentDigest: _ignored, ...withoutDigest } = value;
  return { ...value, contentDigest: createHash("sha256").update(JSON.stringify(withoutDigest)).digest("hex") };
}

test("engineering work status parser rejects malformed readbacks", () => {
  assert.doesNotThrow(() => parseEngineeringWorkStatusReadback(readback()));
  assert.throws(() => parseEngineeringWorkStatusReadback({ ...readback(), unexpected: true }));
  const invalidDigest = readback();
  invalidDigest.contentDigest = "d".repeat(64);
  assert.throws(() => parseEngineeringWorkStatusReadback(invalidDigest));
});

test("engineering work status output preserves source digest while bounding executions", () => {
  const execution = { goalId: "goal", goalRef: "goal", goalRepoBindingId: "binding", providerGoalId: "provider", providerThreadBindingId: "thread-binding", providerThreadId: "thread", reusable: true, objective: "bounded", executionState: "BOUND_NOT_PROVEN", observedAt: null, expiresAt: null, terminalDisposition: null, terminalAt: null };
  const data = readback([execution, execution, execution]);
  const envelope = { tool: "planloop_engineering_work_status_get" as const, authority: "CLOUD_AUTHORITATIVE" as const, source: "CLOUD_CONTROL_PLANE" as const, data, warnings: [], errors: [] };
  const bounded = fitEngineeringWorkStatusOutput(envelope, 3_100);
  assert.equal(bounded.sourceContentDigest, data.contentDigest);
  assert.equal(bounded.warnings[0]?.code, "structured_content_budget");
  assert.doesNotThrow(() => parseEngineeringWorkStatusReadback(bounded.data));
});
