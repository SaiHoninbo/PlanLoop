import test from "node:test";
import assert from "node:assert/strict";
import { EngineeringIntentCloudClient, EngineeringIntentCloudError } from "../src/pm/engineeringIntentCloudClient.js";
import { ENGINEERING_INTENT_KIND, ENGINEERING_INTENT_VERSION, PM_OPERATING_CONTRACT, engineeringIntentDigest, parseEngineeringIntent, parseEngineeringIntentV2, pmBootstrapBatonForState, pmBootstrapNextActionForState, pmOperatingContractDigest } from "@planloop/shared-contracts";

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

function readyIntentAndBootstrap(revision = 2) {
  const readyIntent = parseEngineeringIntentV2({
    ...intent,
    version: 2,
    state: "INTENT_READY",
    revisionIdentity: { revisionId: `revision-cloud-client-ready-${revision}`, revisionNumber: revision, reason: "HUMAN_REQUIREMENT_CHANGED" },
    semanticRequirements: [{ semanticId: "target.accepted", statement: "Only the canonical target Intent enters this Goal.", semanticClass: "INVARIANT", closureBlocking: true }],
  });
  const readyBootstrap = {
    ...bootstrap,
    intent: { id: readyIntent.intentId, revision, revisionId: readyIntent.revisionIdentity.revisionId, state: readyIntent.state, payloadDigest: engineeringIntentDigest(readyIntent), payload: readyIntent },
    goal: { id: null, authority: "NOT_PROVEN" as const, relationship: "NONE" as const },
    baton: { owner: pmBootstrapBatonForState(readyIntent.state), state: readyIntent.state },
    nextAction: pmBootstrapNextActionForState(readyIntent.state, false),
  };
  return { readyIntent, readyBootstrap };
}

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

test("GoalVersion create delegates contract compilation to Cloud and confirms the exact DRAFT readback", async () => {
  const goalId = "00000000-0000-4000-8000-000000000003";
  const goalVersionId = "00000000-0000-4000-8000-000000000004";
  const { readyIntent, readyBootstrap } = readyIntentAndBootstrap();
  const calls: Array<{ url: string; method: string; body?: string }> = [];
  const client = new EngineeringIntentCloudClient({ baseUrl: "https://cloud.example", fetchImpl: async (url, init) => {
    calls.push({ url: String(url), method: String(init?.method), body: typeof init?.body === "string" ? init.body : undefined });
    if (calls.length === 1) return jsonResponse({
      authority: "CLOUD_AUTHORITATIVE", intentId: readyIntent.intentId, intentRevision: 2, organizationId, workspaceId,
      goalId, goalVersionId, version: 1, status: "DRAFT", contractSchemaVersion: 2, contractDigest: "a".repeat(64), created: true,
    }, 201);
    return jsonResponse(readyBootstrap);
  } });

  const result = await client.createGoalVersionFromIntent("Bearer human-token", {
    intentId: readyIntent.intentId, organizationId, workspaceId, expectedCurrentRevision: 2, goalId,
  });
  assert.equal(result.goalVersion.goalVersionId, goalVersionId);
  assert.equal(result.goalVersion.status, "DRAFT");
  assert.equal(result.pmContext.authority.executionAuthorized, false);
  assert.equal(calls[0]?.url, `https://cloud.example/v1/engineering-intents/${encodeURIComponent(readyIntent.intentId)}/goal-versions`);
  assert.deepEqual(JSON.parse(calls[0]?.body ?? "{}"), { organizationId, workspaceId, expectedCurrentRevision: 2, goalId });
  assert.equal(calls[1]?.url, `https://cloud.example/v1/pm/bootstrap?intentId=${encodeURIComponent(readyIntent.intentId)}&workspaceId=${workspaceId}`);
});

