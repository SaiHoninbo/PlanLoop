import { createSecretKey } from "node:crypto";
import { SignJWT } from "jose";
import { describe, expect, it } from "vitest";
import { buildCloudApp } from "../src/app.js";
import { InMemoryDeviceStore } from "../src/deviceService.js";
import { InMemoryProviderCandidateStore, type ProviderCandidate } from "../src/providerBinding.js";

function app() {
  return buildCloudApp({
    providerStore: new InMemoryProviderCandidateStore([]),
    deviceStore: new InMemoryDeviceStore(),
    resolveMembership: async () => ({ membershipActive: true, role: "workspace_owner" }),
  });
}

const enrollmentSecret = createSecretKey(Buffer.from("planloop-enrollment-status-test-secret-32"));
const enrollmentProvider: ProviderCandidate = {
  id: "binding-1",
  organizationId: "org-1",
  normalizedIssuer: "https://idp.example",
  canonicalAudience: "planloop-cloud",
  resolutionMode: "ISSUER_AUDIENCE_UNIQUE",
  tenantClaimName: null,
  canonicalTenantClaimValue: null,
  jwksUri: "https://idp.example/.well-known/jwks.json",
  allowedAlgorithms: ["HS256"],
  enabled: true,
  verificationKey: enrollmentSecret,
};

async function enrollmentToken(subject: string): Promise<string> {
  return new SignJWT({ sub: subject })
    .setProtectedHeader({ alg: "HS256" })
    .setIssuer("https://idp.example")
    .setAudience("planloop-cloud")
    .setIssuedAt()
    .setExpirationTime("10m")
    .sign(enrollmentSecret);
}

describe("Cloud HTTP contract", () => {
  it("keeps health liveness separate from readiness", async () => {
    const server = app();

    const health = await server.inject({ method: "GET", url: "/healthz" });
    const readiness = await server.inject({ method: "GET", url: "/readyz" });

    expect(health.statusCode).toBe(200);
    expect(readiness.statusCode).toBe(200);
    expect(readiness.json()).toMatchObject({ status: "ready", service: "planloop-cloud" });
    await server.close();
  });

  it("rejects malformed UUID request identifiers before persistence", async () => {
    const server = app();

    const response = await server.inject({
      method: "POST",
      url: "/v1/devices/enrollment",
      headers: { authorization: "Bearer test-token" },
      payload: {
        deviceId: "not-a-uuid",
        organizationId: "also-not-a-uuid",
        workspaceId: "still-not-a-uuid",
        challengeId: "not-a-uuid",
        nonce: "nonce",
        issuedAt: "2026-07-17T00:00:00.000Z",
        publicKeyPem: "pem",
        deviceKeySignature: "signature",
      },
    });

    expect(response.statusCode).toBe(400);
    expect(response.json()).toEqual({ error: "INVALID_REQUEST" });
    await server.close();
  });

  it("rejects malformed heartbeat path UUIDs before persistence", async () => {
    const server = app();

    const response = await server.inject({
      method: "POST",
      url: "/v1/devices/not-a-uuid/heartbeat",
      payload: {
        organizationId: "00000000-0000-4000-8000-000000000001",
        issuedAt: "2026-07-17T00:00:00.000Z",
        nonce: "nonce",
        status: "ONLINE",
        runtimeVersion: "1.0.0",
        deviceKeySignature: "signature",
      },
    });

    expect(response.statusCode).toBe(400);
    expect(response.json()).toEqual({ error: "INVALID_REQUEST" });
    await server.close();
  });

  it("keeps enrollment status readable by the requester or an administrator and forbids employee approval", async () => {
    const store = new InMemoryDeviceStore();
    const deviceId = "00000000-0000-4000-8000-000000000011";
    const challengeId = "00000000-0000-4000-8000-000000000012";
    await store.saveDevice({
      id: deviceId,
      organizationId: "org-1",
      workspaceId: "workspace-1",
      publicKeyPem: "test-key",
      publicKeyHash: "test-hash",
      status: "PENDING",
      membershipId: null,
      lastHeartbeatAt: null,
      revokedAt: null,
      revokedByUserId: null,
    });
    store.addChallenge({
      id: challengeId,
      organizationId: "org-1",
      workspaceId: "workspace-1",
      deviceId,
      nonce: "nonce",
      expiresAt: Date.now() + 60_000,
      consumedAt: null,
    });
    const enrollment = await store.createEnrollmentRequestAtomically({
      idempotencyKey: "enrollment-status-test",
      organizationId: "org-1",
      workspaceId: "workspace-1",
      membershipId: "membership-employee",
      deviceId,
      publicKeyPem: "test-key",
      publicKeyHash: "test-hash",
      challengeId,
      now: Date.now(),
    });
    const server = buildCloudApp({
      providerStore: new InMemoryProviderCandidateStore([enrollmentProvider]),
      deviceStore: store,
      resolveMembership: async (identity) => identity.subject === "admin"
        ? { membershipActive: true, role: "workspace_admin", membershipId: "membership-admin", userId: "admin" }
        : { membershipActive: true, role: "member", membershipId: "membership-employee", userId: "employee" },
    });
    const employeeToken = await enrollmentToken("employee");
    const adminToken = await enrollmentToken("admin");

    const pending = await server.inject({
      method: "GET",
      url: `/v1/devices/enrollment-requests/${enrollment.request.id}`,
      headers: { authorization: `Bearer ${employeeToken}` },
    });
    expect(pending.statusCode).toBe(200);
    expect(pending.json()).toMatchObject({
      requestId: enrollment.request.id,
      deviceId,
      requestStatus: "PENDING",
      deviceStatus: "PENDING",
    });

    const employeeApproval = await server.inject({
      method: "POST",
      url: `/v1/devices/enrollment-requests/${enrollment.request.id}/approve`,
      headers: { authorization: `Bearer ${employeeToken}` },
      payload: {},
    });
    expect(employeeApproval.statusCode).toBe(403);
    expect(employeeApproval.json()).toEqual({ error: "MEMBERSHIP_NOT_AUTHORIZED" });

    const adminApproval = await server.inject({
      method: "POST",
      url: `/v1/devices/enrollment-requests/${enrollment.request.id}/approve`,
      headers: { authorization: `Bearer ${adminToken}` },
      payload: {},
    });
    expect(adminApproval.statusCode).toBe(200);
    expect(adminApproval.json()).toMatchObject({ requestId: enrollment.request.id, deviceId, status: "ACTIVE" });

    const active = await server.inject({
      method: "GET",
      url: `/v1/devices/enrollment-requests/${enrollment.request.id}`,
      headers: { authorization: `Bearer ${employeeToken}` },
    });
    expect(active.statusCode).toBe(200);
    expect(active.json()).toMatchObject({ requestStatus: "APPROVED", deviceStatus: "ACTIVE" });
    await server.close();
  });
});
