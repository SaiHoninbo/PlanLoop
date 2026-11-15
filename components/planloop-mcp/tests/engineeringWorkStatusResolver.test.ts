import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import {
  createFreshSessionWorkContextReadback,
  engineeringEvidenceApplicabilityDigest,
  engineeringReconciliationDigest,
} from "@planloop/shared-contracts";
import { registerEngineeringWorkStatusTool } from "../src/tools/engineeringWorkStatus.js";

const authority = {
  workspaceId: "22222222-2222-4222-8222-222222222222",
  sessionId: "44444444-4444-4444-8444-444444444444",
  deviceId: "55555555-5555-4555-8555-555555555555",
  repositoryId: "66666666-6666-4666-8666-666666666666",
};

function statusReadback(): Record<string, unknown> {
  const evidence = { applicability: "NOT_PROVEN" as const, reasons: ["DEPENDENCY_METADATA_MISSING"], contentDigest: "" };
  evidence.contentDigest = engineeringEvidenceApplicabilityDigest(evidence);
  const reconciliation = { decision: "PM_DECISION_REQUIRED" as const, reasons: ["REQUIRED_FACT_NOT_PROVEN"], contentDigest: "" };
  reconciliation.contentDigest = engineeringReconciliationDigest(reconciliation);
  const value = {
    contractVersion: 1, authority: "CLOUD_AUTHORITATIVE", source: "CLOUD_CONTROL_PLANE", observedAt: "2026-09-14T00:00:00.000Z", freshness: "NOT_PROVEN",
    identity: { organizationId: "org", workspaceId: authority.workspaceId, sessionId: authority.sessionId, deviceId: authority.deviceId, membershipId: null, authorityRevision: 1, sessionStatus: "ACTIVE" },
    goal: { goalId: null, goalRef: "goal", goalVersionId: null, goalVersion: null, intentId: "intent-unique", intentRevision: 1, intentRevisionId: "revision", intentState: "ACTIVE", frozenScopeDigest: null, terminal: null },
    providerThread: null, repositoryExecutions: [], repositoryExecutionCoverage: { completeness: "COMPLETE", returnedCount: 0, truncated: false },
    repository: { repositoryId: authority.repositoryId, repositoryBindingId: null, canonicalRemoteIdentity: null, branch: null, inheritedHead: null, inheritedStatusDigest: null, currentBranch: null, currentHead: null, currentStatusDigest: null },
    writer: { status: "UNPROVEN", writerAuthority: "UNPROVEN", leaseId: null, epoch: null, fencingToken: null, expiresAt: null, reason: "not observed" },
    authorityRevision: { value: 1, status: "MATCH", reason: "matched" }, runtime: { status: "NOT_PROVEN", reason: "not observed" },
    localObservationAttestation: { status: "NOT_PROVEN", requestId: null, issuedAt: null, reason: "not observed" },
    localObservation: { observationId: null, observedAt: null, source: "DESKTOP_READONLY_OBSERVATION", coherence: "NOT_PROVEN", worktreeIdentity: "NOT_PROVEN", goalWorktreeBinding: "NOT_PROVEN", statusDigest: null }, evidence,
    evidenceCeiling: { level: "IDENTIFIED_ONLY", reason: "identified" }, reconciliation, provenance: [], executionAuthority: false, automaticContinuation: false,
  };
  const { contentDigest: _ignored, ...withoutDigest } = value;
  return { ...value, contentDigest: createHash("sha256").update(JSON.stringify(withoutDigest)).digest("hex") };
}

function context(): any {
  return {
    authority,
    capabilityToken: "capability-token-1234567890",
    serverMode: "readonly",
    repositoryAlias: "planloop",
    config: { maxStructuredContentBytes: 32_000 },
  };
}

