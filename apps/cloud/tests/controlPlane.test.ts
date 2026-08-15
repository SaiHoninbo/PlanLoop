import { describe, expect, it } from "vitest";
import {
  bindRepository,
  closeControlSession,
  createControlSession,
  exchangeCloudflareAccessAssertion,
  InMemoryControlPlaneStore,
  introspectReadonlyCapability,
  issueReadonlyCapability,
  revokeReadonlyCapability,
  setActiveGoal,
} from "../src/controlPlaneService.js";
import { InMemoryDeviceStore } from "../src/deviceService.js";
import { buildCloudApp } from "../src/app.js";
import { InMemoryProviderCandidateStore } from "../src/providerBinding.js";

const human = {
  subject: "user-1",
  normalizedIssuer: "https://idp.example",
  organizationId: "org-1",
  membershipId: "membership-1",
  membershipActive: true,
  providerBindingId: "binding-1",
  tenantClaimValue: null,
  claims: {},
};

const authorityNow = Date.parse("2026-07-19T00:00:00.000Z");

class DeviceStatusControlPlaneStore extends InMemoryControlPlaneStore {
  constructor(private readonly devices: InMemoryDeviceStore) {
    super();
  }

  override async isDeviceActive(deviceId: string, workspaceId: string): Promise<boolean> {
    const device = await this.devices.getDevice(deviceId);
    return device?.workspaceId === workspaceId && device.status === "ACTIVE";
  }
}

async function issueCapabilityFixture(
  store: InMemoryControlPlaneStore = new InMemoryControlPlaneStore(),
  devices = new InMemoryDeviceStore(),
) {
  await devices.saveDevice({
    id: "device-1",
    organizationId: "org-1",
    workspaceId: "workspace-1",
    membershipId: "membership-1",
    publicKeyPem: "pem",
    status: "ACTIVE",
    lastHeartbeatAt: null,
  });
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

  const session = await createControlSession(
    human,
    { workspaceId: "workspace-1", deviceId: "device-1", membershipId: "membership-1", projectRef: "project_ref-01" },
    store,
    devices,
    authorityNow,
  );
  await bindRepository(session.id, "repo-1", store, authorityNow);
  await setActiveGoal(session.id, "goal-1", store, authorityNow);
  const issued = await issueReadonlyCapability(session.id, { ttlSeconds: 60 }, store, authorityNow);
  return { devices, issued, session, store };
}

