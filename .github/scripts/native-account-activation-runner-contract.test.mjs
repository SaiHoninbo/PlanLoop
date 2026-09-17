import assert from "node:assert/strict";
import test from "node:test";
import {
  APPROVED_ACTION,
  APPROVED_TARGET_POLICY,
  APPROVED_SECRET_REFERENCES,
  assertFixedAction,
  validateApprovedTarget,
  validateSecretReferences,
} from "./native-account-activation-runner-contract.mjs";

const target = {
  PLANLOOP_NATIVE_ACTIVATION_ORGANIZATION_ID: "org-1",
  PLANLOOP_NATIVE_ACTIVATION_USER_ID: "user-1",
  PLANLOOP_NATIVE_ACTIVATION_MEMBERSHIP_ID: "membership-1",
  PLANLOOP_NATIVE_ACTIVATION_EMAIL: "it@foodiebro.tech",
};

test("requires the application-owned resolver to derive the canonical target", () => {
  assert.deepEqual(validateApprovedTarget({}), APPROVED_TARGET_POLICY);
  assert.throws(() => validateApprovedTarget({ PLANLOOP_NATIVE_ACTIVATION_EMAIL: "other@example.com" }));
  assert.throws(() => validateApprovedTarget({ PLANLOOP_NATIVE_ACTIVATION_USER_ID: "user-1" }));
});

test("allows exactly the two existing operator secret references", () => {
  assert.deepEqual(validateSecretReferences(APPROVED_SECRET_REFERENCES), [...APPROVED_SECRET_REFERENCES].sort());
  assert.throws(() => validateSecretReferences([...APPROVED_SECRET_REFERENCES, "DATABASE_URL"]));
});

test("rejects arbitrary command or executable substitution", () => {
  assert.deepEqual(assertFixedAction(APPROVED_ACTION), APPROVED_ACTION);
  assert.throws(() => assertFixedAction({ ...APPROVED_ACTION, arguments: ["-e", "process.env.SECRET"] }));
  assert.throws(() => assertFixedAction({ ...APPROVED_ACTION, executable: "sh" }));
});
