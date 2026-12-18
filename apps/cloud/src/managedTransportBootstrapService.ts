import { createHash, randomBytes, randomUUID, timingSafeEqual } from "node:crypto";
import type { PrismaClient } from "@prisma/client";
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
export const MANAGED_TRANSPORT_BOOTSTRAP_ISSUED_ACTION = "MANAGED_TRANSPORT_BOOTSTRAP_ISSUED" as const;
export const MANAGED_TRANSPORT_BOOTSTRAP_CONSUMED_ACTION = "MANAGED_TRANSPORT_BOOTSTRAP_CONSUMED" as const;
export const MANAGED_TRANSPORT_BOOTSTRAP_RESOURCE_TYPE = "MANAGED_TRANSPORT_BOOTSTRAP" as const;
/** The PlanLoop grant is one-shot; this does not shorten a provider token. */
export const MANAGED_TRANSPORT_BOOTSTRAP_LIFETIME_SEMANTICS = "PLANLOOP_GRANT_ONE_SHOT" as const;
/** Remotely-managed cloudflared tokens remain valid until provider rotation. */
export const MANAGED_TRANSPORT_PROVIDER_TOKEN_LIFETIME_SEMANTICS = "PROVIDER_TOKEN_UNTIL_ROTATION" as const;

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

export interface ManagedTransportBootstrapIssueContext {
  tunnelHostname: string;
  ttlSeconds: number;
  now: number;
  appRequestId?: string;
  /** Untrusted correlation-only header; never use for authority or identity. */
  railwayRequestIdHeader?: string;
}

/**
 * Normalize untrusted request-correlation metadata before crossing provider
 * boundaries. This value is diagnostic only and must never affect authority.
 */
export function sanitizeManagedTransportCorrelationId(value: unknown): string | undefined {
  if (typeof value !== "string") return undefined;
  const normalized = value.trim();
  return normalized && normalized.length <= 128 && /^[A-Za-z0-9._:-]+$/u.test(normalized)
    ? normalized
    : undefined;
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
    context: ManagedTransportBootstrapIssueContext,
  ): Promise<ManagedTransportBootstrapResponse>;
  /**
   * Consume the opaque grant at the provider/runtime boundary. Issuance and
   * consumption are deliberately separate so a response can be handed to
   * the existing cloudflared adapter without persisting the raw token.
   */
  consume?(
    input: ManagedTransportBootstrapConsumptionRequest,
    binding: ManagedTransportBootstrapBinding,
    now: number,
  ): Promise<void>;
}

export interface ManagedTransportBootstrapConsumptionRequest {
  bootstrapId: string;
  token: string;
}

export interface ManagedTransportBootstrapProvider {
  /** Provider-specific issuance. Secret/API handling stays inside this adapter. */
  issue(
    input: ManagedTransportBootstrapBinding,
    context: ManagedTransportBootstrapIssueContext,
  ): Promise<ManagedTransportBootstrapProviderIssueResult>;
}

export interface ManagedTransportBootstrapProviderIssueResult {
  token: string;
  /** Provider adapters may replace the deployment-wide hostname per endpoint. */
  tunnelHostname?: string;
  /** Explicitly names the provider-token lifetime; never inferred from PlanLoop TTL. */
  providerTokenLifetime?: typeof MANAGED_TRANSPORT_PROVIDER_TOKEN_LIFETIME_SEMANTICS;
}

export interface ManagedTransportBootstrapReplayStore {
  register(input: {
    response: ManagedTransportBootstrapResponse;
    binding: ManagedTransportBootstrapBinding;
    now: number;
  }): Promise<void>;
  consume(input: {
    request: ManagedTransportBootstrapConsumptionRequest;
    binding: ManagedTransportBootstrapBinding;
    now: number;
  }): Promise<ManagedTransportBootstrapConsumeResult>;
}

export type ManagedTransportBootstrapConsumeResult =
  | "CONSUMED"
  | "REPLAY"
  | "NOT_FOUND"
  | "EXPIRED"
  | "BINDING_MISMATCH"
  | "TOKEN_MISMATCH";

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

export function isManagedTransportBootstrapHostname(value: string): boolean {
  return value.length > 0 && value.length <= 253 &&
    !value.includes("/") && !value.includes("?") && !value.includes("#") &&
    !value.includes("@") && !value.includes(" ") &&
    /^[A-Za-z0-9](?:[A-Za-z0-9.-]*[A-Za-z0-9])?$/.test(value);
}

