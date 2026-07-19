import { describe, expect, it } from "vitest";
import {
  bindRepository,
  closeControlSession,
  createControlSession,
  InMemoryControlPlaneStore,
  introspectReadonlyCapability,
  issueReadonlyCapability,
  setActiveGoal,
} from "../src/controlPlaneService.js";
import { InMemoryDeviceStore } from "../src/deviceService.js";
import { buildCloudApp } from "../src/app.js";
import { InMemoryProviderCandidateStore } from "../src/providerBinding.js";

const human = {
  subject: "user-1",
  normalizedIssuer: "https://idp.example",
  organizationId: "org-1",
  providerBindingId: "binding-1",
  tenantClaimValue: null,
  claims: {},
};

describe("control-session authority", () => {
  it("requires repository and goal before issuing a readonly capability", async () => {
    const devices = new InMemoryDeviceStore();
    await devices.saveDevice({
      id: "device-1",
      organizationId: "org-1",
      workspaceId: "workspace-1",
      publicKeyPem: "pem",
      status: "ACTIVE",
      lastHeartbeatAt: null,
    });
    const store = new InMemoryControlPlaneStore();
    store.addRepository({
      id: "repo-1",
      organizationId: "org-1",
      workspaceId: "workspace-1",
      logicalKey: "planloop",
      displayName: "PlanLoop",
      normalizedRemoteIdentity: "github.com/SaiHoninbo/PlanLoop",
      status: "ACTIVE",
    });

    const session = await createControlSession(human, { workspaceId: "workspace-1", deviceId: "device-1", projectRef: "project_ref-01" }, store, devices);
    await expect(issueReadonlyCapability(session.id, {}, store)).rejects.toMatchObject({ code: "REPOSITORY_SELECTION_REQUIRED" });

    await bindRepository(session.id, "repo-1", store);
    await expect(issueReadonlyCapability(session.id, {}, store)).rejects.toMatchObject({ code: "ACTIVE_GOAL_REQUIRED" });

    await setActiveGoal(session.id, "PL_CONTROL_PLANE_G1", store);
    const issued = await issueReadonlyCapability(session.id, { ttlSeconds: 60 }, store, Date.parse("2026-07-19T00:00:00.000Z"));
    expect(issued.token).toEqual(expect.any(String));
    expect("tokenHash" in issued).toBe(false);

    const snapshot = await introspectReadonlyCapability(issued.token, store, Date.parse("2026-07-19T00:00:01.000Z"));
    expect(snapshot).toMatchObject({
      sessionId: session.id,
      workspaceId: "workspace-1",
      deviceId: "device-1",
      repositoryId: "repo-1",
      activeGoalRef: "PL_CONTROL_PLANE_G1",
      authorityRevision: 3,
      scope: ["readonly_filesystem"],
    });
  });

  it("invalidates old capability authority after goal change and close", async () => {
    const store = new InMemoryControlPlaneStore();
    store.addRepository({ id: "repo-1", organizationId: "org-1", workspaceId: "workspace-1", logicalKey: "planloop", displayName: "PlanLoop", normalizedRemoteIdentity: null, status: "ACTIVE" });
    const devices = new InMemoryDeviceStore();
    await devices.saveDevice({ id: "device-1", organizationId: "org-1", workspaceId: "workspace-1", publicKeyPem: "pem", status: "ACTIVE", lastHeartbeatAt: null });
    const session = await createControlSession(human, { workspaceId: "workspace-1", deviceId: "device-1", projectRef: "project_ref-01" }, store, devices);
    await bindRepository(session.id, "repo-1", store);
    await setActiveGoal(session.id, "goal-1", store);
    const issued = await issueReadonlyCapability(session.id, {}, store);

    await setActiveGoal(session.id, "goal-2", store);
    await expect(introspectReadonlyCapability(issued.token, store)).rejects.toMatchObject({ code: "CAPABILITY_STALE" });

    const replacement = await issueReadonlyCapability(session.id, {}, store);
    await closeControlSession(session.id, store);
    await expect(introspectReadonlyCapability(replacement.token, store)).rejects.toMatchObject({ code: "SESSION_NOT_ACTIVE" });
  });

  it("exposes only bounded authority on capability introspection", async () => {
    const store = new InMemoryControlPlaneStore();
    store.addRepository({ id: "repo-1", organizationId: "org-1", workspaceId: "workspace-1", logicalKey: "planloop", displayName: "PlanLoop", normalizedRemoteIdentity: null, status: "ACTIVE" });
    const devices = new InMemoryDeviceStore();
    await devices.saveDevice({ id: "device-1", organizationId: "org-1", workspaceId: "workspace-1", publicKeyPem: "pem", status: "ACTIVE", lastHeartbeatAt: null });
    const session = await createControlSession(human, { workspaceId: "workspace-1", deviceId: "device-1", projectRef: "project_ref-01" }, store, devices);
    await bindRepository(session.id, "repo-1", store);
    await setActiveGoal(session.id, "goal-1", store);
    const issued = await issueReadonlyCapability(session.id, {}, store);
    const app = buildCloudApp({
      providerStore: new InMemoryProviderCandidateStore([]),
      deviceStore: devices,
      controlPlaneStore: store,
      resolveMembership: async () => ({ membershipActive: true, role: "workspace_owner" }),
    });

    const response = await app.inject({
      method: "POST",
      url: "/v1/control-capabilities/introspect",
      headers: { authorization: `Bearer ${issued.token}` },
      payload: {},
    });
    expect(response.statusCode).toBe(200);
    const body = response.json();
    expect(body).toMatchObject({ sessionId: session.id, repositoryId: "repo-1", scope: ["readonly_filesystem"] });
    expect(body.token).toBeUndefined();
    expect(body.tokenHash).toBeUndefined();
    await app.close();
  });
});
