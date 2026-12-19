import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { parseConfig } from "../src/config.js";
import { createReadonlyApp } from "../src/index.js";
import { createPolicyContext } from "../src/policy.js";
import { FROZEN_TOOL_NAMES } from "../src/toolSurface.js";
import { EngineeringIntentCloudClient } from "../src/pm/engineeringIntentCloudClient.js";
import { ENGINEERING_INTENT_TOOL_NAMES, MANAGED_REPOSITORY_ADMISSION_DIAGNOSTIC_TOOL_NAME, PM_INTENT_MCP_PATH } from "../src/pm/engineeringIntentMcp.js";
import { PM_INTENT_OAUTH_SCOPE, PM_INTENT_RESOURCE_METADATA_PATH } from "../src/pm/engineeringIntentOAuth.js";
import { ProjectsCloudClient } from "../src/projects/projectsCloudClient.js";
import { PROJECTS_TOOL_NAMES } from "../src/projects/projectsMcp.js";
import { createProjectsApp } from "../src/projectsRuntime.js";
import { ENGINEERING_INTENT_KIND, ENGINEERING_INTENT_VERSION, PM_OPERATING_CONTRACT, engineeringIntentDigest, parseEngineeringIntent, pmOperatingContractDigest } from "@planloop/shared-contracts";

