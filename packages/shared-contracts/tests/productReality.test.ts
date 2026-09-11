import { describe, expect, it } from "vitest";
import {
  parseProductRealityReadback,
  productRealityDigest,
  resolveProductReality,
  type ProductRealityEvidence,
  type ProductRealityReadback,
  type ProductRealityRepositoryIdentity,
} from "../src/productReality.js";

const observedAt = "2026-09-11T09:00:00.000Z";
const head = "a".repeat(40);

const repositoryIdentity: ProductRealityRepositoryIdentity = {
  status: "PROVEN",
  repositoryId: null,
  remoteIdentity: "https://github.com/example/product",
  branch: "main",
  head,
  cleanliness: "CLEAN",
  provenance: {
    sourceReference: "local.readonly.git.observation",
    sourceRevision: head,
    observedAt,
    payloadDigest: "b".repeat(64),
  },
};

function evidence(kind: ProductRealityEvidence["kind"], status: ProductRealityEvidence["status"] = "PROVEN"): ProductRealityEvidence {
  return {
    kind,
    status,
    sourceReference: `test.${kind.toLowerCase()}`,
    sourceRevision: head,
    observedAt,
    payloadDigest: "c".repeat(64),
    detail: `${kind} evidence`,
  };
}

function resolve(evidenceItems: ProductRealityEvidence[]) {
  return resolveProductReality({
    source: "COMPOSED_READONLY",
    observedAt,
    repositoryIdentity,
    planloopContinuity: "ZERO",
    continuityProvenance: {
      sourceReference: "cloud.fresh-session.readback",
      sourceRevision: "fresh-session-v1",
      observedAt,
      payloadDigest: "d".repeat(64),
    },
    evidence: evidenceItems,
  });
}

describe("Product Reality resolution", () => {
  it("recognizes an existing mature product even with zero PlanLoop continuity", () => {
    const result = resolve([evidence("REPOSITORY_IDENTITY"), evidence("SOURCE_STRUCTURE"), evidence("DESIGN_ARTIFACT"), evidence("PLANLOOP_CONTINUITY")]);
    expect(result.result).toBe("EXISTING_PRODUCT");
    expect(result.nextCapability).toBe("EXISTING_DESIGN_GUARD");
    expect(result.planloopContinuity).toBe("ZERO");
  });

  it("does not infer greenfield from zero Workspace/Intent evidence", () => {
    const result = resolve([evidence("PLANLOOP_CONTINUITY")]);
    expect(result.result).toBe("PRODUCT_REALITY_NOT_PROVEN");
    expect(result.nextCapability).toBe("BOUNDED_PRODUCT_REALITY_DISCOVERY");
  });

  it("does not infer greenfield from a missing repository binding", () => {
    const result = resolve([evidence("REPOSITORY_IDENTITY")]);
    expect(result.result).toBe("PRODUCT_REALITY_NOT_PROVEN");
  });

  it("accepts only positive explicit proof for greenfield", () => {
    const result = resolve([evidence("EXPLICIT_GREENFIELD_DECLARATION")]);
    expect(result.result).toBe("GREENFIELD_PROVEN");
    expect(result.nextCapability).toBe("FIRST_INTENT_SHAPING");
  });

  it("recognizes source reality when no Goal or Intent can be recovered", () => {
    const result = resolve([evidence("SOURCE_STRUCTURE"), evidence("DESIGN_ARTIFACT")]);
    expect(result.result).toBe("EXISTING_PRODUCT");
  });

  it("fails closed for partial or contradictory evidence", () => {
    expect(resolve([evidence("SOURCE_STRUCTURE", "PARTIAL")]).result).toBe("PRODUCT_REALITY_NOT_PROVEN");
    expect(resolve([evidence("SOURCE_STRUCTURE"), evidence("EXPLICIT_GREENFIELD_DECLARATION")]).result).toBe("PRODUCT_REALITY_NOT_PROVEN");
    expect(resolve([evidence("SOURCE_STRUCTURE", "CONTRADICTORY")]).result).toBe("PRODUCT_REALITY_NOT_PROVEN");
  });

  it("never creates Goal/Intent or grants execution authority", () => {
    const result = resolve([evidence("SOURCE_STRUCTURE")]);
    expect(result.authoritySummary).toEqual({ goalCreated: false, intentCreated: false, executionAuthorized: false, writerCustodyChanged: false });
  });

  it("has a verifiable digest and rejects tampering", () => {
    const result = resolve([evidence("SOURCE_STRUCTURE")]);
    expect(productRealityDigest(result)).toBe(result.contentDigest);
    expect(parseProductRealityReadback(result)).toEqual(result);
    expect(() => parseProductRealityReadback({ ...result, result: "GREENFIELD_PROVEN" })).toThrow(/Product Reality (?:result does not match evidence|next capability|digest mismatch)/);

    const forgedCore = { ...result, result: "GREENFIELD_PROVEN" as const, nextCapability: "FIRST_INTENT_SHAPING" as const };
    const { contentDigest: _originalDigest, ...withoutDigest } = forgedCore;
    const forged = { ...forgedCore, contentDigest: productRealityDigest(withoutDigest as ProductRealityReadback) };
    expect(() => parseProductRealityReadback(forged)).toThrow(/result does not match evidence/);
  });
});
