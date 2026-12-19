import test from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import {
  PROJECTS_INTERACTIVE_SURFACE_MIME_TYPE,
  PROJECTS_INTERACTIVE_SURFACE_URI,
} from "../src/apps/projectsInteractiveSurface.js";
import { createProjectsApp, parseProjectsRuntimeConfig } from "../src/projectsRuntime.js";
import { ProjectsCloudError } from "../src/projects/projectsCloudClient.js";
import { PROJECTS_TOOL_NAMES, PROJECTS_TOOL_SECURITY_SCHEMES } from "../src/projects/projectsMcp.js";
import { EngineeringIntentCloudClient } from "../src/pm/engineeringIntentCloudClient.js";
import { MANAGED_REPOSITORY_ADMISSION_DIAGNOSTIC_TOOL_NAME } from "../src/pm/engineeringIntentMcp.js";
import { EXECUTION_RECOVERY_READBACK_TOOL_NAME } from "../src/tools/managedRepositoryMcp.js";
import { PM_INTENT_OAUTH_SCOPE, WORKSPACE_MCP_OAUTH_SCOPE } from "../src/pm/engineeringIntentOAuth.js";
import {
  ENGINEERING_INTENT_KIND,
  ENGINEERING_INTENT_VERSION_V2,
  engineeringIntentDigest,
  MANAGED_REPOSITORY_TOOLS,
  parseEngineeringIntentV2,
} from "@planloop/shared-contracts";

const fakeClient = {
  validateHumanIdentity: async () => undefined,
  listProjects: async () => [],
  createProject: async () => ({ id: "00000000-0000-4000-8000-000000000001", organizationId: "00000000-0000-4000-8000-000000000002", workspaceId: "00000000-0000-4000-8000-000000000003", name: "Project", createdByUserId: "00000000-0000-4000-8000-000000000004", createdAt: new Date().toISOString(), updatedAt: new Date().toISOString() }),
  listProjectCards: async () => [],
  createProjectCard: async () => ({ id: "00000000-0000-4000-8000-000000000005", organizationId: "00000000-0000-4000-8000-000000000002", workspaceId: "00000000-0000-4000-8000-000000000003", projectId: "00000000-0000-4000-8000-000000000001", title: "Card", createdByUserId: "00000000-0000-4000-8000-000000000004", createdAt: new Date().toISOString(), updatedAt: new Date().toISOString(), deletedAt: null }),
  batchDeleteProjectCards: async () => ({ projectId: "00000000-0000-4000-8000-000000000001", workspaceId: "00000000-0000-4000-8000-000000000003", deletedCount: 1, cardIds: ["00000000-0000-4000-8000-000000000005"] }),
};
const workspaceId = "00000000-0000-4000-8000-000000000003";
const goalLifecycle = {
  goalId: "00000000-0000-4000-8000-000000000099",
  workspaceId,
  organizationId: "00000000-0000-4000-8000-000000000002",
  codexGoalId: "provider-goal-m2c",
  goalStatus: "ACTIVE",
  planloopDisposition: null,
  providerState: null,
};
const managedRepositorySessionId = "00000000-0000-4000-8000-000000000088";
const managedRepositoryAdmission = {
  authority: "NOT_PROVEN" as const,
  source: "cloud_control_plane" as const,
  requestId: "00000000-0000-4000-8000-000000000089",
  observedAt: "2026-12-06T06:00:00.000Z",
  executionAuthority: false as const,
  requestScope: { status: "NOT_PROVEN" as const, callerMembershipMatchesSession: null },
  checks: {
    sessionSelection: { status: "FAILED" as const, candidateCount: 0 },
    goalRepoBinding: { status: "NOT_PROVEN" as const, consistent: null },
    formalGoalAuthority: { status: "NOT_PROVEN" as const },
    deviceLease: { status: "NOT_PROVEN" as const, active: null },
    endpointRegistration: { status: "NOT_PROVEN" as const, active: null, unique: null },
    repositoryAlias: { status: "NOT_PROVEN" as const, unique: null, matchesBoundRepository: null },
    revisions: { status: "NOT_PROVEN" as const, locationRegistryAuthorityMatch: null },
    managedTunnelBinding: { status: "NOT_PROVEN" as const, active: null, hostnameMatches: null },
    effectiveCapabilityPolicy: { status: "NOT_PROVEN" as const, localRepoReadonlyAllowed: null },
    dispatchRecheck: { status: "NOT_PROVEN" as const, reason: "NO_CAPABILITY_ISSUED_BY_DIAGNOSTIC" as const },
  },
  failureCode: "MANAGED_REPOSITORY_SESSION_UNAVAILABLE" as const,
};

function parseEvents(body: string): Array<Record<string, unknown>> {
  return body.split(/\r?\n/).flatMap(line => {
    if (!line.startsWith("data:")) return [];
    try { const parsed = JSON.parse(line.slice(5).trim()); return parsed && typeof parsed === "object" ? [parsed as Record<string, unknown>] : []; } catch { return []; }
  });
}

function countMcpInputElements(value: unknown): number {
  if (Array.isArray(value)) return value.length + value.reduce((sum, item) => sum + countMcpInputElements(item), 0);
  if (!value || typeof value !== "object") return 0;
  const entries = Object.entries(value as Record<string, unknown>);
  return entries.length + entries.reduce((sum, [, item]) => sum + countMcpInputElements(item), 0);
}

async function withApp(run: (baseUrl: string) => Promise<void>): Promise<void> {
  const app = createProjectsApp({ host: "127.0.0.1", port: 0, publicOrigin: "http://127.0.0.1:8790", cloudClient: fakeClient as never });
  const server = await new Promise<http.Server>((resolve, reject) => {
    const candidate = app.listen(0, "127.0.0.1", () => resolve(candidate));
    candidate.once("error", reject);
  });
  const address = server.address();
  assert.ok(address && typeof address === "object");
  try { await run(`http://127.0.0.1:${address.port}`); } finally { await new Promise<void>(resolve => server.close(() => resolve())); }
}

async function post(baseUrl: string, body: Record<string, unknown>, auth = true): Promise<Response> {
  return fetch(`${baseUrl}/mcp`, {
    method: "POST",
    headers: { accept: "application/json, text/event-stream", "content-type": "application/json", ...(auth ? { authorization: "Bearer standalone-test" } : {}) },
    body: JSON.stringify(body),
  });
}

async function postWithHeaders(baseUrl: string, body: Record<string, unknown>, headers: HeadersInit): Promise<Response> {
  return fetch(`${baseUrl}/mcp`, {
    method: "POST",
    headers,
    body: JSON.stringify(body),
  });
}