const organizationId = "00000000-0000-4000-8000-000000000001";
const workspaceId = "00000000-0000-4000-8000-000000000002";
const criterion = {
  criterionId: "criterion-1",
  description: "The typed Intent write is deterministic.",
  required: true,
  verification: {
    verifierId: "planloop.verifier",
    verifierVersion: "1",
    verifierPolicyVersion: "1",
    typedParameters: { mode: "bounded" },
    expectedResult: { outcome: "PASS" },
    freeFormCommand: false,
  },
};
const intent = parseEngineeringIntent({
  kind: ENGINEERING_INTENT_KIND,
  version: ENGINEERING_INTENT_VERSION,
  intentId: "intent-write-lane-1",
  state: "INTENT_DRAFT",
  originalHumanIntentReference: "human-request-write-lane-1",
  problem: "The PM needs a bounded write bridge.",
  desiredOutcome: "A typed Intent revision reaches Cloud.",
  currentReality: "Only the read bootstrap is exposed.",
  targetCapability: "Controlled PM Intent write surface.",
  engineeringDelta: "Add two typed MCP write operations.",
  nonGoals: ["execution"],
  acceptance: [criterion],
  assumptions: [],
  unresolvedMaterialDecisions: [],
  engineeringQuestions: [],
  revisionIdentity: { revisionId: "revision-write-lane-1", revisionNumber: 1, reason: "HUMAN_REQUIREMENT_CHANGED" },
});
const bootstrap = {
  kind: "planloop.engineering-intent-pm-bootstrap" as const,
  version: 1 as const,
  operatingContract: { id: "ENGINEERING_INTENT_AND_PM_OPERATING_CONTRACT_V1" as const, version: 1 as const, digest: pmOperatingContractDigest(), contract: PM_OPERATING_CONTRACT },
  identity: { role: "WEB_GPT_PM" as const },
  intent: { id: intent.intentId, revision: 1, revisionId: intent.revisionIdentity.revisionId, state: intent.state, payloadDigest: engineeringIntentDigest(intent), payload: intent },
  goal: { id: null, authority: "NOT_PROVEN" as const, relationship: "NONE" as const },
  baton: { owner: "WEB_GPT_PM" as const, state: intent.state },
  nextAction: "CONTINUE_DRAFT" as const,
  responsibility: PM_OPERATING_CONTRACT.responsibilities,
  unresolved: { engineeringQuestions: [], materialDecisions: [] },
  provenance: { intent: "CLOUD_AUTHORITATIVE" as const, goal: "NOT_PROVEN" as const },
  authority: { executionAuthorized: false as const },
};
const goalLifecycle = {
  goalId: "00000000-0000-4000-8000-000000000099",
  workspaceId,
  organizationId,
  codexGoalId: "provider-goal-m2c",
  goalStatus: "ACTIVE",
  planloopDisposition: null,
  providerState: null,
};
const goalAuthorityReadback = {
  readback: {
    authority: "NOT_PROVEN" as const,
    source: "cloud_control_plane" as const,
    scope: "STORED_CURRENT_BINDING_PROJECTION" as const,
    executionAuthority: false as const,
    bindingAuthority: "NOT_EVALUATED" as const,
    reason: "STALE_AUTHORITY_REVISION" as const,
    organizationId,
    workspaceId,
    session: { sessionId: "00000000-0000-4000-8000-000000000098", status: "ACTIVE", authorityRevision: 8, activeGoalRef: "provider-goal-m2c" },
    binding: null,
    diagnostics: {
      sessionBinding: { bindingPresent: false, bindingIdMatches: null, sessionIdMatches: null, repositoryIdMatches: null, activeGoalRefMatches: null, authorityRevisionMatches: null },
      goalVersion: { present: false, goalIdMatches: null, versionMatches: null, contractDigestMatches: null },
      attestation: { status: "MISSING" as const, observedActive: null, expiryValid: null, bindingMatches: null, sessionMatches: null, deviceMatches: null, repositoryMatches: null, goalVersionMatches: null, contractDigestMatches: null, providerThreadMatches: null, locationRevisionMatches: null, pathDigestMatches: null, provenanceMatches: null },
      locationHistory: { currentRevision: null, previousRevision: null, changedSincePrevious: null, pathChangedSinceAttestation: null, attestedRevisionMatchesCurrent: null, historyAvailable: false, truncated: false },
    },
  },
  executionAuthorized: false as const,
};
const acc2ShadowReportsReadback = {
  readback: {
    schemaVersion: 1 as const,
    state: "PROJECTED" as const,
    scope: {
      organizationId, workspaceId,
      sessionId: goalAuthorityReadback.readback.session.sessionId,
      membershipId: "40000000-0000-4000-8000-000000000001",
      deviceId: "60000000-0000-4000-8000-000000000001",
      goalId: goalLifecycle.goalId,
      goalVersionId: "80000000-0000-4000-8000-000000000001",
      goalVersionDigest: "d".repeat(64),
      repositoryId: "90000000-0000-4000-8000-000000000001",
      repositoryBindingId: "a0000000-0000-4000-8000-000000000001",
      authorityRevision: 8,
    },
    observedThrough: "2026-12-12T12:00:02.000Z",
    reports: [{
      reportId: "70000000-0000-4000-8000-000000000001",
      sequence: 4,
      requestId: "71000000-0000-4000-8000-000000000001",
      reportDigest: "e".repeat(64),
      acceptedAt: "2026-12-12T12:00:01.000Z",
      source: "DEVICE_SIGNED_REPORT" as const,
      attemptAttribution: "NOT_PROVEN" as const,
      scope: {
        organizationId, workspaceId,
        sessionId: goalAuthorityReadback.readback.session.sessionId,
        membershipId: "40000000-0000-4000-8000-000000000001",
        deviceId: "60000000-0000-4000-8000-000000000001",
        goalId: goalLifecycle.goalId,
        goalVersionId: "80000000-0000-4000-8000-000000000001",
        goalVersionDigest: "d".repeat(64),
        repositoryId: "90000000-0000-4000-8000-000000000001",
        repositoryBindingId: "a0000000-0000-4000-8000-000000000001",
        authorityRevision: 8,
        jobId: "b0000000-0000-4000-8000-000000000001",
        executionRunId: "c0000000-0000-4000-8000-000000000001",
      },
      attempt: {
        goalId: goalLifecycle.goalId,
        repositoryId: "90000000-0000-4000-8000-000000000001",
        executionRunId: "c0000000-0000-4000-8000-000000000001",
        authorityRevision: 8,
        laneId: "writer:goal",
        strategyId: `acc2-v1-${"a".repeat(64)}`,
        turn: 1, attemptOrdinal: 1, completionOrdinal: 2,
        startedAt: "2026-12-12T12:00:00.000Z", completedAt: "2026-12-12T12:00:01.000Z",
      },
      gains: Object.fromEntries(["NEW_EVIDENCE", "NEW_STATE", "NEW_CLAIM", "NEW_ARTIFACT", "NEW_FAILURE_CLASS", "NEW_DEPENDENCY"].map(key => [key, {
        value: "NOT_PROVEN" as const, sourceRefs: [], observedAt: "2026-12-12T12:00:01.000Z",
      }])),
      executionControl: "NONE" as const,
      enforcement: "DISABLED" as const,
    }],
    nextBeforeSequence: null,
    hasMore: false,
    truncated: false,
    executionControl: "NONE" as const,
    enforcement: "DISABLED" as const,
  },
  executionAuthorized: false as const,
};

function parseEvents(body: string): Array<Record<string, unknown>> {
  return body.split(/\r?\n/).flatMap(line => {
    if (!line.startsWith("data:")) return [];
    try { const parsed = JSON.parse(line.slice(5).trim()); return parsed && typeof parsed === "object" ? [parsed as Record<string, unknown>] : []; } catch { return []; }
  });
}

async function withListeningApp(app: ReturnType<typeof createReadonlyApp>, run: (baseUrl: string) => Promise<void>): Promise<void> {
  const server = await new Promise<http.Server>((resolve, reject) => { const candidate = app.listen(0, "127.0.0.1", () => resolve(candidate)); candidate.once("error", reject); });
  const address = server.address(); assert.ok(address && typeof address === "object");
  try { await run(`http://127.0.0.1:${address.port}`); } finally { await new Promise<void>(resolve => server.close(() => resolve())); }
}

