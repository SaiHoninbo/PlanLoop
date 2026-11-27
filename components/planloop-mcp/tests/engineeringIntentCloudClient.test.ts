import test from "node:test";
import assert from "node:assert/strict";
import { EngineeringIntentCloudClient, EngineeringIntentCloudError } from "../src/pm/engineeringIntentCloudClient.js";
import { ENGINEERING_INTENT_KIND, ENGINEERING_INTENT_VERSION, PM_OPERATING_CONTRACT, engineeringIntentDigest, parseEngineeringIntent, parseEngineeringIntentByVersion, pmOperatingContractDigest } from "@planloop/shared-contracts";

const organizationId = "00000000-0000-4000-8000-000000000001";
const workspaceId = "00000000-0000-4000-8000-000000000002";
const criterion = { criterionId: "criterion-1", description: "The write client remains typed.", required: true, verification: { verifierId: "planloop.verifier", verifierVersion: "1", verifierPolicyVersion: "1", typedParameters: {}, expectedResult: { outcome: "PASS" }, freeFormCommand: false as const } };
const intent = parseEngineeringIntent({ kind: ENGINEERING_INTENT_KIND, version: ENGINEERING_INTENT_VERSION, intentId: "intent-cloud-client-1", state: "INTENT_DRAFT", originalHumanIntentReference: "human-request-1", problem: "A typed write client is needed.", desiredOutcome: "Cloud receives the Intent.", currentReality: "No PM write lane exists.", targetCapability: "Controlled Intent writes.", engineeringDelta: "POST typed Intent and read bootstrap.", nonGoals: ["execution"], acceptance: [criterion], assumptions: [], unresolvedMaterialDecisions: [], engineeringQuestions: [], revisionIdentity: { revisionId: "revision-1", revisionNumber: 1, reason: "HUMAN_REQUIREMENT_CHANGED" } });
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
const v2Intent = parseEngineeringIntentByVersion({
  ...intent,
  version: 2,
  semanticRequirements: [{ semanticId: "cloud-client.v2", statement: "V2 semantics survive the Cloud round trip.", semanticClass: "ACCEPTANCE_REQUIREMENT", closureBlocking: false }],
});
const v2Bootstrap = {
  ...bootstrap,
  intent: {
    ...bootstrap.intent,
    id: v2Intent.intentId,
    revisionId: v2Intent.revisionIdentity.revisionId,
    state: v2Intent.state,
    payloadDigest: engineeringIntentDigest(v2Intent),
    payload: v2Intent,
  },
  unresolved: { engineeringQuestions: v2Intent.engineeringQuestions, materialDecisions: v2Intent.unresolvedMaterialDecisions },
};

function jsonResponse(value: unknown, status = 200): Response { return new Response(JSON.stringify(value), { status, headers: { "content-type": "application/json" } }); }

test("Engineering Intent Cloud client posts typed data and reads authoritative PM bootstrap", async () => {
  const calls: Array<{ url: string; method: string; headers: Headers }> = [];
  const client = new EngineeringIntentCloudClient({ baseUrl: "https://cloud.example", fetchImpl: async (url, init) => {
    calls.push({ url: String(url), method: String(init?.method), headers: new Headers(init?.headers) });
    return calls.length === 1 ? jsonResponse({ authority: "CLOUD_AUTHORITATIVE" }, 201) : jsonResponse(bootstrap);
  } });
  const result = await client.createIntent("Bearer human-token", { organizationId, workspaceId, payload: intent, payloadDigest: engineeringIntentDigest(intent) });
  assert.equal(result.intent.id, intent.intentId);
  assert.equal(calls[0]?.url, "https://cloud.example/v1/engineering-intents");
  assert.equal(calls[0]?.method, "POST");
  assert.equal(calls[0]?.headers.get("authorization"), "Bearer human-token");
  assert.equal(calls[1]?.url, `https://cloud.example/v1/pm/bootstrap?intentId=${encodeURIComponent(intent.intentId)}&workspaceId=${workspaceId}`);
  assert.equal(calls[1]?.method, "GET");
});

test("Engineering Intent Cloud client writes and reads V2 payloads without changing execution authority", async () => {
  const calls: Array<{ url: string; method: string; body?: string }> = [];
  const client = new EngineeringIntentCloudClient({ baseUrl: "https://cloud.example", fetchImpl: async (url, init) => {
    calls.push({ url: String(url), method: String(init?.method), body: typeof init?.body === "string" ? init.body : undefined });
    return calls.length === 1 ? jsonResponse({ authority: "CLOUD_AUTHORITATIVE" }, 201) : jsonResponse(v2Bootstrap);
  } });
  const result = await client.createIntent("Bearer human-token", { organizationId, workspaceId, payload: v2Intent, payloadDigest: engineeringIntentDigest(v2Intent) });
  assert.equal((result.intent.payload as any).version, 2);
  assert.deepEqual((result.intent.payload as any).semanticRequirements, (v2Intent as any).semanticRequirements);
  assert.equal(result.authority.executionAuthorized, false);
  assert.equal(calls[0]?.url, "https://cloud.example/v1/engineering-intents");
  assert.equal(calls[0]?.method, "POST");
  assert.equal(JSON.parse(calls[0]?.body ?? "{}").payload.version, 2);
  assert.equal(calls[1]?.url, `https://cloud.example/v1/pm/bootstrap?intentId=${encodeURIComponent(v2Intent.intentId)}&workspaceId=${workspaceId}`);
  assert.equal(calls[1]?.method, "GET");
});

