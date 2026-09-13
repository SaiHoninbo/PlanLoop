import { createHash } from "node:crypto";
import { describe, expect, it } from "vitest";
import {
  canonicalGoalVersionBytes,
  parseGoalContractPayload,
  parseAuthoritativeGoalRepoBindingReadback,
  parseArchitectureInvariants,
  evaluateArchitectureConformance,
  type GoalContractPayload,
} from "../src/index.js";

const base: GoalContractPayload = {
  objective: "deliver",
  acceptanceCriteria: [],
  constraints: [],
  nonGoals: [],
  stopConditions: [],
  verificationPolicy: {},
};

const invariant = {
  invariantId: "PRIMARY_PLUGIN_INGRESS",
  requiredCapability: "PLUGIN_INGRESS",
  requiredOwner: "EXTERNAL_PLANLOOP_MCP",
  forbiddenOwners: ["DESKTOP_8888"],
  requiredRole: null,
  forbiddenRoles: ["PRIMARY_PLUGIN_INGRESS"],
};

describe("Goal contract schema versions and architecture conformance", () => {
  it("keeps strict V1 byte-compatible and rejects architecture fields", () => {
    expect(parseGoalContractPayload(base)).toEqual(base);
    expect(() => parseGoalContractPayload({ ...base, architectureInvariants: [] }, 1)).toThrow();
    const digest = createHash("sha256").update(canonicalGoalVersionBytes(base, 1)).digest("hex");
    expect(digest).toMatch(/^[a-f0-9]{64}$/);
  });

  it("requires and validates typed V2 architecture invariants", () => {
    const parsed = parseGoalContractPayload({ ...base, architectureInvariants: [invariant] }, 2);
    expect(parsed.architectureInvariants).toEqual([invariant]);
    expect(() => parseGoalContractPayload(base, 2)).toThrow();
    expect(() => parseGoalContractPayload({ ...base, architectureInvariants: [{ ...invariant, requiredOwner: "" }] }, 2)).toThrow();
    expect(() => parseGoalContractPayload({ ...base, architectureInvariants: [invariant, invariant] }, 2)).toThrow();
    expect(() => parseGoalContractPayload(base, 99)).toThrow("UNSUPPORTED_GOAL_CONTRACT_SCHEMA");
  });

  it("separates capability fit from wrong owner and fails conformance closed", () => {
    const result = evaluateArchitectureConformance({
      invariants: parseArchitectureInvariants([invariant]),
      observations: [{ capability: "PLUGIN_INGRESS", owner: "DESKTOP_8888", role: null, provenance: "fixture" }],
      legacyImplementation: "PRESENT",
    });
    expect(result.primitiveOwnerFit[0]).toMatchObject({ capabilityFit: "PASS", ownerFit: "FAIL" });
    expect(result.architectureConformance).toBe("ARCHITECTURE_DRIFT");
    expect(result.legacyImplementation).toBe("PRESENT");
  });

  it("keeps missing owner facts NOT_PROVEN and accepts a conformant owner", () => {
    const invariants = parseArchitectureInvariants([invariant]);
    expect(evaluateArchitectureConformance({ invariants }).architectureConformance).toBe("NOT_PROVEN");
    expect(evaluateArchitectureConformance({ invariants, observations: [{ capability: "PLUGIN_INGRESS", owner: null, role: null, provenance: null }] }).primitiveOwnerFit[0]?.ownerFit).toBe("NOT_PROVEN");
    expect(evaluateArchitectureConformance({ invariants, observations: [{ capability: "PLUGIN_INGRESS", owner: "EXTERNAL_PLANLOOP_MCP", role: null, provenance: "fixture" }] }).architectureConformance).toBe("CONFORMANT");
  });

  it("accepts a redacted V2 Goal readback with typed invariants and no raw payload", () => {
    const id = "11111111-1111-4111-8111-111111111111";
    const payload = { ...base, architectureInvariants: [invariant] };
    const contractDigest = createHash("sha256").update(canonicalGoalVersionBytes(payload, 2)).digest("hex");
    const readback = {
      authority: "CLOUD_AUTHORITATIVE",
      source: "cloud_control_plane",
      goal: { goalId: id, workspaceId: id, organizationId: id, codexGoalId: "provider-goal", planloopDisposition: null, providerState: null },
      goalVersion: { goalVersionId: id, goalVersion: 2, contractDigest, contractSchemaVersion: 2, architectureInvariants: [invariant] },
      providerThread: null,
      repositoryLocation: null,
      binding: { bindingId: id, workspaceId: id, sessionId: id, goalId: id, goalVersionId: id, goalVersion: 2, legacyActiveGoalRef: "provider-goal", repositoryId: id, canonicalRemoteIdentity: "https://github.com/example/planloop.git", branch: "main", inheritedHead: "f".repeat(40), inheritedStatusDigest: "a".repeat(64), authorityRevision: 1, boundAt: "2026-09-03T08:00:00.000Z" },
    };
    expect(parseAuthoritativeGoalRepoBindingReadback(readback).goalVersion.architectureInvariants).toEqual([invariant]);
    expect(() => parseAuthoritativeGoalRepoBindingReadback({ ...readback, goalVersion: { ...readback.goalVersion, contractPayload: payload, architectureInvariants: [] } })).toThrow(/projection mismatch/u);
  });
});