async function withConfiguredApp(
  config: Parameters<typeof createProjectsApp>[0],
  client: unknown,
  run: (baseUrl: string) => Promise<void>,
  engineeringIntentCloudClient?: EngineeringIntentCloudClient,
): Promise<void> {
  const app = createProjectsApp(config, { cloudClient: client as never, engineeringIntentCloudClient });
  const server = await new Promise<http.Server>((resolve, reject) => {
    const candidate = app.listen(0, "127.0.0.1", () => resolve(candidate));
    candidate.once("error", reject);
  });
  const address = server.address();
  assert.ok(address && typeof address === "object");
  try { await run(`http://127.0.0.1:${address.port}`); } finally { await new Promise<void>(resolve => server.close(() => resolve())); }
}

test("MCP Express parser rejects oversized JSON before bearer authentication", async () => {
  let identityValidationCalls = 0;
  const client = {
    ...fakeClient,
    validateHumanIdentity: async () => { identityValidationCalls += 1; },
  };
  await withConfiguredApp({ host: "127.0.0.1", port: 0, publicOrigin: "http://127.0.0.1:8790" }, client, async baseUrl => {
    const oversizedJson = JSON.stringify({ padding: "x".repeat(100 * 1024) });
    assert.ok(Buffer.byteLength(oversizedJson, "utf8") > 100 * 1024);
    const response = await fetch(`${baseUrl}/mcp`, {
      method: "POST",
      headers: { "content-type": "application/json", accept: "application/json, text/event-stream" },
      body: oversizedJson,
    });
    assert.equal(response.status, 413);
    assert.equal(identityValidationCalls, 0, "oversized body must be rejected by the bounded parser before auth or MCP dispatch");
  });
});

