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
import { ENGINEERING_INTENT_KIND, ENGINEERING_INTENT_VERSION, PM_OPERATING_CONTRACT, createProvenDonorProfileV1, engineeringIntentDigest, parseEngineeringIntent, parseEngineeringIntentV2, pmOperatingContractDigest } from "@planloop/shared-contracts";
import { CODEX_USAGE_STATUS_DONOR_CORE_V1 } from "../../../packages/shared-contracts/tests/fixtures/codexUsageStatusProvenDonorProfileV1.js";
import { projectProvenDonorAccelerationV1 } from "../src/orchestrator/provenDonorAccelerationProjectionV1.js";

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

function parseEvents(body: string): Array<Record<string, unknown>> {
  return body.split(/\r?\n/).flatMap(line => {
    if (!line.startsWith("data:")) return [];
    try { const parsed = JSON.parse(line.slice(5).trim()); return parsed && typeof parsed === "object" ? [parsed as Record<string, unknown>] : []; } catch { return []; }
  });
}

async function withApp(client: unknown, run: (baseUrl: string) => Promise<void>, authorizeOperation?: (operation: string) => Promise<boolean> | boolean): Promise<void> {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "planloop-intent-mcp-"));
  const app = createReadonlyApp(await createPolicyContext(parseConfig(["--root", root])), { engineeringIntentCloudClient: client as never, authorizeOperation });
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
  createGoalVersionFromIntent: async (_bearer: string, input: unknown) => ({ goalVersion: { ...(input as object), authority: "CLOUD_AUTHORITATIVE", goalVersionId: "55555555-5555-4555-8555-555555555555", version: 1, status: "DRAFT", contractSchemaVersion: 2, contractDigest: "a".repeat(64), created: true }, pmContext: bootstrap }),
  activateGoalVersion: async (_bearer: string, input: unknown) => ({ transition: { goalVersionId: (input as { goalVersionId: string }).goalVersionId, status: "ACTIVE" as const }, pmContext: bootstrap }),
  linkGoalFromIntent: async (_bearer: string, input: unknown) => { assert.ok(input); return bootstrap; },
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
    for (const tool of tools.slice(1, 3)) assert.deepEqual(tool.annotations, { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false });
    assert.deepEqual(tools[3]?.annotations, { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false });
    assert.deepEqual(tools[4]?.annotations, { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false });
    assert.deepEqual(tools[5]?.annotations, { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false });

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

    const goalId = "66666666-6666-4666-8666-666666666666";
    const goalVersion = await post(baseUrl, PM_INTENT_MCP_PATH, { jsonrpc: "2.0", id: 7, method: "tools/call", params: { name: "planloop_engineering_intent_goal_version_create", arguments: { intentId: intent.intentId, organizationId, workspaceId, expectedCurrentRevision: 1, goalId } } });
    assert.equal(goalVersion.status, 200);
    const goalVersionResult = parseEvents(goalVersion.body)[0]?.result as { structuredContent?: { goal_version?: Record<string, unknown>; pm_context?: typeof bootstrap }; isError?: boolean } | undefined;
    assert.equal(goalVersionResult?.isError, undefined);
    assert.equal(goalVersionResult?.structuredContent?.goal_version?.goalId, goalId);
    assert.equal(goalVersionResult?.structuredContent?.goal_version?.status, "DRAFT");
    assert.equal(goalVersionResult?.structuredContent?.pm_context?.authority.executionAuthorized, false);

    const goalVersionId = "55555555-5555-4555-8555-555555555555";
    const activated = await post(baseUrl, PM_INTENT_MCP_PATH, { jsonrpc: "2.0", id: 8, method: "tools/call", params: { name: "planloop_engineering_intent_goal_version_activate", arguments: {
      intentId: intent.intentId,
      workspaceId,
      expectedCurrentRevision: 1,
      goalId,
      goalVersionId,
      changeReason: "The PM accepted this exact draft.",
      diffDigest: "b".repeat(64),
      evidenceValidityImpact: "No prior GoalVersion evidence is carried forward.",
      planInvalidationAssessment: "Execution remains separately controlled.",
    } } });
    assert.equal(activated.status, 200);
    const activationResult = parseEvents(activated.body)[0]?.result as { structuredContent?: { goal_version_transition?: { goalVersionId?: string; status?: string }; pm_context?: typeof bootstrap }; isError?: boolean } | undefined;
    assert.equal(activationResult?.isError, undefined);
    assert.deepEqual(activationResult?.structuredContent?.goal_version_transition, { goalVersionId, status: "ACTIVE" });
    assert.equal(activationResult?.structuredContent?.pm_context?.authority.executionAuthorized, false);
    assert.equal("executionJob" in (activationResult?.structuredContent ?? {}), false);

    const linked = await post(baseUrl, PM_INTENT_MCP_PATH, { jsonrpc: "2.0", id: 9, method: "tools/call", params: { name: "planloop_engineering_intent_goal_link", arguments: { intentId: intent.intentId, organizationId, workspaceId, expectedCurrentRevision: 1, goalId } } });
    assert.equal(linked.status, 200);
    const linkedResult = parseEvents(linked.body)[0]?.result as { structuredContent?: { pm_context?: typeof bootstrap }; isError?: boolean } | undefined;
    assert.equal(linkedResult?.isError, undefined);
    assert.equal(linkedResult?.structuredContent?.pm_context?.authority.executionAuthorized, false);

    const engineering = await post(baseUrl, "/mcp", { jsonrpc: "2.0", id: 10, method: "tools/list", params: {} }, false);
    assert.equal(engineering.status, 200);
    const engineeringTools = (parseEvents(engineering.body)[0]?.result as { tools?: Array<Record<string, unknown>> } | undefined)?.tools ?? [];
    assert.deepEqual(engineeringTools.map(tool => tool.name).sort(), [...FROZEN_TOOL_NAMES].sort());
    assert.equal(engineeringTools.some(tool => tool.name === "planloop_engineering_intent_create"), false);
  });
});

