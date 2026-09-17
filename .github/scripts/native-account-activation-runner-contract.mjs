export const APPROVED_TARGET_EMAIL = "it@foodiebro.tech";
export const APPROVED_ACTION = Object.freeze({
  executable: "node",
  arguments: Object.freeze(["dist/nativeAccountActivationCommand.js", "bind"]),
  workingDirectory: "apps/cloud",
});
export const APPROVED_SECRET_REFERENCES = Object.freeze([
  "PLANLOOP_NATIVE_ACTIVATION_OPERATOR_BEARER",
  "PLANLOOP_NATIVE_ACTIVATION_OPERATOR_KEY",
]);
export const APPROVED_TARGET_POLICY = Object.freeze({
  organizationSlug: "foodiebro",
  email: APPROVED_TARGET_EMAIL,
  resolution: "AUTHORITATIVE_READBACK_ONLY",
});

export function validateApprovedTarget(input = {}) {
  if (input === null || typeof input !== "object" || Object.keys(input).length !== 0) {
    throw new Error("native activation target must be derived by the application-owned readback resolver");
  }
  return APPROVED_TARGET_POLICY;
}

export function validateSecretReferences(secretReferences) {
  const names = [...secretReferences].sort();
  const expected = [...APPROVED_SECRET_REFERENCES].sort();
  if (names.length !== expected.length || names.some((name, index) => name !== expected[index])) {
    throw new Error("runner secret references exceed the approved two-factor custody scope");
  }
  return Object.freeze(expected);
}

export function assertFixedAction(action) {
  if (action?.executable !== APPROVED_ACTION.executable || action?.workingDirectory !== APPROVED_ACTION.workingDirectory || JSON.stringify(action?.arguments) !== JSON.stringify(APPROVED_ACTION.arguments)) {
    throw new Error("runner action is not the approved fixed native-account bind action");
  }
  return APPROVED_ACTION;
}
