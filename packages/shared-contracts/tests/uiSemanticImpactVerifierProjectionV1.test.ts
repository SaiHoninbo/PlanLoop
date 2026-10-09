import { describe, expect, it } from "vitest";
import {
  projectUiSemanticImpactToExistingVerifiersV1,
  type UiSemanticImpactVerifierProjectionV1,
} from "../src/uiSemanticImpactVerifierProjectionV1.js";
import {
  createUiSourceSemanticBindingV1,
  type UiSourceSemanticImpactV1,
} from "../src/uiSourceSemanticBindingV1.js";
import { parseGoalContractV2Payload } from "../src/goalContractV2.js";

const verification = {
  verifierId: "planloop.test.existing-ui-verifier",
  verifierVersion: "1",
  verifierPolicyVersion: "ui-binding-policy-v1",
  typedParameters: { mode: "read-only" },
  expectedResult: { status: "PASS" },
  freeFormCommand: false as const,
};

interface DeclarationFixture {
  semanticId: string;
  statement: string;
  semanticClass: "INVARIANT" | "ACCEPTANCE_REQUIREMENT";
  closureBlocking: boolean;
}

interface IdentityFixture {
  uiSurfaceId: string;
  semanticId: string;
}

function contractInput(
  declarations: readonly DeclarationFixture[],
  uiSemanticIdentities: readonly IdentityFixture[],
  options: { withVerifierBindings?: boolean } = {},
) {
  const blocking = declarations.filter((item) => item.closureBlocking);
  const uiSourceSemanticBinding = createUiSourceSemanticBindingV1({
    bindingRevision: 7,
    bindings: uiSemanticIdentities.map((identity, index) => ({
      ...identity,
      sourceSelectors: [{ kind: "path", value: `src/ui-surface-${index}.ts` }],
    })),
  });
  return {
    objective: "Project UI impact onto existing proof and verifier contracts.",
    acceptanceClaims: blocking.map((item) => ({
      claimId: `semantic:${item.semanticId}`,
      proposition: item.statement,
      scope: { semanticId: item.semanticId, semanticClass: item.semanticClass },
      required: true,
      criticality: "REQUIRED",
      applicability: "APPLICABLE",
    })),
    proofObligations: blocking.map((item) => ({
      obligationId: `semantic:${item.semanticId}:proof`,
      claimId: `semantic:${item.semanticId}`,
      acceptableEvidenceClasses: ["VERIFICATION", "TEST", "ARTIFACT"],
      freshnessRequirement: "REQUIRED",
      independenceRequirement: "REQUIRED",
      completenessRequirement: "REQUIRED",
    })),
    constraints: [],
    nonGoals: [],
    stopConditions: [],
    verificationPolicy: options.withVerifierBindings === false || blocking.length === 0 ? {} : {
      executableVerifierBindingsV1: {
        schemaVersion: 1,
        bindings: blocking.map((item) => ({
          obligationId: `semantic:${item.semanticId}:proof`,
          verification: structuredClone(verification),
        })),
      },
    },
    semanticDeclarations: declarations,
    uiSemanticIdentities,
    uiSourceSemanticBinding,
  };
}

function declaration(semanticId: string, closureBlocking = true): DeclarationFixture {
  return {
    semanticId,
    statement: `Statement for ${semanticId}.`,
    semanticClass: closureBlocking ? "INVARIANT" : "ACCEPTANCE_REQUIREMENT",
    closureBlocking,
  };
}

function impact(
  contract: ReturnType<typeof parseGoalContractV2Payload>,
  affected: readonly IdentityFixture[],
): UiSourceSemanticImpactV1 {
  const sourceBinding = contract.uiSourceSemanticBinding!;
  return {
    disposition: "IMPACT_SCOPED_VERIFICATION",
    bindingRevision: sourceBinding.bindingRevision,
    bindingDigest: sourceBinding.bindingDigest,
    affected,
  };
}

function run(impactValue: unknown, goalContract: unknown): UiSemanticImpactVerifierProjectionV1 {
  return projectUiSemanticImpactToExistingVerifiersV1({ impact: impactValue, goalContract });
}