async function withApp(client: unknown, run: (baseUrl: string) => Promise<void>, authorizeOperation?: (operation: string) => Promise<boolean> | boolean): Promise<void> {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "planloop-intent-mcp-"));
  try {
    const app = createReadonlyApp(await createPolicyContext(parseConfig(["--root", root])), { engineeringIntentCloudClient: client as never, authorizeOperation });
    await withListeningApp(app, run);
  } finally {
    await fs.rm(root, { recursive: true, force: true });
  }
}

async function post(baseUrl: string, pathName: string, payload: Record<string, unknown>, auth: boolean | string = true): Promise<{ status: number; body: string }> {
  const authorization = typeof auth === "string" ? auth : auth ? "Bearer human-intent-write-test" : undefined;
  const response = await fetch(`${baseUrl}${pathName}`, { method: "POST", headers: { accept: "application/json, text/event-stream", "content-type": "application/json", ...(authorization ? { authorization } : {}) }, body: JSON.stringify(payload) });
  return { status: response.status, body: await response.text() };
}

async function postModernPm(baseUrl: string, method: string, params: Record<string, unknown> = {}, authorization?: string): Promise<Response> {
  const version = "2026-07-28";
  const headers = new Headers({
    accept: "application/json",
    "content-type": "application/json",
    "mcp-protocol-version": version,
    "mcp-method": method,
  });
  if (authorization) headers.set("authorization", authorization);
  if (typeof params.name === "string") headers.set("mcp-name", params.name);
  return fetch(`${baseUrl}${PM_INTENT_MCP_PATH}`, {
    method: "POST",
    headers,
    body: JSON.stringify({
      jsonrpc: "2.0", id: 1, method,
      params: { ...params, _meta: {
        "io.modelcontextprotocol/protocolVersion": version,
        "io.modelcontextprotocol/clientCapabilities": {},
      } },
    }),
  });
}

const fakeClient = {
  readBootstrap: async (_bearer: string, requestedIntentId: string, requestedWorkspaceId: string) => {
    assert.equal(requestedIntentId, intent.intentId);
    assert.equal(requestedWorkspaceId, workspaceId);
    return bootstrap;
  },
  readGoalLifecycle: async (_bearer: string, requestedGoalId: string, requestedWorkspaceId: string) => {
    assert.equal(requestedGoalId, goalLifecycle.goalId);
    assert.equal(requestedWorkspaceId, workspaceId);
    return goalLifecycle;
  },
  readGoalAuthority: async (_bearer: string, requestedSessionId: string, requestedWorkspaceId: string) => {
    assert.equal(requestedSessionId, goalAuthorityReadback.readback.session.sessionId);
    assert.equal(requestedWorkspaceId, workspaceId);
    return goalAuthorityReadback;
  },
  readAcc2ShadowAttemptReports: async (_bearer: string, input: { goalId: string; sessionId: string; workspaceId: string; limit?: number; beforeSequence?: number }) => {
    assert.equal(input.goalId, goalLifecycle.goalId);
    assert.equal(input.sessionId, goalAuthorityReadback.readback.session.sessionId);
    assert.equal(input.workspaceId, workspaceId);
    assert.equal(input.limit, 16);
    assert.equal(input.beforeSequence, 4);
    return acc2ShadowReportsReadback;
  },
  createIntent: async (_bearer: string, input: unknown) => { assert.ok(input); return bootstrap; },
  appendRevision: async (_bearer: string, input: unknown) => { assert.ok(input); return bootstrap; },
};

