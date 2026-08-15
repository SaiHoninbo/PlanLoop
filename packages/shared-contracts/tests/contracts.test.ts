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
import {
  parseControlAccessExchangeRequest,
  parseControlAccessExchangeResponse,
  parseControlAuthoritySnapshot,
  READONLY_CAPABILITY_SCOPE,
} from "../src/controlPlane.js";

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

  it("parses a strict readonly control authority snapshot", () => {
    const snapshot = parseControlAuthoritySnapshot({
      snapshotVersion: 1,
      sessionId: "session-1",
      workspaceId: "workspace-1",
      deviceId: "device-1",
      repositoryId: "repo-1",
      activeGoalRef: "goal-1",
      authorityRevision: 2,
      scope: [READONLY_CAPABILITY_SCOPE],
      expiresAt: "2026-07-19T00:05:00.000Z",
    });

    expect(snapshot).toEqual({
      snapshotVersion: 1,
      sessionId: "session-1",
      workspaceId: "workspace-1",
      deviceId: "device-1",
      repositoryId: "repo-1",
      activeGoalRef: "goal-1",
      authorityRevision: 2,
      scope: [READONLY_CAPABILITY_SCOPE],
      expiresAt: "2026-07-19T00:05:00.000Z",
    });
    expect(Object.keys(snapshot).sort()).toEqual([
      "activeGoalRef",
      "authorityRevision",
      "deviceId",
      "expiresAt",
      "repositoryId",
      "scope",
      "sessionId",
      "snapshotVersion",
      "workspaceId",
    ]);
  });

  it("rejects unknown identity fields and non-readonly scope", () => {
    expect(() => parseControlAuthoritySnapshot({
      snapshotVersion: 1,
      sessionId: "session-1",
      workspaceId: "workspace-1",
      deviceId: "device-1",
      repositoryId: "repo-1",
      activeGoalRef: "goal-1",
      authorityRevision: 1,
      scope: ["write_filesystem"],
      expiresAt: "2026-07-19T00:05:00.000Z",
      token: "must-not-be-carried",
    })).toThrow();
  });

  it("parses the strict device-bound access exchange contract", () => {
    expect(parseControlAccessExchangeRequest({
      exchangeVersion: 1,
      endpointIdentity: "endpoint_identity_123456",
    })).toEqual({
      exchangeVersion: 1,
      endpointIdentity: "endpoint_identity_123456",
    });
    expect(parseControlAccessExchangeResponse({
      exchangeVersion: 1,
      capabilityToken: "capability_token_123456",
      expiresAt: "2099-07-19T00:05:00.000Z",
    })).toEqual({
      exchangeVersion: 1,
      capabilityToken: "capability_token_123456",
      expiresAt: "2099-07-19T00:05:00.000Z",
    });
  });

  it("rejects exchange version, token, and unknown-field drift", () => {
    expect(() => parseControlAccessExchangeRequest({ exchangeVersion: 2, endpointIdentity: "endpoint_identity_123456" })).toThrow();
    expect(() => parseControlAccessExchangeRequest({ exchangeVersion: 1, endpointIdentity: "short" })).toThrow();
    expect(() => parseControlAccessExchangeRequest({ exchangeVersion: 1, endpointIdentity: "endpoint_identity_123456", email: "authority@example.com" })).toThrow();
    expect(() => parseControlAccessExchangeResponse({ exchangeVersion: 1, capabilityToken: "short", expiresAt: "2099-07-19T00:05:00.000Z" })).toThrow();
    expect(() => parseControlAccessExchangeResponse({ exchangeVersion: 1, capabilityToken: "capability_token_123456", expiresAt: "not-a-date" })).toThrow();
  });
});