test("the existing Cloud-native runtime presents PM and Projects at one workspace-authorized MCP resource", async () => {
  const issuer = "https://planloop-cloud.example.test";
  const publicOrigin = "https://workspace-mcp.example.test";
  const legacyPm = "https://pm-mcp.example.test";
  const workspaces = [{
    organizationId: "00000000-0000-4000-8000-000000000002",
    workspaceId,
    membershipId: "00000000-0000-4000-8000-000000000007",
    role: "workspace_owner", displayName: "Company",
  }];
  let pmIntentCreateCalls = 0;
  let lifecycleReadCount = 0;
  let admissionDiagnosticReadCount = 0;
  const pmClient = new EngineeringIntentCloudClient({
    baseUrl: issuer,
    fetchImpl: async (url, init) => {
      const request = new URL(String(url));
      assert.equal(request.origin, issuer);
      if (request.pathname === "/v1/workspace-mcp/repository-tool") {
        assert.equal(init?.method, "POST");
        assert.equal(new Headers(init.headers).get("authorization"), "Bearer workspace-test");
        assert.deepEqual(JSON.parse(String(init.body)), {
          workspaceId, repositoryAlias: "planloop", tool: "read_file", arguments: { relative_path: "README.md" },
        });
        return Response.json({ content: [{ type: "text", text: "bound repository text" }] });
      }
      if (request.pathname === `/v1/admin/sessions/${managedRepositorySessionId}/goal-authority-readback`) {
        assert.equal(init?.method, "GET");
        assert.equal(new Headers(init?.headers).get("authorization"), "Bearer workspace-test");
        assert.equal(request.searchParams.get("workspaceId"), workspaceId);
        assert.equal(request.searchParams.get("diagnostics"), "1");
        assert.equal(request.searchParams.get("repositoryAlias"), "planloop");
        admissionDiagnosticReadCount += 1;
        return Response.json({ readback: { sessionId: managedRepositorySessionId, token: "must-not-escape" }, managedRepositoryAdmission, privateDetail: "must-not-escape" });
      }
      if (request.pathname === "/v1/engineering-intents") {
        pmIntentCreateCalls += 1;
        return Response.json({ error: "unexpected PM draft write in element-limit test" }, { status: 400 });
      }
      if (request.pathname === `/v1/goals/${goalLifecycle.goalId}/lifecycle`) {
        assert.equal(init?.method, "GET");
        if (request.searchParams.get("workspaceId") !== workspaceId) return Response.json({ error: "GOAL_NOT_FOUND" }, { status: 404 });
        lifecycleReadCount += 1;
        return Response.json({ ...goalLifecycle, terminalAt: null, closeout: null });
      }
      assert.equal(request.pathname, "/v1/pm/bootstrap");
      const expected = request.searchParams.has("workspaceMcp") ? "Bearer workspace-test" : "Bearer pm-test";
      if (new Headers(init?.headers).get("authorization") !== expected) return Response.json({}, { status: 401 });
      return Response.json({ authority: "CLOUD_AUTHORITATIVE", source: "CLOUD_CONTROL_PLANE", executionAuthorized: false, workspaces });
    },
  });
  const projects = {
    ...fakeClient,
    validateHumanIdentity: async () => { throw new Error("the combined resource requires a workspace grant"); },
    listProjects: async (bearer: string, requestedWorkspace: string) => {
      assert.equal(bearer, "Bearer workspace-test");
      assert.equal(requestedWorkspace, workspaceId);
      return [];
    },
  };
  await withConfiguredApp({
    host: "127.0.0.1", port: 0, profile: "cloud_native", publicOrigin,
    projectsCloudUrl: issuer, oauthIssuer: issuer, oauthScopes: [WORKSPACE_MCP_OAUTH_SCOPE],
    engineeringIntentMcpOAuth: { publicOrigin: legacyPm, oauthIssuer: issuer, oauthScopes: [PM_INTENT_OAUTH_SCOPE] },
  }, projects, async baseUrl => {
    const readMetadata = async (path: string) => (await fetch(`${baseUrl}/.well-known/oauth-protected-resource${path}`)).json();
    assert.deepEqual(await readMetadata("/mcp"), {
      resource: `${publicOrigin}/mcp`, authorization_servers: [issuer], scopes_supported: [WORKSPACE_MCP_OAUTH_SCOPE], bearer_methods_supported: ["header"],
    });
    assert.deepEqual(await readMetadata("/pm/mcp"), {
      resource: `${legacyPm}/pm/mcp`, authorization_servers: [issuer], scopes_supported: [PM_INTENT_OAUTH_SCOPE], bearer_methods_supported: ["header"],
    });
    const modern = (path: string, bearer: string, method: string, params: Record<string, unknown> = {}) => fetch(`${baseUrl}${path}`, {
      method: "POST",
      headers: {
        accept: "application/json", "content-type": "application/json", authorization: bearer,
        "mcp-protocol-version": "2026-07-28", "mcp-method": method,
        ...(typeof params.name === "string" ? { "mcp-name": params.name } : {}),
      },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params: { ...params, _meta: {
        "io.modelcontextprotocol/protocolVersion": "2026-07-28", "io.modelcontextprotocol/clientCapabilities": {},
      } } }),
    });
    const oldGrant = await modern("/mcp", "Bearer pm-test", "tools/list");
    assert.equal(oldGrant.status, 401);
    const list = await modern("/mcp", "Bearer workspace-test", "tools/list");
    assert.equal(list.status, 200, await list.clone().text());
    const tools = (await list.json()).result.tools as Array<{ name: string; securitySchemes: unknown }>;
    assert.equal(tools.length, 13 + MANAGED_REPOSITORY_TOOLS.length);
    assert.deepEqual(tools.map(tool => tool.name).sort(), [
      ...PROJECTS_TOOL_NAMES, "planloop_pm_context_get", "planloop_goal_lifecycle_get", "planloop_goal_authority_readback_get", "planloop_acc2_shadow_attempt_reports_get", "planloop_engineering_intent_create", "planloop_engineering_intent_revision_append",
      MANAGED_REPOSITORY_ADMISSION_DIAGNOSTIC_TOOL_NAME,
      EXECUTION_RECOVERY_READBACK_TOOL_NAME,
      ...MANAGED_REPOSITORY_TOOLS,
    ].sort());
    for (const tool of tools) {
      assert.deepEqual(tool.securitySchemes, [{ type: "oauth2", scopes: [WORKSPACE_MCP_OAUTH_SCOPE] }]);
    }
    const health = await fetch(`${baseUrl}/health`);
    assert.equal(health.status, 200);
    assert.deepEqual(await health.json(), {
      status: "ok", service: "planloop-cloud-native-mcp", endpoint: "/mcp",
      toolCount: 13 + MANAGED_REPOSITORY_TOOLS.length, profile: "cloud_native",
    });
    const call = (name: string, args: Record<string, unknown>) =>
      modern("/mcp", "Bearer workspace-test", "tools/call", { name, arguments: args });
    const admission = await call(MANAGED_REPOSITORY_ADMISSION_DIAGNOSTIC_TOOL_NAME, {
      workspace_id: workspaceId,
      session_id: managedRepositorySessionId,
      repository_alias: "planloop",
    });
    assert.equal(admission.status, 200);
    const admissionResult = (await admission.json()).result as { structuredContent: unknown; content: Array<{ text: string }> };
    assert.deepEqual(admissionResult.structuredContent, managedRepositoryAdmission);
    assert.deepEqual(JSON.parse(admissionResult.content[0]!.text), managedRepositoryAdmission);
    assert.equal(admissionDiagnosticReadCount, 1);
    assert.doesNotMatch(JSON.stringify(admissionResult), /must-not-escape/u);
    const workspace = await call("planloop_pm_context_get", {});
    assert.equal(workspace.status, 200);
    assert.deepEqual((await workspace.json()).result.structuredContent.workspaces, workspaces);
    const goal = await call("planloop_goal_lifecycle_get", { goalId: goalLifecycle.goalId, workspaceId });
    assert.equal(goal.status, 200);
    assert.deepEqual((await goal.json()).result.structuredContent, {
      goal_lifecycle: goalLifecycle,
      authority: "CLOUD_AUTHORITATIVE",
      source: "CLOUD_CONTROL_PLANE",
      executionAuthorized: false,
    });
    assert.equal(lifecycleReadCount, 1);
    const wrongWorkspace = await call("planloop_goal_lifecycle_get", { goalId: goalLifecycle.goalId, workspaceId: "00000000-0000-4000-8000-000000000098" });
    assert.equal(wrongWorkspace.status, 200);
    assert.equal((await wrongWorkspace.json()).result.isError, true);
    assert.equal(lifecycleReadCount, 1);
    const project = await call("projects_list", { workspaceId });
    assert.equal(project.status, 200);
    assert.deepEqual((await project.json()).result.structuredContent, { projects: [] });
    const read = await call("read_file", { workspace_id: workspaceId, repository_alias: "planloop", relative_path: "README.md" });
    assert.equal(read.status, 200);
    assert.deepEqual((await read.json()).result.content, [{ type: "text", text: "bound repository text" }]);

    const oversizedIntentArgs = {
      organizationId: workspaces[0]!.organizationId,
      workspaceId,
      payload: { values: Array.from({ length: 10_001 }, () => 0) },
      payloadDigest: "a".repeat(64),
    };
    const oversizedIntentWire = JSON.stringify({
      jsonrpc: "2.0", id: 77, method: "tools/call",
      params: { name: "planloop_engineering_intent_create", arguments: oversizedIntentArgs,
        _meta: { "io.modelcontextprotocol/protocolVersion": "2026-07-28", "io.modelcontextprotocol/clientCapabilities": {} } },
    });
    assert.ok(Buffer.byteLength(oversizedIntentWire, "utf8") < 100 * 1024, "element-limit probe must remain under the HTTP byte limit");
    const oversizedIntent = await modern("/mcp", "Bearer workspace-test", "tools/call", {
      name: "planloop_engineering_intent_create", arguments: oversizedIntentArgs,
    });
    assert.equal(oversizedIntent.status, 200, await oversizedIntent.clone().text());
    const oversizedIntentResult = (await oversizedIntent.json()).result as { isError?: boolean; content?: Array<{ text?: string }> };
    assert.equal(oversizedIntentResult.isError, true);
    assert.match(oversizedIntentResult.content?.[0]?.text ?? "", /10,?000|element/iu);
    assert.equal(pmIntentCreateCalls, 0, "oversized tool arguments must be rejected before Cloud PM draft creation");

    const pm = await modern("/pm/mcp", "Bearer pm-test", "tools/list");
    assert.equal(pm.status, 200);
    assert.equal((await pm.json()).result.tools.length, 6);
    const legacy = await postWithHeaders(baseUrl, { jsonrpc: "2.0", id: 2, method: "tools/list", params: {} }, {
      accept: "application/json, text/event-stream", "content-type": "application/json", authorization: "Bearer workspace-test",
    });
    assert.equal(legacy.status, 200);
    const legacyTools = (parseEvents(await legacy.text())[0]?.result as { tools: Array<{ name: string }> }).tools;
    assert.deepEqual(legacyTools.map(tool => tool.name).sort(), tools.map(tool => tool.name).sort());
  }, pmClient);
});

