import { describe, expect, it } from "vitest";
import { canonicalGoalVersionBytes, parseGoalContractPayload, parseGoalVersionBindingRequest, type GoalContractPayload } from "../src/goalBinding.js";
import { createHash } from "node:crypto";

const payload: GoalContractPayload = { objective: "bind", acceptanceCriteria: [{ criterionId: "c1", description: "works", required: true, verification: { verifierId: "tests", verifierVersion: "1", verifierPolicyVersion: "1", typedParameters: {}, expectedResult: { passed: true }, freeFormCommand: false } }], constraints: [], nonGoals: [], stopConditions: [], verificationPolicy: {} };

describe("Goal binding contracts", () => {
  it("parses strict G2 payloads and rejects unknown nested fields", () => {
    expect(parseGoalContractPayload(payload).objective).toBe("bind");
    expect(() => parseGoalContractPayload({ ...payload, extra: true })).toThrow();
    expect(() => parseGoalContractPayload({ ...payload, acceptanceCriteria: [{ ...payload.acceptanceCriteria[0], verification: { ...payload.acceptanceCriteria[0].verification, freeFormCommand: true } }] })).toThrow();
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
});
