import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { EngineeringIntentCloudClient, EngineeringIntentCloudError } from "../src/pm/engineeringIntentCloudClient.js";
import { ENGINEERING_INTENT_KIND, ENGINEERING_INTENT_VERSION, PM_OPERATING_CONTRACT, canonicalGoalVersionBytes, engineeringIntentDigest, parseEngineeringIntent, parseEngineeringIntentByVersion, parseGoalContractPayloadByVersion, pmOperatingContractDigest } from "@planloop/shared-contracts";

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

const recoveryIds = {
  sessionId: "00000000-0000-4000-8000-000000000101",
  jobId: "00000000-0000-4000-8000-000000000102",
  executionRunId: "00000000-0000-4000-8000-000000000103",
  deviceId: "00000000-0000-4000-8000-000000000104",
  membershipId: "00000000-0000-4000-8000-000000000105",
  goalId: "00000000-0000-4000-8000-000000000106",
  goalVersionId: "00000000-0000-4000-8000-000000000107",
  repositoryId: "00000000-0000-4000-8000-000000000108",
  repositoryBindingId: "00000000-0000-4000-8000-000000000109",
  writerLeaseId: "00000000-0000-4000-8000-000000000110",
  scopeApprovalId: "00000000-0000-4000-8000-000000000111",
  planVersionId: "00000000-0000-4000-8000-000000000112",
  intentRevisionId: "00000000-0000-4000-8000-000000000113",
  requestId: "00000000-0000-4000-8000-000000000114",
};
const recoveryDigest = "a".repeat(64);
const recoveryHead = "b".repeat(40);
function recoveryReadback() {
  const writerLease = {
    contractVersion: 1 as const,
    messageType: "writer.lease" as const,
    leaseId: recoveryIds.writerLeaseId,
    ownerId: recoveryIds.deviceId,
    repositoryBindingId: recoveryIds.repositoryBindingId,
    executionRunId: recoveryIds.executionRunId,
    scopeDigest: recoveryDigest,
    expectedHead: recoveryHead,
    allowedRelativePaths: ["apps/cloud/src/"],
    issuedAt: "2026-12-19T00:00:00.000Z",
    expiresAt: "2026-12-19T01:00:00.000Z",
    renewBy: "2026-12-19T00:55:00.000Z",
    epoch: 5,
    fencingToken: 5,
  };
  return {
    contractVersion: 1,
    messageType: "execution.run.recovery.readback",
    status: "RECOVERABLE",
    observedAt: "2026-12-19T00:30:00.000Z",
    identity: { organizationId, workspaceId, sessionId: recoveryIds.sessionId, deviceId: recoveryIds.deviceId, membershipId: recoveryIds.membershipId, authorityRevision: 3, sessionStatus: "ACTIVE" },
    binding: { goalId: recoveryIds.goalId, goalVersionId: recoveryIds.goalVersionId, repositoryId: recoveryIds.repositoryId, repositoryBindingId: recoveryIds.repositoryBindingId, authorityRevision: 3 },
    rootIntentId: "intent-root-1",
    job: { jobId: recoveryIds.jobId, intentId: "intent-root-1", intentRevisionId: recoveryIds.intentRevisionId, executionRunId: recoveryIds.executionRunId, repositoryId: recoveryIds.repositoryId, repositoryBindingId: recoveryIds.repositoryBindingId, deviceId: recoveryIds.deviceId, status: "RUNNING", repositoryObservationId: recoveryIds.requestId, repositoryObservationDigest: recoveryDigest, repositoryObservationHead: recoveryHead, repositoryObservationBranch: "main", writerLeaseId: recoveryIds.writerLeaseId },
    scopeApproval: { id: recoveryIds.scopeApprovalId, planVersionId: recoveryIds.planVersionId, planDigest: recoveryDigest, scopeVersion: 2, scopeDigest: recoveryDigest, allowedRelativePaths: ["apps/cloud/src/"], status: "ACTIVE" },
    admission: { contractVersion: 1, messageType: "execution.admission.result", requestId: recoveryIds.requestId, executionRunId: recoveryIds.executionRunId, engineeringExecutionJobId: recoveryIds.jobId, writerLease, scopeApprovalId: recoveryIds.scopeApprovalId, scopeDigest: recoveryDigest, reused: true },
    executionAuthority: false,
    automaticContinuation: false,
    noRunOrLeaseCreated: true,
  };
}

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

