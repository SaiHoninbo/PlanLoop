import { CloudDomainError } from "./errors.js";
import {
  assertProviderReconciliationOperatorKey,
  type ProviderBindingReconciliationConfig,
  type ProviderBindingReconciliationOperatorIdentity,
} from "./providerBindingReconciliationService.js";
import {
  normalizeEmail,
  requestNativePasswordActivationOtp,
  type NativeActivationTargetRecord,
  type EmailOtpRuntime,
  type NativeHumanPrincipalRecord,
} from "./emailOtpHumanAuthService.js";

/**
 * The activation capability is application-owned and control-plane only.  The
 * fixed operator transport (when enabled) invokes this function with the
 * existing two-factor custody; it never accepts a caller-selected target or
 * arbitrary command. A separate trusted invocation consumes the emailed OTP
 * and the user-chosen password.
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

/** Serialize the one fixed operation within a running application instance.
 * Durable audit replay handles later invocations; this in-process fence closes
 * the check-then-act window for concurrent calls on the same instance. */
const activationOperationLocks = new Map<string, Promise<void>>();

async function withActivationOperationLock<T>(key: string, operation: () => Promise<T>): Promise<T> {
  const previous = activationOperationLocks.get(key) ?? Promise.resolve();
  let release!: () => void;
  const current = new Promise<void>(resolve => { release = resolve; });
  activationOperationLocks.set(key, current);
  await previous;
  try {
    return await operation();
  } finally {
    release();
    if (activationOperationLocks.get(key) === current) activationOperationLocks.delete(key);
  }
}

function replayPrincipal(
  metadata: Record<string, unknown>,
  target: NativeActivationTargetRecord,
  operationId: string,
): NativeAccountActivationResult | null {
  if (
    metadata.operationId !== operationId
    || metadata.targetEmail !== CANONICAL_NATIVE_ACCOUNT_EMAIL
    || metadata.result !== "ACTIVATION_CODE_SENT"
    || metadata.targetUserId !== target.userId
    || metadata.targetMembershipId !== target.membershipId
    || typeof metadata.activationChallengeId !== "string"
  ) return null;
  return {
    status: "ACTIVATION_CODE_SENT",
    challengeId: metadata.activationChallengeId,
    principal: {
      userId: target.userId,
      membershipId: target.membershipId,
      organizationId: target.organizationId,
      emailNormalized: CANONICAL_NATIVE_ACCOUNT_EMAIL,
      subject: `planloop-native-user:${target.userId}`,
      userActive: target.userActive,
      membershipActive: target.membershipActive,
    },
  };
}

/** The first native account is a fixed control-plane target, not a generic
 * account-provisioning surface. Keep this policy in the application boundary
 * so callers cannot widen it through environment variables or argv. */
export const CANONICAL_NATIVE_ACCOUNT_EMAIL = "it@foodiebro.tech" as const;

export function assertNativeActivationOperator(
  operator: {
    config: ProviderBindingReconciliationConfig;
    identity: ProviderBindingReconciliationOperatorIdentity;
  },
): void {
  const trustedAuthority = operator.identity.authoritySource === "PLATFORM_BOOTSTRAP" || operator.identity.authoritySource === "CONFIGURED_TRUST_ROOT";
  const configuredTrustRootIssuerMatches = operator.identity.authoritySource !== "CONFIGURED_TRUST_ROOT" || operator.identity.normalizedIssuer === operator.config.production.normalizedIssuer;
  if (
    !trustedAuthority ||
    !configuredTrustRootIssuerMatches ||
    operator.identity.providerBindingId !== null ||
    !operator.identity.subject.trim() ||
    !operator.identity.normalizedIssuer.trim()
  ) {
    throw new CloudDomainError("HUMAN_AUTH_ACTIVATION_OPERATOR_INVALID", "native activation requires a validated control-plane operator principal", 403);
  }
}