test("MCP input cap admits a schema-maximum V2 Intent below the HTTP body ceiling", async () => {
  const organizationId = "00000000-0000-4000-8000-000000000002";
  const membershipId = "00000000-0000-4000-8000-000000000007";
  const workspaces = [{ organizationId, workspaceId, membershipId, role: "workspace_owner", displayName: "Company" }];
  const criterion = (index: number) => ({
    criterionId: `criterion-${index}`,
    description: `Maximum supported acceptance criterion ${index}`,
    required: true,
    verification: {
      verifierId: "planloop.verifier",
      verifierVersion: "1",
      verifierPolicyVersion: "1",
      typedParameters: { mode: "bounded" },
      expectedResult: { outcome: "PASS" },
      freeFormCommand: false,
    },
  });
  const payload = parseEngineeringIntentV2({
    kind: ENGINEERING_INTENT_KIND,
    version: ENGINEERING_INTENT_VERSION_V2,
    intentId: "intent-max-contract-capacity",
    state: "INTENT_DRAFT",
    originalHumanIntentReference: "maximum-valid-contract-fixture",
    problem: "A bounded PM Intent must cross the single MCP resource.",
    desiredOutcome: "Every schema-valid bounded Intent remains admissible.",
    currentReality: "Input limits protect the MCP runtime.",
    targetCapability: "Cloud-authoritative PM Intent draft creation.",
    engineeringDelta: "Exercise the maximum current schema cardinalities.",
    requestedPaths: Array.from({ length: 64 }, (_, index) => `src/module-${index}.ts`),
    nonGoals: Array.from({ length: 64 }, (_, index) => `non-goal-${index}`),
    acceptance: Array.from({ length: 128 }, (_, index) => criterion(index)),
    assumptions: Array.from({ length: 64 }, (_, index) => `assumption-${index}`),
    unresolvedMaterialDecisions: Array.from({ length: 64 }, (_, index) => ({
      decisionId: `decision-${index}`, question: `Question ${index}`, impact: `Impact ${index}`,
    })),
    engineeringQuestions: Array.from({ length: 64 }, (_, index) => ({
      questionId: `engineering-question-${index}`, question: `Engineering question ${index}`,
    })),
    revisionIdentity: { revisionId: "revision-max-contract-capacity", revisionNumber: 1, reason: "HUMAN_REQUIREMENT_CHANGED" },
    semanticRequirements: Array.from({ length: 256 }, (_, index) => ({
      semanticId: `semantic-${index}`, statement: `Semantic requirement ${index}`, semanticClass: "INVARIANT", closureBlocking: false,
    })),
  });
  const payloadDigest = engineeringIntentDigest(payload);
  const intentArguments = { organizationId, workspaceId, payload, payloadDigest };
  const wireBody = JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: {
    name: "planloop_engineering_intent_create", arguments: intentArguments,
  } });
  assert.ok(Buffer.byteLength(wireBody, "utf8") < 100 * 1024, "maximum-valid V2 Intent fixture must fit the retained parser bound");
  assert.ok(countMcpInputElements(intentArguments) < 10_000, "maximum-valid V2 Intent fixture must fit the element guard");

  let createCalls = 0;
  const pmClient = {
    readWorkspaceContext: async (bearer: string) => {
      assert.equal(bearer, "Bearer workspace-test");
      return { authority: "CLOUD_AUTHORITATIVE" as const, source: "CLOUD_CONTROL_PLANE" as const, executionAuthorized: false as const, workspaces };
    },
    createIntent: async (bearer: string, input: { organizationId: string; workspaceId: string; payload: unknown; payloadDigest: string }) => {
      assert.equal(bearer, "Bearer workspace-test");
      assert.equal(engineeringIntentDigest(parseEngineeringIntentV2(input.payload)), input.payloadDigest);
      createCalls += 1;
      return { intentId: payload.intentId, revision: 1, authority: "CLOUD_AUTHORITATIVE" };
    },
  };
  await withConfiguredApp({
    host: "127.0.0.1", port: 0, profile: "cloud_native", publicOrigin: "https://workspace-mcp.example.test",
    projectsCloudUrl: "https://planloop-cloud.example.test", oauthIssuer: "https://planloop-cloud.example.test",
    oauthScopes: [WORKSPACE_MCP_OAUTH_SCOPE],
  }, fakeClient, async baseUrl => {
    const response = await fetch(`${baseUrl}/mcp`, {
      method: "POST",
      headers: {
        accept: "application/json", "content-type": "application/json", authorization: "Bearer workspace-test",
        "mcp-protocol-version": "2026-07-28", "mcp-method": "tools/call", "mcp-name": "planloop_engineering_intent_create",
      },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: {
        name: "planloop_engineering_intent_create", arguments: intentArguments,
        _meta: { "io.modelcontextprotocol/protocolVersion": "2026-07-28", "io.modelcontextprotocol/clientCapabilities": {} },
      } }),
    });
    assert.equal(response.status, 200, await response.clone().text());
    assert.notEqual((await response.json()).result?.isError, true);
  }, pmClient as never);
  assert.equal(createCalls, 1, "the max-cardinality valid Intent must reach the mocked Cloud write/read path");
});

test("standalone Projects runtime exposes health and exactly five bearer-gated tools without a filesystem root", async () => {
  await withApp(async baseUrl => {
    const health = await fetch(`${baseUrl}/health`);
    assert.equal(health.status, 200);
    assert.deepEqual(await health.json(), { status: "ok", service: "planloop-projects", endpoint: "/mcp", toolCount: 5 });

    const missing = await post(baseUrl, { jsonrpc: "2.0", id: 1, method: "tools/list", params: {} }, false);
    assert.equal(missing.status, 401);
    assert.equal(missing.headers.get("www-authenticate"), 'Bearer realm="planloop-projects"');
    assert.match(await missing.text(), /AUTH_REQUIRED/);
    const malformed = await fetch(`${baseUrl}/mcp`, { method: "POST", headers: { accept: "application/json", "content-type": "application/json", authorization: "Bearer " }, body: JSON.stringify({ jsonrpc: "2.0", id: 11, method: "tools/list", params: {} }) });
    assert.equal(malformed.status, 401);
    assert.match(malformed.headers.get("www-authenticate") ?? "", /Bearer realm="planloop-projects"/);

    const listed = await post(baseUrl, { jsonrpc: "2.0", id: 2, method: "tools/list", params: {} });
    assert.equal(listed.status, 200);
    const listedBody = await listed.text();
    const tools = (parseEvents(listedBody)[0]?.result as { tools?: Array<Record<string, unknown>> } | undefined)?.tools ?? [];
    assert.deepEqual(tools.map(tool => tool.name), PROJECTS_TOOL_NAMES);
    assert.equal(tools.length, 5);
    assert.deepEqual(tools.map(tool => tool.securitySchemes), PROJECTS_TOOL_NAMES.map(() => PROJECTS_TOOL_SECURITY_SCHEMES));
    assert.ok(tools.every(tool => JSON.stringify((tool._meta as Record<string, unknown> | undefined)?.securitySchemes).includes('"oauth2"')));
  });
});

