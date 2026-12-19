import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import {
  parseAcc2ShadowAttemptHistoryReadbackV1,
  createFreshSessionWorkContextReadback,
  engineeringEvidenceApplicabilityDigest,
  engineeringReconciliationDigest,
} from "@planloop/shared-contracts";
import { engineeringWorkStatusInputSchema, fitEngineeringWorkStatusOutput, registerEngineeringWorkStatusTool } from "../src/tools/engineeringWorkStatus.js";

const authority = {
  workspaceId: "22222222-2222-4222-8222-222222222222",
  sessionId: "44444444-4444-4444-8444-444444444444",
  deviceId: "55555555-5555-4555-8555-555555555555",
  repositoryId: "66666666-6666-4666-8666-666666666666",
};

function statusReadback(overrides: { identity?: Record<string, unknown>; goal?: Record<string, unknown>; repository?: Record<string, unknown> } = {}): Record<string, unknown> {
  const evidence = { applicability: "NOT_PROVEN" as const, reasons: ["DEPENDENCY_METADATA_MISSING"], contentDigest: "" };
  evidence.contentDigest = engineeringEvidenceApplicabilityDigest(evidence);
  const reconciliation = { decision: "PM_DECISION_REQUIRED" as const, reasons: ["REQUIRED_FACT_NOT_PROVEN"], contentDigest: "" };
  reconciliation.contentDigest = engineeringReconciliationDigest(reconciliation);
  const value = {
    contractVersion: 1, authority: "CLOUD_AUTHORITATIVE", source: "CLOUD_CONTROL_PLANE", observedAt: "2026-09-14T00:00:00.000Z", freshness: "NOT_PROVEN",
    identity: { organizationId: "org", workspaceId: authority.workspaceId, sessionId: authority.sessionId, deviceId: authority.deviceId, membershipId: null, authorityRevision: 1, sessionStatus: "ACTIVE", ...overrides.identity },
    goal: { goalId: null, goalRef: "goal", goalVersionId: null, goalVersion: null, intentId: "intent-unique", intentRevision: 1, intentRevisionId: "revision", intentState: "ACTIVE", frozenScopeDigest: null, terminal: null, ...overrides.goal },
    providerThread: null, repositoryExecutions: [], repositoryExecutionCoverage: { completeness: "COMPLETE", returnedCount: 0, truncated: false },
    repository: { repositoryId: authority.repositoryId, repositoryBindingId: null, canonicalRemoteIdentity: null, branch: null, inheritedHead: null, inheritedStatusDigest: null, currentBranch: null, currentHead: null, currentStatusDigest: null, ...overrides.repository },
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
  let seenWorkspaceId = "";
  registerEngineeringWorkStatusTool(server as never, context(), {
    resolveFreshSessionWorkContext: async () => createFreshSessionWorkContextReadback({
      kind: "planloop.fresh-session-work-context-resolution", version: 1, authority: "CLOUD_AUTHORITATIVE", source: "CLOUD_CONTROL_PLANE",
      observedAt: "2026-09-14T00:00:00.000Z", sessionId: authority.sessionId, repositoryId: authority.repositoryId, projectRef: null,
      identityClassification: "NEW_ONLY", workspaceScope: { completeness: "COMPLETE", returnedCount: 1, truncated: false },
      workspaces: [{ workspaceId: authority.workspaceId, displayName: "PlanLoop", intentScope: { completeness: "COMPLETE", returnedCount: 1, truncated: false }, candidates: [{ intentId: "intent-unique", revision: 1, state: "INTENT_DRAFT", goalLinked: false, updatedAt: "2026-09-14T00:00:00.000Z" }] }],
      resolution: "AUTO_BOUND", selected: { workspaceId: authority.workspaceId, intentId: "intent-unique" }, workspaceId: authority.workspaceId, selectedIntentId: "intent-unique", executionAuthorized: false,
    }),
    getEngineeringWorkStatus: async (_token, query) => { seenIntent = query.intentId; seenWorkspaceId = query.workspaceId; return statusReadback(); },
  });
  assert.ok(handler);
  const result = await handler!({ repository_alias: "planloop", workspace_id: authority.workspaceId });
  assert.equal(result.isError, undefined);
  assert.equal(seenIntent, "intent-unique");
  assert.equal(seenWorkspaceId, authority.workspaceId);
  assert.equal(result.structuredContent.workContext.resolution, "AUTO_BOUND");
  assert.equal(result.structuredContent.workContext.executionAuthorized, false);
  assert.equal(result.structuredContent.data.repository.repositoryId, authority.repositoryId);
});

