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
import { ENGINEERING_INTENT_TOOL_NAMES, PM_INTENT_MCP_PATH } from "../src/pm/engineeringIntentMcp.js";
import { ENGINEERING_INTENT_KIND, ENGINEERING_INTENT_VERSION, PM_OPERATING_CONTRACT, createFreshSessionWorkContextReadback, engineeringIntentDigest, parseEngineeringIntent, pmOperatingContractDigest } from "@planloop/shared-contracts";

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

const freshZeroWorkspace = createFreshSessionWorkContextReadback({
  kind: "planloop.fresh-session-work-context-resolution",
  version: 1,
  authority: "CLOUD_AUTHORITATIVE",
  source: "CLOUD_CONTROL_PLANE",
  observedAt: "2026-09-11T00:00:00.000Z",
  sessionId: null,
  repositoryId: null,
  projectRef: null,
  identityClassification: "NONE",
  workspaceScope: { completeness: "COMPLETE", returnedCount: 0, truncated: false },
  workspaces: [],
  resolution: "FIRST_USE_ZERO_WORKSPACE",
  selected: null,
  workspaceId: null,
  selectedIntentId: null,
  executionAuthorized: false,
});

function parseEvents(body: string): Array<Record<string, unknown>> {
  return body.split(/\r?\n/).flatMap(line => {
    if (!line.startsWith("data:")) return [];
    try { const parsed = JSON.parse(line.slice(5).trim()); return parsed && typeof parsed === "object" ? [parsed as Record<string, unknown>] : []; } catch { return []; }
  });
}

async function withApp(client: unknown, run: (baseUrl: string) => Promise<void>): Promise<void> {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "planloop-intent-mcp-"));
  const app = createReadonlyApp(await createPolicyContext(parseConfig(["--root", root])), { engineeringIntentCloudClient: client as never });
  const server = await new Promise<http.Server>((resolve, reject) => { const candidate = app.listen(0, "127.0.0.1", () => resolve(candidate)); candidate.once("error", reject); });
  const address = server.address(); assert.ok(address && typeof address === "object");
  try { await run(`http://127.0.0.1:${address.port}`); } finally { await new Promise<void>(resolve => server.close(() => resolve())); await fs.rm(root, { recursive: true, force: true }); }
}

async function post(baseUrl: string, pathName: string, payload: Record<string, unknown>, auth = true): Promise<{ status: number; body: string }> {
  const response = await fetch(`${baseUrl}${pathName}`, { method: "POST", headers: { accept: "application/json, text/event-stream", "content-type": "application/json", ...(auth ? { authorization: "Bearer human-intent-write-test" } : {}) }, body: JSON.stringify(payload) });
  return { status: response.status, body: await response.text() };
}

const fakeClient = {
  readBootstrap: async (_bearer: string, requestedIntentId: string, requestedWorkspaceId: string) => {
    assert.equal(requestedIntentId, intent.intentId);
    assert.equal(requestedWorkspaceId, workspaceId);
    return bootstrap;
  },
  createIntent: async (_bearer: string, input: unknown) => { assert.ok(input); return bootstrap; },
  appendRevision: async (_bearer: string, input: unknown) => { assert.ok(input); return bootstrap; },
  resolveFreshSessionWorkContext: async (_bearer: string, input: unknown) => { assert.deepEqual(input, {}); return freshZeroWorkspace; },
  readEngineeringWorkStatus: async () => ({ executionAuthority: false, status: "NOT_PROVEN" }),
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
    assert.ok(tools.every(tool => !(FROZEN_TOOL_NAMES as readonly string[]).includes(String(tool.name)) || tool.name === "planloop_engineering_work_status_get"));
    assert.deepEqual(tools[0]?.annotations, { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false });
    for (const tool of tools.slice(1)) {
      if (tool.name === "planloop_fresh_session_work_context_get" || tool.name === "planloop_engineering_work_status_get") {
        assert.deepEqual(tool.annotations, { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false });
      } else {
        assert.deepEqual(tool.annotations, { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false });
      }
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

test("fresh-session work-status tool preserves zero-Workspace readback without intent selection", async () => {
  await withApp(fakeClient, async baseUrl => {
    const response = await post(baseUrl, PM_INTENT_MCP_PATH, {
      jsonrpc: "2.0",
      id: 7,
      method: "tools/call",
      params: { name: "planloop_engineering_work_status_get", arguments: {} },
    });
    assert.equal(response.status, 200);
    const result = parseEvents(response.body)[0]?.result as { structuredContent?: { work_context?: typeof freshZeroWorkspace; engineering_work_status?: unknown; executionAuthorized?: boolean }; isError?: boolean } | undefined;
    assert.equal(result?.isError, undefined);
    assert.equal(result?.structuredContent?.work_context?.resolution, "FIRST_USE_ZERO_WORKSPACE");
    assert.deepEqual(result?.structuredContent?.work_context?.workspaces, []);
    assert.equal(result?.structuredContent?.engineering_work_status, null);
    assert.equal(result?.structuredContent?.executionAuthorized, false);
  });
});
