import test from "node:test";
import assert from "node:assert/strict";
import { HttpControlPlaneClient } from "../src/controlPlaneClient.js";
import { ControlledAuthorityError } from "../src/controlledAuthority.js";
import { parseAcc2ShadowAttemptHistoryReadbackV1 } from "@planloop/shared-contracts";

const authority = {
  snapshotVersion: 1 as const,
  sessionId: "session-1",
  workspaceId: "workspace-1",
  deviceId: "device-1",
  repositoryId: "repo-1",
  canonicalAlias: "planloop",
  canonicalRepoPathHash: "a".repeat(64),
  locationRevision: 1,
  registryRevision: 1,
  activeGoalRef: "goal-1",
  authorityRevision: 3,
  scope: ["readonly_filesystem"] as const,
  expiresAt: "2099-07-19T00:05:00.000Z",
};

const TRACE_REQUEST_ID = "00000000-0000-4000-8000-000000000000";

// This is an explicit contract fixture. The artifact-local client tests must
// not import Cloud services merely to manufacture a response payload.
const discoveryExchange = {
  authority: {
    authorityVersion: 1,
    authorityKind: "WORKSPACE_REPO_DISCOVERY",
    authorityId: "discovery-authority-1",
    workspaceId: "workspace-1",
    deviceId: "device-1",
    membershipId: "membership-1",
    projectionDigest: "eee234788cd304412a5bd0b237507cf2cd75c4a69567575dd684df1d4e0f245b",
    scope: ["repository:list", "repository:resolve"],
    authorityRevision: 4,
    issuedAt: "2026-08-09T00:00:00.000Z",
    expiresAt: "2026-08-09T00:01:00.000Z",
  },
  projection: {
    projectionVersion: 1,
    workspaceId: "workspace-1",
    deviceId: "device-1",
    membershipId: "membership-1",
    registryRevision: 4,
    projectionDigest: "eee234788cd304412a5bd0b237507cf2cd75c4a69567575dd684df1d4e0f245b",
    issuedAt: "2026-08-09T00:00:00.000Z",
    expiresAt: "2026-08-09T00:01:00.000Z",
    repositories: [{
      logicalRepositoryId: "repo-1",
      canonicalAlias: "planloop",
      synonyms: ["desktop"],
      displayName: "PlanLoop",
      normalizedRemoteIdentity: "https://github.com/saihoninbo/planloop",
      defaultBranch: "main",
      location: {
        workspaceId: "workspace-1",
        deviceId: "device-1",
        deviceRepositoryLocationId: "00000000-0000-4000-8000-000000000005",
        deviceRepositoryObservedAt: "2026-08-09T00:00:00.000Z",
        canonicalRepoPathHash: "a".repeat(64),
        locationRevision: 7,
      },
    }],
  },
} as const;

const authoritativeGoalReadback = {
  authority: "CLOUD_AUTHORITATIVE",
  source: "cloud_control_plane",
  goal: {
    goalId: "11111111-1111-4111-8111-111111111111",
    workspaceId: "22222222-2222-4222-8222-222222222222",
    organizationId: "33333333-3333-4333-8333-333333333333",
    codexGoalId: "codex-goal-1",
    status: "ACTIVE",
    planloopDisposition: null,
    providerState: "ACTIVE",
  },
  goalVersion: {
    goalVersionId: "44444444-4444-4444-8444-444444444444",
    goalVersion: 3,
    contractDigest: "a".repeat(64),
    contractSchemaVersion: 1,
  },
  binding: {
    bindingId: "55555555-5555-4555-8555-555555555555",
    workspaceId: "22222222-2222-4222-8222-222222222222",
    sessionId: "77777777-7777-4777-8777-777777777777",
    goalId: "11111111-1111-4111-8111-111111111111",
    goalVersionId: "44444444-4444-4444-8444-444444444444",
    goalVersion: 3,
    legacyActiveGoalRef: "codex-goal-1",
    repositoryId: "66666666-6666-4666-8666-666666666666",
    canonicalRemoteIdentity: "https://github.com/example/planloop",
    branch: "main",
    inheritedHead: "f".repeat(40),
    inheritedStatusDigest: "b".repeat(64),
    authorityRevision: 7,
    boundAt: "2026-09-05T00:00:00.000Z",
  },
} as const;

function response(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  });
}

