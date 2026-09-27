import test from "node:test";
import assert from "node:assert/strict";
import { evaluateCompanionAdmission } from "../src/admission.js";

test("shared canonical admission projection requires authority in addition to provider capability", () => {
  assert.equal(evaluateCompanionAdmission({ capabilityAvailable: true, providerCapabilityAvailable: true, authorityValid: "UNKNOWN", policyAllows: true, freshRealityMatches: true, preconditionsHold: true, resourceEnvelopePermits: true }).decision, "DENIED");
});

test("companion fails closed for every terminal Goal status after a fresh binding readback", () => {
  for (const goalState of ["CLOSED_PASS", "CLOSED_PASS_WITH_DECLARED_LIMITS", "CLOSED_NOT_ACHIEVED", "CANCELLED"]) {
    assert.deepEqual(evaluateCompanionAdmission({ goalState, capabilityAvailable: true, authorityValid: true, policyAllows: true, freshRealityMatches: true, preconditionsHold: true, resourceEnvelopePermits: true }), { decision: "DENIED", executionAuthorized: false, reasonCodes: ["GOAL_TERMINAL"] });
  }
});

test("shared canonical admission requires safe reconciliation before waiting on an unknown outcome", () => {
  const unclassified = evaluateCompanionAdmission({ capabilityAvailable: true, authorityValid: true, policyAllows: true, freshRealityMatches: true, preconditionsHold: true, resourceEnvelopePermits: true, executionOutcome: "UNKNOWN" });
  assert.deepEqual(unclassified, { decision: "DENIED", executionAuthorized: false, reasonCodes: ["EXECUTION_OUTCOME_UNKNOWN", "RECONCILIATION_CLASSIFICATION_REQUIRED"] });
  const reobserve = evaluateCompanionAdmission({ capabilityAvailable: true, authorityValid: true, policyAllows: true, freshRealityMatches: true, preconditionsHold: true, resourceEnvelopePermits: true, executionOutcome: "UNKNOWN", unknownOutcomeReconciliation: "SAFE" });
  assert.deepEqual(reobserve, { decision: "AUTO_WAIT", executionAuthorized: false, reasonCodes: ["EXECUTION_OUTCOME_UNKNOWN", "REOBSERVE_REQUIRED"] });
  const irreversible = evaluateCompanionAdmission({ capabilityAvailable: true, authorityValid: true, policyAllows: true, freshRealityMatches: true, preconditionsHold: true, resourceEnvelopePermits: true, executionOutcome: "UNKNOWN", unknownOutcomeReconciliation: "UNAVAILABLE", unknownOutcomeIrreversibleEffect: true });
  assert.deepEqual(irreversible, { decision: "HUMAN_REQUIRED", executionAuthorized: false, reasonCodes: ["EXECUTION_OUTCOME_UNKNOWN", "IRREVERSIBLE_AMBIGUITY"] });
});
