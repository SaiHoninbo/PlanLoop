import { createHash } from "node:crypto";
import { describe, expect, it } from "vitest";
import { canonicalGoalVersionBytes, parseGoalContractPayloadByVersion, type GoalVerificationContract } from "../src/goalBinding.js";
import { parseGoalContractV2Payload } from "../src/goalContractV2.js";
import { projectGoalV2ExecutableVerification, readGoalExecutableVerifierBindingsV1 } from "../src/goalExecutableVerifierBindingV1.js";

const verification: GoalVerificationContract = { verifierId: "planloop.qemu.readonly.candidate.v1", verifierVersion: "1.1.0", verifierPolicyVersion: "readonly-candidate-v2", typedParameters: { timeoutMs: 2000 }, expectedResult: { status: "PASS" }, freeFormCommand: false };
function payload() {
  return {
    objective: "No semantic text is an executable command", constraints: [], nonGoals: [], stopConditions: [],
    acceptanceClaims: [{ claimId: "candidate-claim", proposition: "pnpm test is prose, not a command selection", scope: { kind: "CANDIDATE_INTEGRITY_V1" }, required: true, criticality: "REQUIRED", applicability: "APPLICABLE" }],
    proofObligations: [{ obligationId: "candidate-obligation", claimId: "candidate-claim", acceptableEvidenceClasses: ["CANDIDATE_INTEGRITY"], freshnessRequirement: { required: true }, independenceRequirement: { required: false }, completenessRequirement: { required: true, kind: "CANDIDATE_INTEGRITY_V1" } }],
    verificationPolicy: { executableVerifierBindingsV1: { schemaVersion: 1, bindings: [{ obligationId: "candidate-obligation", verification: structuredClone(verification) }] } },
  };
}

describe("explicit V2 executable verifier mapping V1", () => {
  it("reuses the existing verifier contract and correlates only the exact obligation and applicable claim", () => {
    const input = payload();
    const parsed = parseGoalContractV2Payload(input);
    expect(readGoalExecutableVerifierBindingsV1(parsed)?.bindings[0].verification).toEqual(verification);
    expect(projectGoalV2ExecutableVerification(parsed)).toEqual({
      proofObligationBindings: [{ obligationId: "candidate-obligation", claimId: "candidate-claim", semanticScope: "CANDIDATE_INTEGRITY_V1" }],
      verificationCriteria: [{ criterionId: "candidate-obligation", description: input.acceptanceClaims[0].proposition, required: true, verification }],
    });
    expect(input).toEqual(payload());
    expect(parseGoalContractPayloadByVersion(input, 2)).toEqual(parsed);
  });

  it("semantic prose and TEST alone never choose a verifier, command or runtime", () => {
    const input = { ...payload(), verificationPolicy: {} };
    const parsed = parseGoalContractV2Payload(input);
    expect(projectGoalV2ExecutableVerification(parsed)).toBeNull();
    expect(readGoalExecutableVerifierBindingsV1(parsed)).toBeNull();
  });

  it("the mapping and functional parameters are included in the existing immutable GoalVersion digest", () => {
    const input = payload();
    const hash = (value: unknown) => createHash("sha256").update(canonicalGoalVersionBytes(parseGoalContractV2Payload(value), 2)).digest("hex");
    const before = hash(input);
    input.verificationPolicy.executableVerifierBindingsV1.bindings[0].verification.typedParameters.timeoutMs = 3000;
    expect(hash(input)).not.toBe(before);
    const reordered = { verificationPolicy: input.verificationPolicy, stopConditions: input.stopConditions, nonGoals: input.nonGoals, constraints: input.constraints,
      proofObligations: input.proofObligations, acceptanceClaims: input.acceptanceClaims, objective: input.objective };
    expect(hash(reordered)).toBe(hash(input));
  });

  it.each([
    ["unknown obligation", (p: any) => { p.verificationPolicy.executableVerifierBindingsV1.bindings[0].obligationId = "other"; }],
    ["different claim", (p: any) => { p.proofObligations[0].claimId = "other"; }],
    ["non-TEST", (p: any) => { p.proofObligations[0].acceptableEvidenceClasses = ["LOG"]; }],
    ["inapplicable claim", (p: any) => { p.acceptanceClaims[0].applicability = "NOT_APPLICABLE"; }],
    ["duplicate selection", (p: any) => { p.verificationPolicy.executableVerifierBindingsV1.bindings.push(p.verificationPolicy.executableVerifierBindingsV1.bindings[0]); }],
    ["version", (p: any) => { p.verificationPolicy.executableVerifierBindingsV1.schemaVersion = 2; }],
    ["empty", (p: any) => { p.verificationPolicy.executableVerifierBindingsV1.bindings = []; }],
    ["capacity", (p: any) => { p.verificationPolicy.executableVerifierBindingsV1.bindings = Array(17).fill(p.verificationPolicy.executableVerifierBindingsV1.bindings[0]); }],
    ["envelope keys", (p: any) => { p.verificationPolicy.executableVerifierBindingsV1.command = "sh"; }],
    ["selection keys", (p: any) => { p.verificationPolicy.executableVerifierBindingsV1.bindings[0].command = "sh"; }],
    ["contract keys", (p: any) => { p.verificationPolicy.executableVerifierBindingsV1.bindings[0].verification.command = "sh"; }],
    ["free form", (p: any) => { p.verificationPolicy.executableVerifierBindingsV1.bindings[0].verification.freeFormCommand = true; }],
    ["missing version", (p: any) => { delete p.verificationPolicy.executableVerifierBindingsV1.bindings[0].verification.verifierVersion; }],
    ["unbounded identity", (p: any) => { p.verificationPolicy.executableVerifierBindingsV1.bindings[0].verification.verifierId = "v".repeat(257); }],
    ["identity whitespace", (p: any) => { p.verificationPolicy.executableVerifierBindingsV1.bindings[0].obligationId = " candidate-obligation"; }],
    ["malformed parameters", (p: any) => { p.verificationPolicy.executableVerifierBindingsV1.bindings[0].verification.typedParameters = []; }],
  ])("rejects %s at the V2 contract boundary", (_name, mutate) => {
    const input = payload(); mutate(input);
    expect(() => parseGoalContractV2Payload(input)).toThrow();
    expect(() => canonicalGoalVersionBytes(input as any, 2)).toThrow();
  });

  it("does not generate selections for other unbound obligations or require every obligation to execute", () => {
    const input = payload();
    input.proofObligations.push({ ...input.proofObligations[0], obligationId: "unbound-test" });
    expect(projectGoalV2ExecutableVerification(parseGoalContractV2Payload(input))?.verificationCriteria).toHaveLength(1);
  });
});
