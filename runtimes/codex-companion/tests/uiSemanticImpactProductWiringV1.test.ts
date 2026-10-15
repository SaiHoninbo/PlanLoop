import assert from "node:assert/strict";
import test from "node:test";
import { evaluateImpactScopedDeltaVerificationShadowV1 } from "@planloop/shared-contracts";
import { createUiSemanticImpactProductWiredProviderV1 } from "../src/uiSemanticImpactProductWiringV1.js";
import {
  UI_SEMANTIC_PRODUCT_LANE_ID,
  UI_SEMANTIC_PRODUCT_OBLIGATION_ID,
  uiSemanticProductContext,
  uiSemanticProductReadbacks,
} from "./uiSemanticImpactProductWiringV1.fixture.js";

function readProjection(
  provider: ReturnType<typeof createUiSemanticImpactProductWiredProviderV1>,
  context: ReturnType<typeof uiSemanticProductContext>,
): Promise<unknown> {
  if (provider.mode !== "SHADOW") throw new Error("SHADOW_PROVIDER_REQUIRED");
  return Promise.resolve(provider.readCurrentImpactProjection(context));
}

test("product wiring passes UI impact facts to the existing full ACC-3 projection producer", async () => {
  const context = uiSemanticProductContext();
  const readbacks = uiSemanticProductReadbacks(context);
  let receivedUiProjection: unknown;
  const provider = createUiSemanticImpactProductWiredProviderV1({
    mode: "SHADOW",
    readCurrentImpactProjection: (_context, uiProjection) => {
      receivedUiProjection = uiProjection;
      return readbacks.acc3Projection;
    },
  }, {
    readCurrentGoalContractV2: () => readbacks.goalContractReadback,
    readCurrentSourceChangeSet: () => readbacks.sourceChangeReadback,
  });

  const projection = await readProjection(provider, context);
  assert.deepEqual(receivedUiProjection, {
    projectionVersion: 1,
    disposition: "IMPACT_SCOPED_VERIFICATION",
    normalVerificationDisposition: "NORMAL_VERIFICATION_UNCHANGED",
    affectedUiSemantics: [{ uiSurfaceId: "surface.composer", semanticId: "semantic.send" }],
    requiredObligationIds: [UI_SEMANTIC_PRODUCT_OBLIGATION_ID],
    selectedExistingVerifiers: [{
      obligationId: UI_SEMANTIC_PRODUCT_OBLIGATION_ID,
      verification: {
        verifierId: "planloop.test.ui-semantic",
        verifierVersion: "1",
        verifierPolicyVersion: "ui-v1",
        typedParameters: { mode: "read-only" },
        expectedResult: { status: "PASS" },
        freeFormCommand: false,
      },
    }],
    reasonCodes: [],
  });
  assert.deepEqual(projection, readbacks.acc3Projection);
  const plan = evaluateImpactScopedDeltaVerificationShadowV1("SHADOW", projection, context);
  assert.equal(plan.disposition, "PROPOSED_MINIMUM_VERIFIER_SET");
  assert.equal(plan.verificationReductionActive, false);
  assert.equal(plan.executionControl, "NONE");
  assert.ok(plan.obligations.some((item) => item.obligationId === UI_SEMANTIC_PRODUCT_OBLIGATION_ID
    && item.verifierLaneIds.includes(UI_SEMANTIC_PRODUCT_LANE_ID)));
});

test("stale binding or incomplete current change readback expands the full ACC-3 scope", async () => {
  for (const options of [{ staleBinding: true }, { incompleteChanges: true }]) {
    const context = uiSemanticProductContext();
    const readbacks = uiSemanticProductReadbacks(context, options);
    let receivedUiDisposition: string | undefined;
    const provider = createUiSemanticImpactProductWiredProviderV1({
      mode: "SHADOW",
      readCurrentImpactProjection: (_context, uiProjection) => {
        receivedUiDisposition = uiProjection?.disposition;
        return readbacks.acc3Projection;
      },
    }, {
      readCurrentGoalContractV2: () => readbacks.goalContractReadback,
      readCurrentSourceChangeSet: () => readbacks.sourceChangeReadback,
    });

    const projection = await readProjection(provider, context);
    assert.equal(receivedUiDisposition, "EXPAND_SCOPE");
    const plan = evaluateImpactScopedDeltaVerificationShadowV1("SHADOW", projection, context);
    assert.equal(plan.disposition, "EXPAND_SCOPE");
    assert.equal(plan.normalVerificationDisposition, "NORMAL_VERIFICATION_UNCHANGED");
    assert.equal(plan.verificationReductionActive, false);
    assert.deepEqual(plan.proposedOmissions, []);
  }
});

