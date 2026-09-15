import { randomBytes, randomUUID } from "node:crypto";
import { CloudDomainError } from "./errors.js";
import type { ControlPlaneStore } from "./controlPlaneService.js";
import type { DesktopConcurrencyStore } from "./desktopConcurrencyService.js";
import type { DeviceReadStore, DeviceEndpointRegistrationRecord } from "./deviceService.js";
import type { ValidatedCloudIdentity } from "./providerBinding.js";

export const MANAGED_TRANSPORT_BOOTSTRAP_KIND = "planloop.managed-transport-bootstrap" as const;
export const MANAGED_TRANSPORT_BOOTSTRAP_VERSION = 1 as const;
export const MANAGED_TRANSPORT_BOOTSTRAP_TRANSPORT = "cloudflared" as const;
export const MANAGED_TRANSPORT_BOOTSTRAP_DEFAULT_TTL_SECONDS = 90;
export const MANAGED_TRANSPORT_BOOTSTRAP_MAX_TTL_SECONDS = 300;

export interface ManagedTransportBootstrapRequest {
  deviceId: string;
  sessionId: string;
  endpointIdentity: string;
}

export interface ManagedTransportBootstrapBinding extends ManagedTransportBootstrapRequest {
  organizationId: string;
  workspaceId: string;
  membershipId: string;
}

export interface ManagedTransportBootstrapResponse {
  kind: typeof MANAGED_TRANSPORT_BOOTSTRAP_KIND;
  version: typeof MANAGED_TRANSPORT_BOOTSTRAP_VERSION;
  transport: typeof MANAGED_TRANSPORT_BOOTSTRAP_TRANSPORT;
  bootstrapId: string;
  organizationId: string;
  deviceId: string;
  workspaceId: string;
  membershipId: string;
  sessionId: string;
  endpointIdentity: string;
  tunnelHostname: string;
  token: string;
  issuedAt: string;
  expiresAt: string;
  oneShot: true;
}

export interface ManagedTransportBootstrapIssuer {
  issue(
    input: ManagedTransportBootstrapBinding,
    context: { tunnelHostname: string; ttlSeconds: number; now: number },
  ): Promise<ManagedTransportBootstrapResponse>;
}

export interface ManagedTransportBootstrapRuntime {
  issuer: ManagedTransportBootstrapIssuer;
  tunnelHostname: string;
  ttlSeconds?: number;
}

export interface ManagedTransportBootstrapAuthorizationDependencies {
  deviceStore: DeviceReadStore & {
    findEndpointRegistrationsByIdentity(endpointIdentity: string): Promise<readonly DeviceEndpointRegistrationRecord[]>;
  };
  controlPlaneStore: Pick<ControlPlaneStore, "getSession">;
  desktopConcurrencyStore: Pick<DesktopConcurrencyStore, "listDevices">;
  resolveMembership(identity: ValidatedCloudIdentity, workspaceId: string): Promise<{
    membershipActive: boolean;
    membershipId?: string | null;
  }>;
}

function isValidHostname(value: string): boolean {
  return value.length > 0 && value.length <= 253 &&
    !value.includes("/") && !value.includes("?") && !value.includes("#") &&
    !value.includes("@") && !value.includes(" ") &&
    /^[A-Za-z0-9](?:[A-Za-z0-9.-]*[A-Za-z0-9])?$/.test(value);
}

function isValidOpaqueToken(value: string): boolean {
  return /^[A-Za-z0-9_-]{32,512}$/.test(value);
}

function isUUID(value: string): boolean {
  return /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(value);
}

function parseTimestamp(value: string): number | null {
  const parsed = Date.parse(value);
  return Number.isFinite(parsed) ? parsed : null;
}

/**
 * Validates a bootstrap response at the boundary where it is about to be
 * consumed. This is intentionally value-complete but token-agnostic: callers
 * may retain the opaque token only in an ephemeral adapter.
 */
export function validateManagedTransportBootstrapResponse(
  response: ManagedTransportBootstrapResponse,
  input: ManagedTransportBootstrapBinding,
  now = Date.now(),
): void {
  const issuedAt = parseTimestamp(response.issuedAt);
  const expiresAt = parseTimestamp(response.expiresAt);
  if (
    response.kind !== MANAGED_TRANSPORT_BOOTSTRAP_KIND ||
    response.version !== MANAGED_TRANSPORT_BOOTSTRAP_VERSION ||
    response.transport !== MANAGED_TRANSPORT_BOOTSTRAP_TRANSPORT ||
    response.oneShot !== true ||
    !isUUID(response.bootstrapId) ||
    !isUUID(response.organizationId) ||
    !isUUID(response.deviceId) ||
    !isUUID(response.workspaceId) ||
    !isUUID(response.membershipId) ||
    !isUUID(response.sessionId) ||
    !isValidOpaqueToken(response.token) ||
    !isValidHostname(response.tunnelHostname) ||
    response.endpointIdentity !== input.endpointIdentity ||
    response.organizationId !== input.organizationId ||
    response.deviceId !== input.deviceId ||
    response.workspaceId !== input.workspaceId ||
    response.membershipId !== input.membershipId ||
    response.sessionId !== input.sessionId ||
    issuedAt === null ||
    expiresAt === null ||
    issuedAt > now + 30_000 ||
    expiresAt <= now ||
    expiresAt <= issuedAt ||
    expiresAt - issuedAt > MANAGED_TRANSPORT_BOOTSTRAP_MAX_TTL_SECONDS * 1_000
  ) {
    throw new CloudDomainError("MANAGED_TRANSPORT_BOOTSTRAP_INVALID", "managed transport bootstrap response is invalid", 503);
  }
}

