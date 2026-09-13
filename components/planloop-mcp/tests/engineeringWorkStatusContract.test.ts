import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { architectureInvariantProjectionDigest, engineeringEvidenceApplicabilityDigest, engineeringReconciliationDigest } from "@planloop/shared-contracts";
import { parseEngineeringWorkStatusReadback } from "../src/engineeringWorkStatusContract.js";
import { fitEngineeringWorkStatusOutput } from "../src/tools/engineeringWorkStatus.js";

function readback(executions: unknown[] = []): Record<string, unknown> {
  const evidence = { applicability: "NOT_PROVEN" as const, reasons: ["DEPENDENCY_METADATA_MISSING"], contentDigest: "" };
  evidence.contentDigest = engineeringEvidenceApplicabilityDigest(evidence);
  const reconciliation = { decision: "PM_DECISION_REQUIRED" as const, reasons: ["REQUIRED_FACT_NOT_PROVEN"], contentDigest: "" };
  reconciliation.contentDigest = engineeringReconciliationDigest(reconciliation);
  const value = {
    contractVersion: 1, authority: "CLOUD_AUTHORITATIVE", source: "CLOUD_CONTROL_PLANE", observedAt: "2026-09-10T00:00:00.000Z", freshness: "PARTIAL",
    identity: { organizationId: "org", workspaceId: "workspace", sessionId: "session", deviceId: "device", membershipId: null, authorityRevision: 1, sessionStatus: "ACTIVE" },
    goal: { goalId: null, goalRef: "goal", goalVersionId: null, goalVersion: null, intentId: "intent", intentRevision: 1, intentRevisionId: "revision", intentState: "ACTIVE", frozenScopeDigest: null, terminal: null },
    providerThread: null, repositoryExecutions: executions, repositoryExecutionCoverage: { completeness: "COMPLETE", returnedCount: executions.length, truncated: false },
    repository: { repositoryId: "repo", repositoryBindingId: null, canonicalRemoteIdentity: null, branch: null, inheritedHead: null, inheritedStatusDigest: null, currentBranch: null, currentHead: null, currentStatusDigest: null },
    writer: { status: "UNPROVEN", writerAuthority: "UNPROVEN", leaseId: null, epoch: null, fencingToken: null, expiresAt: null, reason: "not observed" }, authorityRevision: { value: 1, status: "MATCH", reason: "matched" }, runtime: { status: "NOT_PROVEN", reason: "not observed" }, localObservationAttestation: { status: "NOT_PROVEN", requestId: null, issuedAt: null, reason: "not observed" }, evidence, evidenceCeiling: { level: "IDENTIFIED_ONLY", reason: "identified" }, reconciliation, provenance: [], executionAuthority: false, automaticContinuation: false,
  };
  const { contentDigest: _ignored, ...withoutDigest } = value;
  return { ...value, contentDigest: createHash("sha256").update(JSON.stringify(withoutDigest)).digest("hex") };
}

test("engineering work status parser rejects malformed and contradictory coverage", () => {
  assert.doesNotThrow(() => parseEngineeringWorkStatusReadback(readback()));
  assert.throws(() => parseEngineeringWorkStatusReadback({ ...readback(), unexpected: true }));
  assert.throws(() => parseEngineeringWorkStatusReadback({ ...readback(), identity: { ...(readback().identity as Record<string, unknown>), unexpected: true } }));
  assert.throws(() => parseEngineeringWorkStatusReadback({ ...readback(), repositoryExecutionCoverage: { completeness: "COMPLETE", returnedCount: 1, truncated: false } }));
  const active = { goalId: "goal", goalRef: "goal", goalRepoBindingId: "binding", providerGoalId: "provider", providerThreadBindingId: "thread-binding", providerThreadId: "thread", reusable: true, objective: null, executionState: "ACTIVE_ATTESTED", observedAt: null, expiresAt: null, terminalDisposition: null, terminalAt: null };
  assert.throws(() => parseEngineeringWorkStatusReadback(readback([active])));
  const unknownExecutionField = { ...active, observedAt: "2026-09-10T00:00:00.000Z", expiresAt: "2026-09-10T01:00:00.000Z", unexpected: true };
  assert.throws(() => parseEngineeringWorkStatusReadback(readback([unknownExecutionField])));
  const terminalWithoutEvidence = { ...active, executionState: "TERMINAL", observedAt: null, expiresAt: null };
  assert.throws(() => parseEngineeringWorkStatusReadback(readback([terminalWithoutEvidence])));
  const expiredActive = { ...active, observedAt: "2026-09-09T22:00:00.000Z", expiresAt: "2026-09-09T23:00:00.000Z" };
  assert.throws(() => parseEngineeringWorkStatusReadback(readback([expiredActive])));
  const futureTerminal = { ...active, executionState: "TERMINAL", observedAt: null, expiresAt: null, terminalDisposition: "COMPLETE", terminalAt: "2026-09-10T00:01:00.000Z" };
  assert.throws(() => parseEngineeringWorkStatusReadback(readback([futureTerminal])));
  const validActive = { ...active, observedAt: "2026-09-10T00:00:00.000Z", expiresAt: "2026-09-10T01:00:00.000Z" };
  assert.doesNotThrow(() => parseEngineeringWorkStatusReadback(readback([validActive])));
  const mismatchedDigest = readback();
  mismatchedDigest.contentDigest = "d".repeat(64);
  assert.throws(() => parseEngineeringWorkStatusReadback(mismatchedDigest));
});