test("Engineering Intent Cloud client rejects invalid V2 payloads before transport", async () => {
  let calls = 0;
  const client = new EngineeringIntentCloudClient({ baseUrl: "https://cloud.example", fetchImpl: async () => {
    calls += 1;
    return jsonResponse({ authority: "CLOUD_AUTHORITATIVE" }, 201);
  } });
  const invalidPayloads = [
    { ...v2Intent, semanticRequirements: [...(v2Intent as any).semanticRequirements, (v2Intent as any).semanticRequirements[0]] },
    { ...v2Intent, version: 3 },
  ];

  for (const payload of invalidPayloads) {
    await assert.rejects(
      () => client.createIntent("Bearer human-token", { organizationId, workspaceId, payload, payloadDigest: "a".repeat(64) }),
      (error: unknown) => error instanceof EngineeringIntentCloudError && error.code === "INTENT_PAYLOAD_INVALID",
    );
  }
  assert.equal(calls, 0);
});

test("Engineering Intent Cloud client rejects a client-side digest mismatch before transport", async () => {
  let calls = 0;
  const client = new EngineeringIntentCloudClient({ baseUrl: "https://cloud.example", fetchImpl: async () => { calls += 1; return jsonResponse(bootstrap); } });
  await assert.rejects(
    () => client.createIntent("Bearer human-token", { organizationId, workspaceId, payload: intent, payloadDigest: "0".repeat(64) }),
    (error: unknown) => error instanceof EngineeringIntentCloudError && error.code === "INTENT_DIGEST_MISMATCH",
  );
  assert.equal(calls, 0);
});

test("Engineering Intent Cloud client exposes the authoritative bootstrap read with bearer and bounded identifiers", async () => {
  const calls: Array<{ url: string; method: string; authorization: string | null }> = [];
  const client = new EngineeringIntentCloudClient({ baseUrl: "https://cloud.example", fetchImpl: async (url, init) => {
    calls.push({ url: String(url), method: String(init?.method), authorization: new Headers(init?.headers).get("authorization") });
    return jsonResponse(bootstrap);
  } });
  const result = await client.readBootstrap("Bearer human-token", intent.intentId, workspaceId);
  assert.equal(result.intent.id, intent.intentId);
  assert.deepEqual(calls, [{
    url: `https://cloud.example/v1/pm/bootstrap?intentId=${encodeURIComponent(intent.intentId)}&workspaceId=${workspaceId}`,
    method: "GET",
    authorization: "Bearer human-token",
  }]);
});

test("Engineering Intent Cloud client fails closed when the authoritative bootstrap is malformed", async () => {
  const client = new EngineeringIntentCloudClient({ baseUrl: "https://cloud.example", fetchImpl: async () => jsonResponse({ ...bootstrap, authority: { executionAuthorized: true } }) });
  await assert.rejects(
    () => client.readBootstrap("Bearer human-token", intent.intentId, workspaceId),
    (error: unknown) => error instanceof EngineeringIntentCloudError && error.code === "CLOUD_RESPONSE_INVALID",
  );
});

test("Engineering Intent Cloud client reads exact Goal lifecycle state through the existing Cloud human-bearer boundary", async () => {
  const goalId = "00000000-0000-4000-8000-000000000099";
  const calls: Array<{ url: string; method: string; authorization: string | null }> = [];
  const client = new EngineeringIntentCloudClient({ baseUrl: "https://cloud.example", fetchImpl: async (url, init) => {
    calls.push({ url: String(url), method: String(init?.method), authorization: new Headers(init?.headers).get("authorization") });
    return jsonResponse({
      goalId, workspaceId, organizationId, codexGoalId: "provider-goal-m2c", goalStatus: "ACTIVE",
      planloopDisposition: null, providerState: null, terminalAt: null, closeout: { privateDetail: "not projected" },
    });
  } });
  const result = await client.readGoalLifecycle("Bearer human-token", goalId, workspaceId);
  assert.deepEqual(result, {
    goalId, workspaceId, organizationId, codexGoalId: "provider-goal-m2c", goalStatus: "ACTIVE",
    planloopDisposition: null, providerState: null,
  });
  assert.deepEqual(calls, [{
    url: `https://cloud.example/v1/goals/${goalId}/lifecycle?workspaceId=${workspaceId}`,
    method: "GET",
    authorization: "Bearer human-token",
  }]);
});