test("the UI-only projection is never substituted for the full ACC-3 projection", async () => {
  const context = uiSemanticProductContext();
  const readbacks = uiSemanticProductReadbacks(context, { staleBinding: true });
  const provider = createUiSemanticImpactProductWiredProviderV1({
    mode: "SHADOW",
    readCurrentImpactProjection: () => readbacks.acc3Projection,
  }, {
    readCurrentGoalContractV2: () => readbacks.goalContractReadback,
    readCurrentSourceChangeSet: () => readbacks.sourceChangeReadback,
  });

  const projection = await readProjection(provider, context) as Record<string, unknown>;
  assert.equal(projection.contractVersion, 1);
  assert.ok(Array.isArray(projection.obligations));
  assert.ok(Array.isArray(projection.testMappings));
  assert.ok(Array.isArray(projection.evidence));
  assert.ok(projection.obligationCoverage);
  assert.equal((projection.boundaryAssessment as Record<string, unknown>).coverage, "NOT_PROVEN");
});

test("non-blocking UI semantics pass through without inventing an obligation or changing the ACC-3 readback", async () => {
  const context = uiSemanticProductContext({ normalVerifierLaneIds: [] });
  const readbacks = uiSemanticProductReadbacks(context, { blocking: false });
  let receivedUiProjection: { disposition?: string; requiredObligationIds?: readonly string[] } | undefined;
  const provider = createUiSemanticImpactProductWiredProviderV1({
    mode: "SHADOW",
    readCurrentImpactProjection: (_context, uiProjection) => {
      receivedUiProjection = uiProjection;
      return readbacks.acc3Projection;
    },
  }, {
    readCurrentGoalContractV2: () => readbacks.goalContractReadback,
    readCurrentSourceChangeSet: () => readbacks.sourceChangeReadback,
  });

  const projection = await readProjection(provider, context);
  assert.equal(receivedUiProjection?.disposition, "NORMAL_VERIFICATION_UNCHANGED");
  assert.deepEqual(receivedUiProjection?.requiredObligationIds, []);
  assert.deepEqual(projection, readbacks.acc3Projection);
  const plan = evaluateImpactScopedDeltaVerificationShadowV1("SHADOW", projection, context);
  assert.equal(plan.verificationReductionActive, false);
  assert.equal(plan.executionControl, "NONE");
});

test("a missing existing verifier lane mapping expands instead of guessing or narrowing", async () => {
  const context = uiSemanticProductContext();
  const readbacks = uiSemanticProductReadbacks(context);
  const malformedProjection = {
    ...readbacks.acc3Projection,
    testMappings: [],
  };
  const provider = createUiSemanticImpactProductWiredProviderV1({
    mode: "SHADOW",
    readCurrentImpactProjection: () => malformedProjection,
  }, {
    readCurrentGoalContractV2: () => readbacks.goalContractReadback,
    readCurrentSourceChangeSet: () => readbacks.sourceChangeReadback,
  });

  const projection = await readProjection(provider, context);
  const plan = evaluateImpactScopedDeltaVerificationShadowV1("SHADOW", projection, context);
  assert.equal(plan.disposition, "EXPAND_SCOPE");
  assert.deepEqual(plan.proposedOmissions, []);
  assert.equal(plan.normalVerificationDisposition, "NORMAL_VERIFICATION_UNCHANGED");
  assert.equal(plan.executionControl, "NONE");
});

test("inapplicable existing evidence expands through ACC-3 without changing Normal verification", async () => {
  const context = uiSemanticProductContext();
  const readbacks = uiSemanticProductReadbacks(context, { staleEvidence: true });
  const provider = createUiSemanticImpactProductWiredProviderV1({
    mode: "SHADOW",
    readCurrentImpactProjection: () => readbacks.acc3Projection,
  }, {
    readCurrentGoalContractV2: () => readbacks.goalContractReadback,
    readCurrentSourceChangeSet: () => readbacks.sourceChangeReadback,
  });

  const projection = await readProjection(provider, context);
  const plan = evaluateImpactScopedDeltaVerificationShadowV1("SHADOW", projection, context);
  assert.equal(plan.disposition, "EXPAND_SCOPE");
  assert.equal(plan.normalVerificationDisposition, "NORMAL_VERIFICATION_UNCHANGED");
  assert.equal(plan.verificationReductionActive, false);
  assert.equal(plan.executionControl, "NONE");
  assert.deepEqual(plan.proposedOmissions, []);
});

test("non-SHADOW ACC-3 modes are passed through unchanged", () => {
  const disabled = { mode: "DISABLED" } as const;
  assert.equal(createUiSemanticImpactProductWiredProviderV1(disabled, {
    readCurrentGoalContractV2: () => { throw new Error("must not read"); },
    readCurrentSourceChangeSet: () => { throw new Error("must not read"); },
  }), disabled);
});