test("standalone Projects runtime does not expose the engineering or compatibility route", async () => {
  await withApp(async baseUrl => {
    const engineering = await fetch(`${baseUrl}/projects/mcp`, { method: "POST", body: "{}", headers: { "content-type": "application/json" } });
    assert.equal(engineering.status, 404);
  });
});

test("standalone Projects runtime publishes protected-resource metadata only when an OAuth issuer is configured", async () => {
  const app = createProjectsApp({ host: "127.0.0.1", port: 0, publicOrigin: "https://projects.example.test", oauthIssuer: "https://identity.example.test", oauthScopes: ["openid", "profile"], cloudClient: fakeClient as never });
  const server = await new Promise<http.Server>((resolve, reject) => {
    const candidate = app.listen(0, "127.0.0.1", () => resolve(candidate));
    candidate.once("error", reject);
  });
  const address = server.address();
  assert.ok(address && typeof address === "object");
  try {
    const metadata = await fetch(`http://127.0.0.1:${address.port}/.well-known/oauth-protected-resource/mcp`);
    assert.equal(metadata.status, 200);
    assert.deepEqual(await metadata.json(), {
      resource: "https://projects.example.test/mcp",
      authorization_servers: ["https://identity.example.test"],
      scopes_supported: ["openid", "profile"],
      bearer_methods_supported: ["header"],
    });
    const spoofed = await fetch(`http://127.0.0.1:${address.port}/.well-known/oauth-protected-resource/mcp`, { headers: { host: "attacker.example.test" } });
    assert.equal((await spoofed.json()).resource, "https://projects.example.test/mcp");
    const missing = await fetch(`http://127.0.0.1:${address.port}/mcp`, { method: "POST", headers: { "content-type": "application/json" }, body: "{}" });
    assert.equal(missing.status, 401);
    assert.match(missing.headers.get("www-authenticate") ?? "", /resource_metadata="https:\/\/projects\.example\.test\/.well-known\/oauth-protected-resource\/mcp"/);
  } finally { await new Promise<void>(resolve => server.close(() => resolve())); }
});

test("standalone Projects runtime config requires explicit opt-in for public bind", () => {
  assert.throws(() => parseProjectsRuntimeConfig(["--host", "0.0.0.0"]), /unsafe-allow-public-bind/);
  assert.equal(parseProjectsRuntimeConfig(["--host", "0.0.0.0", "--public-origin", "https://projects.example.test", "--unsafe-allow-public-bind"]).host, "0.0.0.0");
});

test("cloud-native profile is deployable on the platform PORT and never selects Cloudflare Access user auth", () => {
  const names = [
    "PLANLOOP_MCP_RUNTIME_PROFILE",
    "PLANLOOP_PROJECTS_HOST",
    "PLANLOOP_PROJECTS_PORT",
    "PORT",
    "PLANLOOP_PROJECTS_PUBLIC_ORIGIN",
    "PLANLOOP_PROJECTS_CLOUD_URL",
    "PLANLOOP_CLOUD_URL",
    "PLANLOOP_PROJECTS_AUTH_MODE",
    "MCP_PM_PUBLIC_ORIGIN",
    "MCP_PM_OAUTH_ISSUER",
    "MCP_PM_OAUTH_SCOPES",
  ] as const;
  const previous = Object.fromEntries(names.map(name => [name, process.env[name]]));
  try {
    process.env.PLANLOOP_MCP_RUNTIME_PROFILE = "cloud_native";
    process.env.PLANLOOP_PROJECTS_HOST = "0.0.0.0";
    delete process.env.PLANLOOP_PROJECTS_PORT;
    process.env.PORT = "8080";
    process.env.PLANLOOP_PROJECTS_PUBLIC_ORIGIN = "https://mcp.example.test";
    process.env.PLANLOOP_CLOUD_URL = "https://planloop.foodiebro.tech";
    delete process.env.PLANLOOP_PROJECTS_CLOUD_URL;
    delete process.env.PLANLOOP_PROJECTS_AUTH_MODE;
    delete process.env.MCP_PM_PUBLIC_ORIGIN;
    delete process.env.MCP_PM_OAUTH_ISSUER;
    delete process.env.MCP_PM_OAUTH_SCOPES;

    const config = parseProjectsRuntimeConfig([]);
    assert.equal(config.profile, "cloud_native");
    assert.equal(config.host, "0.0.0.0");
    assert.equal(config.port, 8080);
    assert.equal(config.publicOrigin, "https://mcp.example.test");
    assert.equal(config.projectsCloudUrl, "https://planloop.foodiebro.tech");
    assert.equal(config.authMode, "direct_bearer");
    assert.equal(config.engineeringIntentMcpOAuth, undefined);

    process.env.MCP_PM_PUBLIC_ORIGIN = "https://mcp.example.test";
    assert.throws(() => parseProjectsRuntimeConfig([]), /MCP_PM_OAUTH_ISSUER are required/);
    process.env.MCP_PM_OAUTH_ISSUER = "https://planloop.foodiebro.tech";
    assert.deepEqual(parseProjectsRuntimeConfig([]).engineeringIntentMcpOAuth, {
      publicOrigin: "https://mcp.example.test",
      oauthIssuer: "https://planloop.foodiebro.tech",
      oauthScopes: ["planloop.pm"],
    });

    process.env.PLANLOOP_PROJECTS_AUTH_MODE = "cloudflare_access";
    assert.throws(() => parseProjectsRuntimeConfig([]), /PlanLoop bearer auth only/);
  } finally {
    for (const name of names) {
      const value = previous[name];
      if (value === undefined) delete process.env[name];
      else process.env[name] = value;
    }
  }
});

