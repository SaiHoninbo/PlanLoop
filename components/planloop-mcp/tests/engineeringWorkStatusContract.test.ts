import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import {
  engineeringEvidenceApplicabilityDigest,
  engineeringReconciliationDigest,
} from "@planloop/shared-contracts";
import { parseEngineeringWorkStatusReadback } from "../src/engineeringWorkStatusContract.js";
import { fitEngineeringWorkStatusOutput } from "../src/tools/engineeringWorkStatus.js";

function readback(repositoryExecutions: unknown[] = [], executionJob?: unknown): Record<string, unknown> {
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
    ...(executionJob === undefined ? {} : { executionJob }),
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

test("engineering work status accepts only a same-identity terminal Job and Run", () => {
  const jobId = "11111111-1111-4111-8111-111111111111";
  const executionRunId = "22222222-2222-4222-8222-222222222222";
  const terminalAt = "2026-09-14T00:02:00.000Z";
  const terminalResult = {
    jobId,
    executionRunId,
    deviceId: "device",
    repositoryId: "repo",
    repositoryBindingId: "binding",
    status: "COMPLETED",
    finalHead: "a".repeat(40),
    changedPaths: null,
    changedPathsDigest: "b".repeat(64),
    testSummary: null,
    buildSummary: null,
    failureReason: null,
    terminalProofDigest: "c".repeat(64),
    candidateContentDigest: "f".repeat(64),
    evidenceReference: "writer-lease-release:lease:digest",
    terminalAt,
  };
  const executionJob = {
    jobId,
    status: "COMPLETED",
    executionRunId,
    deviceId: "device",
    repositoryId: "repo",
    repositoryBindingId: "binding",
    repositoryObservation: { observationId: "observation", digest: "d".repeat(64), head: "e".repeat(40), branch: "main" },
    writerLeaseId: "lease",
    createdAt: "2026-09-14T00:00:00.000Z",
    claimedAt: "2026-09-14T00:00:30.000Z",
    startedAt: "2026-09-14T00:01:00.000Z",
    terminalAt,
    terminalResult,
  };
  assert.doesNotThrow(() => parseEngineeringWorkStatusReadback(readback([], executionJob)));
  const { candidateContentDigest: _candidateContentDigest, ...legacyTerminalResult } = terminalResult;
  assert.doesNotThrow(() => parseEngineeringWorkStatusReadback(readback([], { ...executionJob, terminalResult: legacyTerminalResult })));
  for (const candidateContentDigest of ["not-a-digest", "f".repeat(63), "g".repeat(64)]) {
    const invalid = { ...executionJob, terminalResult: { ...terminalResult, candidateContentDigest } };
    assert.throws(() => parseEngineeringWorkStatusReadback(readback([], invalid)));
  }
  const mismatched = { ...executionJob, terminalResult: { ...terminalResult, executionRunId: "33333333-3333-4333-8333-333333333333" } };
  assert.throws(() => parseEngineeringWorkStatusReadback(readback([], mismatched)));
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
