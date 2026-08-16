import { describe, expect, it, vi } from "vitest";
import { buildCloudApp } from "../src/app.js";
import { InMemoryDeviceStore } from "../src/deviceService.js";
import { InMemoryProviderCandidateStore } from "../src/providerBinding.js";
import {
  InMemoryControlPlaneStore,
  introspectReadonlyCapability,
  issueVideoCapability,
} from "../src/controlPlaneService.js";
import { VideoCapabilityService } from "../src/video/videoCapabilityService.js";
import { createVideoAccessPolicy, InMemoryVideoRequestLedger } from "../src/video/videoAccessPolicy.js";

function fixture() {
  const store = new InMemoryControlPlaneStore();
  store.addRepository({ id: "repo-1", organizationId: "org-1", workspaceId: "workspace-1", logicalKey: "planloop", displayName: "PlanLoop", normalizedRemoteIdentity: null, status: "ACTIVE" });
  store.addMembership("membership-1");
  store.addMembershipRepositoryAssignment("membership-1", "repo-1");
  store.addDeviceRepositoryDeclaration("membership-1", "repo-1", "workspace-1", "device-1");
  store.setOrganizationStatus("org-1", true);
  store.setWorkspaceStatus("workspace-1", true);
  store.setDeviceStatus("device-1", "ACTIVE");
  store.addLegacySession({ id: "session-1", organizationId: "org-1", workspaceId: "workspace-1", deviceId: "device-1", membershipId: "membership-1", projectRef: null, repositoryId: "repo-1", activeGoalRef: "goal-ref-1", currentGoalRepoBindingId: "binding-1", authorityRevision: 4, status: "ACTIVE", createdByUserId: null, closedAt: null });
  store.addVideoGoalAuthority("session-1", { bindingId: "binding-1", organizationId: "org-1", workspaceId: "workspace-1", repositoryId: "repo-1", goalId: "goal-1", goalVersionId: "goal-version-1", activeGoalRef: "goal-ref-1", authorityRevision: 4, goalActive: true, goalVersionActive: true, goalRefMatches: true });
  return store;
}