test("engineering work status requires the bound workspace and rejects a foreign workspace", async () => {
  assert.equal(engineeringWorkStatusInputSchema.safeParse({ repository_alias: "planloop", intent_id: "intent-unique" }).success, false);
  assert.equal(engineeringWorkStatusInputSchema.safeParse({ repository_alias: "planloop", workspace_id: authority.workspaceId, acc2_history_before_sequence: 0 }).success, false);
  assert.equal(engineeringWorkStatusInputSchema.safeParse({ repository_alias: "planloop", workspace_id: authority.workspaceId, acc2_history_before_sequence: 4_097 }).success, false);

  let handler: ((input: Record<string, unknown>) => Promise<any>) | undefined;
  let statusCalls = 0;
  const server = { registerTool(_name: string, _definition: unknown, callback: (input: Record<string, unknown>) => Promise<any>) { handler = callback; } };
  registerEngineeringWorkStatusTool(server as never, context(), {
    getEngineeringWorkStatus: async () => { statusCalls += 1; return statusReadback(); },
  });
  assert.ok(handler);

  const result = await handler!({
    repository_alias: "planloop",
    workspace_id: "99999999-9999-4999-8999-999999999999",
    intent_id: "intent-unique",
  });
  assert.equal(result.isError, true);
  assert.equal(result.structuredContent.errors[0].code, "WORKSPACE_AUTHORITY_MISMATCH");
  assert.equal(statusCalls, 0);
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
  const result = await handler!({ repository_alias: "planloop", workspace_id: authority.workspaceId });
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
    const result = await handler!({ repository_alias: "planloop", workspace_id: authority.workspaceId, intent_id: "intent-unique" });
    assert.equal(result.isError, true, row.name);
    assert.equal(result.structuredContent.errors[0].code, row.expected, row.name);
    assert.equal(statusCalls, 0, `${row.name} failure must occur before the Cloud readback call`);
  }
});

test("engineering work status traces the safe fallback code for an unexpected handler error", async () => {
  let handler: ((input: Record<string, unknown>) => Promise<any>) | undefined;
  const server = { registerTool(_name: string, _definition: unknown, callback: (input: Record<string, unknown>) => Promise<any>) { handler = callback; } };
  const traceEvents: Array<Record<string, unknown>> = [];
  const traceContext = {
    requestId: "11111111-1111-4111-8111-111111111111",
    channel: {
      write: (event: Record<string, unknown>) => traceEvents.push(event),
      flush: async () => undefined,
      close: async () => undefined,
    },
  };
  registerEngineeringWorkStatusTool(server as never, context(), {
    getEngineeringWorkStatus: async () => { throw new Error("sensitive-response-body-marker"); },
  }, traceContext as never);
  assert.ok(handler);

  const result = await handler!({ repository_alias: "planloop", workspace_id: authority.workspaceId, intent_id: "intent-unique" });
  assert.equal(result.isError, true);
  assert.equal(result.structuredContent.errors[0].code, "ENGINEERING_WORK_STATUS_UNAVAILABLE");
  assert.deepEqual(traceEvents, [{
    request_id: traceContext.requestId,
    stage: "engineering.work-status.result",
    http_status: null,
    error_code: "ENGINEERING_WORK_STATUS_UNAVAILABLE",
    readback_valid: false,
  }]);
  assert.doesNotMatch(JSON.stringify(result), /sensitive-response-body-marker/u);
  assert.doesNotMatch(JSON.stringify(traceEvents), /sensitive-response-body-marker/u);
});

