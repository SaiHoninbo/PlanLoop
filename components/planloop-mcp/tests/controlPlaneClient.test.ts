import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { createHash } from "node:crypto";
import { statSync } from "node:fs";
import { HttpControlPlaneClient } from "../src/controlPlaneClient.js";
import { ControlledAuthorityError } from "../src/controlledAuthority.js";
import { parseConfig } from "../src/config.js";
import { createPolicyContext } from "../src/policy.js";
import { createReadonlyApp } from "../src/index.js";
import { buildCloudApp } from "../../../apps/cloud/src/app.js";
import {
  bindRepository,
  createControlSession,
  InMemoryControlPlaneStore,
  issueReadonlyCapability,
  setActiveGoal,
} from "../../../apps/cloud/src/controlPlaneService.js";
import { InMemoryDeviceStore } from "../../../apps/cloud/src/deviceService.js";
import { InMemoryProviderCandidateStore } from "../../../apps/cloud/src/providerBinding.js";
import { issueDeviceRepoDiscoveryExchange } from "../../../apps/cloud/src/workspaceRepoDiscoveryService.js";
import { computeMappingFingerprint } from "../src/localRootApprovals.js";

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

const authoritativeGoalReadback = {
  authority: "CLOUD_AUTHORITATIVE",
  source: "cloud_control_plane",
  goal: {
    goalId: "11111111-1111-4111-8111-111111111111",
    workspaceId: "22222222-2222-4222-8222-222222222222",
    organizationId: "33333333-3333-4333-8333-333333333333",
    codexGoalId: "codex-goal-1",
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
  assert.equal(seenUrl, "https://cloud.example/v1/control-capabilities/goal-repo-bindings/current/77777777-7777-4777-8777-777777777777");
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
  const issuedAt = new Date(Date.now() - 1_000).toISOString();
  const expiresAt = new Date(Date.now() + 60_000).toISOString();
  const exchange = issueDeviceRepoDiscoveryExchange(
    {
      authorityId: "discovery-authority-1",
      workspaceId: "workspace-1",
      deviceId: "device-1",
      membershipId: "membership-1",
      authorityRevision: 4,
      issuedAt,
      expiresAt,
    },
    {
      workspaceId: "workspace-1",
      deviceId: "device-1",
      membershipId: "membership-1",
      registryRevision: 4,
      issuedAt,
      expiresAt,
      repositories: [{
        logicalRepositoryId: "repo-1",
        canonicalAlias: "planloop",
        synonyms: ["desktop"],
        displayName: "PlanLoop",
        normalizedRemoteIdentity: "https://github.com/SaiHoninbo/PlanLoop.git",
        defaultBranch: "main",
        active: true,
        locations: [{ workspaceId: "workspace-1", deviceId: "device-1", deviceRepositoryLocationId: "00000000-0000-4000-8000-000000000005", deviceRepositoryObservedAt: "2026-08-09T00:00:00.000Z", canonicalRepoPathHash: "a".repeat(64), locationRevision: 7 }],
      }],
    },
  );
  let seenUrl = "";
  let seenInit: RequestInit | undefined;
  const client = new HttpControlPlaneClient("https://cloud.example", 1000, async (url, init) => {
    seenUrl = String(url);
    seenInit = init;
    return response(exchange, 201);
  });
  const actual = await client.exchangeDiscoveryAssertion("cf-assertion", "endpoint_identity_123456");
  assert.deepEqual(actual, exchange);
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

test("real Cloud HTTP introspection reaches HttpControlPlaneClient", async () => {
  const membershipId = "membership-1";
  const devices = new InMemoryDeviceStore();
  await devices.saveDevice({ id: "device-1", organizationId: "org-1", workspaceId: "workspace-1", membershipId, publicKeyPem: "pem", status: "ACTIVE", lastHeartbeatAt: null });
  const store = new InMemoryControlPlaneStore();
  store.addMembership(membershipId);
  store.addRepository({ id: "repo-1", organizationId: "org-1", workspaceId: "workspace-1", logicalKey: "planloop", displayName: "PlanLoop", normalizedRemoteIdentity: null, status: "ACTIVE" });
  store.addMembershipRepositoryAssignment(membershipId, "repo-1");
  store.addDeviceRepositoryDeclaration(membershipId, "repo-1", "workspace-1", "device-1");
  const human = { subject: "user-1", normalizedIssuer: "https://idp.example", organizationId: "org-1", membershipId, membershipActive: true, providerBindingId: "binding-1", tenantClaimValue: null, claims: {} };
  const session = await createControlSession(human, { workspaceId: "workspace-1", deviceId: "device-1", membershipId, projectRef: "project_ref-01" }, store, devices);
  await bindRepository(session.id, "repo-1", store);
  await setActiveGoal(session.id, "goal-1", store);
  const issued = await issueReadonlyCapability(session.id, {}, store);
  const cloud = buildCloudApp({
    providerStore: new InMemoryProviderCandidateStore([]),
    deviceStore: devices,
    controlPlaneStore: store,
    resolveMembership: async () => ({ membershipActive: true, role: "workspace_owner" }),
  });
  const address = await cloud.listen({ host: "127.0.0.1", port: 0 });
  try {
    const url = typeof address === "string" ? address : `http://127.0.0.1:${address.port}`;
    // The in-process Cloud app can be CPU-starved while the full MCP suite is
    // launching concurrent fixtures; this test asserts request wiring, not a
    // one-second scheduling SLA.
    const client = new HttpControlPlaneClient(url, 10_000);
    const snapshot = await client.introspectCapability(issued.token);
    assert.equal(snapshot.repositoryId, "repo-1");
    assert.equal(snapshot.activeGoalRef, "goal-1");
  } finally {
    await cloud.close();
  }
});

test("real Cloud authority reaches a valid controlled MCP request", async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "planloop-controlled-e2e-"));
  try {
    const membershipId = "membership-1";
    const mappings = path.join(root, "mappings.json");
    const approvals = path.join(root, "approvals.json");
    const pathHash = createHash("sha256").update(await fs.realpath(root)).digest("hex");
    const rootStats = statSync(await fs.realpath(root), { bigint: true });
    await fs.writeFile(path.join(root, "README.md"), "bound\n", "utf8");
    const mapping = {
      deviceId: "device-1",
      workspaceId: "workspace-1",
      logicalRepoId: "repo-1",
      alias: "planloop",
      absolutePath: root,
      canonicalRepoPathHash: pathHash,
      locationRevision: 1,
      registryRevision: 1,
      filesystemDeviceId: rootStats.dev.toString(),
      filesystemInode: rootStats.ino.toString(),
      status: "ACTIVE",
      updatedAt: "2026-07-19T00:00:00.000Z",
    };
    await fs.writeFile(mappings, JSON.stringify({ schemaVersion: 1, mappings: [mapping] }), "utf8");
    await fs.writeFile(approvals, JSON.stringify({ schemaVersion: 1, approvals: [{
      deviceId: mapping.deviceId,
      workspaceId: mapping.workspaceId,
      logicalRepoId: mapping.logicalRepoId,
      alias: mapping.alias,
      mappingFingerprint: computeMappingFingerprint(mapping),
      mappingUpdatedAt: mapping.updatedAt,
      approvedAt: "2026-07-19T00:00:01.000Z",
      approvalSource: "DEVICE_LOCAL_STARTUP_DECLARATION",
      approvalStatus: "APPROVED",
    }] }), "utf8");

    const devices = new InMemoryDeviceStore();
    await devices.saveDevice({ id: "device-1", organizationId: "org-1", workspaceId: "workspace-1", membershipId, publicKeyPem: "pem", status: "ACTIVE", lastHeartbeatAt: null });
    const store = new InMemoryControlPlaneStore();
    store.addMembership(membershipId);
    store.addRepository({ id: "repo-1", organizationId: "org-1", workspaceId: "workspace-1", logicalKey: "planloop", displayName: "PlanLoop", normalizedRemoteIdentity: null, status: "ACTIVE" });
    store.addMembershipRepositoryAssignment(membershipId, "repo-1");
    store.addDeviceRepositoryDeclaration(membershipId, "repo-1", "workspace-1", "device-1", {
      canonicalAlias: "planloop",
      canonicalRepoPathHash: pathHash,
      locationRevision: 1,
      registryRevision: 1,
    });
    const human = { subject: "user-1", normalizedIssuer: "https://idp.example", organizationId: "org-1", membershipId, membershipActive: true, providerBindingId: "binding-1", tenantClaimValue: null, claims: {} };
    const session = await createControlSession(human, { workspaceId: "workspace-1", deviceId: "device-1", membershipId, projectRef: "project_ref-01" }, store, devices);
    await bindRepository(session.id, "repo-1", store);
    await setActiveGoal(session.id, "goal-1", store);
    const issued = await issueReadonlyCapability(session.id, {}, store);
    const cloud = buildCloudApp({
      providerStore: new InMemoryProviderCandidateStore([]),
      deviceStore: devices,
      controlPlaneStore: store,
      resolveMembership: async () => ({ membershipActive: true, role: "workspace_owner" }),
    });
    const cloudAddress = await cloud.listen({ host: "127.0.0.1", port: 0 });

    try {
      const cloudUrl = typeof cloudAddress === "string" ? cloudAddress : `http://127.0.0.1:${cloudAddress.port}`;
      const config = parseConfig([
        "--root", root,
        "--controlled",
        "--device-repo-mappings-file", mappings,
        "--local-root-approvals-file", approvals,
        "--control-plane-url", cloudUrl,
      ]);
      const policyContext = await createPolicyContext(config);
      const mcp = createReadonlyApp(policyContext, {
        controlPlaneClient: new HttpControlPlaneClient(cloudUrl, 1000),
      });

      const mcpServer = await new Promise<import("node:http").Server>(resolve => {
        const server = mcp.listen(0, "127.0.0.1", () => resolve(server));
      });

      try {
        const mcpAddress = mcpServer.address();
        assert.ok(mcpAddress && typeof mcpAddress !== "string");
        const result = await fetch(`http://127.0.0.1:${mcpAddress.port}/mcp`, {
          method: "POST",
          headers: {
            authorization: `Bearer ${issued.token}`,
            accept: "application/json, text/event-stream",
            "content-type": "application/json",
          },
          body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list", params: {} }),
        });

        assert.equal(result.status, 200);
        const body = await result.text();
        assert.match(body, /list_dir/);
        assert.doesNotMatch(body, /AUTHORITY_RESPONSE_INVALID/);
      } finally {
        await new Promise<void>(resolve => mcpServer.close(() => resolve()));
      }
    } finally {
      await cloud.close();
    }
  } finally {
    await fs.rm(root, { recursive: true, force: true });
  }
});
