import { describe, expect, it } from "vitest";
import { buildCloudApp } from "../src/app.js";
import { InMemoryDeviceStore } from "../src/deviceService.js";
import { InMemoryProviderCandidateStore } from "../src/providerBinding.js";

function app() {
  return buildCloudApp({
    providerStore: new InMemoryProviderCandidateStore([]),
    deviceStore: new InMemoryDeviceStore(),
    resolveMembership: async () => ({ membershipActive: true, role: "workspace_owner" }),
  });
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
});