test("engineering work status includes bounded, unproven ACC-2 history from the exact Cloud authority", async () => {
  const organizationId = "11111111-1111-4111-8111-111111111111";
  const membershipId = "88888888-8888-4888-8888-888888888888";
  const goalId = "33333333-3333-4333-8333-333333333333";
  const goalVersionId = "44444444-4444-4444-8444-444444444444";
  const repositoryBindingId = "99999999-9999-4999-8999-999999999999";
  const jobId = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
  const executionRunId = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
  const strategyId = `acc2-v1-${"c".repeat(64)}`;
  const history = parseAcc2ShadowAttemptHistoryReadbackV1({
    contractVersion: 1,
    authority: "CLOUD_AUTHORITATIVE",
    source: "CLOUD_CONTROL_PLANE",
    scope: {
      organizationId, workspaceId: authority.workspaceId, sessionId: authority.sessionId, membershipId,
      deviceId: authority.deviceId, goalId, goalVersionId, goalVersionDigest: "d".repeat(64),
      repositoryId: authority.repositoryId, repositoryBindingId, authorityRevision: 7,
    },
    reportedAttemptHistoryV1: {
      contractVersion: 1, source: "CLOUD_DEVICE_SIGNED_SHADOW_REPORTS", attemptAttribution: "NOT_PROVEN",
      observedThrough: "2026-12-12T12:01:00.000Z",
      reports: [{
        reportId: "cccccccc-cccc-4ccc-8ccc-cccccccccccc", sequence: 3, reportDigest: "e".repeat(64),
        acceptedAt: "2026-12-12T12:00:58.000Z", jobId,
        attempt: {
          goalId, repositoryId: authority.repositoryId, executionRunId, authorityRevision: 4,
          laneId: "writer:goal", strategyId, turn: 1, attemptOrdinal: 1, completionOrdinal: 2,
          startedAt: "2026-12-12T12:00:50.000Z", completedAt: "2026-12-12T12:00:55.000Z",
        },
      }],
      hasMore: false, nextBeforeSequence: null,
    },
    executionControl: "NONE", enforcement: "DISABLED",
  });
  let handler: ((input: Record<string, unknown>) => Promise<any>) | undefined;
  let seenQuery: Record<string, unknown> | undefined;
  const server = { registerTool(_name: string, _definition: unknown, callback: (input: Record<string, unknown>) => Promise<any>) { handler = callback; } };
  registerEngineeringWorkStatusTool(server as never, context(), {
    getEngineeringWorkStatus: async () => statusReadback({
      identity: { organizationId, membershipId, authorityRevision: 7 },
      goal: { goalId, goalVersionId, goalVersion: 2 },
      repository: { repositoryBindingId },
    }),
    getAcc2ShadowAttemptHistory: async (_token, query) => { seenQuery = query; return history; },
  });
  assert.ok(handler);
  const result = await handler!({ repository_alias: "planloop", workspace_id: authority.workspaceId, intent_id: "intent-unique", acc2_history_before_sequence: 7 });
  assert.equal(result.isError, undefined);
  assert.deepEqual(seenQuery, { workspaceId: authority.workspaceId, sessionId: authority.sessionId, deviceId: authority.deviceId, goalId, limit: 64, beforeSequence: 7 });
  assert.equal(result.structuredContent.acc2ShadowAttemptHistoryV1.scope.goalId, goalId);
  assert.equal(result.structuredContent.acc2ShadowAttemptHistoryV1.reportedAttemptHistoryV1.reports[0].attempt.strategyId, strategyId);
  assert.equal(result.structuredContent.acc2ShadowAttemptHistoryV1.reportedAttemptHistoryV1.reports[0].attempt.authorityRevision, 4,
    "historical authority remains visible as context while top-level scope is current");
  assert.equal(result.structuredContent.acc2ShadowAttemptHistoryV1.reportedAttemptHistoryV1.attemptAttribution, "NOT_PROVEN");
  assert.equal(result.structuredContent.acc2ShadowAttemptHistoryV1.executionControl, "NONE");
  assert.equal(result.structuredContent.acc2ShadowAttemptHistoryV1.enforcement, "DISABLED");
});

