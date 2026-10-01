import {
  exchangeValidatedHumanIdentityForCapability,
  type ControlAccessExchangeResult,
  type ControlPlaneStore,
  type ResolveDeclaredRepositoryAlias,
} from "./controlPlaneService.js";
import type { DeviceEndpointRegistrationRecord, DeviceReadStore } from "./deviceService.js";
import type { ValidatedCloudIdentity } from "./providerBinding.js";
import { validateNativePlanLoopHumanBearer, type NativeHumanAuthRuntime } from "./nativeHumanAuthService.js";
import { CloudDomainError } from "./errors.js";

const MAX_HUMAN_BEARER_BYTES = 8_192;

export interface PluginHumanBearerExchangeRequest {
  endpointIdentity: string;
  repositoryAlias: string;
}

export interface PluginHumanBearerExchangeRuntime {
  nativeHumanAuth: NativeHumanAuthRuntime;
  deviceStore: DeviceReadStore & {
    findEndpointRegistrationsByIdentity(endpointIdentity: string): Promise<readonly DeviceEndpointRegistrationRecord[]>;
  };
  controlPlaneStore: ControlPlaneStore;
  resolveMembership: (identity: ValidatedCloudIdentity, workspaceId: string) => Promise<{
    membershipActive: boolean;
    membershipId?: string | null;
  }>;
  resolveRepositoryAlias: ResolveDeclaredRepositoryAlias;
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

export function assertNativePluginIdentity(identity: ValidatedCloudIdentity): void {
  if (identity.providerBindingId !== "planloop-native-human" || identity.claims.pl_identity_authority !== "PLANLOOP_NATIVE") {
    throw new CloudDomainError("PLUGIN_NATIVE_AUTH_REQUIRED", "Plugin authentication requires a validated PlanLoop native identity", 403);
  }
}

/**
 * Exchange a PlanLoop native human bearer for the existing bounded readonly
 * capability. Authentication uses the same Native validator as the HTTP
 * product routes; authorization remains in the shared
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

  const identity = await validateNativePlanLoopHumanBearer(bearer, runtime.nativeHumanAuth);
  assertNativePluginIdentity(identity);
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
  runtime: Omit<PluginHumanBearerExchangeRuntime, "nativeHumanAuth">,
  now = Date.now(),
): Promise<ControlAccessExchangeResult> {
  assertNativePluginIdentity(identity);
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
