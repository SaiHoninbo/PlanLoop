import { CloudDomainError } from "./errors.js";
import {
  assertProviderBindingReconciliationConfig,
  assertProviderReconciliationOperatorKey,
  type ProviderBindingReconciliationConfig,
  type ProviderBindingReconciliationOperatorIdentity,
} from "./providerBindingReconciliationService.js";
import { CANONICAL_NATIVE_ACCOUNT_EMAIL, CANONICAL_NATIVE_ACCOUNT_ORGANIZATION_SLUG } from "./nativeIdentityConstants.js";

export { CANONICAL_NATIVE_ACCOUNT_EMAIL, CANONICAL_NATIVE_ACCOUNT_ORGANIZATION_SLUG } from "./nativeIdentityConstants.js";

export const NATIVE_ACCOUNT_ACTIVATION_ACTION = "HUMAN_AUTH_NATIVE_IDENTITY_BOUND" as const;
export const NATIVE_ACCOUNT_ACTIVATION_RESOURCE_TYPE = "NATIVE_ACCOUNT_ACTIVATION" as const;

export interface NativeActivationTargetRecord {
  organizationId: string;
  organizationSlug: string;
  organizationActive: boolean;
  workspaceId: string;
  workspaceOrganizationId: string;
  workspaceActive: boolean;
  userId: string;
  userActive: boolean;
  emailNormalized: string | null;
  membershipId: string;
  membershipUserId: string;
  membershipWorkspaceId: string;
  membershipStatus: string;
  logicalRepositoryId: string;
  logicalRepositoryOrganizationId: string;
  logicalRepositoryWorkspaceId: string;
  logicalRepositoryStatus: string;
  canonicalEmailUserCount: number;
  providerIdentityBindingCount: number;
  providerBindingCount: number;
  passwordCredentialCount: number;
  humanAuthChallengeCount: number;
}

export interface NativeActivationReadback {
  status: "ACTIVATED" | "ALREADY_ACTIVATED";
  idempotentReplay: boolean;
  organizationId: string;
  workspaceId: string;
  userId: string;
  membershipId: string;
  logicalRepositoryId: string;
  emailNormalized: string | null;
  userActive: boolean;
  membershipActive: boolean;
  auditEventId: string;
  providerBindingCountBefore: number;
  providerBindingCountAfter: number;
  providerIdentityBindingCount: number;
  passwordCredentialCount: number;
  humanAuthChallengeCount: number;
}

export interface NativeAccountActivationPersistence {
  findApprovedNativeActivationTargets(input: {
    organizationId: string;
    organizationSlug: typeof CANONICAL_NATIVE_ACCOUNT_ORGANIZATION_SLUG;
    canonicalEmail: typeof CANONICAL_NATIVE_ACCOUNT_EMAIL;
  }): Promise<readonly NativeActivationTargetRecord[]>;
  activateNativePrincipal(input: {
    config: ProviderBindingReconciliationConfig;
    operator: ProviderBindingReconciliationOperatorIdentity;
    target: NativeActivationTargetRecord;
    emailNormalized: typeof CANONICAL_NATIVE_ACCOUNT_EMAIL;
  }): Promise<NativeActivationReadback>;
}

export interface NativeAccountActivationRuntime {
  config: ProviderBindingReconciliationConfig;
  persistence: NativeAccountActivationPersistence;
}

export interface NativeAccountActivationOperatorInput {
  identity: ProviderBindingReconciliationOperatorIdentity;
  rawOperatorKey: string;
}

function assertOperatorInput(input: unknown): asserts input is NativeAccountActivationOperatorInput {
  if (!input || typeof input !== "object" || Object.keys(input).sort().join(",") !== "identity,rawOperatorKey") {
    throw new CloudDomainError("HUMAN_AUTH_ACTIVATION_INPUT_INVALID", "native activation accepts only the fixed operator custody input", 400);
  }
  const value = input as Partial<NativeAccountActivationOperatorInput>;
  if (!value.identity || typeof value.identity !== "object" || typeof value.rawOperatorKey !== "string") {
    throw new CloudDomainError("HUMAN_AUTH_ACTIVATION_INPUT_INVALID", "native activation operator custody input is incomplete", 400);
  }
}

export function assertNativeActivationOperator(input: {
  config: ProviderBindingReconciliationConfig;
  identity: ProviderBindingReconciliationOperatorIdentity;
}): void {
  assertProviderBindingReconciliationConfig(input.config);
  const { identity } = input;
  if (identity.organizationId !== input.config.organizationId) {
    throw new CloudDomainError("PROVIDER_RECONCILIATION_ORGANIZATION_MISMATCH", "operator identity is outside the activation organization", 403);
  }
  const trustedAuthority = identity.authoritySource === "PLATFORM_BOOTSTRAP" || identity.authoritySource === "CONFIGURED_TRUST_ROOT";
  const configuredTrustRootIssuerMatches = identity.authoritySource !== "CONFIGURED_TRUST_ROOT"
    || identity.normalizedIssuer === input.config.production.normalizedIssuer;
  if (
    !trustedAuthority
    || !configuredTrustRootIssuerMatches
    || identity.providerBindingId !== null
    || !identity.subject.trim()
    || !identity.normalizedIssuer.trim()
    || input.config.organizationSlug !== CANONICAL_NATIVE_ACCOUNT_ORGANIZATION_SLUG
  ) {
    throw new CloudDomainError("HUMAN_AUTH_ACTIVATION_OPERATOR_INVALID", "native activation requires a validated control-plane operator principal", 403);
  }
}