test("MCP SDK tools/call preserves ACC-2 history in structuredContent", async () => {
  const organizationId = "11111111-1111-4111-8111-111111111111";
  const goalId = "33333333-3333-4333-8333-333333333333";
  const goalVersionId = "44444444-4444-4444-8444-444444444444";
  const membershipId = "88888888-8888-4888-8888-888888888888";
  const repositoryBindingId = "99999999-9999-4999-8999-999999999999";
  const history = parseAcc2ShadowAttemptHistoryReadbackV1({
    contractVersion: 1,
    authority: "CLOUD_AUTHORITATIVE",
    source: "CLOUD_CONTROL_PLANE",
    scope: {
      organizationId,
      workspaceId: authority.workspaceId,
      sessionId: authority.sessionId,
      membershipId,
      deviceId: authority.deviceId,
      goalId,
      goalVersionId,
      goalVersionDigest: "d".repeat(64),
      repositoryId: authority.repositoryId,
      repositoryBindingId,
      authorityRevision: 7,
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
  const server = new McpServer({ name: "m2c-acc2-work-status-test", version: "1.0.0" });
  registerEngineeringWorkStatusTool(server, context(), {
    getEngineeringWorkStatus: async () => statusReadback({
      identity: { organizationId, membershipId, authorityRevision: 7 },
      goal: { goalId, goalVersionId, goalVersion: 2 },
      repository: { repositoryBindingId },
    }),
    getAcc2ShadowAttemptHistory: async () => history,
  });
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  const client = new Client({ name: "m2c-acc2-work-status-client", version: "1.0.0" });
  await server.connect(serverTransport);
  await client.connect(clientTransport);
  try {
    const result = await client.callTool({
      name: "planloop_engineering_work_status_get",
      arguments: { repository_alias: "planloop", workspace_id: authority.workspaceId, intent_id: "intent-unique" },
    });
    assert.equal(result.isError, undefined);
    assert.equal(result.structuredContent?.acc2ShadowAttemptHistoryV1?.scope.goalId, goalId);
    assert.equal(result.structuredContent?.acc2ShadowAttemptHistoryV1?.executionControl, "NONE");
  } finally {
    await client.close();
    await server.close();
  }
});

test("engineering work status keeps the authoritative readback when optional ACC-2 history is unavailable", async () => {
  let handler: ((input: Record<string, unknown>) => Promise<any>) | undefined;
  const server = { registerTool(_name: string, _definition: unknown, callback: (input: Record<string, unknown>) => Promise<any>) { handler = callback; } };
  registerEngineeringWorkStatusTool(server as never, context(), {
    getEngineeringWorkStatus: async () => statusReadback({ goal: { goalId: "33333333-3333-4333-8333-333333333333" } }),
    getAcc2ShadowAttemptHistory: async () => { throw new Error("history database unavailable"); },
  });
  assert.ok(handler);
  const result = await handler!({ repository_alias: "planloop", workspace_id: authority.workspaceId, intent_id: "intent-unique" });
  assert.equal(result.isError, undefined);
  assert.equal(result.structuredContent.data.repository.repositoryId, authority.repositoryId);
  assert.equal(result.structuredContent.warnings[0].code, "ACC2_SHADOW_HISTORY_UNAVAILABLE");
  assert.doesNotMatch(JSON.stringify(result.structuredContent), /history database unavailable/u);
});

test("engineering work status drops optional ACC-2 history before truncating current work status", () => {
  const data = statusReadback();
  const history = {
    contractVersion: 1,
    authority: "CLOUD_AUTHORITATIVE",
    source: "CLOUD_CONTROL_PLANE",
    scope: { organizationId: "org", workspaceId: authority.workspaceId, sessionId: authority.sessionId, membershipId: "membership", deviceId: authority.deviceId, goalId: "goal", goalVersionId: "version", goalVersionDigest: "a".repeat(64), repositoryId: authority.repositoryId, repositoryBindingId: "binding", authorityRevision: 1 },
    reportedAttemptHistoryV1: { contractVersion: 1, source: "CLOUD_DEVICE_SIGNED_SHADOW_REPORTS", attemptAttribution: "NOT_PROVEN", observedThrough: "2026-09-14T00:00:00.000Z", reports: [], hasMore: false, nextBeforeSequence: null },
    executionControl: "NONE",
    enforcement: "DISABLED",
  };
  const withHistory = { tool: "planloop_engineering_work_status_get" as const, authority: "CLOUD_AUTHORITATIVE" as const, source: "CLOUD_CONTROL_PLANE" as const, data, warnings: [] as { code: string; message: string }[], errors: [] as { code: string; message: string }[], acc2ShadowAttemptHistoryV1: history };
  const withoutHistory = { ...withHistory } as any;
  delete withoutHistory.acc2ShadowAttemptHistoryV1;
  withoutHistory.warnings = [{ code: "acc2_history_budget", message: "ACC-2 historical attempt context was omitted to preserve the work-status output budget." }];
  const budget = Buffer.byteLength(JSON.stringify(withoutHistory), "utf8");
  const bounded = fitEngineeringWorkStatusOutput(withHistory, budget);
  assert.equal(bounded.data, data);
  assert.equal(bounded.acc2ShadowAttemptHistoryV1, undefined);
  assert.equal(bounded.warnings[0]?.code, "acc2_history_budget");
});

test("engineering work status preserves the safe fallback when trace write throws", async () => {
  let handler: ((input: Record<string, unknown>) => Promise<any>) | undefined;
  const server = { registerTool(_name: string, _definition: unknown, callback: (input: Record<string, unknown>) => Promise<any>) { handler = callback; } };
  const traceContext = {
    requestId: "11111111-1111-4111-8111-111111111112",
    channel: {
      write: () => { throw new Error("trace-sink-failure-marker"); },
      flush: async () => undefined,
      close: async () => undefined,
    },
  };
  registerEngineeringWorkStatusTool(server as never, context(), {
    getEngineeringWorkStatus: async () => { throw new Error("sensitive-response-body-marker"); },
  }, traceContext as never);
  assert.ok(handler);

  const result = await handler!({ repository_alias: "planloop", workspace_id: authority.workspaceId, intent_id: "intent-unique" });
  assert.equal(result.isError, true);
  assert.equal(result.structuredContent.errors[0].code, "ENGINEERING_WORK_STATUS_UNAVAILABLE");
  assert.doesNotMatch(JSON.stringify(result), /trace-sink-failure-marker/u);
  assert.doesNotMatch(JSON.stringify(result), /sensitive-response-body-marker/u);
});