test("cloud-native health readback identifies the remote MCP profile", async () => {
  await withConfiguredApp({
    host: "127.0.0.1",
    port: 0,
    publicOrigin: "https://mcp.example.test",
    profile: "cloud_native",
    authMode: "direct_bearer",
  }, fakeClient, async baseUrl => {
    const response = await fetch(`${baseUrl}/health`);
    assert.equal(response.status, 200);
    assert.deepEqual(await response.json(), {
      status: "ok",
      service: "planloop-cloud-native-mcp",
      endpoint: "/mcp",
      toolCount: 5,
      profile: "cloud_native",
    });
    const pmMetadata = await fetch(`${baseUrl}/.well-known/oauth-protected-resource/pm/mcp`);
    assert.equal(pmMetadata.status, 404);
    await pmMetadata.text();
    const pm = await fetch(`${baseUrl}/pm/mcp`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: "{}",
    });
    assert.equal(pm.status, 404);
    await pm.text();
  });
});

test("cloud-native MCP transport uses the PlanLoop bearer and never requires a Cloudflare assertion", async () => {
  let seenBearer: string | undefined;
  const client = {
    ...fakeClient,
    validateHumanIdentity: async (bearer: string) => { seenBearer = bearer; },
  };
  await withConfiguredApp({
    host: "127.0.0.1",
    port: 0,
    publicOrigin: "https://mcp.example.test",
    profile: "cloud_native",
    authMode: "direct_bearer",
  }, client, async baseUrl => {
    const response = await postWithHeaders(baseUrl, {
      jsonrpc: "2.0",
      id: 41,
      method: "tools/list",
      params: {},
    }, {
      accept: "application/json, text/event-stream",
      "content-type": "application/json",
      authorization: "Bearer planloop-native-test",
    });
    assert.equal(response.status, 200);
    assert.equal(seenBearer, "Bearer planloop-native-test");
    assert.match(await response.text(), /projects_list/);
  });
});

test("cloud-native Projects supports 2026-07-28 discovery and tools without changing bearer admission", async () => {
  const bearer = "Bearer planloop-native-test";
  const passed: string[] = [];
  const client = {
    ...fakeClient,
    validateHumanIdentity: async (authorization: string) => {
      if (authorization !== bearer) throw new ProjectsCloudError("AUTH_REQUIRED", "Projects bearer rejected.", 401);
    },
    listProjects: async (authorization: string, requestedWorkspace: string) => {
      assert.equal(authorization, bearer);
      assert.equal(requestedWorkspace, workspaceId);
      passed.push(requestedWorkspace);
      return [];
    },
  };
  await withConfiguredApp({
    host: "127.0.0.1",
    port: 0,
    publicOrigin: "https://mcp.example.test",
    profile: "cloud_native",
    oauthIssuer: "https://auth.example.test",
  }, client, async baseUrl => {
    const version = "2026-07-28";
    function modern(method: string, params: Record<string, unknown> = {}, authorization = bearer) {
      const operationName = method === "resources/read" ? params.uri : params.name;
      return postWithHeaders(baseUrl, {
        jsonrpc: "2.0", id: 1, method,
        params: { ...params, _meta: {
          "io.modelcontextprotocol/protocolVersion": version,
          "io.modelcontextprotocol/clientCapabilities": {},
        } },
      }, {
        accept: "application/json",
        "content-type": "application/json",
        authorization,
        "mcp-protocol-version": version,
        "mcp-method": method,
        ...(typeof operationName === "string" ? { "mcp-name": operationName } : {}),
      });
    }

    const unauthorized = await modern("server/discover", {}, "Bearer other-audience");
    assert.equal(unauthorized.status, 401);
    assert.match(unauthorized.headers.get("www-authenticate") ?? "", /oauth-protected-resource/);
    await unauthorized.text();

    const discovery = await modern("server/discover");
    assert.equal(discovery.status, 200, await discovery.clone().text());
    assert.deepEqual((await discovery.json()).result.supportedVersions, [version]);

    const listed = await modern("tools/list");
    assert.equal(listed.status, 200);
    const tools = (await listed.json()).result.tools as Array<{
      name: string;
      securitySchemes: unknown;
      _meta: { securitySchemes: unknown };
    }>;
    assert.deepEqual(tools.map(tool => tool.name), PROJECTS_TOOL_NAMES);
    for (const tool of tools) {
      assert.deepEqual(tool.securitySchemes, PROJECTS_TOOL_SECURITY_SCHEMES);
      assert.deepEqual(tool._meta.securitySchemes, PROJECTS_TOOL_SECURITY_SCHEMES);
    }

    const resource = await modern("resources/read", { uri: PROJECTS_INTERACTIVE_SURFACE_URI });
    assert.equal(resource.status, 200, await resource.clone().text());
    const contents = (await resource.json()).result.contents as Array<{ uri: string; mimeType: string; text: string }>;
    assert.equal(contents.length, 1);
    assert.equal(contents[0]?.uri, PROJECTS_INTERACTIVE_SURFACE_URI);
    assert.equal(contents[0]?.mimeType, PROJECTS_INTERACTIVE_SURFACE_MIME_TYPE);
    assert.match(contents[0]?.text ?? "", /Cloud-backed cards/);

    const result = await modern("tools/call", { name: "projects_list", arguments: { workspaceId } });
    assert.equal(result.status, 200);
    assert.deepEqual((await result.json()).result.structuredContent, { projects: [] });
    assert.deepEqual(passed, [workspaceId]);
  });
});

test("Projects runtime defaults to direct_bearer and forwards the incoming bearer", async () => {
  let seenBearer: string | undefined;
  const client = { ...fakeClient, validateHumanIdentity: async (bearer: string) => { seenBearer = bearer; } };
  await withConfiguredApp({ host: "127.0.0.1", port: 0, publicOrigin: "http://127.0.0.1:8790", authMode: "direct_bearer" }, client, async baseUrl => {
    const response = await post(baseUrl, { jsonrpc: "2.0", id: 21, method: "tools/list", params: {} });
    assert.equal(response.status, 200);
    assert.equal(seenBearer, "Bearer standalone-test");
  });
});

