import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { createHash, randomUUID } from "node:crypto";
import { statSync } from "node:fs";
import { buildCloudApp } from "../../../apps/cloud/src/app.js";
import { PlatformCapabilityUsageAnalyticsService } from "../../../apps/cloud/src/platformCapabilityUsageAnalyticsService.js";
import {
  createNativeApiTestRuntime,
  issueNativeApiTestBearer,
  NATIVE_API_TEST_USER_ID,
} from "../../../apps/cloud/tests/helpers/nativeApiAuthFixture.js";
import {
  bindRepository,
  createControlSession,
  InMemoryControlPlaneStore,
  issueReadonlyCapability,
  setActiveGoal,
} from "../../../apps/cloud/src/controlPlaneService.js";
import { InMemoryDeviceStore } from "../../../apps/cloud/src/deviceService.js";
import { InMemoryProviderCandidateStore } from "../../../apps/cloud/src/providerBinding.js";
import { HttpControlPlaneClient } from "../src/controlPlaneClient.js";
import { parseConfig } from "../src/config.js";
import { createPolicyContext } from "../src/policy.js";
import { createReadonlyApp } from "../src/index.js";
import { computeMappingFingerprint } from "../src/localRootApprovals.js";
import { resolvePluginMcpOAuth } from "../src/pluginAuth.js";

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

