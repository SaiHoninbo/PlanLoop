import { describe, expect, it } from "vitest";
import deviceVector from "../vectors/device-proof-v1.1.json" with { type: "json" };
import heartbeatVector from "../vectors/heartbeat-v1.1.json" with { type: "json" };
import {
  assertProviderBindingShape,
  bytesToBase64,
  canonicalDeviceProofBytes,
  canonicalHeartbeatBytes,
  normalizeIssuer,
  normalizeRepositoryRemoteIdentity,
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
      canonicalAlias: "planloop",
      canonicalRepoPathHash: "a".repeat(64),
      locationRevision: 7,
      registryRevision: 11,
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
      canonicalAlias: "planloop",
      canonicalRepoPathHash: "a".repeat(64),
      locationRevision: 7,
      registryRevision: 11,
      activeGoalRef: "goal-1",
      authorityRevision: 2,
      scope: [READONLY_CAPABILITY_SCOPE],
      expiresAt: "2026-07-19T00:05:00.000Z",
    });
    expect(Object.keys(snapshot).sort()).toEqual([
      "activeGoalRef",
      "authorityRevision",
      "canonicalAlias",
      "canonicalRepoPathHash",
      "deviceId",
      "expiresAt",
      "locationRevision",
      "registryRevision",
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
      canonicalAlias: "planloop",
      canonicalRepoPathHash: "a".repeat(64),
      locationRevision: 7,
      registryRevision: 11,
      activeGoalRef: "goal-1",
      authorityRevision: 1,
      scope: ["write_filesystem"],
      expiresAt: "2026-07-19T00:05:00.000Z",
      token: "must-not-be-carried",
    })).toThrow();
  });

  it("rejects missing or malformed repository-location authority fields", () => {
    const base = {
      snapshotVersion: 1,
      sessionId: "session-1",
      workspaceId: "workspace-1",
      deviceId: "device-1",
      repositoryId: "repo-1",
      canonicalAlias: "planloop",
      canonicalRepoPathHash: "a".repeat(64),
      locationRevision: 7,
      registryRevision: 11,
      activeGoalRef: "goal-1",
      authorityRevision: 1,
      scope: [READONLY_CAPABILITY_SCOPE],
      expiresAt: "2026-07-19T00:05:00.000Z",
    };
    expect(() => parseControlAuthoritySnapshot({ ...base, canonicalRepoPathHash: "not-a-digest" })).toThrow();
    expect(() => parseControlAuthoritySnapshot({ ...base, canonicalAlias: "../escape" })).toThrow();
    expect(() => parseControlAuthoritySnapshot({ ...base, locationRevision: 0 })).toThrow();
    expect(() => parseControlAuthoritySnapshot({ ...base, registryRevision: undefined })).toThrow();
  });

  it("parses the strict device-bound access exchange contract", () => {
    const capabilityPolicyV2 = {
      snapshotVersion: 2,
      sessionId: "session-1",
      workspaceId: "workspace-1",
      deviceId: "device-1",
      repositoryId: "repo-1",
      canonicalAlias: "planloop",
      canonicalRepoPathHash: "a".repeat(64),
      locationRevision: 1,
      registryRevision: 1,
      activeGoalRef: "goal-1",
      authorityRevision: 3,
      defaultEffect: "DENY",
      capabilities: [{
        capabilityId: "CLOUD_SYNC",
        effect: "ALLOW",
        binding: { workspaceId: "workspace-1", sessionId: "session-1", deviceId: "device-1", repositoryId: "repo-1", goalRef: "goal-1" },
        authorityRevision: 3,
        issuedAt: "2099-07-19T00:00:00.000Z",
        expiresAt: "2099-07-19T00:04:00.000Z",
      }],
      issuedAt: "2099-07-19T00:00:00.000Z",
      expiresAt: "2099-07-19T00:04:00.000Z",
    } as const;
    expect(parseControlAccessExchangeRequest({
      exchangeVersion: 1,
      endpointIdentity: "endpoint_identity_123456",
      repositoryAlias: "old-idin-pm_adminboss",
    })).toEqual({
      exchangeVersion: 1,
      endpointIdentity: "endpoint_identity_123456",
      repositoryAlias: "old-idin-pm_adminboss",
    });
    expect(parseControlAccessExchangeRequest({
      exchangeVersion: 1,
      endpointIdentity: "endpoint_identity_123456",
      repositoryAlias: "planloop",
      includeCapabilityPolicyV2: true,
    })).toEqual({
      exchangeVersion: 1,
      endpointIdentity: "endpoint_identity_123456",
      repositoryAlias: "planloop",
      includeCapabilityPolicyV2: true,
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
    expect(parseControlAccessExchangeResponse({
      exchangeVersion: 1,
      capabilityToken: "capability_token_123456",
      expiresAt: "2099-07-19T00:05:00.000Z",
      capabilityPolicyV2,
    })).toMatchObject({
      capabilityToken: "capability_token_123456",
      capabilityPolicyV2: { capabilities: [{ capabilityId: "CLOUD_SYNC" }] },
    });

    for (const repositoryAlias of ["planloop", "desktop_control", "idin_pm"]) {
      expect(parseControlAccessExchangeRequest({
        exchangeVersion: 1,
        endpointIdentity: "endpoint_identity_123456",
        repositoryAlias,
      })).toEqual({
        exchangeVersion: 1,
        endpointIdentity: "endpoint_identity_123456",
        repositoryAlias,
      });
    }
  });

  it("rejects exchange version, token, and unknown-field drift", () => {
    const capabilityPolicyV2 = {
      snapshotVersion: 2,
      sessionId: "session-1",
      workspaceId: "workspace-1",
      deviceId: "device-1",
      repositoryId: "repo-1",
      canonicalAlias: "planloop",
      canonicalRepoPathHash: "a".repeat(64),
      locationRevision: 1,
      registryRevision: 1,
      activeGoalRef: "goal-1",
      authorityRevision: 3,
      defaultEffect: "DENY",
      capabilities: [],
      issuedAt: "2099-07-19T00:00:00.000Z",
      expiresAt: "2099-07-19T00:04:00.000Z",
    } as const;
    expect(() => parseControlAccessExchangeRequest({ exchangeVersion: 2, endpointIdentity: "endpoint_identity_123456" })).toThrow();
    expect(() => parseControlAccessExchangeRequest({ exchangeVersion: 1, endpointIdentity: "short" })).toThrow();
    expect(() => parseControlAccessExchangeRequest({ exchangeVersion: 1, endpointIdentity: "endpoint_identity_123456", email: "authority@example.com" })).toThrow();
    expect(() => parseControlAccessExchangeRequest({ exchangeVersion: 1, endpointIdentity: "endpoint_identity_123456", repositoryAlias: "bad alias" })).toThrow();
    expect(() => parseControlAccessExchangeRequest({ exchangeVersion: 1, endpointIdentity: "endpoint_identity_123456", repositoryAlias: "" })).toThrow();
    expect(() => parseControlAccessExchangeRequest({ exchangeVersion: 1, endpointIdentity: "endpoint_identity_123456", repositoryAlias: `a${"b".repeat(64)}` })).toThrow();
    expect(() => parseControlAccessExchangeRequest({ exchangeVersion: 1, endpointIdentity: "endpoint_identity_123456", includeCapabilityPolicyV2: false })).toThrow();
    expect(() => parseControlAccessExchangeResponse({ exchangeVersion: 1, capabilityToken: "short", expiresAt: "2099-07-19T00:05:00.000Z" })).toThrow();
    expect(() => parseControlAccessExchangeResponse({ exchangeVersion: 1, capabilityToken: "capability_token_123456", expiresAt: "not-a-date" })).toThrow();
    expect(() => parseControlAccessExchangeResponse({
      exchangeVersion: 1,
      capabilityToken: "capability_token_123456",
      expiresAt: "2099-07-19T00:03:00.000Z",
      capabilityPolicyV2,
    })).toThrow(/outlives its exchange/u);
  });

  it("normalizes only credential-free repository remotes", () => {
    expect(normalizeRepositoryRemoteIdentity(" HTTPS://GITHUB.COM/Org/Repo.git/ ")).toBe("https://github.com/org/repo");
    expect(normalizeRepositoryRemoteIdentity("ssh://git@github.com/Org/Repo.git")).toBe("ssh://git@github.com/org/repo");
    expect(normalizeRepositoryRemoteIdentity("git@github.com:Org/Repo.git")).toBe("git@github.com:org/repo");
    for (const remote of [
      "https://token@github.com/org/repo",
      "https://user:password@github.com/org/repo",
      "https://github.com/org/repo?token=secret",
      "https://github.com/org/repo#secret",
      "ssh://git:password@github.com/org/repo",
      "git@github.com:org/repo?token=secret",
    ]) expect(() => normalizeRepositoryRemoteIdentity(remote)).toThrow();
  });
});
