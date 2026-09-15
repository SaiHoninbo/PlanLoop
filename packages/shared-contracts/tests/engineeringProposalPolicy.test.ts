import { describe, expect, it } from "vitest";
import { engineeringProposalPolicyDigest, evaluateEngineeringProposalTransition, type EngineeringProposalPolicyInput } from "../src/engineeringProposalPolicy.js";

function proposal(overrides: Partial<EngineeringProposalPolicyInput> = {}): EngineeringProposalPolicyInput {
  return {
    currentMaturity: "FROZEN",
    frozenSemanticIdentityDigest: "frozen-semantic",
    incomingSemanticIdentityDigest: "new-semantic",
    incomingProposalDigest: "proposal-1",
    currentIntentId: "intent-1",
    proposalIntentId: "intent-1",
    ...overrides,
  };
}

describe("engineering proposal transition policy", () => {
  it("classifies a rewritten equivalent plan as ECHO_NO_CHANGE", () => {
    const result = evaluateEngineeringProposalTransition(proposal({ incomingProposalDigest: "rewritten-plan", incomingSemanticIdentityDigest: "frozen-semantic" }));
    expect(result.disposition).toBe("ECHO_NO_CHANGE");
    expect(result.frozenScopePreserved).toBe(true);
    expect(result.canMutateGoal).toBe(false);
  });

  it("keeps an ungrounded better-architecture suggestion as discovery", () => {
    expect(evaluateEngineeringProposalTransition(proposal()).disposition).toBe("KEEP_AS_DISCOVERY");
    expect(evaluateEngineeringProposalTransition(proposal({ requestedDisposition: "REQUIRED_CHANGE" })).disposition).toBe("KEEP_AS_DISCOVERY");
  });

  it("keeps explicit optional ideas out of frozen scope", () => {
    const result = evaluateEngineeringProposalTransition(proposal({ requestedDisposition: "OPTIONAL" }));
    expect(result.disposition).toBe("KEEP_AS_OPTIONAL");
    expect(result.frozenScopePreserved).toBe(true);
  });

  it("keeps explicit discovery proposals out of required scope even with evidence", () => {
    const result = evaluateEngineeringProposalTransition(proposal({
      requestedDisposition: "DISCOVERY",
      promotionBasis: "NEW_EVIDENCE",
      evidenceReferences: ["evidence-1"],
    }));
    expect(result.disposition).toBe("KEEP_AS_DISCOVERY");
    expect(result.frozenScopePreserved).toBe(true);
    expect(result.canMutateGoal).toBe(false);
  });

  it("promotes only with a qualifying basis, evidence reference, and matching Intent identity", () => {
    const result = evaluateEngineeringProposalTransition(proposal({ promotionBasis: "NEW_EVIDENCE", evidenceReferences: ["evidence-1"] }));
    expect(result.disposition).toBe("PROMOTE_REQUIRED_CHANGE");
    expect(result.frozenScopePreserved).toBe(false);
    expect(result.promotionBasis).toBe("NEW_EVIDENCE");
  });

  it("requires PM decision when promotion metadata is incomplete or identities conflict", () => {
    expect(evaluateEngineeringProposalTransition(proposal({ promotionBasis: "MATERIAL_CONTRADICTION" })).disposition).toBe("PM_DECISION_REQUIRED");
    expect(evaluateEngineeringProposalTransition(proposal({ promotionBasis: "ACCEPTANCE_GAP", evidenceReferences: ["gap-1"], proposalIntentId: "other-intent" })).disposition).toBe("PM_DECISION_REQUIRED");
  });

  it("does not grant authority based on provider identity", () => {
    const a = evaluateEngineeringProposalTransition(proposal({ proposalSource: "provider-a" }));
    const b = evaluateEngineeringProposalTransition(proposal({ proposalSource: "provider-b" }));
    expect(a.disposition).toBe(b.disposition);
    expect(a.authority).toBe("EVIDENCE_ONLY");
    expect(a.canMutateGoal).toBe(false);
  });

  it("does not loop an EXECUTION_READY writer into planning without contradiction", () => {
    const result = evaluateEngineeringProposalTransition(proposal({ currentMaturity: "EXECUTION", requestedDisposition: "REQUIRED_CHANGE" }));
    expect(result.disposition).toBe("KEEP_AS_DISCOVERY");
  });

  it("keeps bounded implementation issues outside this policy", () => {
    const result = evaluateEngineeringProposalTransition(proposal({ currentMaturity: "EXECUTION", requestedDisposition: "OPTIONAL" }));
    expect(result.disposition).toBe("KEEP_AS_OPTIONAL");
  });

  it("produces stable policy digests", () => {
    const result = evaluateEngineeringProposalTransition(proposal({ promotionBasis: "ACCEPTANCE_GAP", evidenceReferences: ["gap-1"] }));
    expect(engineeringProposalPolicyDigest(result)).toMatch(/^[a-f0-9]{64}$/u);
  });

  it("carries bounded convergence metadata and deterministic evidence", () => {
    const input = proposal({
      evidenceReferences: ["evidence-b", "evidence-a", "evidence-a"],
      convergence: {
        round: 2,
        maxRounds: 4,
        state: "FROZEN",
        frozenDecisionId: "decision-1",
        frozenDecisionDigest: "decision-digest-1",
      },
    });
    const first = evaluateEngineeringProposalTransition(input);
    const second = evaluateEngineeringProposalTransition({ ...input, proposalSource: "another-provider" });
    expect(first.convergence.round).toBe(2);
    expect(first.convergence.maxRounds).toBe(4);
    expect(first.convergence.state).toBe("FROZEN");
    expect(first.convergence.frozenDecisionId).toBe("decision-1");
    expect(first.convergence.decisionEvidence).toEqual(["evidence-a", "evidence-b"]);
    expect(first.convergence.decisionEvidenceDigest).toMatch(/^[a-f0-9]{64}$/u);
    expect(first.convergence.decisionEvidenceDigest).toBe(second.convergence.decisionEvidenceDigest);
    expect(first.canMutateGoal).toBe(false);
  });

  it("fails closed when a bounded round or frozen decision identity is invalid", () => {
    expect(evaluateEngineeringProposalTransition(proposal({ convergence: { round: 9, maxRounds: 8, state: "CONVERGING" } })).disposition)
      .toBe("PM_DECISION_REQUIRED");
    const result = evaluateEngineeringProposalTransition(proposal({ convergence: { state: "FROZEN", round: 1, maxRounds: 2 } }));
    expect(result.disposition).toBe("PM_DECISION_REQUIRED");
    expect(result.rationale).toBe("CONVERGENCE_METADATA_INVALID");
    expect(result.frozenScopePreserved).toBe(true);
  });

  it("keeps optional and echoed proposals non-authorizing with convergence state", () => {
    const optional = evaluateEngineeringProposalTransition(proposal({
      requestedDisposition: "OPTIONAL",
      convergence: { round: 1, maxRounds: 3, state: "CONVERGING" },
    }));
    expect(optional.disposition).toBe("KEEP_AS_OPTIONAL");
    expect(optional.convergence.state).toBe("CONVERGING");
    const echo = evaluateEngineeringProposalTransition(proposal({
      incomingSemanticIdentityDigest: "frozen-semantic",
      convergence: { round: 1, maxRounds: 3, state: "CONVERGING" },
    }));
    expect(echo.disposition).toBe("ECHO_NO_CHANGE");
    expect(echo.canMutateGoal).toBe(false);
  });
});