test("engineering work status auto-binds a unique fresh-session intent", async () => {
  let handler: ((input: Record<string, unknown>) => Promise<any>) | undefined;
  const server = { registerTool(_name: string, _definition: unknown, callback: (input: Record<string, unknown>) => Promise<any>) { handler = callback; } };
  let seenIntent = "";
  registerEngineeringWorkStatusTool(server as never, context(), {
    resolveFreshSessionWorkContext: async () => createFreshSessionWorkContextReadback({
      kind: "planloop.fresh-session-work-context-resolution", version: 1, authority: "CLOUD_AUTHORITATIVE", source: "CLOUD_CONTROL_PLANE",
      observedAt: "2026-09-14T00:00:00.000Z", sessionId: authority.sessionId, repositoryId: authority.repositoryId, projectRef: null,
      identityClassification: "NEW_ONLY", workspaceScope: { completeness: "COMPLETE", returnedCount: 1, truncated: false },
      workspaces: [{ workspaceId: authority.workspaceId, displayName: "PlanLoop", intentScope: { completeness: "COMPLETE", returnedCount: 1, truncated: false }, candidates: [{ intentId: "intent-unique", revision: 1, state: "INTENT_DRAFT", goalLinked: false, updatedAt: "2026-09-14T00:00:00.000Z" }] }],
      resolution: "AUTO_BOUND", selected: { workspaceId: authority.workspaceId, intentId: "intent-unique" }, workspaceId: authority.workspaceId, selectedIntentId: "intent-unique", executionAuthorized: false,
    }),
    getEngineeringWorkStatus: async (_token, query) => { seenIntent = query.intentId; return statusReadback(); },
  });
  assert.ok(handler);
  const result = await handler!({ repository_alias: "planloop" });
  assert.equal(result.isError, undefined);
  assert.equal(seenIntent, "intent-unique");
  assert.equal(result.structuredContent.workContext.resolution, "AUTO_BOUND");
  assert.equal(result.structuredContent.workContext.executionAuthorized, false);
  assert.equal(result.structuredContent.data.repository.repositoryId, authority.repositoryId);
});

test("engineering work status fails closed when the fresh-session context is ambiguous", async () => {
  let handler: ((input: Record<string, unknown>) => Promise<any>) | undefined;
  const server = { registerTool(_name: string, _definition: unknown, callback: (input: Record<string, unknown>) => Promise<any>) { handler = callback; } };
  let statusCalls = 0;
  registerEngineeringWorkStatusTool(server as never, context(), {
    resolveFreshSessionWorkContext: async () => createFreshSessionWorkContextReadback({
      kind: "planloop.fresh-session-work-context-resolution", version: 1, authority: "CLOUD_AUTHORITATIVE", source: "CLOUD_CONTROL_PLANE",
      observedAt: "2026-09-14T00:00:00.000Z", sessionId: authority.sessionId, repositoryId: authority.repositoryId, projectRef: null,
      identityClassification: "AMBIGUOUS", workspaceScope: { completeness: "COMPLETE", returnedCount: 1, truncated: false },
      workspaces: [{ workspaceId: authority.workspaceId, displayName: "PlanLoop", intentScope: { completeness: "COMPLETE", returnedCount: 2, truncated: false }, candidates: [
        { intentId: "intent-a", revision: 1, state: "INTENT_DRAFT", goalLinked: false, updatedAt: "2026-09-14T00:00:00.000Z" },
        { intentId: "intent-b", revision: 1, state: "INTENT_DRAFT", goalLinked: false, updatedAt: "2026-09-14T00:00:00.000Z" },
      ] }],
      resolution: "AMBIGUOUS", selected: null, workspaceId: null, selectedIntentId: null, executionAuthorized: false,
    }),
    getEngineeringWorkStatus: async () => { statusCalls += 1; return statusReadback(); },
  });
  assert.ok(handler);
  const result = await handler!({ repository_alias: "planloop" });
  assert.equal(result.isError, true);
  assert.equal(result.structuredContent.errors[0].code, "AMBIGUOUS");
  assert.equal(statusCalls, 0);
});

test("engineering work status reports missing local authority prerequisites separately", async () => {
  const cases = [
    { name: "authority context", ctx: { ...context(), authority: undefined }, clientAvailable: true, expected: "ENGINEERING_WORK_STATUS_AUTHORITY_CONTEXT_UNAVAILABLE" },
    { name: "capability token", ctx: { ...context(), capabilityToken: undefined }, clientAvailable: true, expected: "ENGINEERING_WORK_STATUS_CAPABILITY_UNAVAILABLE" },
    { name: "client", ctx: context(), clientAvailable: false, expected: "ENGINEERING_WORK_STATUS_CLIENT_UNAVAILABLE" },
  ];

  for (const row of cases) {
    let handler: ((input: Record<string, unknown>) => Promise<any>) | undefined;
    let statusCalls = 0;
    const server = { registerTool(_name: string, _definition: unknown, callback: (input: Record<string, unknown>) => Promise<any>) { handler = callback; } };
    const client = row.clientAvailable ? { getEngineeringWorkStatus: async () => { statusCalls += 1; return statusReadback(); } } : undefined;
    registerEngineeringWorkStatusTool(server as never, row.ctx as any, client as never);
    assert.ok(handler, row.name);
    const result = await handler!({ repository_alias: "planloop", intent_id: "intent-unique" });
    assert.equal(result.isError, true, row.name);
    assert.equal(result.structuredContent.errors[0].code, row.expected, row.name);
    assert.equal(statusCalls, 0, `${row.name} failure must occur before the Cloud readback call`);
  }
});