test("GoalVersion activation is Cloud-owned and requires matching Intent readback around transition", async () => {
  const goalId = "00000000-0000-4000-8000-000000000003";
  const goalVersionId = "00000000-0000-4000-8000-000000000004";
  const { readyIntent, readyBootstrap } = readyIntentAndBootstrap();
  const calls: Array<{ url: string; method: string; body?: string }> = [];
  const client = new EngineeringIntentCloudClient({ baseUrl: "https://cloud.example", fetchImpl: async (url, init) => {
    calls.push({ url: String(url), method: String(init?.method), body: typeof init?.body === "string" ? init.body : undefined });
    if (calls.length === 1 || calls.length === 3) return jsonResponse(readyBootstrap);
    return jsonResponse({ goalVersionId, status: "ACTIVE" });
  } });
  const result = await client.activateGoalVersion("Bearer human-token", {
    intentId: readyIntent.intentId, workspaceId, expectedCurrentRevision: 2, goalId, goalVersionId,
    changeReason: "The PM accepted this exact draft.", diffDigest: "b".repeat(64),
    evidenceValidityImpact: "No prior GoalVersion evidence is carried forward.",
    planInvalidationAssessment: "Execution remains separately controlled.",
  });
  assert.deepEqual(result.transition, { goalVersionId, status: "ACTIVE" });
  assert.equal(result.pmContext.authority.executionAuthorized, false);
  assert.equal(calls[0]?.url, `https://cloud.example/v1/pm/bootstrap?intentId=${encodeURIComponent(readyIntent.intentId)}&workspaceId=${workspaceId}`);
  assert.equal(calls[1]?.url, `https://cloud.example/v1/goal-versions/${goalVersionId}/transition`);
  assert.deepEqual(JSON.parse(calls[1]?.body ?? "{}"), {
    workspaceId, toStatus: "ACTIVE", changeReason: "The PM accepted this exact draft.", diffDigest: "b".repeat(64),
    evidenceValidityImpact: "No prior GoalVersion evidence is carried forward.",
    planInvalidationAssessment: "Execution remains separately controlled.",
  });
  assert.equal(calls[2]?.url, calls[0]?.url);
});

test("Intent–Goal link uses Cloud admission and verifies its exact PM bootstrap readback", async () => {
  const goalId = "00000000-0000-4000-8000-000000000003";
  const goalVersionId = "00000000-0000-4000-8000-000000000004";
  const { readyIntent, readyBootstrap } = readyIntentAndBootstrap();
  const linkedBootstrap = {
    ...readyBootstrap,
    goal: { id: goalId, authority: "CLOUD_AUTHORITATIVE" as const, relationship: "LINKED_FROM_INTENT_REVISION" as const },
    nextAction: pmBootstrapNextActionForState(readyIntent.state, true),
    provenance: { intent: "CLOUD_AUTHORITATIVE" as const, goal: "CLOUD_AUTHORITATIVE" as const },
  };
  const calls: Array<{ url: string; method: string; body?: string }> = [];
  const client = new EngineeringIntentCloudClient({ baseUrl: "https://cloud.example", fetchImpl: async (url, init) => {
    calls.push({ url: String(url), method: String(init?.method), body: typeof init?.body === "string" ? init.body : undefined });
    if (calls.length === 1) return jsonResponse({
      authority: "CLOUD_AUTHORITATIVE",
      intent: { id: readyIntent.intentId, revision: 2 },
      goal: {
        linkedGoalId: goalId,
        codexGoalId: "provider-goal-1",
        activeGoalVersion: {
          goalVersionId: goalVersionId,
          version: 1,
          status: "ACTIVE",
          contractSchemaVersion: 2,
          contractDigest: "a".repeat(64),
        },
        relationship: "LINKED_FROM_INTENT_REVISION",
        authority: "CLOUD_AUTHORITATIVE",
      },
    });
    return jsonResponse(linkedBootstrap);
  } });

  const result = await client.linkGoalFromIntent("Bearer human-token", {
    intentId: readyIntent.intentId, organizationId, workspaceId, expectedCurrentRevision: 2, goalId,
  });
  assert.equal(result.goal.id, goalId);
  assert.equal(result.authority.executionAuthorized, false);
  assert.equal(calls[0]?.url, `https://cloud.example/v1/engineering-intents/${encodeURIComponent(readyIntent.intentId)}/goal-admission`);
  assert.deepEqual(JSON.parse(calls[0]?.body ?? "{}"), { organizationId, workspaceId, expectedCurrentRevision: 2, goalId });
  assert.equal(calls[1]?.url, `https://cloud.example/v1/pm/bootstrap?intentId=${encodeURIComponent(readyIntent.intentId)}&workspaceId=${workspaceId}`);
});