test("cloudflare_access mode accepts assertion-only requests and ignores an opaque bearer", async () => {
  const seenBearers: string[] = [];
  const seenToolBearers: string[] = [];
  const opaqueBearer = "Bearer opaque-managed-token";
  const assertion = "header.payload.signature";
  const client = {
    ...fakeClient,
    validateHumanIdentity: async (bearer: string) => { seenBearers.push(bearer); },
    listProjects: async (bearer: string) => { seenToolBearers.push(bearer); return []; },
  };
  await withConfiguredApp({ host: "127.0.0.1", port: 0, publicOrigin: "https://projects-mcp.foodiebro.tech", authMode: "cloudflare_access" }, client, async baseUrl => {
    const assertionOnly = await postWithHeaders(baseUrl, {
      jsonrpc: "2.0",
      id: 22,
      method: "tools/call",
      params: { name: "projects_list", arguments: { workspaceId, limit: 10 } },
    }, {
      accept: "application/json, text/event-stream",
      "content-type": "application/json",
      "cf-access-jwt-assertion": assertion,
    });
    const assertionOnlyBody = await assertionOnly.text();
    assert.equal(assertionOnly.status, 200);
    const assertionOnlyEvent = parseEvents(assertionOnlyBody)[0];
    assert.ok(assertionOnlyEvent);
    assert.notEqual((assertionOnlyEvent.result as { isError?: boolean } | undefined)?.isError, true);
    assert.doesNotMatch(assertionOnlyBody, /opaque-managed-token/);

    const opaqueWithAssertion = await postWithHeaders(baseUrl, {
      jsonrpc: "2.0",
      id: 23,
      method: "tools/call",
      params: { name: "projects_list", arguments: { workspaceId, limit: 10 } },
    }, {
      accept: "application/json, text/event-stream",
      "content-type": "application/json",
      authorization: opaqueBearer,
      "cf-access-jwt-assertion": assertion,
    });
    const opaqueWithAssertionBody = await opaqueWithAssertion.text();
    assert.equal(opaqueWithAssertion.status, 200);
    const opaqueWithAssertionEvent = parseEvents(opaqueWithAssertionBody)[0];
    assert.ok(opaqueWithAssertionEvent);
    assert.notEqual((opaqueWithAssertionEvent.result as { isError?: boolean } | undefined)?.isError, true);
    assert.deepEqual(seenBearers, [`Bearer ${assertion}`, `Bearer ${assertion}`]);
    assert.deepEqual(seenToolBearers, [`Bearer ${assertion}`, `Bearer ${assertion}`]);
    assert.doesNotMatch(opaqueWithAssertionBody, /opaque-managed-token/);
  });
});

test("cloudflare_access mode fails closed before transport for missing, malformed, multiple, or oversized assertions", async () => {
  const cases: Array<{ name: string; headers: Headers }> = [];
  const baseHeaders = () => new Headers({ accept: "application/json", "content-type": "application/json", authorization: "Bearer opaque-managed-token" });
  cases.push({ name: "missing", headers: baseHeaders() });
  const malformed = baseHeaders(); malformed.set("cf-access-jwt-assertion", "not-a-jwt"); cases.push({ name: "malformed", headers: malformed });
  const multiple = baseHeaders(); multiple.append("cf-access-jwt-assertion", "header.payload.signature"); multiple.append("cf-access-jwt-assertion", "header2.payload.signature"); cases.push({ name: "multiple", headers: multiple });
  const oversized = baseHeaders(); oversized.set("cf-access-jwt-assertion", `${"a".repeat(8_193)}.payload.signature`); cases.push({ name: "oversized", headers: oversized });

  for (const testCase of cases) {
    let validationCalls = 0;
    const client = { ...fakeClient, validateHumanIdentity: async () => { validationCalls += 1; } };
    await withConfiguredApp({ host: "127.0.0.1", port: 0, publicOrigin: "https://projects-mcp.foodiebro.tech", authMode: "cloudflare_access" }, client, async baseUrl => {
      const response = await postWithHeaders(baseUrl, { jsonrpc: "2.0", id: 23, method: "tools/list", params: {} }, testCase.headers);
      const body = await response.text();
      assert.equal(response.status, 401, testCase.name);
      assert.equal(validationCalls, 0, testCase.name);
      assert.doesNotMatch(body, /opaque-managed-token|header\.payload\.signature/);
    });
  }
});

test("cloudflare_access mode pins HTTP and tool auth challenges to the configured public origin", async () => {
  const assertion = "header.payload.signature";
  const authErrorClient = {
    ...fakeClient,
    listProjects: async () => { throw new ProjectsCloudError("AUTH_REQUIRED", "stale", 401); },
  };
  await withConfiguredApp({
    host: "127.0.0.1",
    port: 0,
    publicOrigin: "https://projects-mcp.foodiebro.tech",
    oauthIssuer: "https://identity.example.test",
    authMode: "cloudflare_access",
  }, authErrorClient, async baseUrl => {
    const missingAssertion = await postWithHeaders(baseUrl, { jsonrpc: "2.0", id: 25, method: "tools/list", params: {} }, {
      accept: "application/json",
      "content-type": "application/json",
      authorization: "Bearer opaque-managed-token",
      host: "attacker.example.test",
    });
    assert.equal(missingAssertion.status, 401);
    assert.match(missingAssertion.headers.get("www-authenticate") ?? "", /resource_metadata="https:\/\/projects-mcp\.foodiebro\.tech\/.well-known\/oauth-protected-resource\/mcp"/);
    assert.doesNotMatch(missingAssertion.headers.get("www-authenticate") ?? "", /attacker\.example\.test/);

    const toolResponse = await postWithHeaders(baseUrl, {
      jsonrpc: "2.0",
      id: 26,
      method: "tools/call",
      params: { name: "projects_list", arguments: { workspaceId, limit: 10 } },
    }, {
      accept: "application/json, text/event-stream",
      "content-type": "application/json",
      authorization: "Bearer opaque-managed-token",
      "cf-access-jwt-assertion": assertion,
      host: "attacker.example.test",
    });
    assert.equal(toolResponse.status, 200);
    const result = parseEvents(await toolResponse.text())[0]?.result as { _meta?: Record<string, unknown> } | undefined;
    const challenge = (result?._meta?.["mcp/www_authenticate"] as string[] | undefined)?.[0] ?? "";
    assert.match(challenge, /^Bearer resource_metadata="https:\/\/projects-mcp\.foodiebro\.tech\/.well-known\/oauth-protected-resource\/mcp",/);
    assert.doesNotMatch(challenge, /attacker\.example\.test/);
  });
});

