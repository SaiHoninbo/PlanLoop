import { describe, expect, it } from "vitest";
import {
  evaluateContradictionSearchProof,
  evaluateRequiredContradictionSearches,
  parseContradictionSearchProof,
  parseGoalContractV2Payload,
  requiredContradictionSearchRequirements,
  type ContradictionSearchProof,
} from "../src/index.js";

const requirement = {
  requirementId: "search-1",
  claimId: "claim-1",
  surfaceId: "repo:src/",
  strategyId: "symbol-and-test-search-v1",
};

const source = { revision: "90cfd677300f91fbbfb3841cbfffc6c597e5af0a", digest: "a".repeat(64) };

const proof = (overrides: Partial<ContradictionSearchProof> = {}): ContradictionSearchProof => ({
  contractVersion: 1,
  proofId: "proof-1",
  ...requirement,
  sourceRevision: source.revision,
  sourceDigest: source.digest,
  executedAt: "2026-09-28T00:00:00.000Z",
  verifierId: "verifier:test-suite",
  result: "NO_CONTRADICTION_FOUND_WITHIN_DECLARED_SURFACE",
  contradictionEvidenceIds: [],
  ...overrides,
});

describe("bounded contradiction-search proof", () => {
  it("proves a required search only for the exact declared claim, surface, strategy, and source", () => {
    const result = evaluateContradictionSearchProof({
      proof: proof(),
      requirement,
      source,
      contradictionEvidenceBindings: [],
      now: Date.parse("2026-09-28T00:01:00.000Z"),
    });

    expect(result.state).toBe("NO_CONTRADICTION_FOUND_WITHIN_DECLARED_SURFACE");
    expect(result.reason).toBe("MATCHED_REQUIREMENT_AND_SOURCE");
  });

  it("does not widen the bounded negative result into a global claim", () => {
    const parsed = parseContradictionSearchProof(proof());

    expect(parsed?.result).toBe("NO_CONTRADICTION_FOUND_WITHIN_DECLARED_SURFACE");
    expect(parsed?.surfaceId).toBe(requirement.surfaceId);
    expect(parsed?.strategyId).toBe(requirement.strategyId);
    expect(parsed?.result).not.toBe("NO_CONTRADICTION_EXISTS");
  });

  it("reports a found contradiction only with at least one evidence identity", () => {
    const found = proof({ result: "FOUND_CONTRADICTION", contradictionEvidenceIds: ["evidence-7"] });
    expect(evaluateContradictionSearchProof({
      proof: found,
      requirement,
      source,
      contradictionEvidenceBindings: [{ evidenceId: "evidence-7", claimId: "claim-1", relation: "CONTRADICTS" }],
    }).state).toBe("FOUND_CONTRADICTION");
    expect(evaluateContradictionSearchProof({
      proof: found,
      requirement,
      source,
      contradictionEvidenceBindings: [{ evidenceId: "evidence-7", claimId: "another-claim", relation: "CONTRADICTS" }],
    })).toMatchObject({ state: "NOT_PROVEN", reason: "CONTRADICTION_EVIDENCE_NOT_BOUND_TO_CLAIM" });
    expect(parseContradictionSearchProof({ ...found, contradictionEvidenceIds: [] })).toBeNull();
  });

  it("keeps mismatched requirements, stale sources, and future-dated searches unproven", () => {
    expect(evaluateContradictionSearchProof({
      proof: proof(),
      requirement: { ...requirement, surfaceId: "repo:docs/" },
      source,
      contradictionEvidenceBindings: [],
    })).toMatchObject({ state: "NOT_PROVEN", reason: "REQUIREMENT_MISMATCH" });
    expect(evaluateContradictionSearchProof({
      proof: proof(),
      requirement,
      source: { ...source, revision: "stale-revision" },
      contradictionEvidenceBindings: [],
    })).toMatchObject({ state: "NOT_PROVEN", reason: "SOURCE_MISMATCH" });
    expect(evaluateContradictionSearchProof({
      proof: proof({ executedAt: "2026-09-29T00:00:00.000Z" }),
      requirement,
      source,
      contradictionEvidenceBindings: [],
      now: Date.parse("2026-09-28T00:00:00.000Z"),
    })).toMatchObject({ state: "NOT_PROVEN", reason: "FUTURE_DATED" });
  });

  it("rejects unknown fields and contradictions attached to a negative result", () => {
    expect(parseContradictionSearchProof({ ...proof(), token: "must-not-be-carried" })).toBeNull();
    expect(parseContradictionSearchProof({ ...proof(), contradictionEvidenceIds: ["evidence-7"] })).toBeNull();
    expect(parseContradictionSearchProof({ ...proof(), sourceDigest: "not-a-sha256-digest" })).toBeNull();
  });

  it("derives required searches from exact Goal V2 proof obligations and keeps missing or duplicate proofs unproven", () => {
    const contract = parseGoalContractV2Payload({
      objective: "prove one claim and search one declared surface",
      acceptanceClaims: [{ claimId: "claim-1", proposition: "bounded claim", scope: { repository: "planloop" }, required: true, criticality: "CRITICAL", applicability: "APPLICABLE" }],
      proofObligations: [{
        obligationId: "obligation-1",
        claimId: "claim-1",
        acceptableEvidenceClasses: ["TEST"],
        freshnessRequirement: { required: true },
        independenceRequirement: { required: true },
        completenessRequirement: { required: true },
        requiredContradictionSearches: [{ requirementId: "search-1", surfaceId: "repo:src/", strategyId: "symbol-and-test-search-v1" }],
      }],
      constraints: [], nonGoals: [], stopConditions: [], verificationPolicy: {},
    });
    const requirements = requiredContradictionSearchRequirements(contract);
    expect(requirements).toEqual([requirement]);

    expect(evaluateRequiredContradictionSearches({ requirements, proofs: [], source, contradictionEvidenceBindings: [] }).map(({ state, reason }) => ({ state, reason })))
      .toEqual([{ state: "NOT_PROVEN", reason: "REQUIRED_PROOF_MISSING" }]);
    expect(evaluateRequiredContradictionSearches({ requirements, proofs: [proof()], source, contradictionEvidenceBindings: [], now: Date.parse("2026-09-28T00:01:00.000Z") }))
      .toMatchObject([{ state: "NO_CONTRADICTION_FOUND_WITHIN_DECLARED_SURFACE", reason: "MATCHED_REQUIREMENT_AND_SOURCE" }]);
    expect(evaluateRequiredContradictionSearches({ requirements, proofs: [proof(), proof({ proofId: "proof-2" })], source, contradictionEvidenceBindings: [] }))
      .toMatchObject([{ state: "NOT_PROVEN", reason: "DUPLICATE_REQUIRED_PROOFS" }]);
  });
});