export function validateNativeActivationTarget(
  target: NativeActivationTargetRecord,
  config: ProviderBindingReconciliationConfig,
): void {
  const sameOrganization = target.organizationId === config.organizationId
    && target.workspaceOrganizationId === config.organizationId
    && target.logicalRepositoryOrganizationId === config.organizationId;
  const sameWorkspace = target.workspaceId === target.membershipWorkspaceId
    && target.workspaceId === target.logicalRepositoryWorkspaceId;
  if (!target.organizationActive || target.organizationSlug !== CANONICAL_NATIVE_ACCOUNT_ORGANIZATION_SLUG || !sameOrganization || !target.workspaceActive || !sameWorkspace || !target.userActive || target.membershipUserId !== target.userId || target.membershipStatus !== "ACTIVE" || target.logicalRepositoryStatus !== "ACTIVE") {
    throw new CloudDomainError("HUMAN_AUTH_ACTIVATION_TARGET_INVALID", "canonical native activation target is not the exact active authority chain", 409);
  }
  if (
    (target.emailNormalized !== null && target.emailNormalized !== CANONICAL_NATIVE_ACCOUNT_EMAIL)
    || target.canonicalEmailUserCount < 0
    || target.canonicalEmailUserCount > 1
    || (target.canonicalEmailUserCount === 1 && target.emailNormalized !== CANONICAL_NATIVE_ACCOUNT_EMAIL)
    || target.providerIdentityBindingCount !== 0
    || target.passwordCredentialCount !== 0
    || target.humanAuthChallengeCount !== 0
  ) {
    throw new CloudDomainError("HUMAN_AUTH_ACTIVATION_TARGET_CONFLICT", "canonical native activation target has conflicting identity state", 409);
  }
}

function validateReadback(target: NativeActivationTargetRecord, readback: NativeActivationReadback): void {
  if (
    !["ACTIVATED", "ALREADY_ACTIVATED"].includes(readback.status)
    || (readback.status === "ALREADY_ACTIVATED") !== readback.idempotentReplay
    || readback.organizationId !== target.organizationId
    || readback.workspaceId !== target.workspaceId
    || readback.userId !== target.userId
    || readback.membershipId !== target.membershipId
    || readback.logicalRepositoryId !== target.logicalRepositoryId
    || readback.emailNormalized !== CANONICAL_NATIVE_ACCOUNT_EMAIL
    || !readback.userActive
    || !readback.membershipActive
    || !readback.auditEventId
    || readback.providerBindingCountAfter !== readback.providerBindingCountBefore
    || readback.providerIdentityBindingCount !== 0
    || readback.passwordCredentialCount !== 0
    || readback.humanAuthChallengeCount !== 0
  ) {
    throw new CloudDomainError("HUMAN_AUTH_ACTIVATION_READBACK_INVALID", "native activation readback does not prove the unchanged authority chain", 409);
  }
}

/**
 * Resolve and execute the one fixed native-principal bind operation. The
 * application owns target selection; callers cannot provide user, membership,
 * workspace, repository, email, executable, or command data.
 */
export async function activateCanonicalNativeAccount(
  runtime: NativeAccountActivationRuntime,
  input: unknown,
): Promise<NativeActivationReadback> {
  assertOperatorInput(input);
  assertNativeActivationOperator({ config: runtime.config, identity: input.identity });
  assertProviderReconciliationOperatorKey(runtime.config, input.rawOperatorKey);

  const candidates = await runtime.persistence.findApprovedNativeActivationTargets({
    organizationId: runtime.config.organizationId,
    organizationSlug: CANONICAL_NATIVE_ACCOUNT_ORGANIZATION_SLUG,
    canonicalEmail: CANONICAL_NATIVE_ACCOUNT_EMAIL,
  });
  if (candidates.length === 0) {
    throw new CloudDomainError("HUMAN_AUTH_ACTIVATION_TARGET_NOT_FOUND", "canonical native activation target was not found", 409);
  }
  if (candidates.length !== 1) {
    throw new CloudDomainError("HUMAN_AUTH_ACTIVATION_TARGET_AMBIGUOUS", "canonical native activation target is ambiguous", 409);
  }
  const [target] = candidates;
  if (!target) {
    throw new CloudDomainError("HUMAN_AUTH_ACTIVATION_TARGET_NOT_FOUND", "canonical native activation target was not found", 409);
  }
  validateNativeActivationTarget(target, runtime.config);

  const result = await runtime.persistence.activateNativePrincipal({
    config: runtime.config,
    operator: input.identity,
    target,
    emailNormalized: CANONICAL_NATIVE_ACCOUNT_EMAIL,
  });
  validateReadback(target, result);
  return result;
}