test("PM Intent write lane is bearer-gated and remains separate from readonly /mcp", async () => {
  await withApp(fakeClient, async baseUrl => {
    const missing = await post(baseUrl, PM_INTENT_MCP_PATH, { jsonrpc: "2.0", id: 1, method: "tools/list", params: {} }, false);
    assert.equal(missing.status, 401);
    assert.match(missing.body, /AUTH_REQUIRED/);

    const listed = await post(baseUrl, PM_INTENT_MCP_PATH, { jsonrpc: "2.0", id: 2, method: "tools/list", params: {} });
    assert.equal(listed.status, 200);
    const tools = (parseEvents(listed.body)[0]?.result as { tools?: Array<Record<string, unknown>> } | undefined)?.tools ?? [];
    assert.deepEqual(tools.map(tool => tool.name), ENGINEERING_INTENT_TOOL_NAMES);
    assert.ok(tools.every(tool => !(FROZEN_TOOL_NAMES as readonly string[]).includes(String(tool.name))));
    assert.deepEqual(tools[0]?.annotations, { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false });
    assert.deepEqual(tools[1]?.annotations, { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false });
    assert.deepEqual(tools[2]?.annotations, { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false });
    assert.deepEqual(tools[3]?.annotations, { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false });
    for (const tool of tools.filter(tool => ![
      "planloop_pm_context_get", "planloop_goal_lifecycle_get", "planloop_goal_authority_readback_get", "planloop_acc2_shadow_attempt_reports_get",
    ].includes(tool.name))) {
      assert.deepEqual(tool.annotations, { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false });
    }

    const read = await post(baseUrl, PM_INTENT_MCP_PATH, { jsonrpc: "2.0", id: 3, method: "tools/call", params: { name: "planloop_pm_context_get", arguments: { intentId: intent.intentId, workspaceId } } });
    assert.equal(read.status, 200);
    const readResult = parseEvents(read.body)[0]?.result as { structuredContent?: typeof bootstrap; isError?: boolean } | undefined;
    assert.equal(readResult?.isError, undefined);
    assert.equal(readResult?.structuredContent?.intent.revision, 1);
    assert.equal(readResult?.structuredContent?.intent.state, "INTENT_DRAFT");
    assert.equal(readResult?.structuredContent?.baton.owner, "WEB_GPT_PM");
    assert.equal(readResult?.structuredContent?.nextAction, "CONTINUE_DRAFT");
    assert.equal(readResult?.structuredContent?.authority.executionAuthorized, false);

    const lifecycle = await post(baseUrl, PM_INTENT_MCP_PATH, {
      jsonrpc: "2.0", id: 31, method: "tools/call",
      params: { name: "planloop_goal_lifecycle_get", arguments: { goalId: goalLifecycle.goalId, workspaceId } },
    });
    assert.equal(lifecycle.status, 200);
    assert.deepEqual((parseEvents(lifecycle.body)[0]?.result as { structuredContent: unknown }).structuredContent, {
      goal_lifecycle: goalLifecycle,
      authority: "CLOUD_AUTHORITATIVE",
      source: "CLOUD_CONTROL_PLANE",
      executionAuthorized: false,
    });

    const authorityReadback = await post(baseUrl, PM_INTENT_MCP_PATH, {
      jsonrpc: "2.0", id: 32, method: "tools/call",
      params: { name: "planloop_goal_authority_readback_get", arguments: { sessionId: goalAuthorityReadback.readback.session.sessionId, workspaceId } },
    });
    assert.equal(authorityReadback.status, 200);
    assert.deepEqual((parseEvents(authorityReadback.body)[0]?.result as { structuredContent: unknown }).structuredContent, goalAuthorityReadback);

    const acc2History = await post(baseUrl, PM_INTENT_MCP_PATH, {
      jsonrpc: "2.0", id: 33, method: "tools/call",
      params: { name: "planloop_acc2_shadow_attempt_reports_get", arguments: {
        goalId: goalLifecycle.goalId,
        sessionId: goalAuthorityReadback.readback.session.sessionId,
        workspaceId,
        limit: 16,
        beforeSequence: 4,
      } },
    });
    assert.equal(acc2History.status, 200);
    const acc2HistoryResult = parseEvents(acc2History.body)[0]?.result as { structuredContent?: typeof acc2ShadowReportsReadback; isError?: boolean } | undefined;
    assert.equal(acc2HistoryResult?.isError, undefined);
    assert.deepEqual(acc2HistoryResult?.structuredContent, acc2ShadowReportsReadback);
    assert.ok(acc2HistoryResult?.structuredContent?.readback.reports.every(report =>
      report.attemptAttribution === "NOT_PROVEN" && Object.values(report.gains).every(gain => gain.value === "NOT_PROVEN")));

    const created = await post(baseUrl, PM_INTENT_MCP_PATH, { jsonrpc: "2.0", id: 4, method: "tools/call", params: { name: "planloop_engineering_intent_create", arguments: { organizationId, workspaceId, payload: intent, payloadDigest: engineeringIntentDigest(intent) } } });
    assert.equal(created.status, 200);
    const createResult = parseEvents(created.body)[0]?.result as { structuredContent?: { pm_context?: typeof bootstrap }; isError?: boolean } | undefined;
    assert.equal(createResult?.isError, undefined);
    assert.equal(createResult?.structuredContent?.pm_context?.intent.id, intent.intentId);

    const appended = await post(baseUrl, PM_INTENT_MCP_PATH, { jsonrpc: "2.0", id: 5, method: "tools/call", params: { name: "planloop_engineering_intent_revision_append", arguments: { intentId: intent.intentId, organizationId, workspaceId, expectedCurrentRevision: 1, payload: intent, payloadDigest: engineeringIntentDigest(intent) } } });
    assert.equal(appended.status, 200);
    const appendResult = parseEvents(appended.body)[0]?.result as { structuredContent?: { pm_context?: typeof bootstrap }; isError?: boolean } | undefined;
    assert.equal(appendResult?.isError, undefined);
    assert.equal(appendResult?.structuredContent?.pm_context?.authority.executionAuthorized, false);

    const engineering = await post(baseUrl, "/mcp", { jsonrpc: "2.0", id: 6, method: "tools/list", params: {} }, false);
    assert.equal(engineering.status, 200);
    const engineeringTools = (parseEvents(engineering.body)[0]?.result as { tools?: Array<Record<string, unknown>> } | undefined)?.tools ?? [];
    assert.deepEqual(engineeringTools.map(tool => tool.name).sort(), [...FROZEN_TOOL_NAMES].sort());
    assert.equal(engineeringTools.some(tool => tool.name === "planloop_engineering_intent_create"), false);
  });
});

