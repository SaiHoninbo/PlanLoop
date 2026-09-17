import {
  exchangeValidatedHumanIdentityForCapability,
  type ControlAccessExchangeResult,
  type ControlPlaneStore,
  type ResolveDeclaredRepositoryAlias,
} from "./controlPlaneService.js";
import type { DeviceEndpointRegistrationRecord, DeviceReadStore } from "./deviceService.js";
import {
  validateCloudHumanAccessToken,
  type ProviderCandidateStore,
  type ValidatedCloudIdentity,
  type ValidateCloudHumanAccessTokenOptions,
} from "./providerBinding.js";
import { CloudDomainError } from "./errors.js";
import type { FirstPartyHumanAuthRuntime } from "./firstPartyHumanAuthService.js";
import { validatePlanLoopHumanBearer } from "./firstPartyHumanAuthService.js";

const MAX_HUMAN_BEARER_BYTES = 8_192;

export interface PluginHumanBearerExchangeRequest {
  endpointIdentity: string;
  repositoryAlias: string;
}

export interface PluginHumanBearerExchangeRuntime {
  providerStore: ProviderCandidateStore;
  deviceStore: DeviceReadStore & {
    findEndpointRegistrationsByIdentity(endpointIdentity: string): Promise<readonly DeviceEndpointRegistrationRecord[]>;
  };
  controlPlaneStore: ControlPlaneStore;
  resolveMembership: (identity: ValidatedCloudIdentity, workspaceId: string) => Promise<{
    membershipActive: boolean;
    membershipId?: string | null;
  }>;
  resolveRepositoryAlias: ResolveDeclaredRepositoryAlias;
  humanAccessTokenValidation?: ValidateCloudHumanAccessTokenOptions;
  /** Optional Cloud-owned validator for native PlanLoop human bearers. */
  firstPartyHumanAuth?: FirstPartyHumanAuthRuntime;
}

function assertHumanBearerToken(token: string): string {
  if (
    typeof token !== "string" ||
    token.length === 0 ||
    Buffer.byteLength(token, "utf8") > MAX_HUMAN_BEARER_BYTES ||
    /\s/u.test(token)
  ) {
    throw new CloudDomainError("ACCESS_TOKEN_NOT_AUTHORIZED", "human access token was not accepted", 401);
  }
  return token;
}

export function assertApprovedPluginIssuer(identity: ValidatedCloudIdentity): void {
  let hostname: string;
  try {
    hostname = new URL(identity.normalizedIssuer).hostname.toLowerCase();
  } catch {
    throw new CloudDomainError("PLUGIN_EXTERNAL_IDP_FORBIDDEN", "the Plugin bearer issuer is not an approved external OIDC provider", 403);
  }
  if (hostname === "cloudflareaccess.com" || hostname.endsWith(".cloudflareaccess.com")) {
    throw new CloudDomainError("PLUGIN_EXTERNAL_IDP_FORBIDDEN", "Cloudflare Access is transport infrastructure, not the Plugin login authority", 403);
  }
}

/**
 * Exchange an approved external OIDC human bearer for the existing bounded
 * PlanLoop readonly capability. Authentication is delegated to the normal
 * Cloud provider binding validator; authorization remains in the shared
 * endpoint/session/repository/Goal authority path.
 */
export async function exchangePluginHumanBearer(
  token: string,
  request: PluginHumanBearerExchangeRequest,
  runtime: PluginHumanBearerExchangeRuntime,
  now = Date.now(),
): Promise<ControlAccessExchangeResult> {
  const bearer = assertHumanBearerToken(token);
  if (
    !request ||
    typeof request.endpointIdentity !== "string" ||
    typeof request.repositoryAlias !== "string" ||
    request.repositoryAlias.trim().length === 0
  ) {
    throw new CloudDomainError("INVALID_CONTROL_ACCESS_EXCHANGE_REQUEST", "plugin access exchange request is invalid", 400);
  }

  let identity: ValidatedCloudIdentity;
  const firstParty = runtime.firstPartyHumanAuth;
  if (firstParty) {
    let issuer: unknown;
    try {
      const claims = JSON.parse(Buffer.from(bearer.split(".")[1] ?? "", "base64url").toString("utf8")) as { iss?: unknown };
      issuer = claims.iss;
    } catch { /* malformed tokens are handled by the provider validator below */ }
    identity = issuer === firstParty.config.issuer
      ? await validatePlanLoopHumanBearer(bearer, firstParty)
      : await validateCloudHumanAccessToken(bearer, runtime.providerStore, now, runtime.humanAccessTokenValidation);
  } else {
    identity = await validateCloudHumanAccessToken(bearer, runtime.providerStore, now, runtime.humanAccessTokenValidation);
  }
  assertApprovedPluginIssuer(identity);
  return exchangeValidatedHumanIdentityForCapability(
    identity,
    request.endpointIdentity,
    runtime.deviceStore,
    runtime.controlPlaneStore,
    workspaceId => runtime.resolveMembership(identity, workspaceId),
    now,
    request.repositoryAlias,
    runtime.resolveRepositoryAlias,
  );
}

/** Route adapters can call this after validating the bearer exactly once. */
export function exchangeValidatedPluginHumanIdentity(
  identity: ValidatedCloudIdentity,
  request: PluginHumanBearerExchangeRequest,
  runtime: Omit<PluginHumanBearerExchangeRuntime, "providerStore" | "humanAccessTokenValidation">,
  now = Date.now(),
): Promise<ControlAccessExchangeResult> {
  assertApprovedPluginIssuer(identity);
  if (
    !request ||
    typeof request.endpointIdentity !== "string" ||
    typeof request.repositoryAlias !== "string" ||
    request.repositoryAlias.trim().length === 0
  ) {
    return Promise.reject(new CloudDomainError("INVALID_CONTROL_ACCESS_EXCHANGE_REQUEST", "plugin access exchange request is invalid", 400));
  }
  return exchangeValidatedHumanIdentityForCapability(
    identity,
    request.endpointIdentity,
    runtime.deviceStore,
    runtime.controlPlaneStore,
    workspaceId => runtime.resolveMembership(identity, workspaceId),
    now,
    request.repositoryAlias,
    runtime.resolveRepositoryAlias,
  );
}