test("cloudflare_access mode maps Cloud assertion rejection and outage without opening MCP transport", async () => {
  const assertion = "header.payload.signature";
  for (const [error, expectedStatus] of [
    [new ProjectsCloudError("AUTH_REQUIRED", "rejected", 401), 401],
    [new ProjectsCloudError("CLOUD_UNAVAILABLE", "unavailable", 503), 503],
  ] as const) {
    let toolCalls = 0;
    const client = {
      ...fakeClient,
      validateHumanIdentity: async () => { throw error; },
      listProjects: async () => { toolCalls += 1; return []; },
    };
    await withConfiguredApp({ host: "127.0.0.1", port: 0, publicOrigin: "https://projects-mcp.foodiebro.tech", authMode: "cloudflare_access" }, client, async baseUrl => {
      const response = await postWithHeaders(baseUrl, { jsonrpc: "2.0", id: 24, method: "tools/list", params: {} }, {
        accept: "application/json",
        "content-type": "application/json",
        authorization: "Bearer opaque-managed-token",
        "cf-access-jwt-assertion": assertion,
      });
      const body = await response.text();
      assert.equal(response.status, expectedStatus);
      assert.equal(toolCalls, 0);
      assert.doesNotMatch(body, /opaque-managed-token|header\.payload\.signature/);
    });
  }
});

test("Projects runtime parses the explicit auth mode environment variable", () => {
  const previous = process.env.PLANLOOP_PROJECTS_AUTH_MODE;
  try {
    process.env.PLANLOOP_PROJECTS_AUTH_MODE = "cloudflare_access";
    assert.equal(parseProjectsRuntimeConfig(["--host", "127.0.0.1"]).authMode, "cloudflare_access");
    process.env.PLANLOOP_PROJECTS_AUTH_MODE = "invalid";
    assert.throws(() => parseProjectsRuntimeConfig(["--host", "127.0.0.1"]), /PLANLOOP_PROJECTS_AUTH_MODE/);
  } finally {
    if (previous === undefined) delete process.env.PLANLOOP_PROJECTS_AUTH_MODE;
    else process.env.PLANLOOP_PROJECTS_AUTH_MODE = previous;
  }
});

test("standalone Projects runtime validates the bearer before MCP transport", async () => {
  let toolCalls = 0;
  const invalidClient = {
    ...fakeClient,
    validateHumanIdentity: async () => { throw new ProjectsCloudError("AUTH_REQUIRED", "Cloud authentication was rejected.", 401); },
    listProjects: async () => { toolCalls += 1; return []; },
  };
  const app = createProjectsApp({ host: "127.0.0.1", port: 0, publicOrigin: "https://projects.example.test", oauthIssuer: "https://identity.example.test", cloudClient: invalidClient as never });
  const server = await new Promise<http.Server>((resolve, reject) => { const candidate = app.listen(0, "127.0.0.1", () => resolve(candidate)); candidate.once("error", reject); });
  const address = server.address(); assert.ok(address && typeof address === "object");
  try {
    const response = await post(`http://127.0.0.1:${address.port}`, { jsonrpc: "2.0", id: 1, method: "tools/list", params: {} });
    assert.equal(response.status, 401);
    assert.match(response.headers.get("www-authenticate") ?? "", /resource_metadata="https:\/\/projects\.example\.test\/.well-known\/oauth-protected-resource\/mcp"/);
    assert.equal(toolCalls, 0);
    const spoofed = await fetch(`http://127.0.0.1:${address.port}/mcp`, { method: "POST", headers: { host: "attacker.example.test", authorization: "Bearer standalone-test", "content-type": "application/json" }, body: JSON.stringify({ jsonrpc: "2.0", id: 2, method: "tools/list", params: {} }) });
    assert.equal(spoofed.status, 401);
    assert.match(spoofed.headers.get("www-authenticate") ?? "", /resource_metadata="https:\/\/projects\.example\.test\/.well-known\/oauth-protected-resource\/mcp"/);
  } finally { await new Promise<void>(resolve => server.close(() => resolve())); }
});

test("standalone Projects runtime fails closed with 503 when Cloud identity validation is unavailable", async () => {
  const unavailableClient = { ...fakeClient, validateHumanIdentity: async () => { throw new ProjectsCloudError("CLOUD_UNAVAILABLE", "unavailable", 503); } };
  const app = createProjectsApp({ host: "127.0.0.1", port: 0, publicOrigin: "https://projects.example.test", cloudClient: unavailableClient as never });
  const server = await new Promise<http.Server>((resolve, reject) => { const candidate = app.listen(0, "127.0.0.1", () => resolve(candidate)); candidate.once("error", reject); });
  const address = server.address(); assert.ok(address && typeof address === "object");
  try {
    const response = await post(`http://127.0.0.1:${address.port}`, { jsonrpc: "2.0", id: 1, method: "tools/list", params: {} });
    assert.equal(response.status, 503);
  } finally { await new Promise<void>(resolve => server.close(() => resolve())); }
});

test("standalone Projects tool results emit canonical OAuth challenge only for AUTH_REQUIRED", async () => {
  const authErrorClient = {
    ...fakeClient,
    listProjects: async () => { throw new ProjectsCloudError("AUTH_REQUIRED", "stale", 401); },
  };
  const forbiddenClient = {
    ...fakeClient,
    listProjects: async () => { throw new ProjectsCloudError("FORBIDDEN", "denied", 403); },
  };
  for (const [client, expectedChallenge] of [[authErrorClient, true], [forbiddenClient, false]] as const) {
    const app = createProjectsApp({ host: "127.0.0.1", port: 0, publicOrigin: "https://projects.example.test", oauthIssuer: "https://identity.example.test", cloudClient: client as never });
    const server = await new Promise<http.Server>((resolveServer, reject) => { const candidate = app.listen(0, "127.0.0.1", () => resolveServer(candidate)); candidate.once("error", reject); });
    const address = server.address(); assert.ok(address && typeof address === "object");
    try {
      const response = await post(`http://127.0.0.1:${address.port}`, { jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "projects_list", arguments: { workspaceId: "00000000-0000-4000-8000-000000000003", limit: 10 } } });
      assert.equal(response.status, 200);
      const result = parseEvents(await response.text())[0]?.result as { isError?: boolean; _meta?: Record<string, unknown> } | undefined;
      assert.equal(result?.isError, true);
      const challenge = (result?._meta?.["mcp/www_authenticate"] as string[] | undefined)?.[0];
      if (expectedChallenge) {
        assert.match(challenge ?? "", /^Bearer resource_metadata="https:\/\/projects\.example\.test\/.well-known\/oauth-protected-resource\/mcp", error="invalid_token", error_description="Authentication is required"$/);
        assert.doesNotMatch(challenge ?? "", /standalone-test|stale/);
      } else {
        assert.equal(challenge, undefined);
      }
    } finally { await new Promise<void>(resolveServer => server.close(() => resolveServer())); }
  }
});
