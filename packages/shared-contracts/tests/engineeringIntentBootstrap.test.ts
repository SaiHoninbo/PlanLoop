import { describe, expect, it } from "vitest";
import {
  ENGINEERING_INTENT_KIND,
  ENGINEERING_INTENT_VERSION,
  PM_OPERATING_CONTRACT,
  engineeringIntentDigest,
  pmOperatingContractDigest,
  parseEngineeringIntent,
  parseEngineeringIntentV2,
} from "../src/index.js";
import { parseEngineeringIntentBootstrap, pmBootstrapBatonForState, pmBootstrapNextActionForState } from "../src/engineeringIntentBootstrap.js";

const criterion = {
  criterionId: "criterion-1",
  description: "The bootstrap remains deterministic and bounded.",
  required: true,
  verification: {
    verifierId: "planloop.verifier",
    verifierVersion: "1",
    verifierPolicyVersion: "1",
    typedParameters: { mode: "bounded" },
    expectedResult: { outcome: "PASS" },
    freeFormCommand: false,
  },
};

function payload(state: "INTENT_DRAFT" | "NEEDS_ENGINEERING_READBACK" | "NEEDS_HUMAN_DECISION" | "INTENT_READY") {
  return parseEngineeringIntent({
    kind: ENGINEERING_INTENT_KIND,
    version: ENGINEERING_INTENT_VERSION,
    intentId: "intent-bootstrap-1",
    state,
    originalHumanIntentReference: "human-request-1",
    problem: "The PM must recover intent without chat memory.",
    desiredOutcome: "A bounded Cloud PM bootstrap exists.",
    currentReality: "The contract is local-only.",
    targetCapability: "Cloud-authoritative intent readback.",
    engineeringDelta: "Persist typed revisions and expose a PM projection.",
    nonGoals: ["execution"],
    acceptance: [criterion],
    assumptions: [],
    unresolvedMaterialDecisions: state === "NEEDS_HUMAN_DECISION" ? [{ decisionId: "decision-1", question: "Which product policy applies?", impact: "Changes user-visible behavior." }] : [],
    engineeringQuestions: state === "NEEDS_ENGINEERING_READBACK" ? [{ questionId: "question-1", question: "Which repository boundary owns this?" }] : [],
    revisionIdentity: { revisionId: "revision-1", revisionNumber: 1, reason: "HUMAN_REQUIREMENT_CHANGED" },
  });
}

describe("Engineering Intent PM bootstrap contract", () => {
  it("maps lifecycle states to baton and next action without granting execution", () => {
    expect(pmBootstrapBatonForState("INTENT_DRAFT")).toBe("WEB_GPT_PM");
    expect(pmBootstrapBatonForState("NEEDS_ENGINEERING_READBACK")).toBe("CODEX_READONLY");
    expect(pmBootstrapBatonForState("NEEDS_HUMAN_DECISION")).toBe("HUMAN");
    expect(pmBootstrapNextActionForState("INTENT_READY")).toBe("ADMIT_GOAL");
  });

  it("accepts the bounded authoritative PM shape", () => {
    const current = payload("NEEDS_ENGINEERING_READBACK");
    const bootstrap = {
      kind: "planloop.engineering-intent-pm-bootstrap" as const,
      version: 1 as const,
      operatingContract: { id: "ENGINEERING_INTENT_AND_PM_OPERATING_CONTRACT_V1" as const, version: 1 as const, digest: pmOperatingContractDigest(), contract: PM_OPERATING_CONTRACT },
      identity: { role: "WEB_GPT_PM" as const },
      intent: { id: current.intentId, revision: 1, revisionId: current.revisionIdentity.revisionId, state: current.state, payloadDigest: engineeringIntentDigest(current), payload: current },
      goal: { id: null, authority: "NOT_PROVEN" as const, relationship: "NONE" as const },
      baton: { owner: "CODEX_READONLY" as const, state: current.state },
      nextAction: "REQUEST_ENGINEERING_READBACK" as const,
      responsibility: PM_OPERATING_CONTRACT.responsibilities,
      unresolved: { engineeringQuestions: current.engineeringQuestions, materialDecisions: current.unresolvedMaterialDecisions },
      provenance: { intent: "CLOUD_AUTHORITATIVE" as const, goal: "NOT_PROVEN" as const },
      authority: { executionAuthorized: false as const },
    };
    expect(parseEngineeringIntentBootstrap(bootstrap)).toEqual(bootstrap);
    expect(() => parseEngineeringIntentBootstrap({ ...bootstrap, authority: { executionAuthorized: true } })).toThrow();
    expect(() => parseEngineeringIntentBootstrap({ ...bootstrap, baton: { owner: "HUMAN", state: current.state } })).toThrow();
    expect(() => parseEngineeringIntentBootstrap({ ...bootstrap, responsibility: { ...bootstrap.responsibility, cloud: [] } })).toThrow();
    expect(() => parseEngineeringIntentBootstrap({ ...bootstrap, unresolved: { engineeringQuestions: [], materialDecisions: [] } })).toThrow();
    expect(() => parseEngineeringIntentBootstrap({ ...bootstrap, goal: { id: "goal-1", authority: "NOT_PROVEN", relationship: "NONE" } })).toThrow();
  });

  it("accepts a version-dispatched V2 payload without changing bootstrap authority", () => {
    const current = parseEngineeringIntentV2({
      ...payload("INTENT_DRAFT"),
      version: 2,
      semanticRequirements: [{ semanticId: "bootstrap.v2", statement: "V2 semantic data is preserved.", semanticClass: "ACCEPTANCE_REQUIREMENT", closureBlocking: false }],
    });
    const bootstrap = {
      kind: "planloop.engineering-intent-pm-bootstrap" as const,
      version: 1 as const,
      operatingContract: { id: "ENGINEERING_INTENT_AND_PM_OPERATING_CONTRACT_V1" as const, version: 1 as const, digest: pmOperatingContractDigest(), contract: PM_OPERATING_CONTRACT },
      identity: { role: "WEB_GPT_PM" as const },
      intent: { id: current.intentId, revision: 1, revisionId: current.revisionIdentity.revisionId, state: current.state, payloadDigest: engineeringIntentDigest(current), payload: current },
      goal: { id: null, authority: "NOT_PROVEN" as const, relationship: "NONE" as const },
      baton: { owner: "WEB_GPT_PM" as const, state: current.state },
      nextAction: "CONTINUE_DRAFT" as const,
      responsibility: PM_OPERATING_CONTRACT.responsibilities,
      unresolved: { engineeringQuestions: current.engineeringQuestions, materialDecisions: current.unresolvedMaterialDecisions },
      provenance: { intent: "CLOUD_AUTHORITATIVE" as const, goal: "NOT_PROVEN" as const },
      authority: { executionAuthorized: false as const },
    };
    expect(parseEngineeringIntentBootstrap(bootstrap)).toEqual(bootstrap);
    expect(bootstrap.authority.executionAuthorized).toBe(false);
  });
});