test("HttpControlPlaneClient parses the exact strict authority response", async () => {
  const client = new HttpControlPlaneClient("https://cloud.example", 1000, async () => response(authority));
  await assert.doesNotReject(async () => await client.introspectCapability("capability-token-1234567890"));
});

test("HttpControlPlaneClient reads a request-scoped authoritative Goal binding", async () => {
  let seenUrl = "";
  let seenInit: RequestInit | undefined;
  const client = new HttpControlPlaneClient("https://cloud.example", 1000, async (url, init) => {
    seenUrl = String(url);
    seenInit = init;
    return response(authoritativeGoalReadback);
  });

  const result = await client.getAuthoritativeGoalRepoBindingReadback(
    "capability-token-1234567890",
    "77777777-7777-4777-8777-777777777777",
  );
  assert.equal(result.authority, "CLOUD_AUTHORITATIVE");
  assert.equal(result.binding.sessionId, "77777777-7777-4777-8777-777777777777");
  assert.equal(seenUrl, "https://cloud.example/v1/control-capabilities/goal-repo-bindings/current/77777777-7777-4777-8777-777777777777?readbackVersion=2");
  assert.deepEqual(seenInit?.headers, {
    authorization: "Bearer capability-token-1234567890",
    "content-type": "application/json",
  });
  assert.equal(seenInit?.method, "GET");
  assert.equal(seenInit?.redirect, "error");
});

test("HttpControlPlaneClient rejects missing and malformed authoritative Goal readback", async () => {
  const missing = new HttpControlPlaneClient("https://cloud.example", 1000, async () => response({ error: "GOAL_REPO_BINDING_NOT_FOUND" }, 404));
  await assert.rejects(
    () => missing.getAuthoritativeGoalRepoBindingReadback("capability-token-1234567890", "77777777-7777-4777-8777-777777777777"),
    (error: unknown) => error instanceof ControlledAuthorityError && error.code === "GOAL_REPO_BINDING_NOT_FOUND" && error.httpStatus === 404,
  );

  const malformed = new HttpControlPlaneClient("https://cloud.example", 1000, async () => response({ ...authoritativeGoalReadback, unexpected: true }));
  await assert.rejects(
    () => malformed.getAuthoritativeGoalRepoBindingReadback("capability-token-1234567890", "77777777-7777-4777-8777-777777777777"),
    (error: unknown) => error instanceof ControlledAuthorityError && error.code === "AUTHORITY_RESPONSE_INVALID",
  );
});

test("HttpControlPlaneClient uses the capability work-status route and forwards freshness proof facts", async () => {
  let seenUrl = "";
  let seenInit: RequestInit | undefined;
  const client = new HttpControlPlaneClient("https://cloud.example", 1000, async (url, init) => {
    seenUrl = String(url);
    seenInit = init;
    return response({});
  });
  await assert.rejects(
    () => client.getEngineeringWorkStatus("capability-token-1234567890", {
      workspaceId: "22222222-2222-4222-8222-222222222222",
      sessionId: "77777777-7777-4777-8777-777777777777",
      intentId: "intent-work-status-1",
      deviceId: "88888888-8888-4888-8888-888888888888",
      currentBranch: "planloop/live-authority-v1",
      currentHead: "a".repeat(40),
      currentStatusDigest: "b".repeat(64),
      observationRequestId: "observation-1",
      observationNonce: "nonce-12345678",
      observationIssuedAt: "2026-09-15T00:00:00.000Z",
      observationDeviceKeySignature: "s".repeat(86),
    }),
    (error: unknown) => error instanceof ControlledAuthorityError && error.code === "ENGINEERING_WORK_STATUS_RESPONSE_INVALID",
  );
  const parsed = new URL(seenUrl);
  assert.equal(parsed.pathname, "/v1/control-capabilities/engineering-work-status");
  assert.equal(parsed.searchParams.get("workspaceId"), "22222222-2222-4222-8222-222222222222");
  assert.equal(parsed.searchParams.get("sessionId"), "77777777-7777-4777-8777-777777777777");
  assert.equal(parsed.searchParams.get("intentId"), "intent-work-status-1");
  assert.equal(parsed.searchParams.get("currentBranch"), "planloop/live-authority-v1");
  assert.equal(parsed.searchParams.get("currentHead"), "a".repeat(40));
  assert.equal(parsed.searchParams.get("currentStatusDigest"), "b".repeat(64));
  assert.equal(parsed.searchParams.get("observationRequestId"), "observation-1");
  assert.equal(parsed.searchParams.get("observationNonce"), "nonce-12345678");
  assert.equal(parsed.searchParams.get("observationIssuedAt"), "2026-09-15T00:00:00.000Z");
  assert.equal(parsed.searchParams.get("observationDeviceKeySignature"), "s".repeat(86));
  assert.deepEqual(seenInit?.headers, { authorization: "Bearer capability-token-1234567890" });
  assert.equal(seenInit?.method, "GET");
  assert.equal(seenInit?.redirect, "error");
});

