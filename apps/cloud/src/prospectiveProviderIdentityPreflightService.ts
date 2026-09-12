import { createHash, timingSafeEqual } from "node:crypto";
import { canonicalAudience, normalizeIssuer } from "@planloop/shared-contracts";
import { CloudDomainError } from "./errors.js";
import type { OwnerSubjectReadbackPersistence, OwnerSubjectReadbackResult } from "./ownerSubjectRebindService.js";
import { validateCloudHumanAccessToken, type HumanProviderBinding, type ProviderCandidateStore, type ValidatedCloudIdentity, type ValidateCloudHumanAccessTokenOptions } from "./providerBinding.js";
import type { ProviderBindingCutoverProviderMetadata } from "./providerBindingCutoverService.js";

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/iu;
const MAX_TOKEN_LENGTH = 16_384;
const MAX_AUDIENCE_LENGTH = 64;
const PRODUCTION_ALGORITHM = "RS256" as const;

export type CutoverIdentityContinuityDisposition =
  | "SAFE_NO_REBIND"
  | "SAFE_REBIND_REQUIRED"
  | "COLLISION_BLOCKED"
  | "PRECONDITION_FAILED";

export interface ProspectiveProviderIdentityPreflightConfig {
  enabled: true;
  operationId: string;
  operatorKeySha256: string;
  organizationId: string;
  organizationSlug: string;
  targetUserId: string;
  targetWorkspaceId: string;
  production: ProviderBindingCutoverProviderMetadata;
}

export interface ProspectiveProviderIdentityPreflightRuntime {
  config: ProspectiveProviderIdentityPreflightConfig;
  ownerSubjectReadback: OwnerSubjectReadbackPersistence;
  humanAccessTokenValidation?: ValidateCloudHumanAccessTokenOptions;
}

export interface ProspectiveProviderIdentityPreflightResult {
  productionProviderBindingId: string;
  organizationMatch: boolean;
  targetOwnerPreconditionValid: boolean;
  currentIdentityMatchesStoredSubjectHash: boolean;
  currentIdentityHashAssignedToDifferentUser: boolean;
  rebindRequired: boolean;
  cutoverIdentityContinuityDisposition: CutoverIdentityContinuityDisposition;
}

function sha256Hex(value: string): string {
  return createHash("sha256").update(value, "utf8").digest("hex");
}

function matchesDigest(value: string, expectedHexDigest: string): boolean {
  const actual = Buffer.from(sha256Hex(value), "hex");
  const expected = Buffer.from(expectedHexDigest, "hex");
  return actual.length === expected.length && timingSafeEqual(actual, expected);
}

