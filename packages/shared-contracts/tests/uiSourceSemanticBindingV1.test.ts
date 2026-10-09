import { createHash } from "node:crypto";
import { describe, expect, it } from "vitest";
import {
  assertUiSourceSemanticBindingReferences,
  createUiSourceSemanticBindingV1,
  parseUiSourceSemanticBindingV1,
  parseUiSourceSelectorV1,
  resolveUiSourceSemanticImpactV1,
  type UiSourceSemanticIdentityReferenceV1,
  type UiSourceSemanticBindingV1,
} from "../src/uiSourceSemanticBindingV1.js";
import {
  ENGINEERING_INTENT_KIND,
  engineeringIntentToGoalContractPayloadV2,
  parseEngineeringIntentV2,
} from "../src/engineeringIntent.js";
import {
  canonicalGoalContractV2Bytes,
  parseGoalContractV2Payload,
} from "../src/goalContractV2.js";

const acceptance = {
  criterionId: "criterion.binding",
  description: "UI source impact is mapped without weakening verification.",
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

const uiIdentities: UiSourceSemanticIdentityReferenceV1[] = [
  { uiSurfaceId: "surface.composer", semanticId: "semantic.send" },
  { uiSurfaceId: "surface.toolbar", semanticId: "semantic.fill" },
];

function binding(overrides: {
  bindingRevision?: number;
  bindings?: Parameters<typeof createUiSourceSemanticBindingV1>[0]["bindings"];
} = {}): UiSourceSemanticBindingV1 {
  return createUiSourceSemanticBindingV1({
    bindingRevision: overrides.bindingRevision ?? 3,
    bindings: overrides.bindings ?? [
      {
        uiSurfaceId: "surface.composer",
        semanticId: "semantic.send",
        sourceSelectors: [
          { kind: "path", value: "packages/app/src/quickActionBar.ts" },
          { kind: "symbol", value: "sendPrimaryAction" },
        ],
      },
      {
        uiSurfaceId: "surface.toolbar",
        semanticId: "semantic.fill",
        sourceSelectors: [{ kind: "path", value: "packages/app/src/clipboardCommand.ts" }],
      },
    ],
  });
}

function currentImpactInput(overrides: Record<string, unknown> = {}) {
  const currentBinding = binding();
  return {
    binding: currentBinding,
    currentBindingRevision: currentBinding.bindingRevision,
    currentBindingDigest: currentBinding.bindingDigest,
    changeSetState: "CURRENT_COMPLETE",
    changedSourceSelectors: [{ kind: "path", value: "packages/app/src/quickActionBar.ts" }],
    uiSemanticIdentities: uiIdentities,
    ...overrides,
  };
}

function intentV2(sourceBinding: UiSourceSemanticBindingV1) {
  return parseEngineeringIntentV2({
    kind: ENGINEERING_INTENT_KIND,
    version: 2,
    intentId: "intent-ui-source-binding",
    state: "INTENT_READY",
    originalHumanIntentReference: "human-request-ui-source-binding",
    problem: "UI semantics need an exact source mapping.",
    desiredOutcome: "Source changes resolve to the relevant UI semantics.",
    currentReality: "UI semantic identities already exist in the intent contract.",
    targetCapability: "Fail-closed UI semantic impact mapping.",
    engineeringDelta: "Bind existing UI identities to exact source selectors.",
    nonGoals: ["new verifier scheduler", "runtime screenshot evidence"],
    acceptance: [acceptance],
    assumptions: [],
    unresolvedMaterialDecisions: [],
    engineeringQuestions: [],
    revisionIdentity: {
      revisionId: "revision-ui-source-binding",
      revisionNumber: 1,
      reason: "HUMAN_REQUIREMENT_CHANGED",
    },
    semanticRequirements: [
      {
        semanticId: "semantic.send",
        statement: "The primary UI action sends exactly once.",
        semanticClass: "INVARIANT",
        closureBlocking: true,
      },
      {
        semanticId: "semantic.fill",
        statement: "The secondary UI action fills only.",
        semanticClass: "ACCEPTANCE_REQUIREMENT",
        closureBlocking: false,
      },
    ],
    uiSemanticIdentities: [
      { uiSurfaceId: "surface.composer", semanticId: "semantic.send" },
      { uiSurfaceId: "surface.toolbar", semanticId: "semantic.fill" },
    ],
    uiSourceSemanticBinding: sourceBinding,
  });
}

function contractDigest(payload: Parameters<typeof canonicalGoalContractV2Bytes>[0]): string {
  return createHash("sha256").update(canonicalGoalContractV2Bytes(payload)).digest("hex");
}

describe("UI source semantic binding V1", () => {
  it("canonicalizes binding and selector order while digesting revisions and mapping changes", () => {
    const canonical = binding();
    const reordered = binding({
      bindings: [
        {
          uiSurfaceId: "surface.toolbar",
          semanticId: "semantic.fill",
          sourceSelectors: [{ kind: "path", value: "packages/app/src/clipboardCommand.ts" }],
        },
        {
          uiSurfaceId: "surface.composer",
          semanticId: "semantic.send",
          sourceSelectors: [
            { kind: "symbol", value: "sendPrimaryAction" },
            { kind: "path", value: "packages/app/src/quickActionBar.ts" },
          ],
        },
      ],
    });

    expect(reordered.bindingDigest).toBe(canonical.bindingDigest);
    expect(reordered.bindings).toEqual(canonical.bindings);
    expect(binding({ bindingRevision: 4 }).bindingDigest).not.toBe(canonical.bindingDigest);
    expect(binding({
      bindings: canonical.bindings.map((row) => row.uiSurfaceId === "surface.composer"
        ? { ...row, sourceSelectors: [{ kind: "path", value: "packages/app/src/otherAction.ts" }] }
        : row),
    }).bindingDigest).not.toBe(canonical.bindingDigest);
    expect(binding({
      bindings: canonical.bindings.map((row) => row.uiSurfaceId === "surface.composer"
        ? { ...row, semanticId: "semantic.other" }
        : row),
    }).bindingDigest).not.toBe(canonical.bindingDigest);
  });

  it("rejects invalid digest, duplicate mappings/selectors, invalid paths, and unknown selector kinds", () => {
    const valid = binding();
    expect(() => parseUiSourceSemanticBindingV1({ ...valid, bindingDigest: "0".repeat(64) })).toThrow(/digest/i);
    expect(() => binding({
      bindings: [
        ...valid.bindings,
        { ...valid.bindings[0]! },
      ],
    })).toThrow(/duplicate.*binding/i);
    expect(() => binding({
      bindings: [{
        ...valid.bindings[0]!,
        sourceSelectors: [valid.bindings[0]!.sourceSelectors[0]!, valid.bindings[0]!.sourceSelectors[0]!],
      }, valid.bindings[1]!],
    })).toThrow(/duplicate/i);
    expect(() => binding({
      bindings: [{
        ...valid.bindings[0]!,
        sourceSelectors: [{ kind: "path", value: "../outside.ts" }],
      }, valid.bindings[1]!],
    })).toThrow(/canonical repository-relative path/i);
    expect(() => parseUiSourceSelectorV1({ kind: "module", value: "app.module" })).toThrow(/kind is invalid/i);
  });

  it("rejects source bindings that reference a nonexistent UI surface and semantic pair", () => {
    const invalidReference = binding({
      bindings: [
        {
          uiSurfaceId: "surface.missing",
          semanticId: "semantic.send",
          sourceSelectors: [{ kind: "path", value: "packages/app/src/quickActionBar.ts" }],
        },
      ],
    });

    expect(() => assertUiSourceSemanticBindingReferences(invalidReference, uiIdentities)).toThrow(/unknown UI semantic identity/i);
    expect(() => intentV2(invalidReference)).toThrow(/unknown UI semantic identity/i);
  });

  it("returns only exact path/symbol matches, deduplicated and sorted", () => {
    const changedSourceSelectors = [
      { kind: "symbol", value: "sendPrimaryAction" },
      { kind: "path", value: "packages/app/src/clipboardCommand.ts" },
      { kind: "path", value: "packages/app/src/quickActionBar.ts" },
    ];
    const result = resolveUiSourceSemanticImpactV1(currentImpactInput({
      changedSourceSelectors,
    }));
    const reorderedResult = resolveUiSourceSemanticImpactV1(currentImpactInput({
      changedSourceSelectors: [...changedSourceSelectors].reverse(),
    }));

    expect(result).toEqual({
      disposition: "IMPACT_SCOPED_VERIFICATION",
      bindingRevision: 3,
      bindingDigest: binding().bindingDigest,
      affected: [
        { uiSurfaceId: "surface.composer", semanticId: "semantic.send" },
        { uiSurfaceId: "surface.toolbar", semanticId: "semantic.fill" },
      ],
    });
    expect(reorderedResult).toEqual(result);
  });

  it("expands scope for missing/stale/incomplete/unmapped inputs, never treating unmapped as empty impact", () => {
    const valid = binding();
    const cases: Array<{ name: string; input: Record<string, unknown>; reason: string }> = [
      {
        name: "missing binding",
        input: { ...currentImpactInput(), binding: undefined },
        reason: "BINDING_MISSING_OR_INVALID",
      },
      {
        name: "stale revision",
        input: currentImpactInput({ currentBindingRevision: valid.bindingRevision + 1 }),
        reason: "BINDING_REVISION_STALE",
      },
      {
        name: "stale digest",
        input: currentImpactInput({ currentBindingDigest: "f".repeat(64) }),
        reason: "BINDING_REVISION_STALE",
      },
      {
        name: "incomplete change set",
        input: currentImpactInput({ changeSetState: "INCOMPLETE" }),
        reason: "CHANGE_SET_NOT_CURRENT_AND_COMPLETE",
      },
      {
        name: "incomplete identity mapping",
        input: currentImpactInput({
          uiSemanticIdentities: [...uiIdentities, { uiSurfaceId: "surface.unmapped", semanticId: "semantic.unmapped" }],
        }),
        reason: "UI_SEMANTIC_MAPPING_INCOMPLETE",
      },
      {
        name: "unmapped source",
        input: currentImpactInput({
          changedSourceSelectors: [{ kind: "path", value: "packages/app/src/unmapped.ts" }],
        }),
        reason: "SOURCE_NOT_MAPPED",
      },
    ];

    for (const testCase of cases) {
      const result = resolveUiSourceSemanticImpactV1(testCase.input);
      expect(result, testCase.name).toEqual({ disposition: "EXPAND_SCOPE", reason: testCase.reason });
      expect(result, testCase.name).not.toHaveProperty("affected");
    }
  });

  it("preserves the binding through EngineeringIntent V2 and changes the contract digest when it changes", () => {
    const sourceBinding = binding();
    const intent = intentV2(sourceBinding);
    const compiled = engineeringIntentToGoalContractPayloadV2(intent);
    const parsedContract = parseGoalContractV2Payload(compiled);

    expect(intent.uiSourceSemanticBinding).toEqual(sourceBinding);
    expect(compiled.uiSourceSemanticBinding).toEqual(sourceBinding);
    expect(parsedContract.uiSourceSemanticBinding).toEqual(sourceBinding);

    const changedBinding = binding({ bindingRevision: sourceBinding.bindingRevision + 1 });
    const changedContract = engineeringIntentToGoalContractPayloadV2(intentV2(changedBinding));
    expect(contractDigest(changedContract)).not.toBe(contractDigest(parsedContract));
  });
});