test("Engineering Intent Cloud client rejects a mismatched Goal or workspace lifecycle response", async () => {
  const goalId = "00000000-0000-4000-8000-000000000099";
  const lifecycle = {
    goalId, workspaceId, organizationId, codexGoalId: "provider-goal-m2c", goalStatus: "ACTIVE",
    planloopDisposition: null, providerState: null,
  };
  const mismatchedGoal = new EngineeringIntentCloudClient({ baseUrl: "https://cloud.example", fetchImpl: async () => jsonResponse({ ...lifecycle, goalId: "00000000-0000-4000-8000-000000000098" }) });
  await assert.rejects(
    () => mismatchedGoal.readGoalLifecycle("Bearer human-token", goalId, workspaceId),
    (error: unknown) => error instanceof EngineeringIntentCloudError && error.code === "CLOUD_RESPONSE_INVALID",
  );
  const mismatchedWorkspace = new EngineeringIntentCloudClient({ baseUrl: "https://cloud.example", fetchImpl: async () => jsonResponse({ ...lifecycle, workspaceId: "00000000-0000-4000-8000-000000000098" }) });
  await assert.rejects(
    () => mismatchedWorkspace.readGoalLifecycle("Bearer human-token", goalId, workspaceId),
    (error: unknown) => error instanceof EngineeringIntentCloudError && error.code === "CLOUD_RESPONSE_INVALID",
  );
  const unsupportedStatus = new EngineeringIntentCloudClient({ baseUrl: "https://cloud.example", fetchImpl: async () => jsonResponse({ ...lifecycle, goalStatus: "PAUSED" }) });
  await assert.rejects(
    () => unsupportedStatus.readGoalLifecycle("Bearer human-token", goalId, workspaceId),
    (error: unknown) => error instanceof EngineeringIntentCloudError && error.code === "CLOUD_RESPONSE_INVALID",
  );
});

test("Engineering Intent Cloud client reads the exact Cloud Goal lifecycle with a bounded status projection", async () => {
  const goalId = "00000000-0000-4000-8000-000000000099";
  const calls: Array<{ url: string; method: string; authorization: string | null }> = [];
  const client = new EngineeringIntentCloudClient({ baseUrl: "https://cloud.example", fetchImpl: async (url, init) => {
    calls.push({ url: String(url), method: String(init?.method), authorization: new Headers(init?.headers).get("authorization") });
    return jsonResponse({
      goalId,
      workspaceId,
      organizationId,
      codexGoalId: "provider-goal-m2c",
      goalStatus: "BLOCKED",
      planloopDisposition: null,
      providerState: null,
      closeout: { closeoutActorUserId: "must-not-be-projected" },
    });
  } });
  const result = await client.readGoalLifecycle("Bearer human-token", goalId, workspaceId);
  assert.deepEqual(result, {
    goalId,
    workspaceId,
    organizationId,
    codexGoalId: "provider-goal-m2c",
    goalStatus: "BLOCKED",
    planloopDisposition: null,
    providerState: null,
  });
  assert.deepEqual(calls, [{
    url: `https://cloud.example/v1/goals/${goalId}/lifecycle?workspaceId=${workspaceId}`,
    method: "GET",
    authorization: "Bearer human-token",
  }]);
});

test("Engineering Intent Cloud client fails closed when Goal lifecycle identity or status is mismatched", async () => {
  const goalId = "00000000-0000-4000-8000-000000000099";
  const lifecycle = {
    goalId,
    workspaceId,
    organizationId,
    codexGoalId: "provider-goal-m2c",
    goalStatus: "ACTIVE",
    planloopDisposition: null,
    providerState: null,
  };
  const mismatchedGoal = new EngineeringIntentCloudClient({ baseUrl: "https://cloud.example", fetchImpl: async () => jsonResponse({ ...lifecycle, goalId: "00000000-0000-4000-8000-000000000098" }) });
  await assert.rejects(
    () => mismatchedGoal.readGoalLifecycle("Bearer human-token", goalId, workspaceId),
    (error: unknown) => error instanceof EngineeringIntentCloudError && error.code === "CLOUD_RESPONSE_INVALID",
  );
  const unsupportedStatus = new EngineeringIntentCloudClient({ baseUrl: "https://cloud.example", fetchImpl: async () => jsonResponse({ ...lifecycle, goalStatus: "PAUSED" }) });
  await assert.rejects(
    () => unsupportedStatus.readGoalLifecycle("Bearer human-token", goalId, workspaceId),
    (error: unknown) => error instanceof EngineeringIntentCloudError && error.code === "CLOUD_RESPONSE_INVALID",
  );
});