test("HttpControlPlaneClient reports transport failure separately from Cloud readback errors", async () => {
  const transport = new HttpControlPlaneClient("https://cloud.example", 1000, async () => {
    throw new TypeError("connection refused");
  });
  await assert.rejects(
    () => transport.getEngineeringWorkStatus("capability-token-1234567890", {
      workspaceId: "22222222-2222-4222-8222-222222222222",
      sessionId: "77777777-7777-4777-8777-777777777777",
      intentId: "intent-work-status-transport",
    }),
    (error: unknown) => error instanceof ControlledAuthorityError
      && error.code === "ENGINEERING_WORK_STATUS_TRANSPORT_UNAVAILABLE"
      && error.httpStatus === 503,
  );
});

test("HttpControlPlaneClient forwards the complete signed V2 binding and worktree projection", async () => {
  let seenUrl = "";
  const client = new HttpControlPlaneClient("https://cloud.example", 1000, async (url) => {
    seenUrl = String(url);
    return response({});
  });
  await assert.rejects(
    () => client.getEngineeringWorkStatus("capability-token-1234567890", {
      workspaceId: "22222222-2222-4222-8222-222222222222",
      sessionId: "77777777-7777-4777-8777-777777777777",
      intentId: "intent-work-status-v2",
      deviceId: "88888888-8888-4888-8888-888888888888",
      proofVersion: "V2",
      repositoryId: "99999999-9999-4999-8999-999999999999",
      goalId: "66666666-6666-4666-8666-666666666666",
      goalVersionId: "77777777-7777-4777-8777-777777777777",
      goalRepoBindingId: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
      currentBranch: "planloop/live-authority-v2",
      currentHead: "a".repeat(40),
      currentStatusDigest: "b".repeat(64),
      worktreePathDigest: "c".repeat(64),
      worktreeDevice: "42",
      worktreeInode: "9001",
      worktreeLocationRevision: 7,
      observationRequestId: "observation-v2",
      observationNonce: "nonce-v2-123456",
      observationIssuedAt: "2026-09-15T00:00:00.000Z",
      observationDeviceKeySignature: "s".repeat(86),
    }),
    (error: unknown) => error instanceof ControlledAuthorityError && error.code === "ENGINEERING_WORK_STATUS_RESPONSE_INVALID",
  );
  const parsed = new URL(seenUrl);
  assert.equal(parsed.searchParams.get("proofVersion"), "V2");
  assert.equal(parsed.searchParams.get("repositoryId"), "99999999-9999-4999-8999-999999999999");
  assert.equal(parsed.searchParams.get("goalId"), "66666666-6666-4666-8666-666666666666");
  assert.equal(parsed.searchParams.get("goalVersionId"), "77777777-7777-4777-8777-777777777777");
  assert.equal(parsed.searchParams.get("goalRepoBindingId"), "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa");
  assert.equal(parsed.searchParams.get("worktreePathDigest"), "c".repeat(64));
  assert.equal(parsed.searchParams.get("worktreeDevice"), "42");
  assert.equal(parsed.searchParams.get("worktreeInode"), "9001");
  assert.equal(parsed.searchParams.get("worktreeLocationRevision"), "7");
});