describe("control-session authority", () => {
  it("exchanges a Cloudflare-bound assertion context only for one active endpoint session", async () => {
    const devices = new InMemoryDeviceStore();
    const store = new InMemoryControlPlaneStore();
    await devices.saveDevice({ id: "device-1", organizationId: "org-1", workspaceId: "workspace-1", membershipId: "membership-1", publicKeyPem: "pem", status: "ACTIVE", lastHeartbeatAt: null });
    await devices.registerEndpointAtomically({ deviceId: "device-1", organizationId: "org-1", workspaceId: "workspace-1", endpointIdentity: "endpoint_identity_123456" });
    store.addMembership("membership-1");
    store.addRepository({ id: "repo-1", organizationId: "org-1", workspaceId: "workspace-1", logicalKey: "planloop", displayName: "PlanLoop", normalizedRemoteIdentity: null, status: "ACTIVE" });
    store.addMembershipRepositoryAssignment("membership-1", "repo-1");
    const session = await createControlSession(human, { workspaceId: "workspace-1", deviceId: "device-1", membershipId: "membership-1", projectRef: "project_ref-01" }, store, devices);
    await bindRepository(session.id, "repo-1", store);
    await setActiveGoal(session.id, "goal-1", store);

    const exchanged = await exchangeCloudflareAccessAssertion(
      human,
      "endpoint_identity_123456",
      devices,
      store,
      async () => ({ membershipActive: true, membershipId: "membership-1" }),
      authorityNow,
    );
    expect(exchanged.exchangeVersion).toBe(1);
    expect(exchanged.capabilityToken).toEqual(expect.any(String));
    await expect(introspectReadonlyCapability(exchanged.capabilityToken, store, authorityNow + 1)).resolves.toMatchObject({ sessionId: session.id, deviceId: "device-1", repositoryId: "repo-1" });

    await devices.saveDevice({ ...(await devices.getDevice("device-1"))!, status: "INACTIVE" });
    await expect(exchangeCloudflareAccessAssertion(human, "endpoint_identity_123456", devices, store, async () => ({ membershipActive: true, membershipId: "membership-1" }))).rejects.toMatchObject({ code: "DEVICE_NOT_ACTIVE" });
  });

  it("fails closed for unknown, revoked, ambiguous, and mismatched exchange bindings", async () => {
    const devices = new InMemoryDeviceStore();
    const store = new InMemoryControlPlaneStore();
    await devices.saveDevice({ id: "device-1", organizationId: "org-1", workspaceId: "workspace-1", membershipId: "membership-1", publicKeyPem: "pem", status: "ACTIVE", lastHeartbeatAt: null });
    store.addMembership("membership-1");
    store.addRepository({ id: "repo-1", organizationId: "org-1", workspaceId: "workspace-1", logicalKey: "planloop", displayName: "PlanLoop", normalizedRemoteIdentity: null, status: "ACTIVE" });
    store.addMembershipRepositoryAssignment("membership-1", "repo-1");
    await expect(exchangeCloudflareAccessAssertion(human, "endpoint_identity_123456", devices, store, async () => ({ membershipActive: true, membershipId: "membership-1" }))).rejects.toMatchObject({ code: "ENDPOINT_NOT_FOUND" });
    await devices.registerEndpointAtomically({ deviceId: "device-1", organizationId: "org-1", workspaceId: "workspace-1", endpointIdentity: "endpoint_identity_123456" });
    await devices.revokeDeviceAtomically({ deviceId: "device-1", organizationId: "org-1", workspaceId: "workspace-1", actorUserId: "admin", reason: "test" });
    await expect(exchangeCloudflareAccessAssertion(human, "endpoint_identity_123456", devices, store, async () => ({ membershipActive: true, membershipId: "membership-1" }))).rejects.toMatchObject({ code: "ENDPOINT_REVOKED" });
  });

  it("fails closed for ambiguous endpoints, zero active sessions, and multiple active sessions", async () => {
    class AmbiguousEndpointStore extends InMemoryDeviceStore {
      override async findEndpointRegistrationsByIdentity(endpointIdentity: string) {
        return [
          { deviceId: "device-1", endpointIdentity, status: "ACTIVE" as const, revokedAt: null },
          { deviceId: "device-2", endpointIdentity, status: "ACTIVE" as const, revokedAt: null },
        ];
      }
    }

    const ambiguousDevices = new AmbiguousEndpointStore();
    const ambiguousStore = new InMemoryControlPlaneStore();
    await ambiguousDevices.saveDevice({ id: "device-1", organizationId: "org-1", workspaceId: "workspace-1", membershipId: "membership-1", publicKeyPem: "pem", status: "ACTIVE", lastHeartbeatAt: null });
    await expect(exchangeCloudflareAccessAssertion(human, "endpoint_identity_123456", ambiguousDevices, ambiguousStore, async () => ({ membershipActive: true, membershipId: "membership-1" }))).rejects.toMatchObject({ code: "ENDPOINT_AMBIGUOUS" });

    const devices = new InMemoryDeviceStore();
    const store = new InMemoryControlPlaneStore();
    await devices.saveDevice({ id: "device-1", organizationId: "org-1", workspaceId: "workspace-1", membershipId: "membership-1", publicKeyPem: "pem", status: "ACTIVE", lastHeartbeatAt: null });
    await devices.registerEndpointAtomically({ deviceId: "device-1", organizationId: "org-1", workspaceId: "workspace-1", endpointIdentity: "endpoint_identity_123456" });
    store.addMembership("membership-1");
    store.addRepository({ id: "repo-1", organizationId: "org-1", workspaceId: "workspace-1", logicalKey: "planloop", displayName: "PlanLoop", normalizedRemoteIdentity: null, status: "ACTIVE" });
    store.addMembershipRepositoryAssignment("membership-1", "repo-1");
    await expect(exchangeCloudflareAccessAssertion(human, "endpoint_identity_123456", devices, store, async () => ({ membershipActive: true, membershipId: "membership-1" }))).rejects.toMatchObject({ code: "CONTROL_SESSION_NOT_FOUND" });

    const first = await createControlSession(human, { workspaceId: "workspace-1", deviceId: "device-1", membershipId: "membership-1", projectRef: "project_ref-01" }, store, devices);
    await bindRepository(first.id, "repo-1", store);
    await setActiveGoal(first.id, "goal-1", store);
    const second = await createControlSession(human, { workspaceId: "workspace-1", deviceId: "device-1", membershipId: "membership-1", projectRef: "project_ref-02" }, store, devices);
    await bindRepository(second.id, "repo-1", store);
    await setActiveGoal(second.id, "goal-2", store);
    await expect(exchangeCloudflareAccessAssertion(human, "endpoint_identity_123456", devices, store, async () => ({ membershipActive: true, membershipId: "membership-1" }))).rejects.toMatchObject({ code: "CONTROL_SESSION_AMBIGUOUS" });
  });

  it("requires repository and goal before issuing a readonly capability", async () => {
    const devices = new InMemoryDeviceStore();
    await devices.saveDevice({
      id: "device-1",
      organizationId: "org-1",
      workspaceId: "workspace-1",
      membershipId: "membership-1",
      publicKeyPem: "pem",
      status: "ACTIVE",
      lastHeartbeatAt: null,
    });
    const store = new InMemoryControlPlaneStore();
    store.addMembership("membership-1");
    store.addRepository({
      id: "repo-1",
      organizationId: "org-1",
      workspaceId: "workspace-1",
      logicalKey: "planloop",
      displayName: "PlanLoop",
      normalizedRemoteIdentity: "github.com/SaiHoninbo/PlanLoop",
      status: "ACTIVE",
    });
    store.addMembershipRepositoryAssignment("membership-1", "repo-1");

    const session = await createControlSession(human, { workspaceId: "workspace-1", deviceId: "device-1", membershipId: "membership-1", projectRef: "project_ref-01" }, store, devices);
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
    store.addMembership("membership-1");
    store.addRepository({ id: "repo-1", organizationId: "org-1", workspaceId: "workspace-1", logicalKey: "planloop", displayName: "PlanLoop", normalizedRemoteIdentity: null, status: "ACTIVE" });
    store.addMembershipRepositoryAssignment("membership-1", "repo-1");
    const devices = new InMemoryDeviceStore();
    await devices.saveDevice({ id: "device-1", organizationId: "org-1", workspaceId: "workspace-1", membershipId: "membership-1", publicKeyPem: "pem", status: "ACTIVE", lastHeartbeatAt: null });
    const session = await createControlSession(human, { workspaceId: "workspace-1", deviceId: "device-1", membershipId: "membership-1", projectRef: "project_ref-01" }, store, devices);
    await bindRepository(session.id, "repo-1", store);
    await setActiveGoal(session.id, "goal-1", store);
    const issued = await issueReadonlyCapability(session.id, {}, store);

    await setActiveGoal(session.id, "goal-2", store);
    await expect(introspectReadonlyCapability(issued.token, store)).rejects.toMatchObject({ code: "CAPABILITY_STALE" });

    const replacement = await issueReadonlyCapability(session.id, {}, store);
    await closeControlSession(session.id, store);
    await expect(introspectReadonlyCapability(replacement.token, store)).rejects.toMatchObject({ code: "SESSION_NOT_ACTIVE" });
  });

  it("rejects an expired readonly capability", async () => {
    const { session, store } = await issueCapabilityFixture();

    const shortLived = await issueReadonlyCapability(session.id, { ttlSeconds: 1 }, store, authorityNow);
    await expect(introspectReadonlyCapability(shortLived.token, store, authorityNow + 1_000)).rejects.toMatchObject({ code: "CAPABILITY_EXPIRED" });
  });

  it("rejects a revoked readonly capability", async () => {
    const { issued, store } = await issueCapabilityFixture();

    await revokeReadonlyCapability(issued.capabilityId, store, authorityNow + 1_000);
    await expect(introspectReadonlyCapability(issued.token, store, authorityNow + 2_000)).rejects.toMatchObject({ code: "CAPABILITY_REVOKED" });
  });

  it("rejects authority when the bound device becomes inactive", async () => {
    const devices = new InMemoryDeviceStore();
    const store = new DeviceStatusControlPlaneStore(devices);
    const { issued } = await issueCapabilityFixture(store, devices);
    const device = await devices.getDevice("device-1");
    await devices.saveDevice({ ...device!, status: "INACTIVE" });

    await expect(introspectReadonlyCapability(issued.token, store, authorityNow + 1_000)).rejects.toMatchObject({ code: "DEVICE_NOT_ACTIVE" });
  });

  it("rejects authority when the bound repository becomes inactive", async () => {
    const { issued, store } = await issueCapabilityFixture();
    store.addRepository({
      id: "repo-1",
      organizationId: "org-1",
      workspaceId: "workspace-1",
      logicalKey: "planloop",
      displayName: "PlanLoop",
      normalizedRemoteIdentity: null,
      status: "INACTIVE",
    });

    await expect(introspectReadonlyCapability(issued.token, store, authorityNow + 1_000)).rejects.toMatchObject({ code: "REPOSITORY_NOT_ACTIVE" });
  });

  it("rejects authority when the bound membership is inactive", async () => {
    const { issued, store } = await issueCapabilityFixture();
    store.setMembershipStatus("membership-1", "SUSPENDED");

    await expect(introspectReadonlyCapability(issued.token, store, authorityNow + 1_000)).rejects.toMatchObject({ code: "MEMBERSHIP_AUTHORITY_INVALID" });
  });

  it("exposes only bounded authority on capability introspection", async () => {
    const store = new InMemoryControlPlaneStore();
    store.addMembership("membership-1");
    store.addRepository({ id: "repo-1", organizationId: "org-1", workspaceId: "workspace-1", logicalKey: "planloop", displayName: "PlanLoop", normalizedRemoteIdentity: null, status: "ACTIVE" });
    store.addMembershipRepositoryAssignment("membership-1", "repo-1");
    const devices = new InMemoryDeviceStore();
    await devices.saveDevice({ id: "device-1", organizationId: "org-1", workspaceId: "workspace-1", membershipId: "membership-1", publicKeyPem: "pem", status: "ACTIVE", lastHeartbeatAt: null });
    const session = await createControlSession(human, { workspaceId: "workspace-1", deviceId: "device-1", membershipId: "membership-1", projectRef: "project_ref-01" }, store, devices);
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
