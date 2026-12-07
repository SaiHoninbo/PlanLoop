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