test("HttpControlPlaneClient reads bounded ACC-2 history through the exact session capability", async () => {
  const history = parseAcc2ShadowAttemptHistoryReadbackV1({
    contractVersion: 1,
    authority: "CLOUD_AUTHORITATIVE",
    source: "CLOUD_CONTROL_PLANE",
    scope: {
      organizationId: "11111111-1111-4111-8111-111111111111",
      workspaceId: "22222222-2222-4222-8222-222222222222",
      sessionId: "33333333-3333-4333-8333-333333333333",
      membershipId: "44444444-4444-4444-8444-444444444444",
      deviceId: "55555555-5555-4555-8555-555555555555",
      goalId: "66666666-6666-4666-8666-666666666666",
      goalVersionId: "77777777-7777-4777-8777-777777777777",
      goalVersionDigest: "a".repeat(64),
      repositoryId: "88888888-8888-4888-8888-888888888888",
      repositoryBindingId: "99999999-9999-4999-8999-999999999999",
      authorityRevision: 7,
    },
    reportedAttemptHistoryV1: {
      contractVersion: 1,
      source: "CLOUD_DEVICE_SIGNED_SHADOW_REPORTS",
      attemptAttribution: "NOT_PROVEN",
      observedThrough: "2026-12-12T12:00:10.000Z",
      reports: [{
        reportId: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
        sequence: 1,
        reportDigest: "b".repeat(64),
        acceptedAt: "2026-12-12T12:00:05.000Z",
        jobId: "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb",
        attempt: {
          goalId: "66666666-6666-4666-8666-666666666666",
          repositoryId: "88888888-8888-4888-8888-888888888888",
          executionRunId: "cccccccc-cccc-4ccc-8ccc-cccccccccccc",
          authorityRevision: 7,
          laneId: "writer:goal",
          strategyId: `acc2-v1-${"c".repeat(64)}`,
          turn: 1,
          attemptOrdinal: 1,
          completionOrdinal: 2,
          startedAt: "2026-12-12T12:00:00.000Z",
          completedAt: "2026-12-12T12:00:01.000Z",
        },
      }],
      hasMore: false,
      nextBeforeSequence: null,
    },
    executionControl: "NONE",
    enforcement: "DISABLED",
  });
  let seenUrl = "";
  let seenInit: RequestInit | undefined;
  const client = new HttpControlPlaneClient("https://cloud.example", 1000, async (url, init) => {
    seenUrl = String(url);
    seenInit = init;
    return response(history);
  });
  const result = await client.getAcc2ShadowAttemptHistory("capability-token-1234567890", {
    workspaceId: history.scope.workspaceId,
    sessionId: history.scope.sessionId,
    deviceId: history.scope.deviceId,
    goalId: history.scope.goalId,
    limit: 8,
    beforeSequence: 4,
  });
  const parsed = new URL(seenUrl);
  assert.equal(parsed.pathname, "/v1/control-capabilities/acc2-shadow-attempt-history");
  assert.equal(parsed.searchParams.get("workspaceId"), history.scope.workspaceId);
  assert.equal(parsed.searchParams.get("sessionId"), history.scope.sessionId);
  assert.equal(parsed.searchParams.get("deviceId"), history.scope.deviceId);
  assert.equal(parsed.searchParams.get("goalId"), history.scope.goalId);
  assert.equal(parsed.searchParams.get("limit"), "8");
  assert.equal(parsed.searchParams.get("beforeSequence"), "4");
  assert.deepEqual(seenInit?.headers, { authorization: "Bearer capability-token-1234567890" });
  assert.equal(seenInit?.method, "GET");
  assert.equal(seenInit?.cache, "no-store");
  assert.equal(seenInit?.redirect, "error");
  assert.equal(result.reportedAttemptHistoryV1.reports.length, 1);
});

test("HttpControlPlaneClient exchanges only the Cloudflare assertion header and opaque endpoint identity", async () => {
  const assertion = "header.payload.signature";
  let seenUrl = "";
  let seenInit: RequestInit | undefined;
  const client = new HttpControlPlaneClient("https://cloud.example", 1000, async (url, init) => {
    seenUrl = String(url);
    seenInit = init;
    return response({ exchangeVersion: 1, capabilityToken: "capability_token_123456", expiresAt: "2099-07-19T00:05:00.000Z" }, 201);
  });
  await assert.deepEqual(await client.exchangeAccessAssertion(assertion, "endpoint_identity_123456", "old-idin-pm_adminboss"), {
    exchangeVersion: 1,
    capabilityToken: "capability_token_123456",
    expiresAt: "2099-07-19T00:05:00.000Z",
  });
  assert.equal(seenUrl, "https://cloud.example/v1/control-access/exchange");
  assert.equal(seenInit?.headers && (seenInit.headers as Record<string, string>)["cf-access-jwt-assertion"], assertion);
  assert.equal(seenInit?.redirect, "error");
  assert.deepEqual(JSON.parse(String(seenInit?.body)), { exchangeVersion: 1, endpointIdentity: "endpoint_identity_123456", repositoryAlias: "old-idin-pm_adminboss" });
});