describe("video capability authority", () => {
  it("issues and introspects a formal video capability without a desktop lease", async () => {
    const store = fixture();
    const issued = await issueVideoCapability({ organizationId: "org-1", sessionId: "session-1", workspaceId: "workspace-1", deviceId: "device-1", membershipId: "membership-1", repositoryId: "repo-1", goalRepoBindingId: "binding-1", goalId: "goal-1", goalVersionId: "goal-version-1", activeGoalRef: "goal-ref-1", authorityRevision: 4, ttlSeconds: 60 }, store, 1_000);
    const snapshot = await store.introspectVideoCapability((await import("../src/controlPlaneService.js")).hashReadonlyCapabilityToken(issued.token), 1_000);
    expect(snapshot.scope).toEqual(["video_understanding"]);
    expect(snapshot.goalRepoBindingId).toBe("binding-1");
    await expect(introspectReadonlyCapability(issued.token, store, 1_000)).rejects.toThrow("capability is invalid");
  });

  it("fails closed for inactive Goal authority and stale revision", async () => {
    const store = fixture();
    store.addVideoGoalAuthority("session-1", { bindingId: "binding-1", organizationId: "org-1", workspaceId: "workspace-1", repositoryId: "repo-1", goalId: "goal-1", goalVersionId: "goal-version-1", activeGoalRef: "goal-ref-1", authorityRevision: 4, goalActive: false, goalVersionActive: true, goalRefMatches: true });
    await expect(issueVideoCapability({ organizationId: "org-1", sessionId: "session-1", workspaceId: "workspace-1", deviceId: "device-1", membershipId: "membership-1", repositoryId: "repo-1", goalRepoBindingId: "binding-1", goalId: "goal-1", goalVersionId: "goal-version-1", activeGoalRef: "goal-ref-1", authorityRevision: 4 }, store, 1_000)).rejects.toThrow("formal video Goal authority is invalid");
  });

  it("rejects ambiguous sessions, expiry, revocation, and inactive devices", async () => {
    const ambiguous = fixture();
    ambiguous.addLegacySession({ id: "session-2", organizationId: "org-1", workspaceId: "workspace-1", deviceId: "device-1", membershipId: "membership-1", projectRef: null, repositoryId: "repo-1", activeGoalRef: "goal-ref-1", currentGoalRepoBindingId: "binding-1", authorityRevision: 4, status: "ACTIVE", createdByUserId: null, closedAt: null });
    await expect(issueVideoCapability({ organizationId: "org-1", sessionId: "session-1", workspaceId: "workspace-1", deviceId: "device-1", membershipId: "membership-1", repositoryId: "repo-1", goalRepoBindingId: "binding-1", goalId: "goal-1", goalVersionId: "goal-version-1", activeGoalRef: "goal-ref-1", authorityRevision: 4 }, ambiguous, 1_000)).rejects.toThrow("video authority does not resolve to one active control session");

    const expired = fixture();
    const issued = await issueVideoCapability({ organizationId: "org-1", sessionId: "session-1", workspaceId: "workspace-1", deviceId: "device-1", membershipId: "membership-1", repositoryId: "repo-1", goalRepoBindingId: "binding-1", goalId: "goal-1", goalVersionId: "goal-version-1", activeGoalRef: "goal-ref-1", authorityRevision: 4, ttlSeconds: 1 }, expired, 1_000);
    await expect(expired.introspectVideoCapability((await import("../src/controlPlaneService.js")).hashReadonlyCapabilityToken(issued.token), 2_001)).rejects.toThrow("capability has expired");
    await expired.revokeVideoCapability(issued.capabilityId, 1_000);
    await expect(expired.introspectVideoCapability((await import("../src/controlPlaneService.js")).hashReadonlyCapabilityToken(issued.token), 1_000)).rejects.toThrow("capability has been revoked");

    const inactive = fixture();
    inactive.setDeviceStatus("device-1", "INACTIVE");
    await expect(issueVideoCapability({ organizationId: "org-1", sessionId: "session-1", workspaceId: "workspace-1", deviceId: "device-1", membershipId: "membership-1", repositoryId: "repo-1", goalRepoBindingId: "binding-1", goalId: "goal-1", goalVersionId: "goal-version-1", activeGoalRef: "goal-ref-1", authorityRevision: 4 }, inactive, 1_000)).rejects.toThrow("video authority is inactive");
  });

  it("requires one capability credential and denies replay before service invocation", async () => {
    const store = fixture();
    const capability = new VideoCapabilityService(store);
    const issued = await capability.issue({ organizationId: "org-1", sessionId: "session-1", workspaceId: "workspace-1", deviceId: "device-1", membershipId: "membership-1", repositoryId: "repo-1", goalRepoBindingId: "binding-1", goalId: "goal-1", goalVersionId: "goal-version-1", activeGoalRef: "goal-ref-1", authorityRevision: 4 });
    const policy = createVideoAccessPolicy({ capabilities: capability, ledger: new InMemoryVideoRequestLedger() });
    const provider = vi.fn();
    await expect(policy.authorize({ url: "https://v.douyin.com/abc", headers: {} })).rejects.toThrow("video capability authorization is required");
    expect(provider).not.toHaveBeenCalled();
    const headers = { authorization: `Bearer ${issued.token}` };
    await policy.authorize({ url: "https://v.douyin.com/abc", headers });
    await expect(policy.authorize({ url: "https://v.douyin.com/abc", headers })).rejects.toThrow("video capability replay is not permitted");
    await expect(policy.authorize({ url: "https://v.douyin.com/other", headers })).rejects.toThrow("video capability is bound to a different request");
    await expect(policy.authorize({ url: "https://v.douyin.com/abc", headers: { ...headers, "cf-access-jwt-assertion": "spoofed" } })).rejects.toThrow("video capability authorization is ambiguous");
  });

  it("rejects unsupported or private URLs before introspecting or reserving a capability", async () => {
    const store = fixture();
    const capability = new VideoCapabilityService(store);
    const issued = await capability.issue({ organizationId: "org-1", sessionId: "session-1", workspaceId: "workspace-1", deviceId: "device-1", membershipId: "membership-1", repositoryId: "repo-1", goalRepoBindingId: "binding-1", goalId: "goal-1", goalVersionId: "goal-version-1", activeGoalRef: "goal-ref-1", authorityRevision: 4 });
    const introspect = vi.spyOn(capability, "introspect");
    const ledger = new InMemoryVideoRequestLedger();
    const reserve = vi.spyOn(ledger, "reserve");
    const policy = createVideoAccessPolicy({ capabilities: capability, ledger });
    const headers = { authorization: `Bearer ${issued.token}` };
    await expect(policy.authorize({ url: "http://v.douyin.com/abc", headers })).rejects.toMatchObject({ code: "VIDEO_REQUEST_INVALID" });
    await expect(policy.authorize({ url: "https://127.0.0.1/video/abc", headers })).rejects.toMatchObject({ code: "VIDEO_REQUEST_INVALID" });
    expect(introspect).not.toHaveBeenCalled();
    expect(reserve).not.toHaveBeenCalled();
  });

  it("rejects an unauthenticated HTTP request before the service is invoked", async () => {
    const store = fixture();
    const capability = new VideoCapabilityService(store);
    const policy = createVideoAccessPolicy({ capabilities: capability, ledger: new InMemoryVideoRequestLedger() });
    const understand = vi.fn(async () => { throw new Error("must not invoke provider"); });
    const app = buildCloudApp({
      providerStore: new InMemoryProviderCandidateStore([]),
      deviceStore: new InMemoryDeviceStore(),
      resolveMembership: async () => ({ membershipActive: true, role: "workspace_owner" }),
      videoUnderstandingService: { understand },
      videoAccessPolicy: policy,
    });
    const response = await app.inject({ method: "POST", url: "/v1/video/understand", payload: { url: "https://www.douyin.com/video/123" } });
    expect(response.statusCode).toBe(401);
    expect(response.json()).toEqual({ error: "VIDEO_AUTH_REQUIRED" });
    expect(understand).not.toHaveBeenCalled();
    const issued = await capability.issue({ organizationId: "org-1", sessionId: "session-1", workspaceId: "workspace-1", deviceId: "device-1", membershipId: "membership-1", repositoryId: "repo-1", goalRepoBindingId: "binding-1", goalId: "goal-1", goalVersionId: "goal-version-1", activeGoalRef: "goal-ref-1", authorityRevision: 4 });
    const mixed = await app.inject({ method: "POST", url: "/v1/video/understand", headers: { authorization: `Bearer ${issued.token}`, "cf-access-jwt-assertion": "spoofed" }, payload: { url: "https://www.douyin.com/video/123" } });
    expect(mixed.statusCode).toBe(401);
    expect(mixed.json()).toEqual({ error: "VIDEO_AUTH_AMBIGUOUS" });
    expect(understand).not.toHaveBeenCalled();
    await app.close();
  });
});
