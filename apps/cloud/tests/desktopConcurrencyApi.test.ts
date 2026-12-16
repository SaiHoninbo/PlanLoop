import { createNativeApiTestRuntime, issueNativeApiTestBearer } from "./helpers/nativeApiAuthFixture.js";
import { createSecretKey } from "node:crypto";
import { describe, expect, it } from "vitest";
import { buildCloudApp } from "../src/app.js";
import { InMemoryDeviceStore } from "../src/deviceService.js";
import { InMemoryProviderCandidateStore, type ProviderCandidate } from "../src/providerBinding.js";
import { InMemoryDesktopConcurrencyStore } from "../src/desktopConcurrencyService.js";
import { InMemoryControlPlaneStore } from "../src/controlPlaneService.js";

const secret = createSecretKey(Buffer.from("v2-desktop-concurrency-api-secret-32"));
const organizationId = "00000000-0000-4000-8000-000000000101";
const workspaceId = "00000000-0000-4000-8000-000000000102";
const membershipId = "00000000-0000-4000-8000-000000000103";
const deviceA = "00000000-0000-4000-8000-000000000104";
const deviceB = "00000000-0000-4000-8000-000000000105";
const provider: ProviderCandidate = {
  id: "v2-provider",
  organizationId,
  normalizedIssuer: "https://v2-idp.example",
  canonicalAudience: "planloop-cloud",
  resolutionMode: "ISSUER_AUDIENCE_UNIQUE",
  tenantClaimName: null,
  canonicalTenantClaimValue: null,
  jwksUri: "https://v2-idp.example/jwks",
  allowedAlgorithms: ["HS256"],
  enabled: true,
  verificationKey: secret,
};

async function token(): Promise<string> {
  return issueNativeApiTestBearer(provider.organizationId, "v2-user");
}

