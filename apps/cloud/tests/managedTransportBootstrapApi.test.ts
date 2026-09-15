import { createSecretKey } from "node:crypto";
import { SignJWT } from "jose";
import { describe, expect, it } from "vitest";
import { buildCloudApp } from "../src/app.js";
import { InMemoryControlPlaneStore, createControlSession } from "../src/controlPlaneService.js";
import { InMemoryDesktopConcurrencyStore } from "../src/desktopConcurrencyService.js";
import { InMemoryDeviceStore } from "../src/deviceService.js";
import { InMemoryManagedTransportBootstrapIssuer } from "../src/managedTransportBootstrapService.js";
import { InMemoryProviderCandidateStore, type ProviderCandidate } from "../src/providerBinding.js";

const secret = createSecretKey(Buffer.from("managed-transport-bootstrap-test-secret-32"));
const organizationId = "00000000-0000-4000-8000-000000000201";
const workspaceId = "00000000-0000-4000-8000-000000000202";
const membershipId = "00000000-0000-4000-8000-000000000203";
const deviceId = "00000000-0000-4000-8000-000000000204";
const endpointIdentity = "endpoint_identity_123456";
const provider: ProviderCandidate = {
  id: "managed-transport-provider",
  organizationId,
  normalizedIssuer: "https://idp.example.test",
  canonicalAudience: "planloop-cloud",
  resolutionMode: "ISSUER_AUDIENCE_UNIQUE",
  tenantClaimName: null,
  canonicalTenantClaimValue: null,
  jwksUri: "https://idp.example.test/jwks",
  allowedAlgorithms: ["HS256"],
  enabled: true,
  verificationKey: secret,
};

async function bearer(): Promise<string> {
  return new SignJWT({ sub: "managed-transport-user" })
    .setProtectedHeader({ alg: "HS256" })
    .setIssuer(provider.normalizedIssuer)
    .setAudience(provider.canonicalAudience)
    .setIssuedAt()
    .setExpirationTime("10m")
    .sign(secret);
}

async function readyFixture(withRuntime = true) {
  const devices = new InMemoryDeviceStore();
  const leases = new InMemoryDesktopConcurrencyStore();
  const controlPlane = new InMemoryControlPlaneStore();
  const identity = {
    subject: "managed-transport-user",
    normalizedIssuer: provider.normalizedIssuer,
    organizationId,
    providerBindingId: provider.id,
    tenantClaimValue: null,
    claims: {},
    membershipActive: true,
    membershipId,
    userId: "managed-transport-user",
  };
  await devices.saveDevice({
    id: deviceId,
    organizationId,
    workspaceId,
    membershipId,
    publicKeyPem: "pem",
    status: "ACTIVE",
    lastHeartbeatAt: null,
  });
  controlPlane.addMembership(membershipId);
  leases.seedMembership({ organizationId, workspaceId, membershipId, roles: { [identity.subject]: "member" } });
  leases.seedDevice({ deviceId, organizationId, workspaceId, membershipId, status: "ACTIVE", desktopLeaseExpiresAt: null });
  await leases.acquireLease({ organizationId, workspaceId, membershipId, deviceId });
  const session = await createControlSession(identity, { workspaceId, deviceId, membershipId, projectRef: "project_ref-01" }, controlPlane, devices);
  await devices.registerEndpointAtomically({ deviceId, organizationId, workspaceId, endpointIdentity });
  const app = buildCloudApp({
    providerStore: new InMemoryProviderCandidateStore([provider]),
    deviceStore: devices,
    controlPlaneStore: controlPlane,
    desktopConcurrencyStore: leases,
    resolveMembership: async () => ({ membershipActive: true, role: "member", membershipId, userId: identity.userId }),
    managedTransportBootstrap: withRuntime
      ? { issuer: new InMemoryManagedTransportBootstrapIssuer(), tunnelHostname: "mcp.example.test", ttlSeconds: 90 }
      : undefined,
  });
  return { app, session };
}

describe("managed transport bootstrap HTTP boundary", () => {
  it("derives authority scope and returns a no-store short-lived bootstrap", async () => {
    const { app, session } = await readyFixture();
    const response = await app.inject({
      method: "POST",
      url: `/v1/devices/${deviceId}/managed-transport/bootstrap`,
      headers: { authorization: `Bearer ${await bearer()}` },
      payload: { sessionId: session.id, endpointIdentity },
    });
    expect(response.statusCode).toBe(201);
    expect(response.headers["cache-control"]).toBe("no-store");
    expect(response.json()).toMatchObject({
      kind: "planloop.managed-transport-bootstrap",
      transport: "cloudflared",
      deviceId,
      workspaceId,
      membershipId,
      sessionId: session.id,
      endpointIdentity,
      oneShot: true,
    });
    await app.close();
  });

  it("rejects local authority ids in the request body", async () => {
    const { app, session } = await readyFixture();
    const response = await app.inject({
      method: "POST",
      url: `/v1/devices/${deviceId}/managed-transport/bootstrap`,
      headers: { authorization: `Bearer ${await bearer()}` },
      payload: { organizationId, workspaceId, membershipId, sessionId: session.id, endpointIdentity },
    });
    expect(response.statusCode).toBe(400);
    await app.close();
  });

  it("fails closed when no transport issuer is configured", async () => {
    const { app, session } = await readyFixture(false);
    const response = await app.inject({
      method: "POST",
      url: `/v1/devices/${deviceId}/managed-transport/bootstrap`,
      headers: { authorization: `Bearer ${await bearer()}` },
      payload: { sessionId: session.id, endpointIdentity },
    });
    expect(response.statusCode).toBe(503);
    expect(response.json()).toEqual({ error: "MANAGED_TRANSPORT_BOOTSTRAP_UNAVAILABLE" });
    await app.close();
  });
});
