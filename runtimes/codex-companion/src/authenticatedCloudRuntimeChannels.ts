import {
  AUTHENTICATED_CLOUD_MATERIAL_AUTHORIZATION_CHANNEL_KIND,
  type AuthenticatedCloudMaterialAuthorizationChannel,
} from "./authenticatedCloudMaterialAuthorizationAdapter.js";
import {
  AUTHENTICATED_CLOUD_TRUSTED_OPERATOR_RUNTIME_CHANNEL_KIND,
  type AuthenticatedCloudTrustedOperatorRuntimeChannel,
} from "./authenticatedCloudTrustedOperatorRuntimeBackend.js";

/**
 * Capability-only transport callbacks supplied by the authenticated runtime
 * owner. The callbacks may close over an owner-managed auth session, but no
 * bearer, secret, password, or private key crosses into Companion.
 */
export type AuthenticatedCloudTrustedOperatorRuntimeTransport = Omit<AuthenticatedCloudTrustedOperatorRuntimeChannel, "kind">;
export type AuthenticatedCloudMaterialAuthorizationTransport = Omit<AuthenticatedCloudMaterialAuthorizationChannel, "kind">;

export interface AuthenticatedCloudRuntimeChannelTransportInput {
  readonly runtime: AuthenticatedCloudTrustedOperatorRuntimeTransport;
  readonly materialAuthorization: AuthenticatedCloudMaterialAuthorizationTransport;
}

export interface AuthenticatedCloudRuntimeChannelSet {
  readonly runtimeChannel: AuthenticatedCloudTrustedOperatorRuntimeChannel;
  readonly materialAuthorizationChannel: AuthenticatedCloudMaterialAuthorizationChannel;
}

export class AuthenticatedCloudRuntimeChannelError extends Error {
  constructor(readonly code: "TRANSPORT_REQUIRED" | "TRANSPORT_METHOD_REQUIRED", message: string) {
    super(message);
    this.name = "AuthenticatedCloudRuntimeChannelError";
  }
}

function requireTransport(value: unknown, label: string): Record<string, unknown> {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    throw new AuthenticatedCloudRuntimeChannelError("TRANSPORT_REQUIRED", `${label} transport is required`);
  }
  const transport = value as Record<string, unknown>;
  if ("kind" in transport) {
    throw new AuthenticatedCloudRuntimeChannelError("TRANSPORT_REQUIRED", `${label} transport must not provide an authority marker`);
  }
  return transport;
}

function requireMethods(value: Record<string, unknown>, methods: readonly string[], label: string): void {
  for (const method of methods) {
    if (typeof value[method] !== "function") {
      throw new AuthenticatedCloudRuntimeChannelError("TRANSPORT_METHOD_REQUIRED", `${label} transport is missing ${method}`);
    }
  }
}

/**
 * Construct the one concrete production-capable channel pair. This is only a
 * callback bridge: it performs no provisioning and creates no authority. The
 * owning runtime remains responsible for authenticated transport and fresh
 * Cloud readbacks.
 */
export function createAuthenticatedCloudRuntimeChannels(
  input: AuthenticatedCloudRuntimeChannelTransportInput,
): AuthenticatedCloudRuntimeChannelSet {
  const runtime = requireTransport(input?.runtime, "trusted operator runtime");
  const materialAuthorization = requireTransport(input?.materialAuthorization, "material authorization");
  requireMethods(runtime, ["readContext", "provision", "readiness", "execute", "reconcileExecution", "retire"], "trusted operator runtime");
  requireMethods(materialAuthorization, ["readContext", "request", "read", "consume"], "material authorization");

  return Object.freeze({
    runtimeChannel: Object.freeze({
      kind: AUTHENTICATED_CLOUD_TRUSTED_OPERATOR_RUNTIME_CHANNEL_KIND,
      readContext: runtime.readContext as AuthenticatedCloudTrustedOperatorRuntimeChannel["readContext"],
      provision: runtime.provision as AuthenticatedCloudTrustedOperatorRuntimeChannel["provision"],
      readiness: runtime.readiness as AuthenticatedCloudTrustedOperatorRuntimeChannel["readiness"],
      execute: runtime.execute as AuthenticatedCloudTrustedOperatorRuntimeChannel["execute"],
      reconcileExecution: runtime.reconcileExecution as AuthenticatedCloudTrustedOperatorRuntimeChannel["reconcileExecution"],
      retire: runtime.retire as AuthenticatedCloudTrustedOperatorRuntimeChannel["retire"],
    }),
    materialAuthorizationChannel: Object.freeze({
      kind: AUTHENTICATED_CLOUD_MATERIAL_AUTHORIZATION_CHANNEL_KIND,
      readContext: materialAuthorization.readContext as AuthenticatedCloudMaterialAuthorizationChannel["readContext"],
      request: materialAuthorization.request as AuthenticatedCloudMaterialAuthorizationChannel["request"],
      read: materialAuthorization.read as AuthenticatedCloudMaterialAuthorizationChannel["read"],
      consume: materialAuthorization.consume as AuthenticatedCloudMaterialAuthorizationChannel["consume"],
    }),
  });
}