describe("UI semantic impact to existing verifier projection V1", () => {
  it("selects the existing verifier for a closure-blocking semantic obligation", () => {
    const contract = parseGoalContractV2Payload(contractInput(
      [declaration("semantic.send")],
      [{ uiSurfaceId: "surface.composer", semanticId: "semantic.send" }],
    ));
    const result = run(impact(contract, [{ uiSurfaceId: "surface.composer", semanticId: "semantic.send" }]), contract);

    expect(result).toEqual({
      projectionVersion: 1,
      disposition: "IMPACT_SCOPED_VERIFICATION",
      normalVerificationDisposition: "NORMAL_VERIFICATION_UNCHANGED",
      affectedUiSemantics: [{ uiSurfaceId: "surface.composer", semanticId: "semantic.send" }],
      requiredObligationIds: ["semantic:semantic.send:proof"],
      selectedExistingVerifiers: [{ obligationId: "semantic:semantic.send:proof", verification }],
      reasonCodes: [],
    });
  });

  it("expands scope when a required obligation has no existing executable verifier binding", () => {
    const contract = parseGoalContractV2Payload(contractInput(
      [declaration("semantic.send")],
      [{ uiSurfaceId: "surface.composer", semanticId: "semantic.send" }],
      { withVerifierBindings: false },
    ));
    const result = run(impact(contract, [{ uiSurfaceId: "surface.composer", semanticId: "semantic.send" }]), contract);

    expect(result.disposition).toBe("EXPAND_SCOPE");
    expect(result.requiredObligationIds).toEqual(["semantic:semantic.send:proof"]);
    expect(result.selectedExistingVerifiers).toEqual([]);
    expect(result.reasonCodes).toContain("EXECUTABLE_VERIFIER_BINDING_MISSING");
  });

  it("keeps non-blocking semantics on normal verification without inventing obligations or a skip", () => {
    const contract = parseGoalContractV2Payload(contractInput(
      [declaration("semantic.fill", false)],
      [{ uiSurfaceId: "surface.toolbar", semanticId: "semantic.fill" }],
    ));
    const result = run(impact(contract, [{ uiSurfaceId: "surface.toolbar", semanticId: "semantic.fill" }]), contract);

    expect(result).toEqual({
      projectionVersion: 1,
      disposition: "NORMAL_VERIFICATION_UNCHANGED",
      normalVerificationDisposition: "NORMAL_VERIFICATION_UNCHANGED",
      affectedUiSemantics: [{ uiSurfaceId: "surface.toolbar", semanticId: "semantic.fill" }],
      requiredObligationIds: [],
      selectedExistingVerifiers: [],
      reasonCodes: ["NO_CLOSURE_BLOCKING_OBLIGATIONS"],
    });
  });

  it("deduplicates obligations and existing verifier selections and sorts multiple impacts deterministically", () => {
    const declarations = [declaration("semantic.send"), declaration("semantic.fill")];
    const identities = [
      { uiSurfaceId: "surface.toolbar", semanticId: "semantic.fill" },
      { uiSurfaceId: "surface.composer", semanticId: "semantic.send" },
      { uiSurfaceId: "surface.menu", semanticId: "semantic.send" },
    ];
    const contract = parseGoalContractV2Payload(contractInput(declarations, identities));
    const forward = run(impact(contract, identities), contract);
    const reversed = run(impact(contract, [...identities].reverse()), contract);

    expect(forward).toEqual(reversed);
    expect(forward.disposition).toBe("IMPACT_SCOPED_VERIFICATION");
    expect(forward.affectedUiSemantics).toEqual([
      { uiSurfaceId: "surface.composer", semanticId: "semantic.send" },
      { uiSurfaceId: "surface.menu", semanticId: "semantic.send" },
      { uiSurfaceId: "surface.toolbar", semanticId: "semantic.fill" },
    ]);
    expect(forward.requiredObligationIds).toEqual([
      "semantic:semantic.fill:proof",
      "semantic:semantic.send:proof",
    ]);
    expect(forward.selectedExistingVerifiers.map((item) => item.obligationId)).toEqual(forward.requiredObligationIds);
    expect(new Set(forward.selectedExistingVerifiers.map((item) => item.obligationId)).size).toBe(2);
  });

  it("propagates an upstream EXPAND_SCOPE result without narrowing it", () => {
    const upstream: UiSourceSemanticImpactV1 = { disposition: "EXPAND_SCOPE", reason: "SOURCE_NOT_MAPPED" };
    const result = run(upstream, {});

    expect(result).toEqual({
      projectionVersion: 1,
      disposition: "EXPAND_SCOPE",
      normalVerificationDisposition: "NORMAL_VERIFICATION_UNCHANGED",
      affectedUiSemantics: [],
      requiredObligationIds: [],
      selectedExistingVerifiers: [],
      reasonCodes: ["SOURCE_NOT_MAPPED", "UPSTREAM_EXPAND_SCOPE"],
    });
  });

  it("requires impact provenance to match a complete binding in the Goal contract", () => {
    const identities = [
      { uiSurfaceId: "surface.composer", semanticId: "semantic.send" },
      { uiSurfaceId: "surface.toolbar", semanticId: "semantic.fill" },
    ];
    const completeContract = parseGoalContractV2Payload(contractInput(
      [declaration("semantic.send"), declaration("semantic.fill", false)],
      identities,
    ));
    const completeImpact = impact(completeContract, identities);

    const missingBindingContract = { ...contractInput(
      [declaration("semantic.send"), declaration("semantic.fill", false)],
      identities,
    ) };
    delete (missingBindingContract as { uiSourceSemanticBinding?: unknown }).uiSourceSemanticBinding;
    const missing = run(completeImpact, missingBindingContract);
    expect(missing.disposition).toBe("EXPAND_SCOPE");
    expect(missing.reasonCodes).toContain("SOURCE_BINDING_MISSING");

    const changedBindingInput = contractInput(
      [declaration("semantic.send"), declaration("semantic.fill", false)],
      identities,
    );
    changedBindingInput.uiSourceSemanticBinding = createUiSourceSemanticBindingV1({
      bindingRevision: 8,
      bindings: changedBindingInput.uiSourceSemanticBinding.bindings,
    });
    const mismatched = run(completeImpact, changedBindingInput);
    expect(mismatched.disposition).toBe("EXPAND_SCOPE");
    expect(mismatched.reasonCodes).toContain("SOURCE_BINDING_MISMATCH");

    const partialBindingInput = contractInput(
      [declaration("semantic.send"), declaration("semantic.fill", false)],
      identities,
    );
    partialBindingInput.uiSourceSemanticBinding = createUiSourceSemanticBindingV1({
      bindingRevision: 7,
      bindings: partialBindingInput.uiSourceSemanticBinding.bindings.slice(0, 1),
    });
    const partialContract = parseGoalContractV2Payload(partialBindingInput);
    const incomplete = run(impact(partialContract, identities), partialContract);
    expect(incomplete.disposition).toBe("EXPAND_SCOPE");
    expect(incomplete.reasonCodes).toContain("UI_SEMANTIC_MAPPING_INCOMPLETE");
  });

  it("fails closed on UI identity, semantic claim, and obligation relationship mismatches", () => {
    const declarations = [declaration("semantic.send")];
    const identities = [{ uiSurfaceId: "surface.composer", semanticId: "semantic.send" }];
    const goodContract = contractInput(declarations, identities);

    const goodParsedContract = parseGoalContractV2Payload(goodContract);
    const unknownIdentity = run(impact(goodParsedContract, [{ uiSurfaceId: "surface.other", semanticId: "semantic.send" }]), goodContract);
    expect(unknownIdentity.disposition).toBe("EXPAND_SCOPE");
    expect(unknownIdentity.reasonCodes).toContain("UI_SEMANTIC_IDENTITY_MISMATCH");

    const mismatchedClaim = contractInput(declarations, identities);
    mismatchedClaim.acceptanceClaims[0]!.proposition = "A different proposition.";
    expect(run(impact(goodParsedContract, identities), mismatchedClaim).disposition).toBe("EXPAND_SCOPE");

    const mismatchedObligation = contractInput(declarations, identities);
    mismatchedObligation.proofObligations[0]!.claimId = "semantic:other";
    mismatchedObligation.acceptanceClaims.push({
      claimId: "semantic:other",
      proposition: "A different proposition.",
      scope: { semanticId: "semantic.other", semanticClass: "INVARIANT" },
      required: true,
      criticality: "REQUIRED",
      applicability: "APPLICABLE",
    });
    expect(run(impact(goodParsedContract, identities), mismatchedObligation).disposition).toBe("EXPAND_SCOPE");
  });

  it("fails closed for malformed impacts and invalid Goal contracts", () => {
    const malformedImpact = run({ disposition: "IMPACT_SCOPED_VERIFICATION", affected: [] }, {});
    expect(malformedImpact).toMatchObject({ disposition: "EXPAND_SCOPE", reasonCodes: ["UI_IMPACT_INVALID"] });

    const validContract = parseGoalContractV2Payload(contractInput([declaration("semantic.send")], [{ uiSurfaceId: "surface.composer", semanticId: "semantic.send" }]));
    const invalidContract = run(impact(validContract, [{ uiSurfaceId: "surface.composer", semanticId: "semantic.send" }]), {
      ...contractInput([declaration("semantic.send")], [{ uiSurfaceId: "surface.composer", semanticId: "semantic.send" }]),
      proofObligations: [],
    });
    expect(invalidContract.disposition).toBe("EXPAND_SCOPE");
    expect(invalidContract.selectedExistingVerifiers).toEqual([]);
    expect(invalidContract.reasonCodes).toContain("GOAL_CONTRACT_INVALID");
  });
});
