import { describe, expect, it } from "vitest";
import {
  bindRepository,
  closeControlSession,
  createControlSession,
  InMemoryControlPlaneStore,
  initializeProjectRef,
  introspectReadonlyCapability,
  issueReadonlyCapability,
  setActiveGoal,
} from "../src/controlPlaneService.js";
import { InMemoryDeviceStore } from "../src/deviceService.js";

const human = {
  subject: "user-1",
  normalizedIssuer: "https://idp.example",
  organizationId: "org-1",
  membershipId: "membership-1",
  membershipActive: true,
  providerBindingId: "binding-1",
  tenantClaimValue: null,
  claims: {},
  userId: "user-1",
};

async function devices(): Promise<InMemoryDeviceStore> {
  const store = new InMemoryDeviceStore();
  await store.saveDevice({
    id: "device-1",
    organizationId: "org-1",
    workspaceId: "workspace-1",
    membershipId: "membership-1",
    publicKeyPem: "pem",
    status: "ACTIVE",
    lastHeartbeatAt: null,
  });
  return store;
}

describe("S2A project identity and mutation audit", () => {
  it("requires a valid projectRef for new sessions and audits creation", async () => {
    const deviceStore = await devices();
    const store = new InMemoryControlPlaneStore();
    store.addMembership("membership-1");

    await expect(createControlSession(human, {
      workspaceId: "workspace-1",
      deviceId: "device-1",
      membershipId: "membership-1",
      projectRef: "https://invalid.example",
    }, store, deviceStore)).rejects.toMatchObject({ code: "INVALID_PROJECT_REF" });

    const session = await createControlSession(human, {
      workspaceId: "workspace-1",
      deviceId: "device-1",
      membershipId: "membership-1",
      projectRef: "project_ref-01",
    }, store, deviceStore);
    expect(session.projectRef).toBe("project_ref-01");
    expect(store.getAuditEvents()).toContainEqual(expect.objectContaining({
      action: "CONTROL_SESSION_CREATED",
      actorUserId: "user-1",
    }));
  });

  it("initializes a legacy null projectRef session exactly once with atomic authority changes", async () => {
    const deviceStore = await devices();
    const store = new InMemoryControlPlaneStore();
    store.addMembership("membership-1");
    store.addLegacySession({
      id: "session-legacy",
      organizationId: "org-1",
      workspaceId: "workspace-1",
      deviceId: "device-1",
      membershipId: "membership-1",
      projectRef: null,
      repositoryId: "repo-1",
      activeGoalRef: "goal-1",
      authorityRevision: 3,
      status: "ACTIVE",
      createdByUserId: "user-1",
      closedAt: null,
    });
    store.addRepository({
      id: "repo-1",
      organizationId: "org-1",
      workspaceId: "workspace-1",
      logicalKey: "planloop",
      displayName: "PlanLoop",
      normalizedRemoteIdentity: null,
      status: "ACTIVE",
    });
    store.addMembershipRepositoryAssignment("membership-1", "repo-1");
    store.addDeviceRepositoryDeclaration("membership-1", "repo-1", "workspace-1", "device-1");
    const issued = await issueReadonlyCapability("session-legacy", {}, store);

    const initialized = await initializeProjectRef("session-legacy", "project_ref-01", "user-1", store);
    expect(initialized.projectRef).toBe("project_ref-01");
    expect(initialized.authorityRevision).toBe(4);
    await expect(initializeProjectRef("session-legacy", "project_ref-02", "user-1", store)).rejects.toMatchObject({ code: "PROJECT_REF_IMMUTABLE" });
    await expect(introspectReadonlyCapability(issued.token, store)).rejects.toMatchObject({ code: "CAPABILITY_STALE" });
    expect(store.getAuditEvents()).toContainEqual(expect.objectContaining({
      action: "CONTROL_SESSION_PROJECT_INITIALIZED",
      actorUserId: "user-1",
    }));
  });

  it("allows only one concurrent legacy projectRef initialization", async () => {
    const store = new InMemoryControlPlaneStore();
    store.addMembership("membership-1");
    store.addLegacySession({
      id: "session-concurrent",
      organizationId: "org-1",
      workspaceId: "workspace-1",
      deviceId: "device-1",
      membershipId: "membership-1",
      projectRef: null,
      repositoryId: null,
      activeGoalRef: null,
      authorityRevision: 1,
      status: "ACTIVE",
      createdByUserId: "user-1",
      closedAt: null,
    });

    const results = await Promise.allSettled([
      initializeProjectRef("session-concurrent", "project_ref-a", "user-1", store),
      initializeProjectRef("session-concurrent", "project_ref-b", "user-1", store),
    ]);
    expect(results.filter(result => result.status === "fulfilled")).toHaveLength(1);
    expect(results.filter(result => result.status === "rejected")).toHaveLength(1);
  });

  it("audits repository, goal, and close mutations with actor identity", async () => {
    const deviceStore = await devices();
    const store = new InMemoryControlPlaneStore();
    store.addMembership("membership-1");
    store.addRepository({
      id: "repo-1",
      organizationId: "org-1",
      workspaceId: "workspace-1",
      logicalKey: "planloop",
      displayName: "PlanLoop",
      normalizedRemoteIdentity: null,
      status: "ACTIVE",
    });
    store.addMembershipRepositoryAssignment("membership-1", "repo-1");
    store.addDeviceRepositoryDeclaration("membership-1", "repo-1", "workspace-1", "device-1");
    const session = await createControlSession(human, {
      workspaceId: "workspace-1",
      deviceId: "device-1",
      membershipId: "membership-1",
      projectRef: "project_ref-01",
    }, store, deviceStore);
    await bindRepository(session.id, "repo-1", store, Date.now(), "user-1");
    await setActiveGoal(session.id, "goal-1", store, Date.now(), "user-1");
    await closeControlSession(session.id, store, Date.now(), "user-1");

    expect(store.getAuditEvents().filter(event => event.actorUserId === "user-1").map(event => event.action)).toEqual([
      "CONTROL_SESSION_CREATED",
      "CONTROL_SESSION_REPOSITORY_BOUND",
      "CONTROL_SESSION_GOAL_SET",
      "CONTROL_SESSION_CLOSED",
    ]);
  });
});
