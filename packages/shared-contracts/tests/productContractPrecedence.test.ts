import { describe, expect, it } from "vitest";
import { evaluateProductContractPrecedence } from "../src/productContractPrecedence.js";

const accepted = "a".repeat(64);
const incoming = "b".repeat(64);

describe("Product Contract precedence", () => {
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
