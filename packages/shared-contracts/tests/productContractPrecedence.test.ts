import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { evaluateProductContractPrecedence, resolveSemanticRuntimeContractPrecedence } from "../src/productContractPrecedence.js";

const accepted = "a".repeat(64);
const incoming = "b".repeat(64);

describe("Product Contract precedence", () => {
  it("discovers current semantic runtime authority before historical G2/GPL-MA compatibility", () => {
    const manifest = {
      currentBaseline: "PLANLOOP_SEMANTIC_RUNTIME_CONVERGENCE_V1",
      currentAuthority: true,
      historicalCompatibility: [
        { artifactId: "PL_GOAL_DRIVEN_EXECUTION_G2_CONTRACT_V1", currentAuthority: false, supersededBy: "PLANLOOP_SEMANTIC_RUNTIME_CONVERGENCE_V1" },
        { artifactId: "PL_GPL_MA_FOUNDATION_CONTRACT_V1", currentAuthority: false, supersededBy: "PLANLOOP_SEMANTIC_RUNTIME_CONVERGENCE_V1" },
      ],
    } as const;
    expect(resolveSemanticRuntimeContractPrecedence(manifest, ["PL_GPL_MA_FOUNDATION_CONTRACT_V1", "PL_GOAL_DRIVEN_EXECUTION_G2_CONTRACT_V1", "PLANLOOP_SEMANTIC_RUNTIME_CONVERGENCE_V1"])).toEqual({ artifactId: "PLANLOOP_SEMANTIC_RUNTIME_CONVERGENCE_V1", authority: "CURRENT" });
    expect(resolveSemanticRuntimeContractPrecedence(manifest, ["PLANLOOP_SEMANTIC_RUNTIME_CONVERGENCE_V1", "PL_GOAL_DRIVEN_EXECUTION_G2_CONTRACT_V1"])).toEqual({ artifactId: "PLANLOOP_SEMANTIC_RUNTIME_CONVERGENCE_V1", authority: "CURRENT" });
    expect(resolveSemanticRuntimeContractPrecedence(manifest, ["PL_GPL_MA_FOUNDATION_CONTRACT_V1", "PL_GOAL_DRIVEN_EXECUTION_G2_CONTRACT_V1"])).toEqual({ artifactId: "PL_GOAL_DRIVEN_EXECUTION_G2_CONTRACT_V1", authority: "HISTORICAL_COMPATIBILITY" });
  });

  it("resolves the checked-in supersession manifest instead of only testing an in-memory copy", () => {
    const manifest = JSON.parse(readFileSync(resolve(import.meta.dirname, "../../../docs/PLANLOOP_SEMANTIC_RUNTIME_SUPERSESSION_V1.json"), "utf8"));
    expect(resolveSemanticRuntimeContractPrecedence(manifest, ["PL_GPL_MA_FOUNDATION_CONTRACT_V1", "PL_GOAL_DRIVEN_EXECUTION_G2_CONTRACT_V1", "PLANLOOP_SEMANTIC_RUNTIME_CONVERGENCE_V1"])).toMatchObject({ artifactId: "PLANLOOP_SEMANTIC_RUNTIME_CONVERGENCE_V1", authority: "CURRENT" });
  });
  it("does not promote an existing capability discovery", () => {
    const result = evaluateProductContractPrecedence({ acceptedContractDigest: accepted, incomingContractDigest: incoming });
    expect(result).toMatchObject({ allowed: false, decision: "REJECTED", reason: "PROMOTION_DISPOSITION_REQUIRED" });
  });

  it.each(["Email OTP", "8787/8888", "Cloudflare Access/MCP Portal"]) (
    "keeps %s as discovery until an explicit Product Contract promotion exists",
    capability => {
      const result = evaluateProductContractPrecedence({
        acceptedContractDigest: accepted,
        incomingContractDigest: incoming,
        evidenceReferences: [`capability:${capability}`],
      });
      expect(result).toMatchObject({ allowed: false, decision: "REJECTED", reason: "PROMOTION_DISPOSITION_REQUIRED" });
    },
  );

  it("keeps an unchanged accepted contract as a no-op", () => {
    expect(evaluateProductContractPrecedence({ acceptedContractDigest: accepted, incomingContractDigest: accepted })).toEqual({
      allowed: true,
      decision: "NO_CHANGE",
      reason: "UNCHANGED_CONTRACT",
    });
  });

  it("rejects promotion without PM/Human authority", () => {
    const result = evaluateProductContractPrecedence({
      acceptedContractDigest: accepted,
      incomingContractDigest: incoming,
      predecessorContractDigest: accepted,
      disposition: "PROMOTE_REQUIRED_CHANGE",
      promotionBasis: "NEW_EVIDENCE",
      evidenceReferences: ["evidence-1"],
      authority: "NONE",
    });
    expect(result.reason).toBe("PM_HUMAN_AUTHORITY_REQUIRED");
  });

  it("allows only a fully grounded promotion", () => {
    expect(evaluateProductContractPrecedence({
      acceptedContractDigest: accepted,
      incomingContractDigest: incoming,
      predecessorContractDigest: accepted,
      disposition: "PROMOTE_REQUIRED_CHANGE",
      promotionBasis: "MATERIAL_CONTRADICTION",
      evidenceReferences: ["evidence-1"],
      authority: "PM_HUMAN",
    })).toEqual({ allowed: true, decision: "PROMOTION_REQUIRED", reason: "PROMOTION_AUTHORIZED" });
  });

  it("fails closed when the accepted contract identity is absent or predecessor drifts", () => {
    expect(evaluateProductContractPrecedence({ acceptedContractDigest: null, incomingContractDigest: incoming }).reason)
      .toBe("ACCEPTED_CONTRACT_NOT_PROVEN");
    expect(evaluateProductContractPrecedence({
      acceptedContractDigest: accepted,
      incomingContractDigest: incoming,
      predecessorContractDigest: "c".repeat(64),
      disposition: "PROMOTE_REQUIRED_CHANGE",
      promotionBasis: "ACCEPTANCE_GAP",
      evidenceReferences: ["gap-1"],
      authority: "PM_HUMAN",
    }).reason).toBe("PREDECESSOR_CONTRACT_MISMATCH");
  });
});