test("PM operations honor injected capability admission and deny before Cloud", async () => {
  let createCalls = 0;
  let activationCalls = 0;
  const guardedClient = {
    ...fakeClient,
    createIntent: async (...args: Parameters<typeof fakeClient.createIntent>) => { createCalls += 1; return fakeClient.createIntent(...args); },
    activateGoalVersion: async (...args: Parameters<typeof fakeClient.activateGoalVersion>) => { activationCalls += 1; return fakeClient.activateGoalVersion(...args); },
  };
  await withApp(guardedClient, async baseUrl => {
    const denied = await post(baseUrl, PM_INTENT_MCP_PATH, { jsonrpc: "2.0", id: 20, method: "tools/call", params: { name: "planloop_engineering_intent_create", arguments: { organizationId, workspaceId, payload: intent, payloadDigest: engineeringIntentDigest(intent) } } });
    assert.equal(denied.status, 200);
    assert.match(denied.body, /FORBIDDEN/);
    assert.equal(createCalls, 0);
    const deniedActivation = await post(baseUrl, PM_INTENT_MCP_PATH, { jsonrpc: "2.0", id: 22, method: "tools/call", params: { name: "planloop_engineering_intent_goal_version_activate", arguments: {
      intentId: intent.intentId,
      workspaceId,
      expectedCurrentRevision: 1,
      goalId: "66666666-6666-4666-8666-666666666666",
      goalVersionId: "55555555-5555-4555-8555-555555555555",
      changeReason: "The PM accepted this exact draft.",
      diffDigest: "b".repeat(64),
      evidenceValidityImpact: "No prior GoalVersion evidence is carried forward.",
      planInvalidationAssessment: "Execution remains separately controlled.",
    } } });
    assert.equal(deniedActivation.status, 200);
    assert.match(deniedActivation.body, /FORBIDDEN/);
    assert.equal(activationCalls, 0);
    const allowed = await post(baseUrl, PM_INTENT_MCP_PATH, { jsonrpc: "2.0", id: 21, method: "tools/call", params: { name: "planloop_pm_context_get", arguments: { intentId: intent.intentId, workspaceId } } });
    assert.equal(allowed.status, 200);
    assert.doesNotMatch(allowed.body, /FORBIDDEN/);
  }, operation => operation === "pm.planloop_pm_context_get");
});

test("execution Goal link requires and forwards requestedPaths through the PM MCP caller", async () => {
  const requestedPaths = ["apps/cloud/src/foo.ts"];
  const goalId = "66666666-6666-4666-8666-666666666666";
  const executionJob = {
    jobId: "10000000-0000-4000-8000-000000000001",
    organizationId,
    workspaceId,
    intentId: intent.intentId,
    intentRevisionId: "10000000-0000-4000-8000-000000000002",
    goalId,
    goalVersionId: "10000000-0000-4000-8000-000000000003",
    repositoryBindingId: "10000000-0000-4000-8000-000000000004",
    repositoryId: "10000000-0000-4000-8000-000000000005",
    targetDeviceId: "10000000-0000-4000-8000-000000000006",
    status: "PENDING",
  };
  let calls = 0;
  let handedOff: Record<string, unknown> | undefined;
  const executionClient = {
    ...fakeClient,
    linkGoalForExecution: async (_bearer: string, input: unknown) => {
      calls += 1;
      handedOff = input as Record<string, unknown>;
      return { executionJob, pmContext: { ...bootstrap, goal: { id: goalId, authority: "CLOUD_AUTHORITATIVE", relationship: "LINKED_FROM_INTENT_REVISION" } } };
    },
  };

  await withApp(executionClient, async baseUrl => {
    const baseArguments = { intentId: intent.intentId, organizationId, workspaceId, expectedCurrentRevision: 1, goalId };
    const missing = await post(baseUrl, PM_INTENT_MCP_PATH, { jsonrpc: "2.0", id: 30, method: "tools/call", params: { name: "planloop_engineering_intent_goal_link_for_execution", arguments: baseArguments } });
    assert.equal(missing.status, 200);
    assert.match(missing.body, /requestedPaths|invalid/i);
    assert.equal(calls, 0);

    const empty = await post(baseUrl, PM_INTENT_MCP_PATH, { jsonrpc: "2.0", id: 31, method: "tools/call", params: { name: "planloop_engineering_intent_goal_link_for_execution", arguments: { ...baseArguments, requestedPaths: [] } } });
    assert.equal(empty.status, 200);
    assert.match(empty.body, /requestedPaths|invalid/i);
    assert.equal(calls, 0);

    const linked = await post(baseUrl, PM_INTENT_MCP_PATH, { jsonrpc: "2.0", id: 32, method: "tools/call", params: { name: "planloop_engineering_intent_goal_link_for_execution", arguments: { ...baseArguments, requestedPaths } } });
    assert.equal(linked.status, 200);
    const result = parseEvents(linked.body)[0]?.result as { structuredContent?: { execution_job?: Record<string, unknown> }; isError?: boolean } | undefined;
    assert.equal(result?.isError, undefined);
    assert.deepEqual(handedOff, { ...baseArguments, requestedPaths });
    assert.deepEqual(result?.structuredContent?.execution_job, executionJob);
    assert.equal(calls, 1);
  });
});