test("engineering work status output removes complete execution entries at the byte budget", () => {
  const execution = { goalId: "goal", goalRef: "goal", goalRepoBindingId: "binding", providerGoalId: "provider", providerThreadBindingId: "thread-binding", providerThreadId: "thread", reusable: true, objective: "bounded", executionState: "ACTIVE_ATTESTED", observedAt: "2026-09-10T00:00:00.000Z", expiresAt: "2026-09-10T01:00:00.000Z", terminalDisposition: null, terminalAt: null };
  const data = readback([execution, execution, execution]);
  const envelope = { tool: "planloop_engineering_work_status_get" as const, authority: "CLOUD_AUTHORITATIVE" as const, source: "CLOUD_CONTROL_PLANE" as const, data, warnings: [], errors: [] };
  const bounded = fitEngineeringWorkStatusOutput(envelope, 2_400);
  const boundedData = bounded.data as Record<string, unknown> | null;
  assert.ok(boundedData);
  assert.equal((boundedData.repositoryExecutionCoverage as { completeness: string }).completeness, "PARTIAL");
  assert.equal((boundedData.repositoryExecutions as unknown[]).length, 0);
  assert.equal(bounded.warnings[0]?.code, "structured_content_budget");
  assert.equal(bounded.sourceContentDigest, data.contentDigest);
  assert.doesNotThrow(() => parseEngineeringWorkStatusReadback(boundedData));
});

test("engineering work status carries an integrity-checked typed Goal contract projection", () => {
  const invariant = {
    invariantId: "MCP_PROJECTION",
    requiredCapability: "ENGINEERING_WORK_STATUS",
    requiredOwner: "PLANLOOP_MCP",
    forbiddenOwners: [],
    requiredRole: null,
    forbiddenRoles: [],
  };
  const projectionDigest = architectureInvariantProjectionDigest({
    contractSchemaVersion: 2,
    contractDigest: "a".repeat(64),
    architectureInvariants: [invariant],
  });
  const value = readback();
  value.goal = {
    ...(value.goal as Record<string, unknown>),
    goalContract: {
      contractSchemaVersion: 2,
      contractDigest: "a".repeat(64),
      architectureInvariants: [invariant],
      projectionDigest,
    },
  };
  const { contentDigest: _ignored, ...withoutDigest } = value;
  value.contentDigest = createHash("sha256").update(JSON.stringify(withoutDigest)).digest("hex");
  assert.doesNotThrow(() => parseEngineeringWorkStatusReadback(value));
  const tampered = { ...value, goal: { ...(value.goal as Record<string, unknown>), goalContract: { ...(value.goal as Record<string, any>).goalContract, architectureInvariants: [] } } };
  const { contentDigest: _tamperedIgnored, ...tamperedWithoutDigest } = tampered;
  tampered.contentDigest = createHash("sha256").update(JSON.stringify(tamperedWithoutDigest)).digest("hex");
  assert.throws(() => parseEngineeringWorkStatusReadback(tampered), /projection digest mismatch/u);
});
