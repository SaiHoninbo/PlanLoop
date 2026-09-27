import { describe, expect, it } from "vitest";
import { canonicalGoalVersionBytes, parseAuthoritativeGoalRepoBindingReadback, parseAuthoritativeGoalRepoBindingReadbackV1, parseAuthoritativeGoalRepoBindingReadbackV2, parseGoalContractPayload, parseGoalVersionBindingRequest, parseGoalVersionPredecessorAnchor, predecessorAnchorFromVerificationPolicy, GOAL_PREDECESSOR_ANCHOR_KIND, GOAL_PREDECESSOR_ANCHOR_VERSION, type GoalContractPayload } from "../src/goalBinding.js";
import { createHash } from "node:crypto";

const payload: GoalContractPayload = { objective: "bind", acceptanceCriteria: [{ criterionId: "c1", description: "works", required: true, verification: { verifierId: "tests", verifierVersion: "1", verifierPolicyVersion: "1", typedParameters: {}, expectedResult: { passed: true }, freeFormCommand: false } }], constraints: [], nonGoals: [], stopConditions: [], verificationPolicy: {} };

describe("Goal binding contracts", () => {
  it("parses strict G2 payloads and rejects unknown nested fields", () => {
    expect(parseGoalContractPayload(payload).objective).toBe("bind");
    expect(() => parseGoalContractPayload({ ...payload, extra: true })).toThrow();
    expect(() => parseGoalContractPayload({ ...payload, acceptanceCriteria: [{ ...payload.acceptanceCriteria[0], verification: { ...payload.acceptanceCriteria[0].verification, freeFormCommand: true } }] })).toThrow();
  });
  it("parses an explicit bounded same-Goal predecessor anchor", () => {
    const id = "11111111-1111-4111-8111-111111111111";
    const anchor = {
      kind: GOAL_PREDECESSOR_ANCHOR_KIND,
      version: GOAL_PREDECESSOR_ANCHOR_VERSION,
      predecessorGoalVersionId: id,
      predecessorGoalRepoBindingId: id,
      custodyId: id,
      revision: 3,
      identityDigest: "A".repeat(64),
    };
    expect(parseGoalVersionPredecessorAnchor(anchor)).toEqual({ ...anchor, identityDigest: "a".repeat(64) });
    expect(predecessorAnchorFromVerificationPolicy({ predecessorAnchor: anchor })).toEqual({ ...anchor, identityDigest: "a".repeat(64) });
    const parsed = parseGoalContractPayload({ ...payload, verificationPolicy: { predecessorAnchor: anchor } });
    expect(parsed.verificationPolicy).toEqual({ predecessorAnchor: { ...anchor, identityDigest: "a".repeat(64) } });
  });
  it("rejects missing, unsupported, or extra predecessor-anchor fields", () => {
    const id = "11111111-1111-4111-8111-111111111111";
    const anchor = { kind: GOAL_PREDECESSOR_ANCHOR_KIND, version: GOAL_PREDECESSOR_ANCHOR_VERSION, predecessorGoalVersionId: id, predecessorGoalRepoBindingId: id, custodyId: id, revision: 1, identityDigest: "a".repeat(64) };
    expect(() => parseGoalVersionPredecessorAnchor({ ...anchor, revision: 0 })).toThrow();
    expect(() => parseGoalVersionPredecessorAnchor({ ...anchor, version: 2 })).toThrow();
    expect(() => parseGoalVersionPredecessorAnchor({ ...anchor, extra: true })).toThrow();
    expect(() => parseGoalContractPayload({ ...payload, verificationPolicy: { predecessorAnchor: null } })).toThrow();
  });
  it("requires explicit goalVersionId and expected revision", () => {
    expect(parseGoalVersionBindingRequest({ workspaceId: "w", sessionId: "s", goalId: "g", goalVersionId: "v", expectedAuthorityRevision: 1, repositoryId: "r", canonicalRemoteIdentity: "https://example", branch: "main", inheritedHead: "h", inheritedStatusDigest: "d" }).goalVersionId).toBe("v");
    expect(() => parseGoalVersionBindingRequest({ goalId: "g" })).toThrow();
  });
  it("canonicalizes nested object keys while preserving array order and schema version", () => {
    const ordered = { ...payload, verificationPolicy: { a: true, z: { a: 1, b: 2 } }, acceptanceCriteria: [{ ...payload.acceptanceCriteria[0], verification: { ...payload.acceptanceCriteria[0].verification, typedParameters: { a: 1, z: 2 }, expectedResult: { a: 1, z: 2 } } }] };
    const reordered = { ...payload, verificationPolicy: { z: { b: 2, a: 1 }, a: true }, acceptanceCriteria: [{ ...payload.acceptanceCriteria[0], verification: { ...payload.acceptanceCriteria[0].verification, typedParameters: { z: 2, a: 1 }, expectedResult: { z: 2, a: 1 } } }] };
    const digest = (value: unknown, schema: number) => createHash("sha256").update(canonicalGoalVersionBytes(value as typeof payload, schema)).digest("hex");
    expect(digest(ordered, 1)).toBe(digest(reordered, 1));
    expect(digest(ordered, 1)).not.toBe(digest(ordered, 2));
    expect(digest({ ...ordered, constraints: ["b", "a"] }, 1)).not.toBe(digest({ ...ordered, constraints: ["a", "b"] }, 1));
    expect(() => canonicalGoalVersionBytes({ ...payload, verificationPolicy: { bad: Number.NaN } }, 1)).toThrow();
  });
  it("parses the redacted authoritative projection strictly and checks identity consistency", () => {
    const id = "11111111-1111-4111-8111-111111111111";
    const digest = "a".repeat(64);
    const readback = { authority: "CLOUD_AUTHORITATIVE", source: "cloud_control_plane", goal: { goalId: id, workspaceId: id, organizationId: id, codexGoalId: "provider-goal", status: "ACTIVE", planloopDisposition: null, providerState: null }, goalVersion: { goalVersionId: id, goalVersion: 1, contractDigest: digest, contractSchemaVersion: 1 }, binding: { bindingId: id, workspaceId: id, sessionId: id, goalId: id, goalVersionId: id, goalVersion: 1, legacyActiveGoalRef: "provider-goal", repositoryId: id, canonicalRemoteIdentity: "https://github.com/example/planloop.git", branch: "main", inheritedHead: "f".repeat(40), inheritedStatusDigest: digest, authorityRevision: 2, boundAt: "2026-09-03T08:00:00.000Z" } };
    expect(parseAuthoritativeGoalRepoBindingReadback(readback).binding.boundAt).toBe("2026-09-03T08:00:00.000Z");
    for (const status of ["CLOSED_PASS", "CLOSED_PASS_WITH_DECLARED_LIMITS", "CLOSED_NOT_ACHIEVED", "CANCELLED"] as const) {
      expect(parseAuthoritativeGoalRepoBindingReadback({ ...readback, goal: { ...readback.goal, status } }).goal.status).toBe(status);
    }
    expect(() => parseAuthoritativeGoalRepoBindingReadback({ ...readback, binding: { ...readback.binding, boundByUserId: id } })).toThrow();
    expect(() => parseAuthoritativeGoalRepoBindingReadback({ ...readback, goal: { ...readback.goal, codexGoalId: "different" } })).toThrow();
  });
  it("keeps V1 frozen while V2 is explicitly selected by the consumer", () => {
    const id = "11111111-1111-4111-8111-111111111111";
    const v1 = { authority: "CLOUD_AUTHORITATIVE", source: "cloud_control_plane", goal: { goalId: id, workspaceId: id, organizationId: id, codexGoalId: "provider-goal", planloopDisposition: null, providerState: null }, goalVersion: { goalVersionId: id, goalVersion: 1, contractDigest: "a".repeat(64), contractSchemaVersion: 1 }, binding: { bindingId: id, workspaceId: id, sessionId: id, goalId: id, goalVersionId: id, goalVersion: 1, legacyActiveGoalRef: "provider-goal", repositoryId: id, canonicalRemoteIdentity: "https://github.com/example/planloop.git", branch: "main", inheritedHead: "f".repeat(40), inheritedStatusDigest: "a".repeat(64), authorityRevision: 2, boundAt: "2026-09-03T08:00:00.000Z" } };
    expect(parseAuthoritativeGoalRepoBindingReadbackV1(v1).goal).not.toHaveProperty("status");
    expect(() => parseAuthoritativeGoalRepoBindingReadbackV2(v1)).toThrow();
    const v2 = { ...v1, goal: { ...v1.goal, status: "ACTIVE" } };
    expect(parseAuthoritativeGoalRepoBindingReadbackV2(v2).goal.status).toBe("ACTIVE");
    expect(() => parseAuthoritativeGoalRepoBindingReadbackV1(v2)).toThrow();
  });
});
