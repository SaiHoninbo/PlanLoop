import { describe, expect, it } from "vitest";
import { classifyNativeIdentityState, type NativeIdentityFacts } from "../src/nativeIdentityStateService.js";

function facts(overrides: Partial<NativeIdentityFacts> = {}): NativeIdentityFacts {
  return {
    organization: "PRESENT",
    workspace: "PRESENT",
    canonicalUserCount: 0,
    canonicalUserActive: null,
    activeMembershipCount: 0,
    passwordCredentialPresent: "ABSENT",
    passwordCredentialActive: "ABSENT",
    activationAudit: "ABSENT",
    deviceBinding: "NOT_PROVEN",
    unboundActiveUserCount: 0,
    ...overrides,
  };
}

describe("redacted native identity state classifier", () => {
  it("classifies an absent canonical identity as first-run bootstrap", () => {
    expect(classifyNativeIdentityState(facts())).toMatchObject({
      classification: "FIRST_RUN_BOOTSTRAP_REQUIRED",
      userRecord: "ABSENT",
      planLoopNativeEmailBinding: "ABSENT",
      passwordCredentialPresent: "ABSENT",
      passwordCredentialActive: "ABSENT",
      successfulLoginEvidence: "NOT_PROVEN",
    });
  });

  it("classifies an existing native principal without a credential as enrollment", () => {
    expect(classifyNativeIdentityState(facts({ canonicalUserCount: 1, canonicalUserActive: true, activeMembershipCount: 1 }))).toMatchObject({
      classification: "CREDENTIAL_ENROLLMENT_REQUIRED",
      userRecord: "PRESENT",
      planLoopNativeEmailBinding: "PRESENT",
    });
  });

  it("classifies an active principal with an active credential as login-valid", () => {
    expect(classifyNativeIdentityState(facts({
      canonicalUserCount: 1,
      canonicalUserActive: true,
      activeMembershipCount: 1,
      passwordCredentialPresent: "PRESENT",
      passwordCredentialActive: "PRESENT",
      deviceBinding: "PRESENT",
    }))).toMatchObject({
      classification: "EXISTING_ACCOUNT_LOGIN_VALID",
      deviceBinding: "PRESENT",
      successfulLoginEvidence: "NOT_PROVEN",
    });
  });

  it("fails closed on duplicate canonical users or unresolved dependencies", () => {
    expect(classifyNativeIdentityState(facts({ canonicalUserCount: 2, activeMembershipCount: null }))).toMatchObject({ classification: "IDENTITY_STATE_NOT_PROVEN" });
    expect(classifyNativeIdentityState(facts({ canonicalUserCount: 2, activeMembershipCount: 1 }))).toMatchObject({ classification: "IDENTITY_STATE_INCONSISTENT" });
    expect(classifyNativeIdentityState(facts({ organization: "NOT_PROVEN", activeMembershipCount: null }))).toMatchObject({ classification: "IDENTITY_STATE_NOT_PROVEN" });
  });

  it("returns only the fixed redacted vocabulary", () => {
    const result = classifyNativeIdentityState(facts({ canonicalUserCount: 1, canonicalUserActive: true, activeMembershipCount: 1 }));
    expect(JSON.stringify(result)).not.toMatch(/redacted|example\.test|[A-Fa-f0-9]{32,}/u);
    expect(Object.keys(result).sort()).toEqual([
      "activationAuditPresent",
      "activeMembership",
      "activeOrganization",
      "activeWorkspace",
      "classification",
      "deviceBinding",
      "passwordCredentialActive",
      "passwordCredentialPresent",
      "planLoopNativeEmailBinding",
      "schemaVersion",
      "scope",
      "successfulLoginEvidence",
      "userRecord",
    ]);
  });
});