test("PM operations honor injected capability admission and deny before Cloud", async () => {
  let createCalls = 0;
  const guardedClient = {
    ...fakeClient,
    createIntent: async (...args: Parameters<typeof fakeClient.createIntent>) => { createCalls += 1; return fakeClient.createIntent(...args); },
  };
  await withApp(guardedClient, async baseUrl => {
    const denied = await post(baseUrl, PM_INTENT_MCP_PATH, { jsonrpc: "2.0", id: 20, method: "tools/call", params: { name: "planloop_engineering_intent_create", arguments: { organizationId, workspaceId, payload: intent, payloadDigest: engineeringIntentDigest(intent) } } });
    assert.equal(denied.status, 200);
    assert.match(denied.body, /FORBIDDEN/);
    assert.equal(createCalls, 0);
    const allowed = await post(baseUrl, PM_INTENT_MCP_PATH, { jsonrpc: "2.0", id: 21, method: "tools/call", params: { name: "planloop_pm_context_get", arguments: { intentId: intent.intentId, workspaceId } } });
    assert.equal(allowed.status, 200);
    assert.doesNotMatch(allowed.body, /FORBIDDEN/);
  }, operation => operation === "pm.planloop_pm_context_get");
});

test("cloud-native PM authenticates before MCP, discovers an empty workspace, and creates its first Intent independently of Projects", async () => {
  const publicOrigin = "https://mcp.example.test";
  const cloudUrl = "https://cloud.example.test";
  const metadataUri = `${publicOrigin}${PM_INTENT_RESOURCE_METADATA_PATH}`;
  const bearer = "Bearer human-intent-write-test";
  const projectsBearer = "Bearer projects-test";
  const workspaceContext = {
    authority: "CLOUD_AUTHORITATIVE",
    source: "CLOUD_CONTROL_PLANE",
    workspaces: [{ organizationId, workspaceId, membershipId: "00000000-0000-4000-8000-000000000003", role: "member", displayName: "First workspace" }],
    executionAuthorized: false,
  };
  const calls: string[] = [];
  let permission = true;
  let executionAuthorized = false;
  let created = false;
  const engineeringIntentCloudClient = new EngineeringIntentCloudClient({
    baseUrl: cloudUrl,
    fetchImpl: async (url, init) => {
      const { origin, pathname, searchParams } = new URL(String(url));
      assert.equal(origin, cloudUrl);
      assert.equal(new Headers(init?.headers).get("authorization"), bearer);
      calls.push(`${init?.method} ${pathname}`);
      if (pathname === "/v1/pm/bootstrap" && searchParams.size === 0) {
        return permission
          ? Response.json({ ...workspaceContext, executionAuthorized })
          : Response.json({ error: "ACCESS_TOKEN_NOT_AUTHORIZED" }, { status: 401 });
      }
      if (pathname === "/v1/engineering-intents" && init?.method === "POST") {
        assert.equal(created, false);
        assert.deepEqual(JSON.parse(String(init.body)), { organizationId, workspaceId, payload: intent, payloadDigest: engineeringIntentDigest(intent) });
        created = true;
        return Response.json({ authority: "CLOUD_AUTHORITATIVE" }, { status: 201 });
      }
      assert.equal(pathname, "/v1/pm/bootstrap");
      assert.equal(searchParams.get("intentId"), intent.intentId);
      assert.equal(searchParams.get("workspaceId"), workspaceId);
      assert.equal(created, true);
      return Response.json(bootstrap);
    },
  });
  const projectsClient = new ProjectsCloudClient({
    baseUrl: cloudUrl,
    fetchImpl: async (url, init) => {
      assert.equal(new URL(String(url)).pathname, "/v1/identity/validate");
      return new Headers(init?.headers).get("authorization") === projectsBearer
        ? Response.json({ identity: {} })
        : Response.json({ error: "ACCESS_TOKEN_NOT_AUTHORIZED" }, { status: 401 });
    },
  });
  const app = createProjectsApp({
    host: "127.0.0.1",
    port: 0,
    publicOrigin,
    profile: "cloud_native",
    projectsCloudUrl: cloudUrl,
    engineeringIntentMcpOAuth: { publicOrigin, oauthIssuer: cloudUrl, oauthScopes: [PM_INTENT_OAUTH_SCOPE] },
  }, { cloudClient: projectsClient, engineeringIntentCloudClient });

  await withListeningApp(app, async baseUrl => {
    const metadata = await fetch(`${baseUrl}${PM_INTENT_RESOURCE_METADATA_PATH}`);
    assert.equal(metadata.status, 200);
    assert.deepEqual(await metadata.json(), {
      resource: `${publicOrigin}${PM_INTENT_MCP_PATH}`,
      authorization_servers: [cloudUrl],
      scopes_supported: [PM_INTENT_OAUTH_SCOPE],
      bearer_methods_supported: ["header"],
    });
    const list = { jsonrpc: "2.0", id: 1, method: "tools/list", params: {} };
    const missing = await fetch(`${baseUrl}${PM_INTENT_MCP_PATH}`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(list),
    });
    assert.equal(missing.status, 401);
    assert.equal(missing.headers.get("www-authenticate"), `Bearer realm="planloop-engineering-intent", resource_metadata="${metadataUri}"`);
    assert.deepEqual(await missing.json(), { error: "AUTH_REQUIRED" });
    assert.equal(calls.length, 0);

    const modernMissing = await postModernPm(baseUrl, "server/discover");
    assert.equal(modernMissing.status, 401);
    assert.match(modernMissing.headers.get("www-authenticate") ?? "", /resource_metadata=/);
    assert.equal(calls.length, 0);

    permission = false;
    const rejected = await post(baseUrl, PM_INTENT_MCP_PATH, {
      jsonrpc: "2.0", id: 2, method: "initialize", params: { protocolVersion: "2025-11-25", capabilities: {}, clientInfo: { name: "test", version: "1" } },
    });
    assert.equal(rejected.status, 401);
    assert.deepEqual(JSON.parse(rejected.body), { error: "AUTH_REQUIRED" });
    permission = true;
    executionAuthorized = true;
    assert.equal((await post(baseUrl, PM_INTENT_MCP_PATH, list)).status, 502);
    executionAuthorized = false;

    const legacyInit = await post(baseUrl, PM_INTENT_MCP_PATH, {
      jsonrpc: "2.0", id: 20, method: "initialize",
      params: { protocolVersion: "2025-11-25", capabilities: {}, clientInfo: { name: "test", version: "1" } },
    });
    assert.equal(legacyInit.status, 200);
    assert.equal((parseEvents(legacyInit.body)[0]?.result as { protocolVersion?: string }).protocolVersion, "2025-11-25");

    const listed = await post(baseUrl, PM_INTENT_MCP_PATH, list);
    assert.equal(listed.status, 200);
    const pmTools = (parseEvents(listed.body)[0]?.result as {
      tools: Array<{
        name: string;
        securitySchemes: unknown;
        inputSchema: { properties: Record<string, unknown>; required?: string[] };
        outputSchema?: { type: string; properties: Record<string, unknown> };
      }>;
    }).tools;
    assert.deepEqual(pmTools.map(tool => tool.name), ENGINEERING_INTENT_TOOL_NAMES);
    assert.ok(pmTools.every(tool => JSON.stringify(tool.securitySchemes) === JSON.stringify([{ type: "oauth2", scopes: [PM_INTENT_OAUTH_SCOPE] }])));
    assert.ok(pmTools.every(tool => tool.outputSchema && typeof tool.outputSchema === "object"));
    const workspaceTool = pmTools.find(tool => tool.name === "planloop_pm_context_get")!;
    assert.deepEqual(Object.keys(workspaceTool.inputSchema.properties).sort(), ["intentId", "workspaceId"]);
    assert.ok(!workspaceTool.inputSchema.required || workspaceTool.inputSchema.required.length === 0);
    assert.equal(workspaceTool.outputSchema.type, "object");
    for (const key of ["authority", "executionAuthorized", "source", "workspaces", "intent", "nextAction"]) {
      assert.ok(key in workspaceTool.outputSchema.properties);
    }

    const modernDiscover = await postModernPm(baseUrl, "server/discover", {}, bearer);
    assert.equal(modernDiscover.status, 200, await modernDiscover.clone().text());
    assert.deepEqual((await modernDiscover.json()).result.supportedVersions, ["2026-07-28"]);
    const modernList = await postModernPm(baseUrl, "tools/list", {}, bearer);
    assert.equal(modernList.status, 200);
    const modernTools = (await modernList.json()).result.tools;
    assert.deepEqual(modernTools.map((tool: { name: string }) => tool.name), ENGINEERING_INTENT_TOOL_NAMES);
    for (let index = 0; index < pmTools.length; index += 1) {
      assert.deepEqual(modernTools[index].securitySchemes, pmTools[index]!.securitySchemes);
      assert.deepEqual(modernTools[index]._meta.securitySchemes, pmTools[index]!.securitySchemes);
      assert.equal(modernTools[index].annotations.readOnlyHint, index < 4);
      assert.equal(modernTools[index].inputSchema.type, "object");
      assert.equal(modernTools[index].outputSchema.type, "object");
    }

    const contextCall = { jsonrpc: "2.0", id: 3, method: "tools/call", params: { name: "planloop_pm_context_get", arguments: {} } };
    const context = await post(baseUrl, PM_INTENT_MCP_PATH, contextCall);
    assert.equal(context.status, 200);
    const contextResult = (parseEvents(context.body)[0]?.result as { structuredContent: unknown; content: Array<{ text: string }> });
    assert.deepEqual(contextResult.structuredContent, workspaceContext);
    assert.deepEqual(JSON.parse(contextResult.content[0]!.text), workspaceContext);
    assert.ok(calls.every(call => call === "GET /v1/pm/bootstrap"));

    const partial = await post(baseUrl, PM_INTENT_MCP_PATH, { ...contextCall, params: { ...contextCall.params, arguments: { workspaceId } } });
    assert.equal(partial.status, 200);
    assert.equal((parseEvents(partial.body)[0]?.result as { isError: boolean }).isError, true);

    const first = await postModernPm(baseUrl, "tools/call", {
      name: "planloop_engineering_intent_create",
      arguments: { organizationId, workspaceId, payload: intent, payloadDigest: engineeringIntentDigest(intent) },
    }, bearer);
    assert.equal(first.status, 200);
    const createResult = (await first.json()).result as { structuredContent: { pm_context: typeof bootstrap }; content: Array<{ text: string }> };
    const saved = createResult.structuredContent.pm_context;
    assert.deepEqual(JSON.parse(createResult.content[0]!.text), createResult.structuredContent);
    assert.equal(saved.intent.id, intent.intentId);
    assert.equal(saved.authority.executionAuthorized, false);
    assert.deepEqual(calls.slice(-3), ["GET /v1/pm/bootstrap", "POST /v1/engineering-intents", "GET /v1/pm/bootstrap"]);

    const readBack = await post(baseUrl, PM_INTENT_MCP_PATH, {
      ...contextCall, id: 5, params: { ...contextCall.params, arguments: { intentId: intent.intentId, workspaceId } },
    });
    assert.equal(readBack.status, 200);
    const readResult = parseEvents(readBack.body)[0]?.result as { structuredContent: unknown; content: Array<{ text: string }> };
    assert.deepEqual(readResult.structuredContent, bootstrap);
    assert.deepEqual(JSON.parse(readResult.content[0]!.text), bootstrap);

    const wrongAudience = await post(baseUrl, "/mcp", list);
    assert.equal(wrongAudience.status, 401);
    const projects = await post(baseUrl, "/mcp", list, projectsBearer);
    assert.equal(projects.status, 200);
    const projectsTools = (parseEvents(projects.body)[0]?.result as { tools: Array<{ name: string }> }).tools;
    assert.deepEqual(projectsTools.map(tool => tool.name), PROJECTS_TOOL_NAMES);
  });
});

