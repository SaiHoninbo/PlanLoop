import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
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

const authority = {
  snapshotVersion: 1 as const,
  sessionId: "session-1",
  workspaceId: "workspace-1",
  deviceId: "device-1",
  repositoryId: "repo-1",
  activeGoalRef: "goal-1",
  authorityRevision: 3,
  scope: ["readonly_filesystem"] as const,
  expiresAt: "2099-07-19T00:05:00.000Z",
};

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

test("real Cloud HTTP introspection reaches HttpControlPlaneClient", async () => {
  const membershipId = "membership-1";
  const devices = new InMemoryDeviceStore();
  await devices.saveDevice({ id: "device-1", organizationId: "org-1", workspaceId: "workspace-1", membershipId, publicKeyPem: "pem", status: "ACTIVE", lastHeartbeatAt: null });
  const store = new InMemoryControlPlaneStore();
  store.addMembership(membershipId);
  store.addRepository({ id: "repo-1", organizationId: "org-1", workspaceId: "workspace-1", logicalKey: "planloop", displayName: "PlanLoop", normalizedRemoteIdentity: null, status: "ACTIVE" });
  store.addMembershipRepositoryAssignment(membershipId, "repo-1");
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
    const client = new HttpControlPlaneClient(url, 1000);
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
    await fs.writeFile(path.join(root, "README.md"), "bound\n", "utf8");
    await fs.writeFile(mappings, JSON.stringify({ schemaVersion: 1, mappings: [{
      deviceId: "device-1",
      workspaceId: "workspace-1",
      logicalRepoId: "repo-1",
      alias: "planloop",
      absolutePath: root,
      status: "ACTIVE",
      updatedAt: "2026-07-19T00:00:00.000Z",
    }] }), "utf8");

    const devices = new InMemoryDeviceStore();
    await devices.saveDevice({ id: "device-1", organizationId: "org-1", workspaceId: "workspace-1", membershipId, publicKeyPem: "pem", status: "ACTIVE", lastHeartbeatAt: null });
    const store = new InMemoryControlPlaneStore();
    store.addMembership(membershipId);
    store.addRepository({ id: "repo-1", organizationId: "org-1", workspaceId: "workspace-1", logicalKey: "planloop", displayName: "PlanLoop", normalizedRemoteIdentity: null, status: "ACTIVE" });
    store.addMembershipRepositoryAssignment(membershipId, "repo-1");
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