test("HttpControlPlaneClient exchanges Cloud-validated discovery without repository selection fields", async () => {
  let seenUrl = "";
  let seenInit: RequestInit | undefined;
  const client = new HttpControlPlaneClient("https://cloud.example", 1000, async (url, init) => {
    seenUrl = String(url);
    seenInit = init;
    return response(discoveryExchange, 201);
  });
  const actual = await client.exchangeDiscoveryAssertion("cf-assertion", "endpoint_identity_123456");
  assert.deepEqual(actual, discoveryExchange);
  assert.equal(seenUrl, "https://cloud.example/v1/workspace-repo-discovery/exchange");
  assert.deepEqual(seenInit?.headers, { "cf-access-jwt-assertion": "cf-assertion", "content-type": "application/json" });
  assert.equal(seenInit?.redirect, "error");
  assert.deepEqual(JSON.parse(String(seenInit?.body)), { endpointIdentity: "endpoint_identity_123456" });
});

test("HttpControlPlaneClient redacts access assertion exchange failures", async () => {
  const assertion = "secret-header.payload.signature";
  const client = new HttpControlPlaneClient("https://cloud.example", 1000, async () => response({ error: "ACCESS_ASSERTION_INVALID" }, 401));
  await assert.rejects(
    () => client.exchangeAccessAssertion(assertion, "endpoint_identity_123456"),
    (error: unknown) => error instanceof ControlledAuthorityError && error.code === "ACCESS_ASSERTION_INVALID" && !error.message.includes(assertion),
  );
});

test("HttpControlPlaneClient emits sanitized exchange and introspection trace events", async () => {
  const events: Array<Record<string, unknown>> = [];
  const channel = {
    write: (event: Record<string, unknown>) => events.push(event),
    flush: async () => undefined,
    close: async () => undefined,
  };
  const traceContext = { requestId: TRACE_REQUEST_ID, channel };
  const exchangeClient = new HttpControlPlaneClient(
    "https://cloud.example",
    1000,
    async () => response({ error: "ACCESS_TOKEN_NOT_AUTHORIZED" }, 502),
  );
  await assert.rejects(() => exchangeClient.exchangeAccessAssertion("header.payload.signature", "endpoint_identity_123456", "planloop", traceContext));
  assert.deepEqual(events.map(event => event.stage), ["authority.exchange.attempted", "authority.exchange.result"]);
  assert.equal(events[1]?.http_status, 502);
  assert.equal(events[1]?.error_code, "ACCESS_TOKEN_NOT_AUTHORIZED");
  assert.equal("assertion" in events[1]!, false);

  events.length = 0;
  const introspectionClient = new HttpControlPlaneClient(
    "https://cloud.example",
    1000,
    async () => response({ error: "not-an-allowlisted-code" }, 401),
  );
  await assert.rejects(() => introspectionClient.introspectCapability("capability-secret", traceContext));
  assert.equal(events[1]?.http_status, 401);
  assert.equal(events[1]?.error_code, "UNPARSEABLE");
  assert.doesNotMatch(JSON.stringify(events), /capability-secret|not-an-allowlisted-code/);

  events.length = 0;
  const discoveryRejected = new HttpControlPlaneClient(
    "https://cloud.example",
    1000,
    async () => response({ error: "REPOSITORY_DISCOVERY_EXCHANGE_REJECTED", detail: "private-upstream-detail" }, 502),
  );
  await assert.rejects(
    () => discoveryRejected.exchangeDiscoveryAssertion("secret.discovery.assertion", "endpoint_identity_123456", traceContext),
    (error: unknown) => error instanceof ControlledAuthorityError && error.code === "REPOSITORY_DISCOVERY_EXCHANGE_REJECTED",
  );
  assert.deepEqual(events.map(event => event.stage), ["discovery.exchange.result"]);
  assert.equal(events[0]?.http_status, 502);
  assert.equal(events[0]?.error_code, "REPOSITORY_DISCOVERY_EXCHANGE_REJECTED");
  assert.doesNotMatch(JSON.stringify(events), /secret\.discovery\.assertion|private-upstream-detail/);

  events.length = 0;
  const unknownDiscoveryError = new HttpControlPlaneClient(
    "https://cloud.example",
    1000,
    async () => response({ error: "private-discovery-upstream-code" }, 403),
  );
  await assert.rejects(
    () => unknownDiscoveryError.exchangeDiscoveryAssertion("secret.discovery.assertion", "endpoint_identity_123456", traceContext),
    (error: unknown) => error instanceof ControlledAuthorityError && error.code === "UNPARSEABLE",
  );
  assert.equal(events[0]?.error_code, "UNPARSEABLE");
  assert.doesNotMatch(JSON.stringify(events), /secret\.discovery\.assertion|private-discovery-upstream-code/);
});