test("Engineering Intent Cloud client returns a bounded read-only Goal authority summary", async () => {
  const sessionId = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
  const workspaceId = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
  const goalId = "00000000-0000-4000-8000-000000000099";
  const goalVersionId = "00000000-0000-4000-8000-000000000097";
  const bindingId = "00000000-0000-4000-8000-000000000096";
  const repositoryId = "00000000-0000-4000-8000-000000000095";
  const contractPayload = parseGoalContractPayloadByVersion({
    objective: "Read the exact current Goal authority safely.",
    acceptanceCriteria: [{ criterionId: "authority-readback", description: "The projection is bound to one GoalVersion.", required: true, verification: { verifierId: "planloop.test", verifierVersion: "1", verifierPolicyVersion: "1", typedParameters: {}, expectedResult: { status: "PASS" }, freeFormCommand: false } }],
    constraints: [], nonGoals: [], stopConditions: [], verificationPolicy: {},
  }, 1);
  const contractDigest = createHash("sha256").update(canonicalGoalVersionBytes(contractPayload, 1)).digest("hex");
  const calls: Array<{ url: string; method: string; authorization: string | null }> = [];
  const client = new EngineeringIntentCloudClient({ baseUrl: "https://cloud.example", fetchImpl: async (url, init) => {
    calls.push({ url: String(url), method: String(init?.method), authorization: new Headers(init?.headers).get("authorization") });
    return jsonResponse({ readback: {
      authority: "CLOUD_AUTHORITATIVE", source: "cloud_control_plane",
      goal: { goalId, workspaceId, organizationId, codexGoalId: "provider-goal", planloopDisposition: null, providerState: null, status: "ACTIVE" },
      goalVersion: { goalVersionId, goalVersion: 2, contractDigest, contractSchemaVersion: 1, contractPayload },
      binding: { bindingId, workspaceId, sessionId, goalId, goalVersionId, goalVersion: 2, legacyActiveGoalRef: "provider-goal", repositoryId, canonicalRemoteIdentity: "https://github.com/example/planloop.git", branch: "main", inheritedHead: "b".repeat(40), inheritedStatusDigest: "c".repeat(64), authorityRevision: 8, boundAt: "2026-12-10T00:00:00.000Z" },
      diagnostics: { sessionBinding: { bindingPresent: true, bindingIdMatches: true, sessionIdMatches: true, repositoryIdMatches: true, activeGoalRefMatches: true, authorityRevisionMatches: true }, goalVersion: { present: true, goalIdMatches: true, versionMatches: true, contractDigestMatches: true }, attestation: { status: "CURRENT", observedActive: true, expiryValid: true, bindingMatches: true, sessionMatches: true, deviceMatches: true, repositoryMatches: true, goalVersionMatches: true, contractDigestMatches: true, providerThreadMatches: true, locationRevisionMatches: true, pathDigestMatches: true, provenanceMatches: true }, locationHistory: { currentRevision: 3, previousRevision: 2, changedSincePrevious: false, pathChangedSinceAttestation: false, attestedRevisionMatchesCurrent: true, historyAvailable: true, truncated: true } },
    } });
  } });
  const result = await client.readGoalAuthority("Bearer owner-token", sessionId.toUpperCase(), workspaceId.toUpperCase());
  assert.equal(result.executionAuthorized, false);
  assert.equal(result.readback.authority, "CLOUD_AUTHORITATIVE");
  if (result.readback.authority !== "CLOUD_AUTHORITATIVE") throw new Error("unexpected stored projection");
  assert.equal(result.readback.binding.sessionId, sessionId);
  assert.equal(result.readback.goalVersion.contractDigest, contractDigest);
  assert.equal("contractPayload" in result.readback.goalVersion, false);
  assert.deepEqual(calls, [{
    url: `https://cloud.example/v1/admin/sessions/${sessionId}/goal-authority-readback?workspaceId=${workspaceId}`,
    method: "GET",
    authorization: "Bearer owner-token",
  }]);

  const staleClient = new EngineeringIntentCloudClient({ baseUrl: "https://cloud.example", fetchImpl: async () => jsonResponse({ readback: {
    authority: "NOT_PROVEN", source: "cloud_control_plane", scope: "STORED_CURRENT_BINDING_PROJECTION",
    executionAuthority: false, bindingAuthority: "NOT_EVALUATED", reason: "STALE_AUTHORITY_REVISION",
    organizationId, workspaceId,
    session: { sessionId, status: "ACTIVE", authorityRevision: 8, activeGoalRef: "provider-goal" },
    binding: { bindingId, goalId, goalVersionId, goalVersion: 2, repositoryId, authorityRevision: 7 },
    diagnostics: { sessionBinding: { bindingPresent: true, bindingIdMatches: true, sessionIdMatches: true, repositoryIdMatches: true, activeGoalRefMatches: true, authorityRevisionMatches: false }, goalVersion: { present: true, goalIdMatches: true, versionMatches: true, contractDigestMatches: null }, attestation: { status: "STALE", observedActive: true, expiryValid: true, bindingMatches: true, sessionMatches: true, deviceMatches: true, repositoryMatches: true, goalVersionMatches: true, contractDigestMatches: true, providerThreadMatches: true, locationRevisionMatches: true, pathDigestMatches: true, provenanceMatches: true }, locationHistory: { currentRevision: 3, previousRevision: 2, changedSincePrevious: false, pathChangedSinceAttestation: false, attestedRevisionMatchesCurrent: true, historyAvailable: true, truncated: true } },
  } }) });
  const stale = await staleClient.readGoalAuthority("Bearer owner-token", sessionId.toUpperCase(), workspaceId.toUpperCase());
  assert.equal(stale.executionAuthorized, false);
  assert.equal(stale.readback.authority, "NOT_PROVEN");
  if (stale.readback.authority !== "NOT_PROVEN") throw new Error("unexpected authoritative projection");
  assert.equal(stale.readback.reason, "STALE_AUTHORITY_REVISION");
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

test("Engineering Intent Cloud client reads only scoped non-authorizing ACC-2 report history pages", async () => {
  const goalId = "70000000-0000-4000-8000-000000000001";
  const sessionId = "50000000-0000-4000-8000-000000000001";
  const runId = "c0000000-0000-4000-8000-000000000001";
  const jobId = "b0000000-0000-4000-8000-000000000001";
  const attempt = {
    goalId, repositoryId: "90000000-0000-4000-8000-000000000001", executionRunId: runId,
    authorityRevision: 7, laneId: "writer:goal", strategyId: `acc2-v1-${"a".repeat(64)}`,
    turn: 1, attemptOrdinal: 1, completionOrdinal: 2,
    startedAt: "2026-12-12T12:00:00.000Z", completedAt: "2026-12-12T12:00:01.000Z",
  };
  const scope = {
    organizationId: "10000000-0000-4000-8000-000000000001", workspaceId,
    sessionId, membershipId: "40000000-0000-4000-8000-000000000001",
    deviceId: "60000000-0000-4000-8000-000000000001", goalId,
    goalVersionId: "80000000-0000-4000-8000-000000000001", goalVersionDigest: "d".repeat(64),
    repositoryId: "90000000-0000-4000-8000-000000000001", repositoryBindingId: "a0000000-0000-4000-8000-000000000001",
    authorityRevision: 7,
  };
  const reportScope = { ...scope, jobId, executionRunId: runId };
  const acceptedAt = "2026-12-12T12:00:01.000Z";
  const gains = Object.fromEntries(["NEW_EVIDENCE", "NEW_STATE", "NEW_CLAIM", "NEW_ARTIFACT", "NEW_FAILURE_CLASS", "NEW_DEPENDENCY"].map(key => [key, {
    value: "NOT_PROVEN", sourceRefs: [], observedAt: acceptedAt,
  }]));
  const payload = {
    schemaVersion: 1, state: "PROJECTED", scope, observedThrough: "2026-12-12T12:00:02.000Z",
    reports: [{ reportId: "70000000-0000-4000-8000-000000000002", sequence: 4,
      requestId: "71000000-0000-4000-8000-000000000001", reportDigest: "e".repeat(64), acceptedAt,
      source: "DEVICE_SIGNED_REPORT", attemptAttribution: "NOT_PROVEN", scope: reportScope, attempt, gains,
      executionControl: "NONE", enforcement: "DISABLED" }],
    nextBeforeSequence: 4, hasMore: true, truncated: true, executionControl: "NONE", enforcement: "DISABLED",
  };
  const calls: Array<{ url: string; method: string; authorization: string | null }> = [];
  const client = new EngineeringIntentCloudClient({ baseUrl: "https://cloud.example", fetchImpl: async (url, init) => {
    calls.push({ url: String(url), method: init?.method ?? "GET", authorization: new Headers(init?.headers).get("Authorization") });
    return jsonResponse(payload);
  } });
  const result = await client.readAcc2ShadowAttemptReports("Bearer human-token", {
    goalId, sessionId, workspaceId, limit: 8, beforeSequence: 9,
  });
  assert.equal(result.executionAuthorized, false);
  assert.equal(result.readback.reports[0]?.attemptAttribution, "NOT_PROVEN");
  assert.ok(Object.values(result.readback.reports[0]!.gains).every(gain => gain.value === "NOT_PROVEN"));
  assert.equal(calls.length, 1);
  const call = calls[0]!;
  assert.equal(call.method, "GET");
  assert.equal(call.authorization, "Bearer human-token");
  const url = new URL(call.url);
  assert.equal(url.pathname, `/v1/goals/${goalId}/acc2-shadow-attempt-reports`);
  assert.deepEqual(Object.fromEntries(url.searchParams.entries()), { workspaceId, sessionId, limit: "8", beforeSequence: "9" });

  const outOfScope = new EngineeringIntentCloudClient({ baseUrl: "https://cloud.example", fetchImpl: async () => jsonResponse({
    ...payload,
    reports: [{ ...payload.reports[0], scope: { ...reportScope, repositoryBindingId: "a0000000-0000-4000-8000-000000000099" } }],
  }) });
  await assert.rejects(
    () => outOfScope.readAcc2ShadowAttemptReports("Bearer human-token", { goalId, sessionId, workspaceId }),
    (error: unknown) => error instanceof EngineeringIntentCloudError && error.code === "CLOUD_RESPONSE_INVALID",
  );
});

test("Recovery readback maps the exact workspace, session, Job, Run and reconciliation mode to the Cloud GET", async () => {
  const calls: Array<{ url: string; method: string; authorization: string | null }> = [];
  const client = new EngineeringIntentCloudClient({ baseUrl: "https://cloud.example", fetchImpl: async (url, init) => {
    calls.push({ url: String(url), method: String(init?.method), authorization: new Headers(init?.headers).get("authorization") });
    return jsonResponse({
      contractVersion: 1,
      messageType: "execution.run.dispatched-reconciliation.readback",
      observedAt: "2026-12-19T00:30:00.000Z",
      jobId: recoveryIds.jobId,
      executionRunId: recoveryIds.executionRunId,
      goalId: recoveryIds.goalId,
      goalVersionId: recoveryIds.goalVersionId,
      repositoryId: recoveryIds.repositoryId,
      repositoryBindingId: recoveryIds.repositoryBindingId,
      deviceId: recoveryIds.deviceId,
      sessionId: recoveryIds.sessionId,
      authorityRevision: 3,
      leaseId: recoveryIds.writerLeaseId,
      leaseEpoch: 5,
      leaseFencingToken: 5,
      approvedRelativePath: "apps/cloud/src/",
      expectedHead: recoveryHead,
      scopeDigest: recoveryDigest,
      custody: { status: "FENCE_REQUIRED", currentEpoch: 5, currentFencingToken: 5, recoveryId: null },
      executionAuthority: false,
    });
  } });

  const result = await client.readExecutionRecoveryReadback("Bearer workspace-owner", {
    workspaceId, sessionId: recoveryIds.sessionId, jobId: recoveryIds.jobId,
    executionRunId: recoveryIds.executionRunId, mode: "dispatched-reconciliation",
  });
  assert.equal(result.messageType, "execution.run.dispatched-reconciliation.readback");
  assert.equal(result.executionAuthority, false);
  assert.deepEqual(calls, [{
    url: `https://cloud.example/v1/engineering-execution-jobs/${recoveryIds.jobId}/recovery-readback?workspaceId=${workspaceId}&sessionId=${recoveryIds.sessionId}&executionRunId=${recoveryIds.executionRunId}&mode=dispatched-reconciliation`,
    method: "GET", authorization: "Bearer workspace-owner",
  }]);
});

test("Recovery readback accepts only the existing active-lease RECOVERABLE contract", async () => {
  const client = new EngineeringIntentCloudClient({ baseUrl: "https://cloud.example", fetchImpl: async () => jsonResponse(recoveryReadback()) });
  const result = await client.readExecutionRecoveryReadback("Bearer workspace-owner", {
    workspaceId, sessionId: recoveryIds.sessionId, jobId: recoveryIds.jobId, executionRunId: recoveryIds.executionRunId,
  });
  assert.equal(result.messageType, "execution.run.recovery.readback");
  assert.equal(result.status, "RECOVERABLE");
  assert.equal(result.executionAuthority, false);
  if (result.messageType === "execution.run.recovery.readback") {
    assert.equal(result.admission.writerLease.epoch, 5);
    assert.equal(result.admission.writerLease.fencingToken, 5);
    assert.equal(result.admission.writerLease.expiresAt, "2026-12-19T01:00:00.000Z");
  }
});

test("Recovery readback validates Cloud schema and rejects mismatched Job or Run identity", async () => {
  const valid = recoveryReadback();
  const mismatchedRun = new EngineeringIntentCloudClient({ baseUrl: "https://cloud.example", fetchImpl: async () => jsonResponse({
    ...valid, job: { ...valid.job, executionRunId: "00000000-0000-4000-8000-000000000199" },
  }) });
  await assert.rejects(
    () => mismatchedRun.readExecutionRecoveryReadback("Bearer workspace-owner", {
      workspaceId, sessionId: recoveryIds.sessionId, jobId: recoveryIds.jobId, executionRunId: recoveryIds.executionRunId,
    }),
    (error: unknown) => error instanceof EngineeringIntentCloudError && error.code === "CLOUD_RESPONSE_INVALID",
  );
  const malformed = new EngineeringIntentCloudClient({ baseUrl: "https://cloud.example", fetchImpl: async () => jsonResponse({ ...valid, executionAuthority: true }) });
  await assert.rejects(
    () => malformed.readExecutionRecoveryReadback("Bearer workspace-owner", {
      workspaceId, sessionId: recoveryIds.sessionId, jobId: recoveryIds.jobId, executionRunId: recoveryIds.executionRunId,
    }),
    (error: unknown) => error instanceof EngineeringIntentCloudError && error.code === "CLOUD_RESPONSE_INVALID",
  );
  const inconsistentLease = recoveryReadback();
  inconsistentLease.admission.writerLease.scopeDigest = "c".repeat(64);
  const inconsistent = new EngineeringIntentCloudClient({ baseUrl: "https://cloud.example", fetchImpl: async () => jsonResponse(inconsistentLease) });
  await assert.rejects(
    () => inconsistent.readExecutionRecoveryReadback("Bearer workspace-owner", {
      workspaceId, sessionId: recoveryIds.sessionId, jobId: recoveryIds.jobId, executionRunId: recoveryIds.executionRunId,
    }),
    (error: unknown) => error instanceof EngineeringIntentCloudError && error.code === "CLOUD_RESPONSE_INVALID",
  );
});

test("Recovery readback preserves only a safe blocker code from the Cloud error envelope", async () => {
  const blocked = new EngineeringIntentCloudClient({ baseUrl: "https://cloud.example", fetchImpl: async () => jsonResponse({ error: "RECOVERY_SESSION_BINDING_MISMATCH", detail: "private token must not escape" }, 403) });
  await assert.rejects(
    () => blocked.readExecutionRecoveryReadback("Bearer workspace-owner", {
      workspaceId, sessionId: recoveryIds.sessionId, jobId: recoveryIds.jobId, executionRunId: recoveryIds.executionRunId,
    }),
    (error: unknown) => error instanceof EngineeringIntentCloudError && error.code === "FORBIDDEN"
      && error.authorityReasonCode === "RECOVERY_SESSION_BINDING_MISMATCH"
      && !error.message.includes("private token"),
  );
  const unsafe = new EngineeringIntentCloudClient({ baseUrl: "https://cloud.example", fetchImpl: async () => jsonResponse({ error: "RECOVERY_SECRET\nprivate token" }, 409) });
  await assert.rejects(
    () => unsafe.readExecutionRecoveryReadback("Bearer workspace-owner", {
      workspaceId, sessionId: recoveryIds.sessionId, jobId: recoveryIds.jobId, executionRunId: recoveryIds.executionRunId,
    }),
    (error: unknown) => error instanceof EngineeringIntentCloudError && error.code === "CONFLICT"
      && error.authorityReasonCode === undefined && !error.message.includes("private token"),
  );
});

test("Recovery readback rejects malformed exact identifiers before making a Cloud request", async () => {
  let calls = 0;
  const client = new EngineeringIntentCloudClient({ baseUrl: "https://cloud.example", fetchImpl: async () => { calls += 1; return jsonResponse(recoveryReadback()); } });
  await assert.rejects(
    () => client.readExecutionRecoveryReadback("Bearer workspace-owner", {
      workspaceId, sessionId: recoveryIds.sessionId, jobId: recoveryIds.jobId, executionRunId: "not-a-run-id",
    }),
    (error: unknown) => error instanceof EngineeringIntentCloudError && error.code === "CLOUD_REQUEST_FAILED",
  );
  assert.equal(calls, 0);
});

test("historical Recovery diagnostics filter the exact Run and always remain NOT_PROVEN", async () => {
  const lease = {
    leaseId: recoveryIds.writerLeaseId, executionRunId: recoveryIds.executionRunId, epoch: 5, fencingToken: 5,
    digest: recoveryDigest, expectedHead: recoveryHead, scopeDigest: recoveryDigest,
    issuedAt: "2026-12-19T00:00:00.000Z", renewBy: "2026-12-19T00:55:00.000Z", expiresAt: "2026-12-19T01:00:00.000Z",
  };
  const historicalRun = {
    authority: "NOT_PROVEN", executionAuthority: false, automaticContinuation: false,
    processTermination: "NOT_PROVEN", disposition: "NOT_EVALUATED",
    job: { id: recoveryIds.jobId, intentId: "m2c-internal-acceptance-20261119", intentRevisionId: recoveryIds.intentRevisionId, goalId: recoveryIds.goalId, goalVersionId: recoveryIds.goalVersionId, repositoryBindingId: recoveryIds.repositoryBindingId, executionRunId: recoveryIds.executionRunId, writerLeaseId: recoveryIds.writerLeaseId, status: "RUNNING", terminalAt: null },
    terminalResultPresent: false,
    admission: { matchingRequestCount: 1, recordMatchesOriginalJob: true, requestId: recoveryIds.requestId, requestDigest: recoveryDigest, sessionId: recoveryIds.sessionId, scopeApprovalId: recoveryIds.scopeApprovalId, scopeDigest: recoveryDigest, originalActorMatchesMembership: true, issuedLeaseDigest: recoveryDigest },
    custody: { resolutionStatus: "EXPIRED", writerAuthority: "UNPROVEN", reason: "LEASE_EXPIRED_REQUIRES_FENCING", currentEpoch: 5, currentFencingToken: 5, renewalAfterRenewByObserved: false, matchesJob: true, matchesOriginalAdmission: true, recoveryId: null, lease },
    evidence: { dispatchedRunEvidenceClear: true, evidenceItemId: null, competingRunningJobId: null, terminalLedgerEventCount: 0, terminalLedgerEvents: [], terminalEventsTruncated: false },
  };
  const calls: string[] = [];
  const client = new EngineeringIntentCloudClient({ baseUrl: "https://cloud.example", fetchImpl: async url => {
    calls.push(String(url));
    return jsonResponse({
      readback: { authority: "NOT_PROVEN", reason: "STALE_AUTHORITY_REVISION", staleBindingDiagnostics: {
        authority: "NOT_PROVEN", executionAuthority: false, observedAt: "2026-12-19T00:30:00.000Z",
        coverage: { jobsTruncated: false, writerScope: "RETURNED_SESSION_REPOSITORY_BINDINGS_ONLY" },
        historicalRunRecovery: { authority: "NOT_PROVEN", executionAuthority: false, automaticContinuation: false, processTermination: "NOT_PROVEN", disposition: "NOT_EVALUATED", runs: [historicalRun], coverage: { runningJobsTruncated: false, bindingScope: "RETURNED_SESSION_REPOSITORY_BINDINGS_ONLY" } },
      } },
      managedRepositoryAdmission: { requestId: "00000000-0000-4000-8000-000000000115", observedAt: "2026-12-19T00:30:01.000Z" },
      privateDetail: "must-not-escape",
    });
  } });
  const result = await client.readExecutionRecoveryDiagnostics("Bearer workspace-owner", {
    workspaceId, sessionId: recoveryIds.sessionId, jobId: recoveryIds.jobId,
    executionRunId: recoveryIds.executionRunId, repositoryAlias: "planloop", primaryFailureCode: "RECOVERY_SESSION_BINDING_MISMATCH",
  });
  assert.equal(result.authority, "NOT_PROVEN");
  assert.equal(result.executionAuthority, false);
  assert.equal(result.run?.processTermination, "NOT_PROVEN");
  assert.equal(result.diagnosticRequestId, "00000000-0000-4000-8000-000000000115");
  assert.equal(result.staleBindingReason, "STALE_AUTHORITY_REVISION");
  assert.equal(result.run?.job.executionRunId, recoveryIds.executionRunId);
  assert.equal(result.run?.custody?.currentFencingToken, 5);
  assert.deepEqual(calls, [`https://cloud.example/v1/admin/sessions/${recoveryIds.sessionId}/goal-authority-readback?workspaceId=${workspaceId}&diagnostics=1&repositoryAlias=planloop`]);
  assert.doesNotMatch(JSON.stringify(result), /must-not-escape/u);
});

test("historical Recovery diagnostics keep a missing exact Job/Run NOT_PROVEN when coverage is truncated", async () => {
  const otherRun = {
    authority: "NOT_PROVEN", executionAuthority: false, automaticContinuation: false,
    processTermination: "NOT_PROVEN", disposition: "NOT_EVALUATED",
    job: { id: "00000000-0000-4000-8000-000000000199", intentId: "m2c-internal-acceptance-20261119", intentRevisionId: recoveryIds.intentRevisionId, goalId: recoveryIds.goalId, goalVersionId: recoveryIds.goalVersionId, repositoryBindingId: recoveryIds.repositoryBindingId, executionRunId: "00000000-0000-4000-8000-000000000198", writerLeaseId: recoveryIds.writerLeaseId, status: "RUNNING", terminalAt: null },
    terminalResultPresent: false,
    admission: { matchingRequestCount: 0, recordMatchesOriginalJob: false, requestId: null, requestDigest: null, sessionId: null, scopeApprovalId: null, scopeDigest: null, originalActorMatchesMembership: false, issuedLeaseDigest: null },
    evidence: { dispatchedRunEvidenceClear: null },
  };
  const client = new EngineeringIntentCloudClient({ baseUrl: "https://cloud.example", fetchImpl: async () => jsonResponse({
    readback: { authority: "NOT_PROVEN", reason: "STALE_AUTHORITY_REVISION", staleBindingDiagnostics: {
      authority: "NOT_PROVEN", executionAuthority: false,
      historicalRunRecovery: { authority: "NOT_PROVEN", executionAuthority: false, automaticContinuation: false, processTermination: "NOT_PROVEN", disposition: "NOT_EVALUATED", runs: [otherRun], coverage: { runningJobsTruncated: true, bindingScope: "RETURNED_SESSION_REPOSITORY_BINDINGS_ONLY" } },
      coverage: { jobsTruncated: false, writerScope: "RETURNED_SESSION_REPOSITORY_BINDINGS_ONLY" },
    } },
  }) });
  const result = await client.readExecutionRecoveryDiagnostics("Bearer workspace-owner", {
    workspaceId, sessionId: recoveryIds.sessionId, jobId: recoveryIds.jobId,
    executionRunId: recoveryIds.executionRunId, repositoryAlias: "planloop", primaryFailureCode: "RECOVERY_SESSION_BINDING_MISMATCH",
  });
  assert.equal(result.authority, "NOT_PROVEN");
  assert.equal(result.coverage.runningJobsTruncated, true);
  assert.equal(result.matchingRunCount, 0);
  assert.equal(result.run, null);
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

const admissionDiagnostic = {
  authority: "NOT_PROVEN" as const,
  source: "cloud_control_plane" as const,
  requestId: "00000000-0000-4000-8000-000000000006",
  observedAt: "2026-12-06T06:00:00.000Z",
  executionAuthority: false as const,
  requestScope: { status: "CONFIRMED" as const, callerMembershipMatchesSession: true as const },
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

test("managed-repository diagnostic uses the existing Owner/Admin readback and exposes only its bounded projection", async () => {
  const sessionId = "00000000-0000-4000-8000-000000000005";
  const calls: Array<{ url: string; method: string; authorization: string | null }> = [];
  const client = new EngineeringIntentCloudClient({ baseUrl: "https://cloud.example", fetchImpl: async (url, init) => {
    calls.push({ url: String(url), method: String(init?.method), authorization: new Headers(init?.headers).get("authorization") });
    return jsonResponse({
      readback: { sessionId, membershipId: "must-not-escape", token: "must-not-escape" },
      managedRepositoryAdmission: admissionDiagnostic,
      unrelated: { path: "/private/root", secret: "must-not-escape" },
    });
  } });

  const result = await client.readManagedRepositoryAdmissionDiagnostic("Bearer owner-test", { workspaceId, sessionId, repositoryAlias: "planloop" });

  assert.deepEqual(result, admissionDiagnostic);
  assert.deepEqual(calls, [{
    url: `https://cloud.example/v1/admin/sessions/${sessionId}/goal-authority-readback?workspaceId=${workspaceId}&diagnostics=1&repositoryAlias=planloop`,
    method: "GET",
    authorization: "Bearer owner-test",
  }]);
  assert.equal(result.executionAuthority, false);
  assert.equal(result.checks.dispatchRecheck.reason, "NO_CAPABILITY_ISSUED_BY_DIAGNOSTIC");
  assert.doesNotMatch(JSON.stringify(result), /must-not-escape|private\/root|owner-test/u);
});

test("managed-repository diagnostic rejects malformed or authority-granting responses", async () => {
  const sessionId = "00000000-0000-4000-8000-000000000005";
  const malformed = [
    { ...admissionDiagnostic, executionAuthority: true },
    { ...admissionDiagnostic, unboundedField: "unexpected" },
    { ...admissionDiagnostic, failureCode: "UNRECOGNIZED_INTERNAL_CODE" },
    { ...admissionDiagnostic, checks: { ...admissionDiagnostic.checks, sessionSelection: { status: "FAILED", candidateCount: 3 } } },
  ];
  for (const diagnostic of malformed) {
    const client = new EngineeringIntentCloudClient({ baseUrl: "https://cloud.example", fetchImpl: async () => jsonResponse({ readback: { sessionId }, managedRepositoryAdmission: diagnostic }) });
    await assert.rejects(
      () => client.readManagedRepositoryAdmissionDiagnostic("Bearer owner-test", { workspaceId, sessionId, repositoryAlias: "planloop" }),
      (error: unknown) => error instanceof EngineeringIntentCloudError && error.code === "CLOUD_RESPONSE_INVALID",
    );
  }
});

test("managed-repository client preserves a bounded conflict code and ignores untrusted response text", async () => {
  const requestId = "00000000-0000-4000-8000-000000000016";
  const client = new EngineeringIntentCloudClient({ baseUrl: "https://cloud.example", fetchImpl: async () => jsonResponse({
    error: "MANAGED_REPOSITORY_SESSION_UNAVAILABLE",
    diagnostic: { requestId, failureStage: "SESSION_SELECTION", httpStatus: 409, bearer: "do-not-copy" },
    message: "Bearer private-secret at /Volumes/secret-repo",
    token: "do-not-copy",
  }, 409) });
  await assert.rejects(
    () => client.callManagedRepositoryTool("Bearer owner-test", { workspaceId, repositoryAlias: "planloop", tool: "repo_git_snapshot_get", arguments: {} }),
    (error: unknown) => {
      assert.ok(error instanceof EngineeringIntentCloudError);
      assert.equal(error.code, "MANAGED_REPOSITORY_SESSION_UNAVAILABLE");
      assert.equal(error.httpStatus, 409);
      assert.deepEqual(error.diagnostic, { requestId, failureStage: "SESSION_SELECTION", httpStatus: 409 });
      assert.doesNotMatch(error.message, /private-secret|secret-repo|do-not-copy/u);
      return true;
    },
  );
});

test("managed-repository client preserves a bounded membership/device binding denial", async () => {
  const requestId = "00000000-0000-4000-8000-000000000016";
  const client = new EngineeringIntentCloudClient({ baseUrl: "https://cloud.example", fetchImpl: async () => jsonResponse({
    error: "MEMBERSHIP_DEVICE_BINDING_INVALID",
    diagnostic: { requestId, failureStage: "SESSION_SELECTION", httpStatus: 403, detail: "must-not-copy" },
    secret: "must-not-copy",
  }, 403) });
  await assert.rejects(
    () => client.callManagedRepositoryTool("Bearer owner-test", { workspaceId, repositoryAlias: "planloop", tool: "repo_git_snapshot_get", arguments: {} }),
    (error: unknown) => {
      assert.ok(error instanceof EngineeringIntentCloudError);
      assert.equal(error.code, "MEMBERSHIP_DEVICE_BINDING_INVALID");
      assert.equal(error.httpStatus, 403);
      assert.deepEqual(error.diagnostic, { requestId, failureStage: "SESSION_SELECTION", httpStatus: 403 });
      assert.doesNotMatch(error.message, /must-not-copy/u);
      return true;
    },
  );
});

test("managed-repository client preserves bounded cleanup provenance and ignores untrusted response text", async () => {
  const requestId = "00000000-0000-4000-8000-000000000006";
  const client = new EngineeringIntentCloudClient({ baseUrl: "https://cloud.example", fetchImpl: async () => jsonResponse({
    error: "MANAGED_REPOSITORY_CAPABILITY_REVOKE_FAILED",
    diagnostic: { requestId, failureStage: "CAPABILITY_CLEANUP", httpStatus: 503, bearer: "do-not-copy" },
    message: "Bearer private-secret at /Volumes/secret-repo",
    token: "do-not-copy",
  }, 503) });
  await assert.rejects(
    () => client.callManagedRepositoryTool("Bearer owner-test", { workspaceId, repositoryAlias: "planloop", tool: "repo_git_snapshot_get", arguments: {} }),
    (error: unknown) => {
      assert.ok(error instanceof EngineeringIntentCloudError);
      assert.equal(error.code, "MANAGED_REPOSITORY_CAPABILITY_REVOKE_FAILED");
      assert.equal(error.httpStatus, 503);
      assert.deepEqual(error.diagnostic, { requestId, failureStage: "CAPABILITY_CLEANUP", httpStatus: 503 });
      assert.doesNotMatch(error.message, /private-secret|secret-repo|do-not-copy/u);
      return true;
    },
  );
});

test("managed-repository client falls back to status-only errors for malformed, unknown, mismatched, or legacy diagnostics", async () => {
  const responses: Array<{ body: unknown; status: number }> = [
    { body: { error: "UNKNOWN_INTERNAL_CODE", diagnostic: { requestId: "00000000-0000-4000-8000-000000000006", failureStage: "SESSION_SELECTION" }, token: "ignored" }, status: 409 },
    { body: { error: "MANAGED_REPOSITORY_SESSION_UNAVAILABLE", diagnostic: { requestId: "not-a-uuid", failureStage: "SESSION_SELECTION" }, path: "/private/repo" }, status: 409 },
    { body: { error: "MANAGED_REPOSITORY_SESSION_UNAVAILABLE", diagnostic: { requestId: "00000000-0000-4000-8000-000000000006", failureStage: "RAW_SQL" }, secret: "ignored" }, status: 409 },
    { body: { error: "MANAGED_REPOSITORY_SESSION_UNAVAILABLE", diagnostic: { requestId: "00000000-0000-4000-8000-000000000006", failureStage: "SESSION_SELECTION" } }, status: 503 },
    { body: { error: "MANAGED_REPOSITORY_SESSION_UNAVAILABLE", diagnostic: { requestId: "00000000-0000-4000-8000-000000000006", failureStage: "CAPABILITY_CLEANUP" } }, status: 409 },
    { body: { error: "MANAGED_REPOSITORY_CAPABILITY_REVOKE_FAILED", diagnostic: { requestId: "00000000-0000-4000-8000-000000000006", failureStage: "SESSION_SELECTION" } }, status: 503 },
    { body: { error: "MANAGED_REPOSITORY_SESSION_UNAVAILABLE", diagnostic: { requestId: "00000000-0000-4000-8000-000000000006", failureStage: "SESSION_SELECTION", httpStatus: 503 } }, status: 409 },
    { body: { error: "MANAGED_REPOSITORY_SESSION_UNAVAILABLE" }, status: 409 },
  ];
  for (const { body, status } of responses) {
    const client = new EngineeringIntentCloudClient({ baseUrl: "https://cloud.example", fetchImpl: async () => jsonResponse(body, status) });
    await assert.rejects(
      () => client.callManagedRepositoryTool("Bearer owner-test", { workspaceId, repositoryAlias: "planloop", tool: "repo_git_snapshot_get", arguments: {} }),
      (error: unknown) => {
        assert.ok(error instanceof EngineeringIntentCloudError);
        assert.equal(error.code, status >= 500 ? "CLOUD_UNAVAILABLE" : "CONFLICT");
        assert.equal(error.httpStatus, status >= 500 ? 503 : status);
        assert.equal(error.diagnostic, undefined);
        assert.doesNotMatch(error.message, /ignored|private|RAW_SQL|not-a-uuid/u);
        return true;
      },
    );
  }
});

test("managed-repository client accepts the bounded diagnostic-unavailable fallback stage", async () => {
  const requestId = "00000000-0000-4000-8000-000000000006";
  const client = new EngineeringIntentCloudClient({ baseUrl: "https://cloud.example", fetchImpl: async () => jsonResponse({
    error: "MANAGED_REPOSITORY_DIAGNOSTIC_UNAVAILABLE",
    diagnostic: { requestId, failureStage: "ROUTE_UNEXPECTED", httpStatus: 503, rawMessage: "do-not-copy" },
  }, 503) });
  await assert.rejects(
    () => client.callManagedRepositoryTool("Bearer owner-test", { workspaceId, repositoryAlias: "planloop", tool: "repo_git_snapshot_get", arguments: {} }),
    (error: unknown) => {
      assert.ok(error instanceof EngineeringIntentCloudError);
      assert.equal(error.code, "MANAGED_REPOSITORY_DIAGNOSTIC_UNAVAILABLE");
      assert.equal(error.httpStatus, 503);
      assert.deepEqual(error.diagnostic, { requestId, failureStage: "ROUTE_UNEXPECTED", httpStatus: 503 });
      assert.doesNotMatch(error.message, /do-not-copy/u);
      return true;
    },
  );
});