describe("desktop concurrency HTTP boundary", () => {
  async function memberApp(deviceId: string, lease: boolean) {
    const leases = new InMemoryDesktopConcurrencyStore();
    const devices = new InMemoryDeviceStore();
    const controlPlane = new InMemoryControlPlaneStore();
    controlPlane.addMembership(membershipId);
    leases.seedMembership({ organizationId, workspaceId, membershipId, roles: { "v2-user": "member" } });
    leases.seedDevice({ deviceId, organizationId, workspaceId, membershipId, status: "ACTIVE", desktopLeaseExpiresAt: null });
    await devices.saveDevice({ id: deviceId, organizationId, workspaceId, membershipId, publicKeyPem: "pem", status: "ACTIVE", lastHeartbeatAt: null });
    if (lease) await leases.acquireLease({ organizationId, workspaceId, membershipId, deviceId });
    const app = buildCloudApp({
      nativeHumanAuth: createNativeApiTestRuntime(provider.organizationId),
      providerStore: new InMemoryProviderCandidateStore([provider]),
      deviceStore: devices,
      controlPlaneStore: controlPlane,
      desktopConcurrencyStore: leases,
      resolveMembership: async () => ({ membershipActive: true, role: "member", membershipId, userId: "v2-user" }),
    });
    return { app, devices, leases, controlPlane };
  }

  it("allows an ordinary active member with a lease to create its own control session", async () => {
    const { app } = await memberApp(deviceA, true);
    const response = await app.inject({ method: "POST", url: "/v1/control-sessions", headers: { authorization: `Bearer ${await token()}` }, payload: { deviceId: deviceA, workspaceId, projectRef: "project_ref-01" } });
    expect(response.statusCode).toBe(201);
    await app.close();
  });

  it("accepts an exact expected session and never substitutes another session", async () => {
    const { app, controlPlane } = await memberApp(deviceA, true);
    const headers = { authorization: `Bearer ${await token()}` };
    const payload = { deviceId: deviceA, workspaceId, projectRef: "project_ref-01" };
    const created = await app.inject({ method: "POST", url: "/v1/control-sessions", headers, payload });
    expect(created.statusCode).toBe(201);
    const expectedSessionId = created.json().sessionId as string;

    const resumed = await app.inject({
      method: "POST",
      url: "/v1/control-sessions",
      headers,
      payload: { ...payload, expectedSessionId },
    });
    expect(resumed.statusCode).toBe(201);
    expect(resumed.json().sessionId).toBe(expectedSessionId);

    const mismatched = await app.inject({
      method: "POST",
      url: "/v1/control-sessions",
      headers,
      payload: { ...payload, expectedSessionId: "00000000-0000-4000-8000-000000000199" },
    });
    expect(mismatched.statusCode).toBe(409);
    expect(mismatched.json()).toEqual({ error: "CONTROL_SESSION_EXPECTED_MISMATCH" });
    const sessions = await controlPlane.findActiveSessionsByDeviceAndWorkspace(deviceA, workspaceId);
    expect(sessions.map(session => session.id)).toEqual([expectedSessionId]);
    await app.close();
  });

  it("rejects control-session creation when the member has no active lease", async () => {
    const { app } = await memberApp(deviceA, false);
    const response = await app.inject({ method: "POST", url: "/v1/control-sessions", headers: { authorization: `Bearer ${await token()}` }, payload: { deviceId: deviceA, workspaceId, projectRef: "project_ref-01" } });
    expect(response.statusCode).toBe(409);
    expect(response.json()).toEqual({ error: "DESKTOP_LEASE_REQUIRED" });
    await app.close();
  });

  it("rejects control-session creation when the lease is expired", async () => {
    const { app, leases } = await memberApp(deviceA, false);
    const expired = await leases.acquireLease({ organizationId, workspaceId, membershipId, deviceId: deviceA, now: Date.now() - 120_000 });
    expect(expired.expiresAt).toBeLessThan(Date.now());
    const response = await app.inject({ method: "POST", url: "/v1/control-sessions", headers: { authorization: `Bearer ${await token()}` }, payload: { deviceId: deviceA, workspaceId, projectRef: "project_ref-01" } });
    expect(response.statusCode).toBe(409);
    expect(response.json()).toEqual({ error: "DESKTOP_LEASE_REQUIRED" });
    await app.close();
  });

  it("allows an ordinary active member with a lease to register its own endpoint", async () => {
    const { app } = await memberApp(deviceA, true);
    const response = await app.inject({ method: "PUT", url: `/v1/devices/${deviceA}/endpoint`, headers: { authorization: `Bearer ${await token()}` }, payload: { endpointIdentity: "endpoint_identity_123456" } });
    expect(response.statusCode).toBe(200);
    expect(response.json()).toMatchObject({ deviceId: deviceA, status: "ACTIVE" });
    await app.close();
  });

  it("runs transport retirement after committed device revocation without exposing endpoint identity", async () => {
    const devices = new InMemoryDeviceStore();
    await devices.saveDevice({ id: deviceA, organizationId, workspaceId, membershipId, publicKeyPem: "pem", status: "ACTIVE", lastHeartbeatAt: null, desktopLeaseExpiresAt: Date.now() + 60_000 });
    await devices.registerEndpointAtomically({ deviceId: deviceA, organizationId, workspaceId, endpointIdentity: "endpoint_identity_123456" });
    const callbacks: unknown[] = [];
    const app = buildCloudApp({
      nativeHumanAuth: createNativeApiTestRuntime(provider.organizationId),
      providerStore: new InMemoryProviderCandidateStore([provider]),
      deviceStore: devices,
      resolveMembership: async () => ({ membershipActive: true, role: "workspace_owner", membershipId, userId: "v2-user" }),
      onDeviceRevokedTransport: async input => { callbacks.push(input); },
    });

    const response = await app.inject({ method: "POST", url: `/v1/devices/${deviceA}/revoke`, headers: { authorization: `Bearer ${await token()}` }, payload: { reason: "DEVICE_LOST" } });

    expect(response.statusCode).toBe(200);
    expect(response.json()).toMatchObject({ deviceId: deviceA, status: "REVOKED" });
    expect(response.json()).not.toHaveProperty("endpointIdentity");
    expect(callbacks).toEqual([{ organizationId, deviceId: deviceA, endpointIdentity: "endpoint_identity_123456" }]);
    expect(await devices.getDevice(deviceA)).toMatchObject({ status: "REVOKED", desktopLeaseExpiresAt: null });
    await app.close();
  });

  it("keeps revocation committed and returns a bounded error when transport cleanup fails, then retries", async () => {
    const devices = new InMemoryDeviceStore();
    await devices.saveDevice({ id: deviceA, organizationId, workspaceId, membershipId, publicKeyPem: "pem", status: "ACTIVE", lastHeartbeatAt: null, desktopLeaseExpiresAt: Date.now() + 60_000 });
    await devices.registerEndpointAtomically({ deviceId: deviceA, organizationId, workspaceId, endpointIdentity: "endpoint_identity_123456" });
    let calls = 0;
    const app = buildCloudApp({
      nativeHumanAuth: createNativeApiTestRuntime(provider.organizationId),
      providerStore: new InMemoryProviderCandidateStore([provider]),
      deviceStore: devices,
      resolveMembership: async () => ({ membershipActive: true, role: "workspace_owner", membershipId, userId: "v2-user" }),
      onDeviceRevokedTransport: async () => {
        calls += 1;
        if (calls === 1) throw new Error("provider token must never escape");
      },
    });
    const headers = { authorization: `Bearer ${await token()}` };

    const failed = await app.inject({ method: "POST", url: `/v1/devices/${deviceA}/revoke`, headers, payload: { reason: "SECURITY_RESPONSE" } });
    expect(failed.statusCode).toBe(503);
    expect(failed.json()).toEqual({ error: "DEVICE_REVOKED_TRANSPORT_CLEANUP_FAILED" });
    expect(JSON.stringify(failed.json())).not.toContain("provider token");
    expect(await devices.getDevice(deviceA)).toMatchObject({ status: "REVOKED", desktopLeaseExpiresAt: null });

    const retried = await app.inject({ method: "POST", url: `/v1/devices/${deviceA}/revoke`, headers, payload: { reason: "SECURITY_RESPONSE" } });
    expect(retried.statusCode).toBe(200);
    expect(retried.json()).toMatchObject({ deviceId: deviceA, status: "REVOKED" });
    expect(calls).toBe(2);
    await app.close();
  });

  it("does not invoke transport cleanup when no persisted endpoint exists", async () => {
    const devices = new InMemoryDeviceStore();
    await devices.saveDevice({ id: deviceA, organizationId, workspaceId, membershipId, publicKeyPem: "pem", status: "ACTIVE", lastHeartbeatAt: null });
    let calls = 0;
    const app = buildCloudApp({
      nativeHumanAuth: createNativeApiTestRuntime(provider.organizationId),
      providerStore: new InMemoryProviderCandidateStore([provider]),
      deviceStore: devices,
      resolveMembership: async () => ({ membershipActive: true, role: "workspace_owner", membershipId, userId: "v2-user" }),
      onDeviceRevokedTransport: async () => { calls += 1; },
    });
    const response = await app.inject({ method: "POST", url: `/v1/devices/${deviceA}/revoke`, headers: { authorization: `Bearer ${await token()}` }, payload: {} });
    expect(response.statusCode).toBe(200);
    expect(calls).toBe(0);
    await app.close();
  });

  it("rejects endpoint registration when the member has no active lease", async () => {
    const { app } = await memberApp(deviceA, false);
    const response = await app.inject({ method: "PUT", url: `/v1/devices/${deviceA}/endpoint`, headers: { authorization: `Bearer ${await token()}` }, payload: { endpointIdentity: "endpoint_identity_123456" } });
    expect(response.statusCode).toBe(409);
    expect(response.json()).toEqual({ error: "DESKTOP_LEASE_REQUIRED" });
    await app.close();
  });

  it("rejects a cross-membership device before creating a session or endpoint", async () => {
    const leases = new InMemoryDesktopConcurrencyStore();
    const devices = new InMemoryDeviceStore();
    const controlPlane = new InMemoryControlPlaneStore();
    leases.seedMembership({ organizationId, workspaceId, membershipId, roles: { "v2-user": "member" } });
    leases.seedDevice({ deviceId: deviceA, organizationId, workspaceId, membershipId: "00000000-0000-4000-8000-000000000199", status: "ACTIVE", desktopLeaseExpiresAt: null });
    await devices.saveDevice({ id: deviceA, organizationId, workspaceId, membershipId: "00000000-0000-4000-8000-000000000199", publicKeyPem: "pem", status: "ACTIVE", lastHeartbeatAt: null });
    const app = buildCloudApp({
      nativeHumanAuth: createNativeApiTestRuntime(provider.organizationId),
      providerStore: new InMemoryProviderCandidateStore([provider]),
      deviceStore: devices,
      controlPlaneStore: controlPlane,
      desktopConcurrencyStore: leases,
      resolveMembership: async () => ({ membershipActive: true, role: "member", membershipId, userId: "v2-user" }),
    });
    const session = await app.inject({ method: "POST", url: "/v1/control-sessions", headers: { authorization: `Bearer ${await token()}` }, payload: { deviceId: deviceA, workspaceId, projectRef: "project_ref-01" } });
    const endpoint = await app.inject({ method: "PUT", url: `/v1/devices/${deviceA}/endpoint`, headers: { authorization: `Bearer ${await token()}` }, payload: { endpointIdentity: "endpoint_identity_123456" } });
    expect(session.statusCode).toBe(409);
    expect(endpoint.statusCode).toBe(403);
    expect(await controlPlane.findActiveSessionsByDeviceAndWorkspace(deviceA, workspaceId)).toHaveLength(0);
    await app.close();
  });

  it("keeps a denied second lease active as a device and never starts runtime authority", async () => {
    const leases = new InMemoryDesktopConcurrencyStore();
    leases.seedMembership({ organizationId, workspaceId, membershipId, roles: { "v2-user": "workspace_owner" } });
    leases.seedDevice({ deviceId: deviceA, organizationId, workspaceId, membershipId, status: "ACTIVE", desktopLeaseExpiresAt: null });
    leases.seedDevice({ deviceId: deviceB, organizationId, workspaceId, membershipId, status: "ACTIVE", desktopLeaseExpiresAt: null });
    const app = buildCloudApp({
      nativeHumanAuth: createNativeApiTestRuntime(provider.organizationId),
      providerStore: new InMemoryProviderCandidateStore([provider]),
      deviceStore: new InMemoryDeviceStore(),
      desktopConcurrencyStore: leases,
      resolveMembership: async () => ({ membershipActive: true, role: "workspace_owner", membershipId, userId: "v2-user" }),
    });
    const auth = { authorization: `Bearer ${await token()}` };
    const first = await app.inject({ method: "POST", url: `/v1/devices/${deviceA}/desktop-lease`, headers: auth, payload: { organizationId, workspaceId, membershipId } });
    const second = await app.inject({ method: "POST", url: `/v1/devices/${deviceB}/desktop-lease`, headers: auth, payload: { organizationId, workspaceId, membershipId } });
    expect(first.statusCode).toBe(201);
    expect(second.statusCode).toBe(409);
    expect(second.json()).toEqual({ error: "DESKTOP_CONCURRENCY_LIMIT_REACHED" });
    expect((await leases.listDevices({ organizationId, workspaceId, membershipId })).find(device => device.deviceId === deviceB)?.status).toBe("ACTIVE");
    await app.close();
  });

  it("allows an administrator to change the limit but rejects invalid values", async () => {
    const leases = new InMemoryDesktopConcurrencyStore();
    leases.seedMembership({ organizationId, workspaceId, membershipId, roles: { "v2-user": "workspace_owner" } });
    const app = buildCloudApp({
      nativeHumanAuth: createNativeApiTestRuntime(provider.organizationId),
      providerStore: new InMemoryProviderCandidateStore([provider]),
      deviceStore: new InMemoryDeviceStore(),
      desktopConcurrencyStore: leases,
      resolveMembership: async () => ({ membershipActive: true, role: "workspace_owner", membershipId, userId: "v2-user" }),
    });
    const response = await app.inject({ method: "PUT", url: `/v1/workspaces/${workspaceId}/memberships/${membershipId}/desktop-policy`, headers: { authorization: `Bearer ${await token()}` }, payload: { organizationId, desktopConcurrentLimit: 2 } });
    expect(response.statusCode).toBe(200);
    expect(response.json().desktopConcurrentLimit).toBe(2);
    const invalid = await app.inject({ method: "PUT", url: `/v1/workspaces/${workspaceId}/memberships/${membershipId}/desktop-policy`, headers: { authorization: `Bearer ${await token()}` }, payload: { organizationId, desktopConcurrentLimit: 33 } });
    expect(invalid.statusCode).toBe(400);
    await app.close();
  });
});