test("HttpControlPlaneClient rejects unknown fields and malformed JSON", async () => {
  const extraField = new HttpControlPlaneClient("https://cloud.example", 1000, async () => response({ ...authority, extra: true }));
  await assert.rejects(() => extraField.introspectCapability("capability-token-1234567890"), (error: unknown) => (error as ControlledAuthorityError).code === "AUTHORITY_RESPONSE_INVALID");

  const malformed = new HttpControlPlaneClient("https://cloud.example", 1000, async () => new Response("not-json", { status: 200 }));
  await assert.rejects(() => malformed.introspectCapability("capability-token-1234567890"), (error: unknown) => (error as ControlledAuthorityError).code === "AUTHORITY_RESPONSE_INVALID");
});

test("HttpControlPlaneClient fails closed for non-2xx, unreachable Cloud, and timeout", async () => {
  const rejected = new HttpControlPlaneClient("https://cloud.example", 1000, async () => response({ error: "CAPABILITY_INVALID" }, 401));
  await assert.rejects(() => rejected.introspectCapability("capability-token-1234567890"), (error: unknown) => (error as ControlledAuthorityError).code === "CAPABILITY_INVALID");

  const unreachable = new HttpControlPlaneClient("https://cloud.example", 1000, async () => { throw new Error("offline"); });
  await assert.rejects(() => unreachable.introspectCapability("capability-token-1234567890"), (error: unknown) => (error as ControlledAuthorityError).code === "CONTROL_PLANE_UNAVAILABLE");

  const timeout = new HttpControlPlaneClient("https://cloud.example", 10, async (_url, init) => await new Promise<Response>((_resolve, reject) => {
    init?.signal?.addEventListener("abort", () => reject(new DOMException("aborted", "AbortError")), { once: true });
  }));
  await assert.rejects(() => timeout.introspectCapability("capability-token-1234567890"), (error: unknown) => (error as ControlledAuthorityError).code === "CONTROL_PLANE_TIMEOUT");
});

test("HttpControlPlaneClient forbids redirects for assertions, discovery, and bearer capabilities", async () => {
  const calls: RequestInit[] = [];
  const redirectingFetch: typeof fetch = async (_url, init) => {
    calls.push(init ?? {});
    if (init?.redirect === "error") throw new TypeError("fetch failed: redirect mode is error");
    return new Response(null, { status: 302, headers: { location: "https://attacker.example/steal" } });
  };
  const client = new HttpControlPlaneClient("https://cloud.example", 1000, redirectingFetch);
  await assert.rejects(() => client.exchangeAccessAssertion("secret.assertion", "endpoint_identity_123456", "planloop"), (error: unknown) => (error as ControlledAuthorityError).code === "CONTROL_PLANE_UNAVAILABLE");
  await assert.rejects(() => client.exchangeDiscoveryAssertion("secret.assertion", "endpoint_identity_123456"), (error: unknown) => (error as ControlledAuthorityError).code === "CONTROL_PLANE_UNAVAILABLE");
  await assert.rejects(() => client.introspectCapability("secret-capability-token"), (error: unknown) => (error as ControlledAuthorityError).code === "CONTROL_PLANE_UNAVAILABLE");
  await assert.rejects(() => client.getAuthoritativeGoalRepoBindingReadback("secret-capability-token", "77777777-7777-4777-8777-777777777777"), (error: unknown) => (error as ControlledAuthorityError).code === "CONTROL_PLANE_UNAVAILABLE");
  assert.equal(calls.length, 4);
  assert.ok(calls.every(call => call.redirect === "error"));
});