export function isManagedTransportBootstrapToken(value: unknown): value is string {
  if (typeof value !== "string" || value.length < 32 || value.length > 512) return false;
  if (!/[^A-Za-z0-9_-]/u.test(value)) return true;
  // Cloudflare issues canonical standard Base64. Keep its exact bytes for
  // the replay digest and for cloudflared's token-file input.
  return value.length % 4 === 0 && /^[A-Za-z0-9+/]+={0,2}$/u.test(value) &&
    Buffer.from(value, "base64").toString("base64") === value;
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
    !isManagedTransportBootstrapToken(response.token) ||
    !isManagedTransportBootstrapHostname(response.tunnelHostname) ||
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
  diagnostics?: Pick<ManagedTransportBootstrapIssueContext, "appRequestId" | "railwayRequestIdHeader">,
): Promise<ManagedTransportBootstrapResponse> {
  if (!runtime || !isManagedTransportBootstrapHostname(runtime.tunnelHostname)) {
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
  const appRequestId = sanitizeManagedTransportCorrelationId(diagnostics?.appRequestId);
  const railwayRequestIdHeader = sanitizeManagedTransportCorrelationId(diagnostics?.railwayRequestIdHeader);
  const response = await runtime.issuer.issue(binding, {
    tunnelHostname: runtime.tunnelHostname,
    ttlSeconds,
    now,
    ...(appRequestId ? { appRequestId } : {}),
    ...(railwayRequestIdHeader ? { railwayRequestIdHeader } : {}),
  });
  validateManagedTransportBootstrapResponse(response, binding, now);
  return response;
}

function bindingMatches(left: ManagedTransportBootstrapBinding, right: ManagedTransportBootstrapBinding): boolean {
  return left.organizationId === right.organizationId &&
    left.deviceId === right.deviceId &&
    left.workspaceId === right.workspaceId &&
    left.membershipId === right.membershipId &&
    left.sessionId === right.sessionId &&
    left.endpointIdentity === right.endpointIdentity;
}

function tokenDigest(token: string): Buffer {
  return createHash("sha256").update(token, "utf8").digest();
}

function digestMatches(token: string, expected: Buffer): boolean {
  const actual = tokenDigest(token);
  return actual.length === expected.length && timingSafeEqual(actual, expected);
}

type ManagedTransportBootstrapDb = PrismaClient & Record<string, any>;
type ManagedTransportBootstrapTx = Record<string, any>;

function durableMetadataOf(row: unknown): Record<string, unknown> {
  if (!row || typeof row !== "object") return {};
  const metadata = (row as { metadata?: unknown }).metadata;
  return metadata && typeof metadata === "object" && !Array.isArray(metadata)
    ? metadata as Record<string, unknown>
    : {};
}

function durableBindingFromMetadata(metadata: Record<string, unknown>): ManagedTransportBootstrapBinding | null {
  const binding = metadata.binding;
  if (!binding || typeof binding !== "object" || Array.isArray(binding)) return null;
  const candidate = binding as Record<string, unknown>;
  const uuidFields = ["organizationId", "deviceId", "workspaceId", "membershipId", "sessionId"] as const;
  if (uuidFields.some(field => typeof candidate[field] !== "string" || !isUUID(candidate[field] as string))) return null;
  if (typeof candidate.endpointIdentity !== "string" || candidate.endpointIdentity.length === 0 || candidate.endpointIdentity.length > 512 || /[\u0000-\u001f\u007f]/.test(candidate.endpointIdentity)) return null;
  return {
    organizationId: candidate.organizationId as string,
    deviceId: candidate.deviceId as string,
    workspaceId: candidate.workspaceId as string,
    membershipId: candidate.membershipId as string,
    sessionId: candidate.sessionId as string,
    endpointIdentity: candidate.endpointIdentity as string,
  };
}

function durableIssuedMetadata(row: unknown): {
  binding: ManagedTransportBootstrapBinding;
  tokenDigestHex: string;
  issuedAt: number;
  expiresAt: number;
  } | null {
  const metadata = durableMetadataOf(row);
  if (metadata.schemaVersion !== 1 || metadata.oneShot !== true || typeof metadata.tokenDigest !== "string" || !/^[0-9a-f]{64}$/i.test(metadata.tokenDigest)) return null;
  const binding = durableBindingFromMetadata(metadata);
  const issuedAt = typeof metadata.issuedAt === "string" ? parseTimestamp(metadata.issuedAt) : null;
  const expiresAt = typeof metadata.expiresAt === "string" ? parseTimestamp(metadata.expiresAt) : null;
  if (!binding || issuedAt === null || expiresAt === null || expiresAt <= issuedAt) return null;
  return { binding, tokenDigestHex: metadata.tokenDigest.toLowerCase(), issuedAt, expiresAt };
}

async function durableSerializable<T>(prisma: ManagedTransportBootstrapDb, callback: (tx: ManagedTransportBootstrapTx) => Promise<T>): Promise<T> {
  if (typeof prisma.$transaction !== "function") throw new Error("managed transport durable replay persistence is unavailable");
  return prisma.$transaction(callback, { isolationLevel: "Serializable" });
}

async function durableLock(tx: ManagedTransportBootstrapTx, bootstrapId: string): Promise<void> {
  if (typeof tx.$executeRaw === "function") {
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(${`${MANAGED_TRANSPORT_BOOTSTRAP_RESOURCE_TYPE}:${bootstrapId}`}, 0))`;
  }
}

/**
 * Durable one-shot replay storage backed by the existing append-only
 * AuditEvent ledger. The ledger records only a SHA-256 token digest and the
 * authoritative binding; the provider's opaque token is never persisted.
 * Serializable transactions plus a per-bootstrap advisory lock make the
 * consume operation an atomic one-shot claim without a new schema/table.
 */
export class PrismaManagedTransportBootstrapReplayStore implements ManagedTransportBootstrapReplayStore {
  constructor(private readonly prisma: ManagedTransportBootstrapDb) {}

  async register(input: { response: ManagedTransportBootstrapResponse; binding: ManagedTransportBootstrapBinding; now: number }): Promise<void> {
    await durableSerializable(this.prisma, async (tx) => {
      await durableLock(tx, input.response.bootstrapId);
      const existing = await tx.auditEvent.findFirst({
        where: {
          organizationId: input.binding.organizationId,
          action: MANAGED_TRANSPORT_BOOTSTRAP_ISSUED_ACTION,
          resourceId: input.response.bootstrapId,
        },
        orderBy: { createdAt: "desc" },
      });
      if (existing) {
        const metadata = durableIssuedMetadata(existing);
        const sameGrant = metadata &&
          metadata.tokenDigestHex === tokenDigest(input.response.token).toString("hex") &&
          metadata.expiresAt === parseTimestamp(input.response.expiresAt) &&
          bindingMatches(metadata.binding, input.binding);
        if (sameGrant) return;
        throw new CloudDomainError("MANAGED_TRANSPORT_BOOTSTRAP_ISSUER_CONFLICT", "managed transport bootstrap id was reused", 409);
      }
      const issuedAt = parseTimestamp(input.response.issuedAt);
      const expiresAt = parseTimestamp(input.response.expiresAt);
      if (issuedAt === null || expiresAt === null || expiresAt <= issuedAt) {
        throw new CloudDomainError("MANAGED_TRANSPORT_BOOTSTRAP_ISSUER_CONFLICT", "managed transport bootstrap lifetime is invalid", 409);
      }
      await tx.auditEvent.create({
        data: {
          organizationId: input.binding.organizationId,
          actorUserId: null,
          action: MANAGED_TRANSPORT_BOOTSTRAP_ISSUED_ACTION,
          resourceType: MANAGED_TRANSPORT_BOOTSTRAP_RESOURCE_TYPE,
          resourceId: input.response.bootstrapId,
          metadata: {
            schemaVersion: 1,
            bootstrapId: input.response.bootstrapId,
            binding: { ...input.binding },
            tokenDigest: tokenDigest(input.response.token).toString("hex"),
            issuedAt: input.response.issuedAt,
            expiresAt: input.response.expiresAt,
            oneShot: true,
          },
          createdAt: new Date(input.now),
        },
      });
    });
  }

  async consume(input: { request: ManagedTransportBootstrapConsumptionRequest; binding: ManagedTransportBootstrapBinding; now: number }): Promise<ManagedTransportBootstrapConsumeResult> {
    return durableSerializable(this.prisma, async (tx) => {
      await durableLock(tx, input.request.bootstrapId);
      const issued = await tx.auditEvent.findFirst({
        where: {
          organizationId: input.binding.organizationId,
          action: MANAGED_TRANSPORT_BOOTSTRAP_ISSUED_ACTION,
          resourceId: input.request.bootstrapId,
        },
        orderBy: { createdAt: "desc" },
      });
      const metadata = durableIssuedMetadata(issued);
      if (!metadata) return "NOT_FOUND";
      if (!bindingMatches(metadata.binding, input.binding)) return "BINDING_MISMATCH";
      if (!digestMatches(input.request.token, Buffer.from(metadata.tokenDigestHex, "hex"))) return "TOKEN_MISMATCH";
      if (metadata.expiresAt <= input.now) return "EXPIRED";
      const consumed = await tx.auditEvent.findFirst({
        where: {
          organizationId: input.binding.organizationId,
          action: MANAGED_TRANSPORT_BOOTSTRAP_CONSUMED_ACTION,
          resourceId: input.request.bootstrapId,
        },
        orderBy: { createdAt: "desc" },
      });
      if (consumed) return "REPLAY";
      await tx.auditEvent.create({
        data: {
          organizationId: input.binding.organizationId,
          actorUserId: null,
          action: MANAGED_TRANSPORT_BOOTSTRAP_CONSUMED_ACTION,
          resourceType: MANAGED_TRANSPORT_BOOTSTRAP_RESOURCE_TYPE,
          resourceId: input.request.bootstrapId,
          metadata: {
            schemaVersion: 1,
            bootstrapId: input.request.bootstrapId,
            binding: { ...input.binding },
            consumedAt: new Date(input.now).toISOString(),
            oneShot: true,
          },
          createdAt: new Date(input.now),
        },
      });
      return "CONSUMED";
    });
  }
}

/**
 * A small replay guard for local/bootstrap runtimes. It stores only a token
 * digest and the authoritative binding, never the opaque provider token.
 * Production deployments should inject a durable provider/replay store.
 */
export class InMemoryManagedTransportBootstrapReplayStore implements ManagedTransportBootstrapReplayStore {
  private readonly records = new Map<string, {
    tokenDigest: Buffer;
    binding: ManagedTransportBootstrapBinding;
    expiresAt: number;
    consumedAt: number | null;
  }>();

  async register(input: { response: ManagedTransportBootstrapResponse; binding: ManagedTransportBootstrapBinding; now: number }): Promise<void> {
    const existing = this.records.get(input.response.bootstrapId);
    if (existing) {
      if (existing.expiresAt === Date.parse(input.response.expiresAt) && bindingMatches(existing.binding, input.binding)) return;
      throw new CloudDomainError("MANAGED_TRANSPORT_BOOTSTRAP_ISSUER_CONFLICT", "managed transport bootstrap id was reused", 409);
    }
    this.records.set(input.response.bootstrapId, {
      tokenDigest: tokenDigest(input.response.token),
      binding: { ...input.binding },
      expiresAt: Date.parse(input.response.expiresAt),
      consumedAt: null,
    });
  }

  async consume(input: { request: ManagedTransportBootstrapConsumptionRequest; binding: ManagedTransportBootstrapBinding; now: number }): Promise<ManagedTransportBootstrapConsumeResult> {
    const record = this.records.get(input.request.bootstrapId);
    if (!record) return "NOT_FOUND";
    if (!bindingMatches(record.binding, input.binding)) return "BINDING_MISMATCH";
    if (!digestMatches(input.request.token, record.tokenDigest)) return "TOKEN_MISMATCH";
    if (record.expiresAt <= input.now) return "EXPIRED";
    if (record.consumedAt !== null) return "REPLAY";
    record.consumedAt = input.now;
    return "CONSUMED";
  }
}

/**
 * Adapts a provider-specific token issuer to the canonical PlanLoop response
 * and one-shot replay contract. The provider owns credentials and API calls;
 * this adapter owns binding, lifetime, and replay semantics.
 */
export class ProviderManagedTransportBootstrapIssuer implements ManagedTransportBootstrapIssuer {
  constructor(
    private readonly provider: ManagedTransportBootstrapProvider,
    private readonly replayStore: ManagedTransportBootstrapReplayStore = new InMemoryManagedTransportBootstrapReplayStore(),
  ) {}

  async issue(input: ManagedTransportBootstrapBinding, context: ManagedTransportBootstrapIssueContext): Promise<ManagedTransportBootstrapResponse> {
    let grant: ManagedTransportBootstrapProviderIssueResult;
    try {
      grant = await this.provider.issue(input, context);
    } catch (error) {
      if (error instanceof CloudDomainError) throw error;
      throw new CloudDomainError("MANAGED_TRANSPORT_BOOTSTRAP_PROVIDER_UNAVAILABLE", "managed transport provider is unavailable", 503);
    }
    if (!grant || typeof grant.token !== "string" || (grant.providerTokenLifetime !== undefined && grant.providerTokenLifetime !== MANAGED_TRANSPORT_PROVIDER_TOKEN_LIFETIME_SEMANTICS)) {
      throw new CloudDomainError("MANAGED_TRANSPORT_BOOTSTRAP_PROVIDER_INVALID", "managed transport provider returned an invalid grant", 503);
    }
    const response: ManagedTransportBootstrapResponse = {
      kind: MANAGED_TRANSPORT_BOOTSTRAP_KIND,
      version: MANAGED_TRANSPORT_BOOTSTRAP_VERSION,
      transport: MANAGED_TRANSPORT_BOOTSTRAP_TRANSPORT,
      bootstrapId: randomUUID(),
      organizationId: input.organizationId,
      deviceId: input.deviceId,
      workspaceId: input.workspaceId,
      membershipId: input.membershipId,
      sessionId: input.sessionId,
      endpointIdentity: input.endpointIdentity,
      tunnelHostname: grant.tunnelHostname ?? context.tunnelHostname,
      token: grant.token,
      issuedAt: new Date(context.now).toISOString(),
      expiresAt: new Date(context.now + context.ttlSeconds * 1_000).toISOString(),
      oneShot: true,
    };
    validateManagedTransportBootstrapResponse(response, input, context.now);
    try {
      await this.replayStore.register({ response, binding: input, now: context.now });
    } catch (error) {
      if (error instanceof CloudDomainError) throw error;
      throw new CloudDomainError("MANAGED_TRANSPORT_BOOTSTRAP_REPLAY_STORE_UNAVAILABLE", "managed transport replay store is unavailable", 503);
    }
    return response;
  }

  async consume(input: ManagedTransportBootstrapConsumptionRequest, binding: ManagedTransportBootstrapBinding, now: number): Promise<void> {
    let result: ManagedTransportBootstrapConsumeResult;
    try {
      result = await this.replayStore.consume({ request: input, binding, now });
    } catch (error) {
      if (error instanceof CloudDomainError) throw error;
      throw new CloudDomainError("MANAGED_TRANSPORT_BOOTSTRAP_REPLAY_STORE_UNAVAILABLE", "managed transport replay store is unavailable", 503);
    }
    switch (result) {
      case "CONSUMED": return;
      case "REPLAY": throw new CloudDomainError("MANAGED_TRANSPORT_BOOTSTRAP_REPLAY", "managed transport bootstrap was already consumed", 409);
      case "EXPIRED": throw new CloudDomainError("MANAGED_TRANSPORT_BOOTSTRAP_EXPIRED", "managed transport bootstrap has expired", 401);
      case "BINDING_MISMATCH": throw new CloudDomainError("MANAGED_TRANSPORT_BOOTSTRAP_BINDING_MISMATCH", "managed transport bootstrap binding does not match", 409);
      case "NOT_FOUND":
      case "TOKEN_MISMATCH":
        throw new CloudDomainError("MANAGED_TRANSPORT_BOOTSTRAP_INVALID", "managed transport bootstrap is invalid", 401);
    }
  }
}

export function createManagedTransportBootstrapRuntime(
  config: { enabled: boolean; tunnelHostname: string; ttlSeconds: number },
  provider: ManagedTransportBootstrapProvider,
  replayStore?: ManagedTransportBootstrapReplayStore,
): ManagedTransportBootstrapRuntime | undefined {
  if (!config.enabled) return undefined;
  return {
    issuer: new ProviderManagedTransportBootstrapIssuer(provider, replayStore),
    tunnelHostname: config.tunnelHostname,
    ttlSeconds: config.ttlSeconds,
  };
}

export async function consumeManagedTransportBootstrap(
  runtime: ManagedTransportBootstrapRuntime | undefined,
  request: ManagedTransportBootstrapConsumptionRequest,
  binding: ManagedTransportBootstrapBinding,
  now = Date.now(),
): Promise<void> {
  if (!runtime?.issuer.consume) {
    throw new CloudDomainError("MANAGED_TRANSPORT_BOOTSTRAP_CONSUMPTION_UNAVAILABLE", "managed transport bootstrap consumption is not configured", 503);
  }
  if (!isUUID(request.bootstrapId) || !isManagedTransportBootstrapToken(request.token)) {
    throw new CloudDomainError("MANAGED_TRANSPORT_BOOTSTRAP_INVALID", "managed transport bootstrap is invalid", 401);
  }
  await runtime.issuer.consume(request, binding, now);
}

/** A disposable issuer for local tests and bootstrap simulations only. */
export class InMemoryManagedTransportBootstrapIssuer extends ProviderManagedTransportBootstrapIssuer {
  constructor(hostname = "mcp.example.test", replayStore?: ManagedTransportBootstrapReplayStore) {
    super({ issue: async () => ({ token: randomBytes(48).toString("base64url") }) }, replayStore);
    void hostname;
  }
}
