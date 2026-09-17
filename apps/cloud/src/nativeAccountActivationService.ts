import { CloudDomainError } from "./errors.js";
import {
  assertProviderReconciliationOperatorKey,
  type ProviderBindingReconciliationConfig,
  type ProviderBindingReconciliationOperatorIdentity,
} from "./providerBindingReconciliationService.js";
import {
  normalizeEmail,
  requestNativePasswordActivationOtp,
  type EmailOtpRuntime,
  type NativeHumanPrincipalRecord,
} from "./emailOtpHumanAuthService.js";

/**
 * The activation capability is intentionally application-owned and internal.
 * It is not registered as an HTTP route: a trusted operator/one-shot command
 * invokes this function with the existing two-factor operator custody. A
 * separate trusted invocation consumes the emailed OTP and the user-chosen
 * password; no public provisioning endpoint is introduced.
 */
export interface NativeAccountActivationInput {
  organizationId: string;
  userId: string;
  membershipId: string;
  email: string;
}

export interface NativeAccountActivationResult {
  status: "ACTIVATION_CODE_SENT";
  challengeId: string;
  principal: NativeHumanPrincipalRecord;
}

export async function activateNativeAccount(
  runtime: EmailOtpRuntime,
  input: NativeAccountActivationInput,
  operator: {
    config: ProviderBindingReconciliationConfig;
    identity: ProviderBindingReconciliationOperatorIdentity;
    rawOperatorKey: string;
  },
): Promise<NativeAccountActivationResult> {
  if (!runtime.passwordAuth || !runtime.persistence.bindNativeIdentity) {
    throw new CloudDomainError("HUMAN_AUTH_NATIVE_UNAVAILABLE", "native account activation is not configured", 503);
  }
  if (operator.identity.organizationId !== input.organizationId || operator.identity.organizationId !== operator.config.organizationId) {
    throw new CloudDomainError("HUMAN_AUTH_ACTIVATION_ORGANIZATION_MISMATCH", "operator identity is outside the activation organization", 403);
  }
  if (input.organizationId !== runtime.config.organizationId) {
    throw new CloudDomainError("HUMAN_AUTH_ACTIVATION_ORGANIZATION_MISMATCH", "activation organization is not canonical", 409);
  }
  assertProviderReconciliationOperatorKey(operator.config, operator.rawOperatorKey);
  const principal = await runtime.persistence.bindNativeIdentity({
    organizationId: input.organizationId,
    userId: input.userId,
    membershipId: input.membershipId,
    emailNormalized: normalizeEmail(input.email),
  });
  const challenge = await requestNativePasswordActivationOtp(runtime, { email: principal.emailNormalized });
  await runtime.persistence.recordAudit?.({
    organizationId: principal.organizationId,
    action: "HUMAN_AUTH_NATIVE_IDENTITY_BOUND",
    resourceId: principal.userId,
    metadata: {
      membershipId: principal.membershipId,
      activationChallengeId: challenge.challengeId,
      authorityKind: "PLANLOOP_NATIVE",
    },
  });
  return { status: "ACTIVATION_CODE_SENT", challengeId: challenge.challengeId, principal };
}