function assertConfig(config: ProspectiveProviderIdentityPreflightConfig): void {
  if (
    !config ||
    typeof config !== "object" ||
    !config.enabled ||
    !UUID_PATTERN.test(config.operationId) ||
    !UUID_PATTERN.test(config.organizationId) ||
    !UUID_PATTERN.test(config.targetUserId) ||
    !UUID_PATTERN.test(config.targetWorkspaceId) ||
    !/^[0-9a-f]{64}$/iu.test(config.operatorKeySha256) ||
    !/^[a-z0-9][a-z0-9-]{0,62}[a-z0-9]$/u.test(config.organizationSlug) ||
    !config.production ||
    typeof config.production !== "object"
  ) {
    throw new CloudDomainError("PROSPECTIVE_IDENTITY_PREFLIGHT_CONFIG_INVALID", "prospective identity preflight configuration is incomplete", 500);
  }
  if (!UUID_PATTERN.test(config.production.id)) {
    throw new CloudDomainError("PROSPECTIVE_IDENTITY_PREFLIGHT_CONFIG_INVALID", "production provider binding id is invalid", 500);
  }
  let issuer: URL;
  try {
    if (normalizeIssuer(config.production.normalizedIssuer) !== config.production.normalizedIssuer) throw new Error("issuer is not canonical");
    issuer = new URL(config.production.normalizedIssuer);
  } catch {
    throw new CloudDomainError("PROSPECTIVE_IDENTITY_PREFLIGHT_CONFIG_INVALID", "production issuer is invalid", 500);
  }
  if (issuer.protocol !== "https:" || issuer.hostname === "cloudflareaccess.com" || !issuer.hostname.endsWith(".cloudflareaccess.com")) {
    throw new CloudDomainError("PROSPECTIVE_IDENTITY_PREFLIGHT_CONFIG_INVALID", "production issuer must be a Cloudflare Access issuer", 500);
  }
  let audience: string;
  try {
    audience = canonicalAudience(config.production.canonicalAudience);
  } catch {
    throw new CloudDomainError("PROSPECTIVE_IDENTITY_PREFLIGHT_CONFIG_INVALID", "production audience is invalid", 500);
  }
  if (audience !== config.production.canonicalAudience || audience.length < 1 || audience.length > MAX_AUDIENCE_LENGTH) {
    throw new CloudDomainError("PROSPECTIVE_IDENTITY_PREFLIGHT_CONFIG_INVALID", "production audience is outside the Cloudflare contract", 500);
  }
  for (const value of [config.production.jwksUri, config.production.authorizationEndpoint, config.production.tokenEndpoint]) {
    try {
      const url = new URL(value);
      if (url.protocol !== "https:" || url.origin !== issuer.origin || url.username || url.password || url.search || url.hash) throw new Error("unsafe URL");
    } catch {
      throw new CloudDomainError("PROSPECTIVE_IDENTITY_PREFLIGHT_CONFIG_INVALID", "production endpoint metadata is invalid", 500);
    }
  }
  if (config.production.redirectUri !== "com.planloop.desktop://oauth/callback") {
    throw new CloudDomainError("PROSPECTIVE_IDENTITY_PREFLIGHT_CONFIG_INVALID", "production redirect URI is invalid", 500);
  }
}

function prospectiveProductionBinding(config: ProspectiveProviderIdentityPreflightConfig): HumanProviderBinding {
  return {
    id: config.production.id,
    organizationId: config.organizationId,
    normalizedIssuer: config.production.normalizedIssuer,
    canonicalAudience: config.production.canonicalAudience,
    resolutionMode: "ISSUER_AUDIENCE_UNIQUE",
    tenantClaimName: null,
    canonicalTenantClaimValue: null,
    jwksUri: config.production.jwksUri,
    allowedAlgorithms: [PRODUCTION_ALGORITHM],
    enabled: true,
    oauthClientId: config.production.oauthClientId,
  };
}

async function validateProspectiveProductionBearer(
  token: string,
  config: ProspectiveProviderIdentityPreflightConfig,
  options: ValidateCloudHumanAccessTokenOptions = {},
  now = Date.now(),
): Promise<ValidatedCloudIdentity> {
  if (typeof token !== "string" || token.length === 0 || token.length > MAX_TOKEN_LENGTH) {
    throw new CloudDomainError("PROSPECTIVE_IDENTITY_TOKEN_INVALID", "production bearer is invalid", 401);
  }
  const approvedBinding = prospectiveProductionBinding(config);
  const prospectiveStore: ProviderCandidateStore = {
    // Never allow the prospective token to fall through to the normal JWT
    // provider path. This view exists only for this single preflight call.
    findCandidates: async () => [],
    findEnabledHumanProviderBindings: async ({ normalizedIssuer }) => normalizedIssuer === approvedBinding.normalizedIssuer ? [approvedBinding] : [],
  };
  try {
    return await validateCloudHumanAccessToken(token, prospectiveStore, now, {
      ...options,
      expectedAudience: config.production.canonicalAudience,
    });
  } catch (error) {
    if (error instanceof CloudDomainError && error.code === "ACCESS_TOKEN_NOT_AUTHORIZED") {
      throw new CloudDomainError("PROSPECTIVE_IDENTITY_TOKEN_NOT_AUTHORIZED", "production bearer was not accepted by the approved Cloudflare Generic OIDC strategy", 401);
    }
    throw error;
  }
}

