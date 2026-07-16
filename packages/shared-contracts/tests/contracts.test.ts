import { describe, expect, it } from "vitest";
import deviceVector from "../vectors/device-proof-v1.1.json" with { type: "json" };
import heartbeatVector from "../vectors/heartbeat-v1.1.json" with { type: "json" };
import {
  assertProviderBindingShape,
  bytesToBase64,
  canonicalDeviceProofBytes,
  canonicalHeartbeatBytes,
  normalizeIssuer,
} from "../src/index.js";

describe("provider-neutral contract v1.1", () => {
  it("normalizes issuer without changing its authority semantics", () => {
    expect(normalizeIssuer(" HTTPS://IDP.EXAMPLE/tenant/// ")).toBe("https://idp.example/tenant");
    expect(() => normalizeIssuer("http://idp.example")).toThrow();
    expect(() => normalizeIssuer("https://idp.example?tenant=one")).toThrow();
  });

  it("rejects incomplete tenant provider bindings", () => {
    expect(() => assertProviderBindingShape({
      id: "binding-1",
      organizationId: "org-1",
      normalizedIssuer: "https://idp.example",
      canonicalAudience: "planloop-cloud",
      resolutionMode: "ISSUER_AUDIENCE_TENANT_CLAIM",
      tenantClaimName: "tid",
      canonicalTenantClaimValue: null,
      jwksUri: "https://idp.example/.well-known/jwks.json",
      allowedAlgorithms: ["RS256"],
      enabled: true,
    })).toThrow("tenant provider mode requires tenant claim fields");
  });

  it("produces deterministic device proof and heartbeat bytes", () => {
    const device = canonicalDeviceProofBytes({
      organizationId: "org-1",
      workspaceId: "workspace-1",
      deviceId: "device-1",
      challengeId: "challenge-1",
      nonce: "nonce-1",
      issuedAt: "2026-07-17T00:00:00.000Z",
    });
    const heartbeat = canonicalHeartbeatBytes({
      organizationId: "org-1",
      deviceId: "device-1",
      issuedAt: "2026-07-17T00:00:00.000Z",
      nonce: "nonce-1",
      status: "ONLINE",
      runtimeVersion: "1.0.0",
    });
    expect(bytesToBase64(device)).toBe(deviceVector.canonicalBytesBase64);
    expect(bytesToBase64(heartbeat)).toBe(heartbeatVector.canonicalBytesBase64);
    expect(device).not.toEqual(heartbeat);
  });
});