export async function issueManagedTransportBootstrap(
  identity: ValidatedCloudIdentity,
  input: ManagedTransportBootstrapRequest,
  runtime: ManagedTransportBootstrapRuntime | undefined,
  dependencies: ManagedTransportBootstrapAuthorizationDependencies,
  now = Date.now(),
): Promise<ManagedTransportBootstrapResponse> {
  if (!runtime || !isValidHostname(runtime.tunnelHostname)) {
    throw new CloudDomainError("MANAGED_TRANSPORT_BOOTSTRAP_UNAVAILABLE", "managed transport bootstrap is not configured", 503);
  }
  const ttlSeconds = runtime.ttlSeconds ?? MANAGED_TRANSPORT_BOOTSTRAP_DEFAULT_TTL_SECONDS;
  if (!Number.isInteger(ttlSeconds) || ttlSeconds < 1 || ttlSeconds > MANAGED_TRANSPORT_BOOTSTRAP_MAX_TTL_SECONDS) {
    throw new CloudDomainError("MANAGED_TRANSPORT_BOOTSTRAP_UNAVAILABLE", "managed transport bootstrap lifetime is not configured", 503);
  }
  const device = await dependencies.deviceStore.getDevice(input.deviceId);
  if (!device) throw new CloudDomainError("DEVICE_NOT_FOUND", "device was not found", 404);
  if (device.status !== "ACTIVE") {
    throw new CloudDomainError("DEVICE_NOT_ACTIVE", "device is not active", 403);
  }

  const session = await dependencies.controlPlaneStore.getSession(input.sessionId);
  if (!session) throw new CloudDomainError("SESSION_NOT_FOUND", "control session was not found", 404);
  if (
    session.status !== "ACTIVE" ||
    session.deviceId !== input.deviceId ||
    !session.membershipId ||
    session.organizationId !== device.organizationId ||
    session.workspaceId !== device.workspaceId ||
    device.membershipId !== session.membershipId ||
    identity.organizationId !== session.organizationId
  ) {
    throw new CloudDomainError("SESSION_BINDING_MISMATCH", "control session is not bound to the requested device authority", 409);
  }

  const membership = await dependencies.resolveMembership(identity, session.workspaceId);
  if (!membership.membershipActive || membership.membershipId !== session.membershipId) {
    throw new CloudDomainError("MEMBERSHIP_NOT_AUTHORIZED", "an active membership is required for managed transport bootstrap", 403);
  }

  const leases = await dependencies.desktopConcurrencyStore.listDevices({
    organizationId: session.organizationId,
    workspaceId: session.workspaceId,
    membershipId: session.membershipId,
  });
  const lease = leases.find(candidate => candidate.deviceId === input.deviceId);
  if (!lease || lease.status !== "ACTIVE" || !lease.leaseActive) {
    throw new CloudDomainError("DESKTOP_LEASE_REQUIRED", "an active desktop lease is required for managed transport bootstrap", 409);
  }

  const endpoints = await dependencies.deviceStore.findEndpointRegistrationsByIdentity(input.endpointIdentity);
  if (endpoints.length !== 1 || endpoints[0].deviceId !== input.deviceId || endpoints[0].status !== "ACTIVE" || endpoints[0].revokedAt !== null) {
    throw new CloudDomainError("ENDPOINT_AUTHORITY_REQUIRED", "an active unique endpoint identity is required", 409);
  }

  const binding: ManagedTransportBootstrapBinding = {
    ...input,
    organizationId: session.organizationId,
    workspaceId: session.workspaceId,
    membershipId: session.membershipId,
  };
  const response = await runtime.issuer.issue(binding, {
    tunnelHostname: runtime.tunnelHostname,
    ttlSeconds,
    now,
  });
  validateManagedTransportBootstrapResponse(response, binding, now);
  return response;
}

/** A disposable issuer for local tests and bootstrap simulations only. */
export class InMemoryManagedTransportBootstrapIssuer implements ManagedTransportBootstrapIssuer {
  constructor(private readonly hostname = "mcp.example.test") {}

  async issue(input: ManagedTransportBootstrapBinding, context: { tunnelHostname: string; ttlSeconds: number; now: number }): Promise<ManagedTransportBootstrapResponse> {
    const bootstrapId = randomUUID();
    const issuedAt = new Date(context.now).toISOString();
    const expiresAt = new Date(context.now + context.ttlSeconds * 1_000).toISOString();
    return {
      kind: MANAGED_TRANSPORT_BOOTSTRAP_KIND,
      version: MANAGED_TRANSPORT_BOOTSTRAP_VERSION,
      transport: MANAGED_TRANSPORT_BOOTSTRAP_TRANSPORT,
      bootstrapId,
      organizationId: input.organizationId,
      deviceId: input.deviceId,
      workspaceId: input.workspaceId,
      membershipId: input.membershipId,
      sessionId: input.sessionId,
      endpointIdentity: input.endpointIdentity,
      tunnelHostname: context.tunnelHostname || this.hostname,
      token: randomBytes(48).toString("base64url"),
      issuedAt,
      expiresAt,
      oneShot: true,
    };
  }
}