test("the original Cloudflare Managed OAuth /mcp keeps LOCAL_ONLY reads and uses its signed assertion for PM create/readback", async () => {
  const { generateKeyPairSync, sign } = await import("node:crypto");
  const { cloudflareAccessAssertionMatches } = await import("../src/cloudflareAccessAuth.js");
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "planloop-original-cloudflare-mcp-"));
  const teamDomain = "https://original-planloop.cloudflareaccess.test";
  const access = { teamDomain, audience: "original-mcp-app", publicOrigin: "https://mcp.foodiebro.tech", oauthScopes: ["openid", "profile"] };
  const { privateKey, publicKey } = generateKeyPairSync("rsa", { modulusLength: 2048 });
  const segment = (value: unknown) => Buffer.from(JSON.stringify(value)).toString("base64url");
  const signingInput = segment({ alg: "RS256", kid: "original-mcp" }) + "." + segment({
    iss: teamDomain, aud: access.audience, sub: "owner@example.test", type: "app",
    exp: Math.floor(Date.now() / 1000) + 300, nbf: Math.floor(Date.now() / 1000) - 1,
  });
  const assertion = signingInput + "." + sign("RSA-SHA256", Buffer.from(signingInput), privateKey).toString("base64url");
  const jwks = async () => Response.json({ keys: [{ ...publicKey.export({ format: "jwk" }), alg: "RS256", kid: "original-mcp", use: "sig" }] });
  const cloudOrigin = "https://cloud.integration.example.test";
  const cloudWorkspaceContext = {
    authority: "CLOUD_AUTHORITATIVE", source: "CLOUD_CONTROL_PLANE",
    workspaces: [{ organizationId, workspaceId, membershipId: "00000000-0000-4000-8000-000000000003", role: "member", displayName: "First workspace" }],
    executionAuthorized: false,
  };
  const calls: Array<{ path: string; accessAssertion: string | null; authorization: string | null }> = [];
  let created = false;
  let cloudUnavailable = false;
  try {
    assert.equal(await cloudflareAccessAssertionMatches({ "cf-access-jwt-assertion": assertion }, access, jwks), true);
    await fs.writeFile(path.join(root, "README.md"), "same-original-local-repository\n");
    const fetchCloud: typeof fetch = async (input, init) => {
      const target = new URL(String(input));

      assert.equal(target.origin, cloudOrigin);
      const headers = new Headers(init?.headers);
      calls.push({ path: target.pathname, accessAssertion: headers.get("cf-access-jwt-assertion"), authorization: headers.get("authorization") });

      if (cloudUnavailable) return Response.json({ error: "CLOUD_UNAVAILABLE" }, { status: 503 });
      if (headers.get("authorization") !== null || headers.get("cf-access-jwt-assertion") !== assertion) return Response.json({ error: "ACCESS_ASSERTION_REQUIRED" }, { status: 401 });
      if (target.pathname === "/v1/pm/bootstrap" && target.searchParams.has("cloudflareAccess")) {
        return Response.json(cloudWorkspaceContext);
      }
      if (target.pathname === "/v1/engineering-intents" && init?.method === "POST") {
        const body = JSON.parse(String(init.body));
        assert.equal(body.organizationId, organizationId);
        assert.equal(body.workspaceId, workspaceId);
        assert.equal(body.payloadDigest, engineeringIntentDigest(intent));
        created = true;
        return Response.json({ authority: "CLOUD_AUTHORITATIVE" }, { status: 201 });
      }
      assert.equal(target.pathname, "/v1/pm/bootstrap");
      assert.equal(target.searchParams.get("intentId"), intent.intentId);
      assert.equal(target.searchParams.get("workspaceId"), workspaceId);
      assert.equal(created, true);
      return Response.json(bootstrap);
    };
    const base = parseConfig(["--root", root, "--port", "8787"]);
    const config = { ...base, localAuthMode: "cloudflare_access" as const, cloudflareAccessAuth: access };
    const app = createReadonlyApp(await createPolicyContext(config), {
      modernRuntimeEnabled: true, localPmCloudOrigin: cloudOrigin, localPmFetchImpl: fetchCloud,
    });
    await withListeningApp(app, async baseUrl => {
      const send = async (method: string, name?: string, args?: object, authenticated = true) => {
        const response = await fetch(baseUrl + "/mcp", { method: "POST", headers: {
          ...(authenticated ? { authorization: "Bearer opaque-managed-oauth-access-token", "cf-access-jwt-assertion": assertion } : {}),
          accept: "application/json", "content-type": "application/json", "mcp-protocol-version": "2026-07-28", "mcp-method": method,
          ...(name ? { "mcp-name": name } : {}),
        }, body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params: {
          ...(name ? { name, arguments: args } : {}), _meta: { "io.modelcontextprotocol/protocolVersion": "2026-07-28", "io.modelcontextprotocol/clientCapabilities": {} },
        } }) });
        return { status: response.status, body: await response.text() };
      };
      const catalog = await send("tools/list");
      assert.equal(catalog.status, 200, catalog.body);
      const tools = JSON.parse(catalog.body).result.tools;
      assert.ok(tools.some((tool: any) => tool.name === "read_file" && tool.annotations.readOnlyHint === true));
      assert.ok(tools.some((tool: any) => tool.name === "planloop_engineering_intent_create" && tool.annotations.readOnlyHint === false));
      assert.ok(tools.some((tool: any) => tool.name === "planloop_pm_context_get" && tool.annotations.readOnlyHint === true));
      assert.equal(tools.some((tool: any) => tool.name === MANAGED_REPOSITORY_ADMISSION_DIAGNOSTIC_TOOL_NAME), false, "the legacy 8787 Cloudflare Access lane must not register Native managed diagnostics");
      assert.equal((await send("tools/list", undefined, undefined, false)).status, 401);
      cloudUnavailable = true;
      const cloudCallsBeforeLocalRead = calls.length;
      const local = await send("tools/call", "read_file", { relative_path: "README.md", source_scope: "LOCAL_ONLY" });
      assert.equal(local.status, 200, local.body);
      assert.match(local.body, /same-original-local-repository/);
      assert.equal(calls.length, cloudCallsBeforeLocalRead);
      cloudUnavailable = false;
      const write = await send("tools/call", "planloop_engineering_intent_create", {
        organizationId, workspaceId, payload: intent, payloadDigest: engineeringIntentDigest(intent),
      });
      assert.equal(write.status, 200, write.body);
      assert.equal(JSON.parse(write.body).result.structuredContent.pm_context.intent.id, intent.intentId);
      const read = await send("tools/call", "planloop_pm_context_get", { intentId: intent.intentId, workspaceId });
      assert.equal(read.status, 200, read.body);
      assert.equal(JSON.parse(read.body).result.structuredContent.intent.payloadDigest, engineeringIntentDigest(intent));
      assert.ok(calls.every(call => call.accessAssertion === assertion && call.authorization === null));
      assert.ok(calls.some(call => call.path === "/v1/engineering-intents"));
    });
  } finally {
    await fs.rm(root, { recursive: true, force: true });
  }
});
