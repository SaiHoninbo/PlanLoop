import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { createHash } from "node:crypto";
import { statSync } from "node:fs";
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
import { HttpControlPlaneClient } from "../src/controlPlaneClient.js";
import { parseConfig } from "../src/config.js";
import { createPolicyContext } from "../src/policy.js";
import { createReadonlyApp } from "../src/index.js";
import { computeMappingFingerprint } from "../src/localRootApprovals.js";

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
