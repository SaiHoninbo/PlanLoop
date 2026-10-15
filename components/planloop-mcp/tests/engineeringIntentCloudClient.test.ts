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
    semanticRequirements: [{ semanticId: "target.accepted", statement: "Only explicitly admitted target semantics enter the Goal.", semanticClass: "INVARIANT", closureBlocking: true }],
    provenDonorAdmissions: [],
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

test("Engineering Intent Cloud client appends and reads back V2 donor admission provenance through the existing revision API", async () => {
  const profileDigest = "d".repeat(64);
  const v2Draft = parseEngineeringIntentV2({
    ...intent,
    version: 2,
    revisionIdentity: { revisionId: "revision-2-v2-admission", revisionNumber: 2, reason: "PM_INTENT_RESOLUTION_ERROR" },
    semanticRequirements: [{ semanticId: "existing.note", statement: "An existing target note remains unchanged.", semanticClass: "ASSUMPTION", closureBlocking: false }],
  });
  const v2 = parseEngineeringIntentV2({
    ...v2Draft,
    semanticRequirements: [
      ...v2Draft.semanticRequirements,
      { semanticId: "target.focus-policy", statement: "The target PM accepted this focus policy.", semanticClass: "INVARIANT", closureBlocking: true },
    ],
    provenDonorAdmissions: [
      {
        candidateId: "donor:CodexUsageStatus@74ec461e69769da1d235b5d4e94cede7d74f8050:DONOR_HUD_FOCUS_VISIBILITY",
        profileDigest,
        decision: "ACCEPT",
        targetSemanticId: "target.focus-policy",
        finalStatement: "The target PM accepted this focus policy.",
        semanticClass: "INVARIANT",
        closureBlocking: true,
      },
      {
        candidateId: "donor:CodexUsageStatus@74ec461e69769da1d235b5d4e94cede7d74f8050:DONOR_HUD_GEOMETRY_RETENTION",
        profileDigest,
        decision: "REJECT",
      },
    ],
  });
  const v2Bootstrap = {
    ...bootstrap,
    intent: { id: v2.intentId, revision: 2, revisionId: v2.revisionIdentity.revisionId, state: v2.state, payloadDigest: engineeringIntentDigest(v2), payload: v2 },
    baton: { owner: "WEB_GPT_PM" as const, state: v2.state },
  };
  const calls: Array<{ url: string; method: string; headers: Headers; body: string | undefined }> = [];
  const client = new EngineeringIntentCloudClient({ baseUrl: "https://cloud.example", fetchImpl: async (url, init) => {
    calls.push({ url: String(url), method: String(init?.method), headers: new Headers(init?.headers), body: typeof init?.body === "string" ? init.body : undefined });
    return calls.length === 1 ? jsonResponse({ authority: "CLOUD_AUTHORITATIVE" }, 201) : jsonResponse(v2Bootstrap);
  } });

  const result = await client.appendRevision("Bearer human-token", {
    intentId: intent.intentId,
    organizationId,
    workspaceId,
    expectedCurrentRevision: 1,
    payload: v2Draft,
    payloadDigest: engineeringIntentDigest(v2Draft),
    provenDonorAdmission: {
      profile: { kind: "profile-test-only" },
      decisions: [
        { candidateId: "donor:CodexUsageStatus@74ec461e69769da1d235b5d4e94cede7d74f8050:DONOR_HUD_FOCUS_VISIBILITY", profileDigest, decision: "ACCEPT", targetSemanticId: "target.focus-policy", finalStatement: "The target PM accepted this focus policy.", semanticClass: "INVARIANT", closureBlocking: true },
        { candidateId: "donor:CodexUsageStatus@74ec461e69769da1d235b5d4e94cede7d74f8050:DONOR_HUD_GEOMETRY_RETENTION", profileDigest, decision: "REJECT" },
      ],
    },
  });

  assert.equal(result.intent.revision, 2);
  assert.deepEqual(result.intent.payload, v2);
  assert.equal(calls[0]?.url, `https://cloud.example/v1/engineering-intents/${encodeURIComponent(intent.intentId)}/revisions`);
  assert.equal(calls[0]?.method, "POST");
  const requestBody = JSON.parse(calls[0]?.body ?? "{}") as Record<string, unknown>;
  assert.equal(requestBody.expectedCurrentRevision, 1);
  assert.equal(requestBody.payloadDigest, engineeringIntentDigest(v2Draft));
  assert.equal((requestBody.payload as { provenDonorAdmissions?: unknown }).provenDonorAdmissions, undefined);
  assert.deepEqual(requestBody.provenDonorAdmission, {
    profile: { kind: "profile-test-only" },
    decisions: [
      { candidateId: "donor:CodexUsageStatus@74ec461e69769da1d235b5d4e94cede7d74f8050:DONOR_HUD_FOCUS_VISIBILITY", profileDigest, decision: "ACCEPT", targetSemanticId: "target.focus-policy", finalStatement: "The target PM accepted this focus policy.", semanticClass: "INVARIANT", closureBlocking: true },
      { candidateId: "donor:CodexUsageStatus@74ec461e69769da1d235b5d4e94cede7d74f8050:DONOR_HUD_GEOMETRY_RETENTION", profileDigest, decision: "REJECT" },
    ],
  });
  assert.equal(calls[1]?.method, "GET");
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

test("GoalVersion creation sends identifiers only and validates Cloud's canonical draft plus current Intent readback", async () => {
  const goalId = "00000000-0000-4000-8000-000000000003";
  const goalVersionId = "00000000-0000-4000-8000-000000000004";
  const readyIntent = parseEngineeringIntentV2({
    ...intent,
    version: 2,
    state: "INTENT_READY",
    revisionIdentity: { revisionId: "revision-cloud-client-ready", revisionNumber: 2, reason: "HUMAN_REQUIREMENT_CHANGED" },
    semanticRequirements: [{ semanticId: "target.accepted", statement: "Only explicitly admitted target semantics enter the Goal.", semanticClass: "INVARIANT", closureBlocking: true }],
    provenDonorAdmissions: [],
  });
  const readyBootstrap = {
    ...bootstrap,
    intent: { id: readyIntent.intentId, revision: 2, revisionId: readyIntent.revisionIdentity.revisionId, state: readyIntent.state, payloadDigest: engineeringIntentDigest(readyIntent), payload: readyIntent },
    baton: { owner: pmBootstrapBatonForState(readyIntent.state), state: readyIntent.state },
    nextAction: pmBootstrapNextActionForState(readyIntent.state, false),
  };
  const calls: Array<{ url: string; method: string; body?: string }> = [];
  const client = new EngineeringIntentCloudClient({ baseUrl: "https://cloud.example", fetchImpl: async (url, init) => {
    calls.push({ url: String(url), method: String(init?.method), body: typeof init?.body === "string" ? init.body : undefined });
    if (calls.length === 1) return jsonResponse({
      authority: "CLOUD_AUTHORITATIVE",
      intentId: readyIntent.intentId,
      intentRevision: 2,
      organizationId,
      workspaceId,
      goalId,
      goalVersionId,
      version: 1,
      status: "DRAFT",
      contractSchemaVersion: 2,
      contractDigest: "a".repeat(64),
      created: true,
    }, 201);
    return jsonResponse(readyBootstrap);
  } });

  const result = await client.createGoalVersionFromIntent("Bearer human-token", { intentId: readyIntent.intentId, organizationId, workspaceId, expectedCurrentRevision: 2, goalId });
  assert.equal(result.goalVersion.goalVersionId, goalVersionId);
  assert.equal(result.goalVersion.status, "DRAFT");
  assert.equal(result.pmContext.intent.revision, 2);
  assert.equal(calls[0]?.url, `https://cloud.example/v1/engineering-intents/${encodeURIComponent(readyIntent.intentId)}/goal-versions`);
  assert.equal(calls[0]?.method, "POST");
  assert.deepEqual(JSON.parse(calls[0]?.body ?? "{}"), { organizationId, workspaceId, expectedCurrentRevision: 2, goalId });
  assert.equal(calls[1]?.method, "GET");
});

test("Goal admission verifies the authoritative linkage response and a fresh PM bootstrap", async () => {
  const goalId = "00000000-0000-4000-8000-000000000003";
  const readyIntent = parseEngineeringIntentV2({
    ...intent,
    version: 2,
    state: "INTENT_READY",
    revisionIdentity: { revisionId: "revision-cloud-client-linked", revisionNumber: 2, reason: "HUMAN_REQUIREMENT_CHANGED" },
    semanticRequirements: [{ semanticId: "target.accepted", statement: "Only explicitly admitted target semantics enter the Goal.", semanticClass: "INVARIANT", closureBlocking: true }],
    provenDonorAdmissions: [],
  });
  const linkedBootstrap = {
    ...bootstrap,
    intent: { id: readyIntent.intentId, revision: 2, revisionId: readyIntent.revisionIdentity.revisionId, state: readyIntent.state, payloadDigest: engineeringIntentDigest(readyIntent), payload: readyIntent },
    goal: { id: goalId, relationship: "LINKED_FROM_INTENT_REVISION", authority: "CLOUD_AUTHORITATIVE" },
    baton: { owner: pmBootstrapBatonForState(readyIntent.state), state: readyIntent.state },
    nextAction: pmBootstrapNextActionForState(readyIntent.state, true),
    provenance: { intent: "CLOUD_AUTHORITATIVE", goal: "CLOUD_AUTHORITATIVE" },
  };
  const calls: Array<{ url: string; method: string; body?: string }> = [];
  const client = new EngineeringIntentCloudClient({ baseUrl: "https://cloud.example", fetchImpl: async (url, init) => {
    calls.push({ url: String(url), method: String(init?.method), body: typeof init?.body === "string" ? init.body : undefined });
    if (calls.length === 1) return jsonResponse({
      authority: "CLOUD_AUTHORITATIVE",
      intent: { id: readyIntent.intentId, revision: 2 },
      goal: { linkedGoalId: goalId, relationship: "LINKED_FROM_INTENT_REVISION", authority: "CLOUD_AUTHORITATIVE" },
    });
    return jsonResponse(linkedBootstrap);
  } });

  const result = await client.linkGoalFromIntent("Bearer human-token", { intentId: readyIntent.intentId, organizationId, workspaceId, expectedCurrentRevision: 2, goalId });
  assert.equal(result.goal.id, goalId);
  assert.equal(result.intent.revision, 2);
  assert.equal(calls[0]?.url, `https://cloud.example/v1/engineering-intents/${encodeURIComponent(readyIntent.intentId)}/goal-admission`);
  assert.equal(calls[0]?.method, "POST");
  assert.deepEqual(JSON.parse(calls[0]?.body ?? "{}"), { organizationId, workspaceId, expectedCurrentRevision: 2, goalId });
  assert.match(calls[1]?.url ?? "", /\/v1\/pm\/bootstrap\?/u);
});

test("execution Goal link forwards the exact requested path set and verifies Job plus PM bootstrap readback", async () => {
  const goalId = "00000000-0000-4000-8000-000000000003";
  const requestedPaths = ["apps/cloud/src/foo.ts"];
  const { readyIntent } = readyIntentAndBootstrap(2);
  const linkedBootstrap = {
    ...bootstrap,
    intent: { id: readyIntent.intentId, revision: 2, revisionId: readyIntent.revisionIdentity.revisionId, state: readyIntent.state, payloadDigest: engineeringIntentDigest(readyIntent), payload: readyIntent },
    goal: { id: goalId, relationship: "LINKED_FROM_INTENT_REVISION", authority: "CLOUD_AUTHORITATIVE" },
    baton: { owner: pmBootstrapBatonForState(readyIntent.state), state: readyIntent.state },
    nextAction: pmBootstrapNextActionForState(readyIntent.state, true),
    provenance: { intent: "CLOUD_AUTHORITATIVE", goal: "CLOUD_AUTHORITATIVE" },
  };
  const calls: Array<{ url: string; method: string; body?: string }> = [];
  const client = new EngineeringIntentCloudClient({ baseUrl: "https://cloud.example", fetchImpl: async (url, init) => {
    calls.push({ url: String(url), method: String(init?.method), body: typeof init?.body === "string" ? init.body : undefined });
    if (calls.length === 1) return jsonResponse({
      authority: "CLOUD_AUTHORITATIVE",
      intent: { id: readyIntent.intentId, revision: 2, revisionId: readyIntent.revisionIdentity.revisionId },
      goal: { linkedGoalId: goalId, relationship: "LINKED_FROM_INTENT_REVISION", authority: "CLOUD_AUTHORITATIVE" },
      executionJob: {
        jobId: "10000000-0000-4000-8000-000000000001",
        organizationId,
        workspaceId,
        intentId: readyIntent.intentId,
        intentRevisionId: readyIntent.revisionIdentity.revisionId,
        goalId,
        goalVersionId: "10000000-0000-4000-8000-000000000002",
        repositoryBindingId: "10000000-0000-4000-8000-000000000003",
        repositoryId: "10000000-0000-4000-8000-000000000004",
        targetDeviceId: "10000000-0000-4000-8000-000000000005",
        status: "PENDING",
      },
    });
    return jsonResponse(linkedBootstrap);
  } });

  const result = await client.linkGoalForExecution("Bearer human-token", { intentId: readyIntent.intentId, organizationId, workspaceId, expectedCurrentRevision: 2, goalId, requestedPaths });

  assert.deepEqual(result.executionJob, {
    jobId: "10000000-0000-4000-8000-000000000001",
    organizationId,
    workspaceId,
    intentId: readyIntent.intentId,
    intentRevisionId: readyIntent.revisionIdentity.revisionId,
    goalId,
    goalVersionId: "10000000-0000-4000-8000-000000000002",
    repositoryBindingId: "10000000-0000-4000-8000-000000000003",
    repositoryId: "10000000-0000-4000-8000-000000000004",
    targetDeviceId: "10000000-0000-4000-8000-000000000005",
    status: "PENDING",
  });
  assert.equal(result.pmContext.goal.id, goalId);
  assert.equal(calls[0]?.url, `https://cloud.example/v1/engineering-intents/${encodeURIComponent(readyIntent.intentId)}/goal-link`);
  assert.equal(calls[0]?.method, "POST");
  assert.deepEqual(JSON.parse(calls[0]?.body ?? "{}"), { organizationId, workspaceId, expectedCurrentRevision: 2, goalId, requestedPaths });
  assert.match(calls[1]?.url ?? "", /\/v1\/pm\/bootstrap\?/u);
  assert.equal(calls[1]?.method, "GET");
});

test("GoalVersion activation uses the existing Cloud transition and verifies exact ACTIVE readback", async () => {
  const goalId = "00000000-0000-4000-8000-000000000003";
  const goalVersionId = "00000000-0000-4000-8000-000000000004";
  const { readyIntent, readyBootstrap } = readyIntentAndBootstrap();
  const calls: Array<{ url: string; method: string; body?: string }> = [];
  const client = new EngineeringIntentCloudClient({ baseUrl: "https://cloud.example", fetchImpl: async (url, init) => {
    calls.push({ url: String(url), method: String(init?.method), body: typeof init?.body === "string" ? init.body : undefined });
    if (calls.length === 1 || calls.length === 3) return jsonResponse(readyBootstrap);
    return jsonResponse({ goalVersionId, status: "ACTIVE" });
  } });
  const request = {
    intentId: readyIntent.intentId,
    workspaceId,
    expectedCurrentRevision: 2,
    goalId,
    goalVersionId,
    changeReason: "The PM accepted this exact draft.",
    diffDigest: "b".repeat(64),
    evidenceValidityImpact: "No prior GoalVersion evidence is carried forward.",
    planInvalidationAssessment: "Execution remains separately controlled.",
  };

  const result = await client.activateGoalVersion("Bearer human-token", request);

  assert.deepEqual(result.transition, { goalVersionId, status: "ACTIVE" });
  assert.equal(result.pmContext.intent.revision, 2);
  assert.deepEqual(calls.map(call => call.method), ["GET", "POST", "GET"]);
  assert.equal(calls[1]?.url, `https://cloud.example/v1/goal-versions/${goalVersionId}/transition`);
  assert.deepEqual(JSON.parse(calls[1]?.body ?? "{}"), {
    workspaceId,
    toStatus: "ACTIVE",
    changeReason: request.changeReason,
    diffDigest: request.diffDigest,
    evidenceValidityImpact: request.evidenceValidityImpact,
    planInvalidationAssessment: request.planInvalidationAssessment,
  });
  assert.doesNotMatch(calls[1]?.body ?? "", /semanticRequirements|contractPayload|provenDonorAdmissions|executionJob/u);
});

test("GoalVersion activation rejects stale Intent revision before calling the transition route", async () => {
  const goalId = "00000000-0000-4000-8000-000000000003";
  const goalVersionId = "00000000-0000-4000-8000-000000000004";
  const { readyIntent, readyBootstrap } = readyIntentAndBootstrap(2);
  let calls = 0;
  const client = new EngineeringIntentCloudClient({ baseUrl: "https://cloud.example", fetchImpl: async () => { calls += 1; return jsonResponse(readyBootstrap); } });

  await assert.rejects(
    () => client.activateGoalVersion("Bearer human-token", {
      intentId: readyIntent.intentId,
      workspaceId,
      expectedCurrentRevision: 3,
      goalId,
      goalVersionId,
      changeReason: "The PM accepted this exact draft.",
      diffDigest: "b".repeat(64),
      evidenceValidityImpact: "No prior GoalVersion evidence is carried forward.",
      planInvalidationAssessment: "Execution remains separately controlled.",
    }),
    (error: unknown) => error instanceof EngineeringIntentCloudError && error.code === "CONFLICT",
  );
  assert.equal(calls, 1, "only the read-only bootstrap runs for a stale Intent revision");
});

test("GoalVersion activation rejects mismatched Cloud transition identity or status", async () => {
  const goalId = "00000000-0000-4000-8000-000000000003";
  const goalVersionId = "00000000-0000-4000-8000-000000000004";
  const { readyIntent, readyBootstrap } = readyIntentAndBootstrap();
  let calls = 0;
  const client = new EngineeringIntentCloudClient({ baseUrl: "https://cloud.example", fetchImpl: async () => {
    calls += 1;
    if (calls === 1) return jsonResponse(readyBootstrap);
    return jsonResponse({ goalVersionId: "00000000-0000-4000-8000-000000000005", status: "ACTIVE" });
  } });

  await assert.rejects(
    () => client.activateGoalVersion("Bearer human-token", {
      intentId: readyIntent.intentId,
      workspaceId,
      expectedCurrentRevision: 2,
      goalId,
      goalVersionId,
      changeReason: "The PM accepted this exact draft.",
      diffDigest: "b".repeat(64),
      evidenceValidityImpact: "No prior GoalVersion evidence is carried forward.",
      planInvalidationAssessment: "Execution remains separately controlled.",
    }),
    (error: unknown) => error instanceof EngineeringIntentCloudError && error.code === "CLOUD_RESPONSE_INVALID",
  );
  assert.equal(calls, 2, "no bootstrap readback is trusted after Cloud reports another version ID");
});