async function activateNativeAccountForResolvedTarget(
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
  assertNativeActivationOperator(operator);
  if (operator.identity.organizationId !== input.organizationId || operator.identity.organizationId !== operator.config.organizationId) {
    throw new CloudDomainError("HUMAN_AUTH_ACTIVATION_ORGANIZATION_MISMATCH", "operator identity is outside the activation organization", 403);
  }
  if (input.organizationId !== runtime.config.organizationId || runtime.config.organizationSlug !== "foodiebro") {
    throw new CloudDomainError("HUMAN_AUTH_ACTIVATION_ORGANIZATION_MISMATCH", "activation organization is not canonical", 409);
  }
  const emailNormalized = normalizeEmail(input.email);
  if (emailNormalized !== CANONICAL_NATIVE_ACCOUNT_EMAIL) {
    throw new CloudDomainError("HUMAN_AUTH_ACTIVATION_TARGET_INVALID", "native activation target email is not the canonical target", 409);
  }
  assertProviderReconciliationOperatorKey(operator.config, operator.rawOperatorKey);
  const principal = await runtime.persistence.bindNativeIdentity({
    organizationId: input.organizationId,
    userId: input.userId,
    membershipId: input.membershipId,
    emailNormalized,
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
      operationId: operator.config.operationId,
      operatorSubject: operator.identity.subject,
      operatorIssuer: operator.identity.normalizedIssuer,
      operatorAuthoritySource: operator.identity.authoritySource,
      operatorProviderBindingId: operator.identity.providerBindingId,
      targetUserId: principal.userId,
      targetMembershipId: principal.membershipId,
      targetEmail: principal.emailNormalized,
      result: "ACTIVATION_CODE_SENT",
    },
  });
  return { status: "ACTIVATION_CODE_SENT", challengeId: challenge.challengeId, principal };
}

/** Resolve the one approved production target from the authoritative store.
 * The command boundary must not accept arbitrary user, membership, or email
 * identifiers. Ambiguity and absence fail closed before any mutation. */
async function activateCanonicalNativeAccountOnce(
  runtime: EmailOtpRuntime,
  operator: {
    config: ProviderBindingReconciliationConfig;
    identity: ProviderBindingReconciliationOperatorIdentity;
    rawOperatorKey: string;
  },
): Promise<NativeAccountActivationResult> {
  if (!runtime.persistence.findNativeActivationCandidates && !runtime.persistence.findNativePrincipalsByEmail) {
    throw new CloudDomainError("HUMAN_AUTH_NATIVE_UNAVAILABLE", "canonical native target resolver is not configured", 503);
  }
  assertNativeActivationOperator(operator);
  assertProviderReconciliationOperatorKey(operator.config, operator.rawOperatorKey);
  const candidates: readonly NativeActivationTargetRecord[] = runtime.persistence.findNativeActivationCandidates
    ? await runtime.persistence.findNativeActivationCandidates(CANONICAL_NATIVE_ACCOUNT_EMAIL, runtime.config.organizationId)
    : (await runtime.persistence.findNativePrincipalsByEmail?.(CANONICAL_NATIVE_ACCOUNT_EMAIL, runtime.config.organizationId) ?? []).map(item => ({ ...item }));
  if (candidates.length === 0) {
    throw new CloudDomainError("HUMAN_AUTH_ACTIVATION_TARGET_NOT_FOUND", "canonical native activation target was not found", 409);
  }
  if (candidates.length !== 1) {
    throw new CloudDomainError("HUMAN_AUTH_ACTIVATION_TARGET_AMBIGUOUS", "canonical native activation target is ambiguous", 409);
  }
  const [target] = candidates;
  if (!target || target.emailNormalized !== CANONICAL_NATIVE_ACCOUNT_EMAIL || target.organizationId !== runtime.config.organizationId || !target.userActive || !target.membershipActive) {
    throw new CloudDomainError("HUMAN_AUTH_ACTIVATION_TARGET_INVALID", "canonical native activation target is not active", 409);
  }
  const prior = await runtime.persistence.findNativeActivationAudit?.({ organizationId: runtime.config.organizationId, operationId: operator.config.operationId });
  if (prior) {
    const replay = replayPrincipal(prior.metadata, target, operator.config.operationId);
    if (!replay) throw new CloudDomainError("HUMAN_AUTH_ACTIVATION_REPLAY_INVALID", "fixed activation replay evidence is inconsistent", 409);
    return replay;
  }
  return activateNativeAccountForResolvedTarget(runtime, {
    organizationId: runtime.config.organizationId,
    userId: target.userId,
    membershipId: target.membershipId,
    email: CANONICAL_NATIVE_ACCOUNT_EMAIL,
  }, operator);
}

export function activateCanonicalNativeAccount(
  runtime: EmailOtpRuntime,
  operator: {
    config: ProviderBindingReconciliationConfig;
    identity: ProviderBindingReconciliationOperatorIdentity;
    rawOperatorKey: string;
  },
): Promise<NativeAccountActivationResult> {
  const key = `${operator.config.organizationId}:${operator.config.operationId}`;
  return withActivationOperationLock(key, () => activateCanonicalNativeAccountOnce(runtime, operator));
}