test("real Managed Runtime telemetry stays unverified and cannot drive Cloud recommendations", async () => {
  const organizationId = "8f5d2d15-2b6d-4d7a-9a57-4a430f815861";
  const workspaceId = "4f4e8ee4-14f4-4cb5-a11d-7ffcb28aa7a2";
  const deviceId = "35c3322c-f240-4a9e-8564-12d0f16cb61c";
  const repositoryId = "c1322f6c-a117-47f4-8ab3-35deec787ed4";
  const actorUserId = "aaf88420-46ba-4bb7-a335-15b0519024b9";
  const membershipId = "membership-usage-1";
  const workspaceOwnerBearer = await issueNativeApiTestBearer(organizationId);
  const tempDir = await fs.mkdtemp(path.join(os.tmpdir(), "planloop-capability-usage-runtime-"));
  const root = path.join(tempDir, "repo");
  const mappingsFile = path.join(tempDir, "mappings.json");
  const approvalsFile = path.join(tempDir, "approvals.json");
  await fs.mkdir(root);
  await fs.writeFile(path.join(root, "README.md"), "runtime usage fixture\n", "utf8");
  const canonicalRoot = await fs.realpath(root);
  const pathHash = createHash("sha256").update(canonicalRoot).digest("hex");
  const rootStats = statSync(canonicalRoot, { bigint: true });
  const mapping = {
    deviceId,
    workspaceId,
    logicalRepoId: repositoryId,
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
  await fs.writeFile(mappingsFile, JSON.stringify({ schemaVersion: 1, mappings: [mapping] }), "utf8");
  await fs.writeFile(approvalsFile, JSON.stringify({ schemaVersion: 1, approvals: [{
    deviceId,
    workspaceId,
    logicalRepoId: repositoryId,
    alias: mapping.alias,
    mappingFingerprint: computeMappingFingerprint(mapping),
    mappingUpdatedAt: mapping.updatedAt,
    approvedAt: "2026-07-19T00:00:01.000Z",
    approvalSource: "DEVICE_LOCAL_STARTUP_DECLARATION",
    approvalStatus: "APPROVED",
  }] }), "utf8");
  const devices = new InMemoryDeviceStore();
  await devices.saveDevice({ id: deviceId, organizationId, workspaceId, membershipId, publicKeyPem: "pem", status: "ACTIVE", lastHeartbeatAt: null });
  const store = new InMemoryControlPlaneStore();
  store.addMembership(membershipId);
  store.addRepository({ id: repositoryId, organizationId, workspaceId, logicalKey: "planloop", displayName: "PlanLoop", normalizedRemoteIdentity: null, status: "ACTIVE" });
  store.addMembershipRepositoryAssignment(membershipId, repositoryId);
  store.addDeviceRepositoryDeclaration(membershipId, repositoryId, workspaceId, deviceId, {
    canonicalAlias: mapping.alias,
    canonicalRepoPathHash: pathHash,
    locationRevision: mapping.locationRevision,
    registryRevision: mapping.registryRevision,
  });
  const human = { subject: actorUserId, normalizedIssuer: "https://idp.example", organizationId, membershipId, membershipActive: true, providerBindingId: "binding-usage-1", tenantClaimValue: null, claims: {} };
  const session = await createControlSession(human, { workspaceId, deviceId, membershipId, projectRef: "project_ref-usage-1" }, store, devices);
  await bindRepository(session.id, repositoryId, store);
  await setActiveGoal(session.id, "goal-usage-1", store);
  const issued = await issueReadonlyCapability(session.id, {}, store);

  const persistedEvents: Array<Record<string, unknown>> = [];
  // This sequential HTTP fixture models Prisma's query surface; it does not
  // claim to emulate PostgreSQL transaction locking or constraint behavior.
  const sessionCreatedAt = new Date(0);
  const usagePrisma = {
    $transaction: async (work: (tx: unknown) => Promise<unknown>) => await work(usagePrisma),
    $executeRaw: async (_query: TemplateStringsArray, ..._values: unknown[]) => 1,
    controlSession: {
      findUnique: async ({ where }: { where: { id: string } }) => where.id === session.id
        ? { createdAt: sessionCreatedAt }
        : null,
    },
    platformCapabilityUsageEvent: {
      create: async ({ data }: { data: Record<string, unknown> }) => {
        persistedEvents.push({ ...data });
        return { id: data.id, eventDigest: data.eventDigest, occurredAt: data.occurredAt };
      },
      findUnique: async ({ where }: { where: Record<string, unknown> }) => persistedEvents.find(row =>
        Object.entries(where).every(([field, value]) => row[field] === value),
      ) ?? null,
      count: async ({ where }: { where: Record<string, unknown> }) => {
        const occurredAt = where.occurredAt as { gte?: Date; lte?: Date } | undefined;
        return persistedEvents.filter(row => {
          if (row.organizationId !== where.organizationId || row.workspaceId !== where.workspaceId
            || row.sessionId !== where.sessionId) return false;
          const time = (row.occurredAt as Date).getTime();
          return time >= (occurredAt?.gte?.getTime() ?? Number.NEGATIVE_INFINITY)
            && time <= (occurredAt?.lte?.getTime() ?? Number.POSITIVE_INFINITY);
        }).length;
      },
      groupBy: async ({ by, where }: { by: string[]; where: Record<string, unknown> }) => {
        const occurredAt = where.occurredAt as { gte?: Date; lte?: Date } | undefined;
        const matching = persistedEvents.filter(row => {
          if (row.organizationId !== where.organizationId || row.workspaceId !== where.workspaceId) return false;
          if (where.source !== undefined && row.source !== where.source) return false;
          if (where.eventType !== undefined && row.eventType !== where.eventType) return false;
          if (where.result !== undefined && row.result !== where.result) return false;
          const time = (row.occurredAt as Date).getTime();
          return time >= (occurredAt?.gte?.getTime() ?? Number.NEGATIVE_INFINITY)
            && time <= (occurredAt?.lte?.getTime() ?? Number.POSITIVE_INFINITY);
        });
        const groups = new Map<string, { row: Record<string, unknown>; count: number; latest: Date }>();
        for (const row of matching) {
          const key = by.map(field => String(row[field])).join("\u0000");
          const current = groups.get(key);
          const time = row.occurredAt as Date;
          if (current) {
            current.count += 1;
            if (time > current.latest) current.latest = time;
          } else {
            groups.set(key, { row, count: 1, latest: time });
          }
        }
        return [...groups.values()].map(group => ({
          ...Object.fromEntries(by.map(field => [field, group.row[field]])),
          _count: { _all: group.count },
          _max: { occurredAt: group.latest },
        }));
      },
    },
  };
  const analytics = new PlatformCapabilityUsageAnalyticsService(usagePrisma as never, async () => true);
  const cloud = buildCloudApp({
    providerStore: new InMemoryProviderCandidateStore([]),
    deviceStore: devices,
    controlPlaneStore: store,
    platformCapabilityUsageAnalytics: analytics,
    nativeHumanAuth: createNativeApiTestRuntime(organizationId),
    resolveMembership: async () => ({ membershipActive: true, role: "workspace_owner", userId: NATIVE_API_TEST_USER_ID }),
  });
  const address = await cloud.listen({ host: "127.0.0.1", port: 0 });
  let mcpServer: import("node:http").Server | undefined;
  try {
    const url = typeof address === "string" ? address : `http://127.0.0.1:${address.port}`;
    const enablePolicyResponse = await fetch(`${url}/v1/workspaces/${workspaceId}/capability-policy`, {
      method: "PUT",
      headers: { authorization: `Bearer ${workspaceOwnerBearer}`, "content-type": "application/json" },
      body: JSON.stringify({
        organizationId,
        expectedRevision: 0,
        overrides: [{ capabilityId: "LOCAL_REPO_READONLY", effect: "ALLOW" }],
      }),
    });
    assert.equal(enablePolicyResponse.status, 200);
    assert.equal((await enablePolicyResponse.json()).revision, 1);

    const runtimeConfig = parseConfig([
      "--root", root,
      "--port", "8888",
      "--controlled",
      "--device-repo-mappings-file", mappingsFile,
      "--local-root-approvals-file", approvalsFile,
      "--control-plane-url", url,
      "--endpoint-identity", "endpoint_identity_usage_test",
    ]);
    const pluginMcpOAuth = resolvePluginMcpOAuth(
      { host: runtimeConfig.host, port: runtimeConfig.port },
      {
        MCP_PLUGIN_AUTH_MODE: "human_bearer",
        MCP_PUBLIC_ORIGIN: "https://mcp.example.test",
        MCP_PLUGIN_OAUTH_ISSUER: "https://login.example.test",
        MCP_PLUGIN_OAUTH_SCOPES: "openid profile",
      },
    );
    assert.ok(pluginMcpOAuth);
    const runtimeClient = new HttpControlPlaneClient(url, 10_000);
    const runtimeTraceEvents: Array<{ stage?: string; [key: string]: unknown }> = [];
    const runtimeTraceChannel = {
      write: (event: { stage?: string; [key: string]: unknown }) => { runtimeTraceEvents.push(event); },
      flush: async () => {},
      close: async () => {},
    };
    let exchangeCalls = 0;
    runtimeClient.exchangePluginHumanBearer = async (_bearer, endpointIdentity, repositoryAlias) => {
      exchangeCalls += 1;
      assert.equal(endpointIdentity, "endpoint_identity_usage_test");
      assert.equal(repositoryAlias, "planloop");
      const capabilityPolicyV2 = await store.readCapabilityPolicyV2ForSession(session.id, Date.now());
      return {
        exchangeVersion: 1,
        capabilityToken: issued.token,
        expiresAt: capabilityPolicyV2.expiresAt,
        capabilityPolicyV2,
      };
    };
    const mcp = createReadonlyApp(await createPolicyContext({ ...runtimeConfig, pluginMcpOAuth }), {
      controlPlaneClient: runtimeClient,
      traceChannel: runtimeTraceChannel,
    });
    mcpServer = await new Promise<import("node:http").Server>(resolve => {
      const server = mcp.listen(0, "127.0.0.1", () => resolve(server));
    });
    const mcpAddress = mcpServer.address();
    assert.ok(mcpAddress && typeof mcpAddress !== "string");
    const callReadFile = async (relativePath = "README.md") => await fetch(`http://127.0.0.1:${mcpAddress.port}/mcp`, {
      method: "POST",
      headers: {
        authorization: "Bearer runtime-usage-test-human-bearer",
        "x-planloop-repository-alias": "planloop",
        accept: "application/json, text/event-stream",
        "content-type": "application/json",
      },
      body: JSON.stringify({
        jsonrpc: "2.0",
        id: randomUUID(),
        method: "tools/call",
        params: { name: "read_file", arguments: { repository_alias: "planloop", relative_path: relativePath } },
      }),
    });
    const waitForPersistedEventCount = async (count: number): Promise<void> => {
      const deadline = Date.now() + 2_000;
      while (persistedEvents.length < count && Date.now() < deadline) {
        await new Promise(resolve => setTimeout(resolve, 10));
      }
      assert.equal(
        persistedEvents.length,
        count,
        `expected ${count} persisted usage events, received ${persistedEvents.length}; trace=${JSON.stringify(runtimeTraceEvents.filter(event => String(event.stage ?? "").startsWith("capability.usage") || event.stage === "tool.call.result"))}`,
      );
    };

    const usedResponse = await callReadFile();
    assert.equal(usedResponse.status, 200);
    assert.match(await usedResponse.text(), /runtime usage fixture/);
    await waitForPersistedEventCount(1);
    assert.equal(exchangeCalls, 1);

    const failedResponse = await callReadFile("missing-runtime-usage-fixture.md");
    assert.equal(failedResponse.status, 200);
    assert.match(await failedResponse.text(), /"isError":true/);
    await waitForPersistedEventCount(2);
    assert.equal(exchangeCalls, 2);

    const restrictPolicyResponse = await fetch(`${url}/v1/workspaces/${workspaceId}/capability-policy`, {
      method: "PUT",
      headers: { authorization: `Bearer ${workspaceOwnerBearer}`, "content-type": "application/json" },
      body: JSON.stringify({
        organizationId,
        expectedRevision: 1,
        overrides: [{ capabilityId: "LOCAL_REPO_READONLY", effect: "RESTRICT" }],
      }),
    });
    assert.equal(restrictPolicyResponse.status, 200);
    assert.equal((await restrictPolicyResponse.json()).revision, 2);
    const deniedResponse = await callReadFile();
    assert.equal(deniedResponse.status, 403);
    assert.deepEqual(await deniedResponse.json(), { error: "CAPABILITY_POLICY_DENIED" });
    await waitForPersistedEventCount(3);
    assert.equal(exchangeCalls, 3);

    const recommendations = await analytics.recommendWorkspaceCapabilities({
      organizationId,
      workspaceId,
      actorUserId,
      requestId: randomUUID(),
      enabledCapabilityIds: [],
    });
    assert.deepEqual(recommendations.recommendations, []);

    const report = await analytics.readWorkspaceAnalytics({
      organizationId,
      workspaceId,
      windowDays: 7,
      now: Date.now() + 2_000,
    });
    assert.deepEqual(report.totals, { used: 0, succeeded: 0, failed: 0, unmetDemand: 0, recommended: 0 });
    assert.deepEqual(report.runtimeReportedUnverified.totals, { used: 2, succeeded: 1, failed: 1, unmetDemand: 1 });
    assert.deepEqual(runtimeTraceEvents
      .filter(event => event.stage === "capability.usage.result")
      .map(event => ({ status: event.http_status, error: event.error_code })), [
      { status: 201, error: null },
      { status: 201, error: null },
      { status: 201, error: null },
    ]);
    assert.deepEqual(persistedEvents.map(row => [row.eventType, row.result, row.source]), [
      ["USED", "SUCCEEDED", "PLANLOOP_MCP_RUNTIME"],
      ["USED", "FAILED", "PLANLOOP_MCP_RUNTIME"],
      ["UNMET_DEMAND", "DENIED", "PLANLOOP_MCP_RUNTIME"],
    ]);
  } finally {
    if (mcpServer) await new Promise<void>(resolve => mcpServer?.close(() => resolve()));
    await cloud.close();
    await fs.rm(tempDir, { recursive: true, force: true });
  }
});
