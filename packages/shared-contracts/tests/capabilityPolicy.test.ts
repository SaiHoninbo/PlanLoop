import { describe, expect, it } from "vitest";
import {
  evaluateCapabilityPolicyV2,
  hasEffectiveCapabilityV2,
  parseControlAuthoritySnapshotV2,
  REGISTERED_CAPABILITY_IDS,
} from "../src/capabilityPolicy.js";
import { parseControlAccessExchangeResponse } from "../src/controlPlane.js";

const base = {
  snapshotVersion: 2,
  sessionId: "session-1",
  workspaceId: "workspace-1",
  deviceId: "device-1",
  repositoryId: "repo-1",
  canonicalAlias: "planloop",
  canonicalRepoPathHash: "a".repeat(64),
  locationRevision: 7,
  registryRevision: 11,
  activeGoalRef: "goal-1",
  authorityRevision: 4,
  defaultEffect: "DENY",
  issuedAt: "2026-09-18T00:00:00.000Z",
  expiresAt: "2026-09-18T01:00:00.000Z",
  capabilities: [
    {
      capabilityId: "LOCAL_REPO_READONLY",
      effect: "ALLOW",
      binding: { workspaceId: "workspace-1", sessionId: "session-1", deviceId: "device-1", repositoryId: "repo-1", goalRef: "goal-1" },
      authorityRevision: 4,
      issuedAt: "2026-09-18T00:00:00.000Z",
      expiresAt: "2026-09-18T00:30:00.000Z",
    },
  ],
} as const;

const request = {
  capabilityId: "LOCAL_REPO_READONLY",
  workspaceId: "workspace-1",
  sessionId: "session-1",
  deviceId: "device-1",
  repositoryId: "repo-1",
  goalRef: "goal-1",
  authorityRevision: 4,
} as const;