test("existing PM revision-append tool applies explicit donor admissions through the same append client", async () => {
  const profile = createProvenDonorProfileV1(CODEX_USAGE_STATUS_DONOR_CORE_V1);
  const candidates = projectProvenDonorAccelerationV1(profile).targetSemanticCandidates;
  assert.equal(candidates.length, 2);
  const [accepted, rejected] = candidates;
  assert.ok(accepted && rejected);
  const revisionDraft = parseEngineeringIntentV2({
    ...intent,
    version: 2,
    revisionIdentity: { revisionId: "revision-write-lane-2", revisionNumber: 2, reason: "PM_INTENT_RESOLUTION_ERROR" },
    semanticRequirements: [{ semanticId: "existing.pm-note", statement: "The existing target note remains unchanged.", semanticClass: "ASSUMPTION", closureBlocking: false }],
  });
  let reads = 0;
  let capturedAppend: Record<string, unknown> | undefined;
  const admissionClient = {
    readBootstrap: async (_bearer: string, requestedIntentId: string, requestedWorkspaceId: string) => {
      reads += 1;
      assert.equal(requestedIntentId, intent.intentId);
      assert.equal(requestedWorkspaceId, workspaceId);
      return bootstrap;
    },
    appendRevision: async (_bearer: string, input: unknown) => {
      capturedAppend = input as Record<string, unknown>;
      return bootstrap;
    },
    createIntent: async () => bootstrap,
  };

  await withApp(admissionClient, async baseUrl => {
    const response = await post(baseUrl, PM_INTENT_MCP_PATH, {
      jsonrpc: "2.0",
      id: 31,
      method: "tools/call",
      params: {
        name: "planloop_engineering_intent_revision_append",
        arguments: {
          intentId: intent.intentId,
          organizationId,
          workspaceId,
          expectedCurrentRevision: 1,
          payload: revisionDraft,
          payloadDigest: engineeringIntentDigest(revisionDraft),
          provenDonorAdmission: {
            profile,
            decisions: [
              {
                candidateId: accepted.candidateId,
                profileDigest: profile.profileDigest,
                decision: "ACCEPT",
                targetSemanticId: "target.hud.focus-visibility",
                finalStatement: "The PM explicitly accepted a PlanLoop-owned focus visibility rule.",
                semanticClass: "INVARIANT",
                closureBlocking: true,
              },
              { candidateId: rejected.candidateId, profileDigest: profile.profileDigest, decision: "REJECT" },
            ],
          },
        },
      },
    });
    assert.equal(response.status, 200);
    assert.doesNotMatch(response.body, /INTENT_PAYLOAD_INVALID|FORBIDDEN/);
    assert.equal(ENGINEERING_INTENT_TOOL_NAMES.length, 7);
  });

  assert.equal(reads, 0, "the existing Cloud revision transaction owns the fresh head read and admission validation");
  assert.ok(capturedAppend);
  assert.equal(capturedAppend.intentId, intent.intentId);
  assert.equal(capturedAppend.expectedCurrentRevision, 1);
  const sentDraft = capturedAppend.payload as ReturnType<typeof parseEngineeringIntentV2>;
  assert.equal(sentDraft.version, 2);
  assert.deepEqual(sentDraft.semanticRequirements.map(item => item.semanticId), ["existing.pm-note"]);
  assert.equal(sentDraft.provenDonorAdmissions, undefined);
  assert.equal(capturedAppend.payloadDigest, engineeringIntentDigest(sentDraft));
  const admissionContext = capturedAppend.provenDonorAdmission as { profile?: unknown; decisions?: unknown[] } | undefined;
  assert.deepEqual(admissionContext?.profile, profile);
  assert.equal(admissionContext?.decisions?.length, 2);
  assert.equal(JSON.stringify(admissionContext).includes("evidenceRefs"), true, "the donor profile is request provenance, not copied into the target revision");
});