function continuityResult(
  config: ProspectiveProviderIdentityPreflightConfig,
  readback: OwnerSubjectReadbackResult,
): ProspectiveProviderIdentityPreflightResult {
  let disposition: CutoverIdentityContinuityDisposition;
  if (readback.currentIdentityHashAssignedToDifferentUser) {
    disposition = "COLLISION_BLOCKED";
  } else if (readback.currentIdentityMatchesStoredSubjectHash) {
    disposition = "SAFE_NO_REBIND";
  } else {
    disposition = "SAFE_REBIND_REQUIRED";
  }
  return {
    productionProviderBindingId: config.production.id,
    organizationMatch: true,
    targetOwnerPreconditionValid: true,
    currentIdentityMatchesStoredSubjectHash: readback.currentIdentityMatchesStoredSubjectHash,
    currentIdentityHashAssignedToDifferentUser: readback.currentIdentityHashAssignedToDifferentUser,
    rebindRequired: disposition === "SAFE_REBIND_REQUIRED",
    cutoverIdentityContinuityDisposition: disposition,
  };
}

export async function executeProspectiveProviderIdentityPreflight(
  runtime: ProspectiveProviderIdentityPreflightRuntime,
  input: { operationId: string; operatorKey: string; productionBearer: string },
  now = Date.now(),
): Promise<ProspectiveProviderIdentityPreflightResult> {
  assertConfig(runtime.config);
  if (input.operationId !== runtime.config.operationId) {
    throw new CloudDomainError("OPERATOR_OPERATION_ID_INVALID", "prospective identity operation is not authorized", 403);
  }
  if (!input.operatorKey || !matchesDigest(input.operatorKey, runtime.config.operatorKeySha256)) {
    throw new CloudDomainError("OPERATOR_KEY_INVALID", "prospective identity operator key is not authorized", 403);
  }
  const identity = await validateProspectiveProductionBearer(input.productionBearer, runtime.config, runtime.humanAccessTokenValidation, now);
  if (identity.organizationId !== runtime.config.organizationId || identity.providerBindingId !== runtime.config.production.id) {
    throw new CloudDomainError("PROSPECTIVE_IDENTITY_ORGANIZATION_MISMATCH", "production identity is outside the target organization", 403);
  }
  try {
    const readback = await runtime.ownerSubjectReadback.readOwnerSubjectRebindTarget({
      targetUserId: runtime.config.targetUserId,
      targetWorkspaceId: runtime.config.targetWorkspaceId,
      identity,
    });
    if (
      readback.targetUserId !== runtime.config.targetUserId ||
      typeof readback.currentIdentityMatchesStoredSubjectHash !== "boolean" ||
      typeof readback.currentIdentityHashAssignedToDifferentUser !== "boolean"
    ) {
      throw new CloudDomainError("OWNER_READBACK_PRECONDITION", "owner subject readback did not satisfy its contract", 409);
    }
    return continuityResult(runtime.config, readback);
  } catch (error) {
    if (error instanceof CloudDomainError && error.code === "OWNER_READBACK_ORGANIZATION_MISMATCH") {
      return {
        productionProviderBindingId: runtime.config.production.id,
        organizationMatch: false,
        targetOwnerPreconditionValid: false,
        currentIdentityMatchesStoredSubjectHash: false,
        currentIdentityHashAssignedToDifferentUser: false,
        rebindRequired: false,
        cutoverIdentityContinuityDisposition: "PRECONDITION_FAILED",
      };
    }
    if (error instanceof CloudDomainError && error.code === "OWNER_READBACK_PRECONDITION") {
      return {
        productionProviderBindingId: runtime.config.production.id,
        organizationMatch: true,
        targetOwnerPreconditionValid: false,
        currentIdentityMatchesStoredSubjectHash: false,
        currentIdentityHashAssignedToDifferentUser: false,
        rebindRequired: false,
        cutoverIdentityContinuityDisposition: "PRECONDITION_FAILED",
      };
    }
    throw error;
  }
}