describe("control authority capability-list V2", () => {
  it("carries a bounded session policy in the control-access exchange response", () => {
    const response = parseControlAccessExchangeResponse({
      exchangeVersion: 1,
      capabilityToken: "capability_token_123456",
      expiresAt: "2026-09-18T02:00:00.000Z",
      capabilityPolicyV2: base,
    });
    expect(response.capabilityPolicyV2).toEqual(parseControlAuthoritySnapshotV2(base));
    expect(() => parseControlAccessExchangeResponse({
      exchangeVersion: 1,
      capabilityToken: "capability_token_123456",
      expiresAt: "2026-09-18T00:30:00.000Z",
      capabilityPolicyV2: base,
    })).toThrow(/outlive/);
  });

  it("adds a registered, bound capability list without changing V1", () => {
    const snapshot = parseControlAuthoritySnapshotV2(base);
    expect(snapshot.snapshotVersion).toBe(2);
    expect(snapshot.defaultEffect).toBe("DENY");
    expect(snapshot.capabilities[0]?.capabilityId).toBe("LOCAL_REPO_READONLY");
    expect(hasEffectiveCapabilityV2(snapshot, "LOCAL_REPO_READONLY", Date.parse("2026-09-18T00:10:00.000Z"))).toBe(true);
    expect(hasEffectiveCapabilityV2(snapshot, "GIT_LIFECYCLE", Date.parse("2026-09-18T00:10:00.000Z"))).toBe(false);
  });

  it("is default deny, rejects unknown identifiers and duplicate entries", () => {
    expect(REGISTERED_CAPABILITY_IDS).toContain("AUTO_REPAIR");
    expect(hasEffectiveCapabilityV2(parseControlAuthoritySnapshotV2({ ...base, capabilities: [] }), "GIT_LIFECYCLE", Date.parse("2026-09-18T00:10:00.000Z"))).toBe(false);
    expect(() => parseControlAuthoritySnapshotV2({ ...base, capabilities: [{ ...base.capabilities[0], capabilityId: "UNREGISTERED" }] })).toThrow(/capabilityId/);
    expect(() => parseControlAuthoritySnapshotV2({ ...base, capabilities: [...base.capabilities, base.capabilities[0]] })).toThrow(/duplicates/);
  });

  it("fails closed on binding, revision and expiry drift", () => {
    expect(() => parseControlAuthoritySnapshotV2({ ...base, capabilities: [{ ...base.capabilities[0], authorityRevision: 5 }] })).toThrow(/revision/);
    expect(() => parseControlAuthoritySnapshotV2({ ...base, capabilities: [{ ...base.capabilities[0], binding: { ...base.capabilities[0].binding, repositoryId: "other-repo" } }] })).toThrow(/binding/);
    expect(() => parseControlAuthoritySnapshotV2({ ...base, capabilities: [{ ...base.capabilities[0], expiresAt: "2026-09-18T02:00:00.000Z" }] })).toThrow(/expiry/);
    expect(() => parseControlAuthoritySnapshotV2({ ...base, defaultEffect: "ALLOW" })).toThrow(/default deny/);
  });

  it("does not treat an expired or denied entry as effective", () => {
    const denied = parseControlAuthoritySnapshotV2({ ...base, capabilities: [{ ...base.capabilities[0], effect: "DENY" }] });
    expect(hasEffectiveCapabilityV2(denied, "LOCAL_REPO_READONLY", Date.parse("2026-09-18T00:10:00.000Z"))).toBe(false);
    const active = parseControlAuthoritySnapshotV2(base);
    expect(hasEffectiveCapabilityV2(active, "LOCAL_REPO_READONLY", Date.parse("2026-09-18T00:31:00.000Z"))).toBe(false);
  });

  it("projects an allowed V2 entry only for the exact bound request", () => {
    const snapshot = parseControlAuthoritySnapshotV2(base);
    expect(evaluateCapabilityPolicyV2(snapshot, request, Date.parse("2026-09-18T00:10:00.000Z"))).toEqual({
      allowed: true,
      capabilityId: "LOCAL_REPO_READONLY",
      reason: "ALLOWED",
    });
    expect(evaluateCapabilityPolicyV2(snapshot, { ...request, goalRef: "other-goal" }, Date.parse("2026-09-18T00:10:00.000Z"))).toMatchObject({
      allowed: false,
      reason: "BINDING_MISMATCH",
    });
    expect(evaluateCapabilityPolicyV2(snapshot, { ...request, workspaceId: "other-workspace" }, Date.parse("2026-09-18T00:10:00.000Z"))).toMatchObject({
      allowed: false,
      reason: "BINDING_MISMATCH",
    });
    expect(evaluateCapabilityPolicyV2(snapshot, { ...request, sessionId: "other-session" }, Date.parse("2026-09-18T00:10:00.000Z"))).toMatchObject({
      allowed: false,
      reason: "BINDING_MISMATCH",
    });
    expect(evaluateCapabilityPolicyV2(snapshot, { ...request, deviceId: "other-device" }, Date.parse("2026-09-18T00:10:00.000Z"))).toMatchObject({
      allowed: false,
      reason: "BINDING_MISMATCH",
    });
    expect(evaluateCapabilityPolicyV2(snapshot, { ...request, repositoryId: "other-repo" }, Date.parse("2026-09-18T00:10:00.000Z"))).toMatchObject({
      allowed: false,
      reason: "BINDING_MISMATCH",
    });
    expect(evaluateCapabilityPolicyV2(snapshot, { ...request, authorityRevision: 5 }, Date.parse("2026-09-18T00:10:00.000Z"))).toMatchObject({
      allowed: false,
      reason: "AUTHORITY_REVISION_MISMATCH",
    });
  });

  it("fails closed for default-deny, unknown, expired, malformed, and invalid requests", () => {
    const snapshot = parseControlAuthoritySnapshotV2(base);
    expect(evaluateCapabilityPolicyV2(parseControlAuthoritySnapshotV2({ ...base, capabilities: [] }), request, Date.parse("2026-09-18T00:10:00.000Z"))).toMatchObject({
      allowed: false,
      reason: "DEFAULT_DENY",
    });
    expect(evaluateCapabilityPolicyV2(snapshot, { ...request, capabilityId: "UNREGISTERED" }, Date.parse("2026-09-18T00:10:00.000Z"))).toMatchObject({
      allowed: false,
      reason: "CAPABILITY_UNKNOWN",
    });
    expect(evaluateCapabilityPolicyV2(snapshot, request, Date.parse("2026-09-18T00:31:00.000Z"))).toMatchObject({
      allowed: false,
      reason: "CAPABILITY_EXPIRED",
    });
    expect(evaluateCapabilityPolicyV2(snapshot, request, Date.parse("2026-09-18T01:00:00.000Z"))).toMatchObject({
      allowed: false,
      reason: "SNAPSHOT_EXPIRED",
    });
    expect(evaluateCapabilityPolicyV2({ ...base, capabilities: "invalid" }, request, Date.parse("2026-09-18T00:10:00.000Z"))).toMatchObject({
      allowed: false,
      reason: "INVALID_SNAPSHOT",
    });
    expect(evaluateCapabilityPolicyV2(snapshot, { capabilityId: "LOCAL_REPO_READONLY" }, Date.parse("2026-09-18T00:10:00.000Z"))).toMatchObject({
      allowed: false,
      reason: "INVALID_REQUEST",
    });
  });
});
