import {
  AUTHENTICATED_TRUSTED_OPERATOR_CHANNEL_KIND,
  type AuthenticatedTrustedOperatorRuntimeBackend,
} from "./authenticatedTrustedOperatorRuntimeProvider.js";
import type {
  TrustedOperatorCapabilityReference,
  TrustedOperatorRuntimeExecutionIdentity,
  TrustedOperatorRuntimeExecutionReadback,
  TrustedOperatorRuntimeLease,
  TrustedOperatorRuntimeReadiness,
  TrustedOperatorRuntimeReconciliation,
  TrustedOperatorRuntimeRequest,
} from "./trustedOperatorRuntime.js";

export const AUTHENTICATED_CLOUD_TRUSTED_OPERATOR_RUNTIME_CHANNEL_KIND = "AUTHENTICATED_CLOUD_TRUSTED_OPERATOR_RUNTIME_CHANNEL" as const;

export interface AuthenticatedCloudTrustedOperatorRuntimeContext {
  readonly authenticated: true;
  readonly organizationId: string;
  readonly workspaceId: string;
  readonly sessionId: string;
  readonly deviceId: string;
  readonly repositoryId: string;
  readonly goalId: string;
  readonly authorityRevision: number;
  readonly expiresAt: string;
  readonly capabilityReference: string;
}
export interface AuthenticatedCloudTrustedOperatorRuntimeChannel {
  readonly kind: typeof AUTHENTICATED_CLOUD_TRUSTED_OPERATOR_RUNTIME_CHANNEL_KIND;
  readContext(): Promise<AuthenticatedCloudTrustedOperatorRuntimeContext>;
  provision(input: {
    readonly context: AuthenticatedCloudTrustedOperatorRuntimeContext;
    readonly request: TrustedOperatorRuntimeRequest;
    readonly approvalRef: string;
    readonly expiresAt: string;
  }): Promise<TrustedOperatorRuntimeLease>;
  readiness(input: {
    readonly context: AuthenticatedCloudTrustedOperatorRuntimeContext;
    readonly lease: TrustedOperatorRuntimeLease;
    readonly request: TrustedOperatorRuntimeRequest;
  }): Promise<TrustedOperatorRuntimeReadiness>;
  execute(input: {
    readonly context: AuthenticatedCloudTrustedOperatorRuntimeContext;
    readonly lease: TrustedOperatorRuntimeLease;
    readonly request: TrustedOperatorRuntimeRequest;
    readonly execution: TrustedOperatorRuntimeExecutionIdentity;
    readonly authorization: Parameters<AuthenticatedTrustedOperatorRuntimeBackend["execute"]>[0]["authorization"];
    readonly capabilityReferences: readonly TrustedOperatorCapabilityReference[];
  }): Promise<TrustedOperatorRuntimeExecutionReadback>;
  reconcileExecution(input: {
    readonly context: AuthenticatedCloudTrustedOperatorRuntimeContext;
    readonly lease: TrustedOperatorRuntimeLease;
    readonly request: TrustedOperatorRuntimeRequest;
    readonly execution: TrustedOperatorRuntimeExecutionIdentity;
  }): Promise<TrustedOperatorRuntimeReconciliation>;
  retire(input: {
    readonly context: AuthenticatedCloudTrustedOperatorRuntimeContext;
    readonly lease: TrustedOperatorRuntimeLease;
    readonly reason: "COMPLETED" | "FAILED" | "EXPIRED" | "CANCELLED";
  }): Promise<void>;
}

export type AuthenticatedCloudTrustedOperatorRuntimeBackendErrorCode = "CHANNEL_NOT_AUTHENTICATED" | "AUTHENTICATED_CONTEXT_INVALID" | "AUTHORITY_BINDING_MISMATCH";

export class AuthenticatedCloudTrustedOperatorRuntimeBackendError extends Error {
  constructor(readonly code: AuthenticatedCloudTrustedOperatorRuntimeBackendErrorCode, message: string) {
    super(message);
    this.name = "AuthenticatedCloudTrustedOperatorRuntimeBackendError";
  }
}

function fail(code: AuthenticatedCloudTrustedOperatorRuntimeBackendErrorCode, message: string): never {
  throw new AuthenticatedCloudTrustedOperatorRuntimeBackendError(code, message);
}

function identifier(value: unknown, field: string): string {
  if (typeof value !== "string" || value.length < 1 || value.length > 512 || value.trim() !== value || /[\u0000-\u001f\u007f]/u.test(value)) fail("AUTHENTICATED_CONTEXT_INVALID", `${field} is invalid`);
  return value;
}

function timestamp(value: unknown, field: string): string {
  if (typeof value !== "string" || !Number.isFinite(Date.parse(value))) fail("AUTHENTICATED_CONTEXT_INVALID", `${field} is invalid`);
  return new Date(value).toISOString();
}

function safeReference(value: unknown, field: string): string {
  const reference = identifier(value, field);
  if (!/^[A-Za-z0-9][A-Za-z0-9._:/#?=-]{0,511}$/u.test(reference) || /(token|bearer|secret|private.?key|password)/iu.test(reference)) fail("AUTHENTICATED_CONTEXT_INVALID", `${field} is not a redacted reference`);
  return reference;
}

function validateContext(value: AuthenticatedCloudTrustedOperatorRuntimeContext): AuthenticatedCloudTrustedOperatorRuntimeContext {
  if (!value || value.authenticated !== true) fail("AUTHENTICATED_CONTEXT_INVALID", "fresh authenticated runtime context is required");
  identifier(value.organizationId, "context.organizationId");
  identifier(value.workspaceId, "context.workspaceId");
  identifier(value.sessionId, "context.sessionId");
  identifier(value.deviceId, "context.deviceId");
  identifier(value.repositoryId, "context.repositoryId");
  identifier(value.goalId, "context.goalId");
  if (!Number.isSafeInteger(value.authorityRevision) || value.authorityRevision < 1) fail("AUTHENTICATED_CONTEXT_INVALID", "context.authorityRevision is invalid");
  const expiresAt = timestamp(value.expiresAt, "context.expiresAt");
  if (Date.parse(expiresAt) <= Date.now()) fail("AUTHENTICATED_CONTEXT_INVALID", "authenticated runtime context is expired");
  safeReference(value.capabilityReference, "context.capabilityReference");
  return { ...value, expiresAt };
}

function assertRequestContext(context: AuthenticatedCloudTrustedOperatorRuntimeContext, request: TrustedOperatorRuntimeRequest): void {
  if (context.goalId !== request.goalId || context.authorityRevision !== request.authorityRevision) fail("AUTHORITY_BINDING_MISMATCH", "authenticated runtime context does not match the exact Goal authority");
}

function assertLeaseContext(context: AuthenticatedCloudTrustedOperatorRuntimeContext, lease: TrustedOperatorRuntimeLease): void {
  if (context.goalId !== lease.goalId || context.authorityRevision !== lease.authorityRevision) fail("AUTHORITY_BINDING_MISMATCH", "authenticated runtime context does not match the runtime lease");
}

/**
 * Concrete backend source owned by an authenticated runtime channel. The
 * channel must re-read authority on every operation; this wrapper never treats
 * its marker as authentication and never receives raw credentials.
 */
export class AuthenticatedCloudTrustedOperatorRuntimeBackend implements AuthenticatedTrustedOperatorRuntimeBackend {
  readonly kind = AUTHENTICATED_TRUSTED_OPERATOR_CHANNEL_KIND;

  constructor(private readonly channel: AuthenticatedCloudTrustedOperatorRuntimeChannel) {
    if (!channel || channel.kind !== AUTHENTICATED_CLOUD_TRUSTED_OPERATOR_RUNTIME_CHANNEL_KIND) fail("CHANNEL_NOT_AUTHENTICATED", "an authenticated Cloud runtime channel is required");
    for (const method of ["readContext", "provision", "readiness", "execute", "reconcileExecution", "retire"] as const) if (typeof channel[method] !== "function") fail("CHANNEL_NOT_AUTHENTICATED", `authenticated runtime channel is missing ${method}`);
  }

  private async contextFor(request: TrustedOperatorRuntimeRequest): Promise<AuthenticatedCloudTrustedOperatorRuntimeContext> {
    const context = validateContext(await this.channel.readContext());
    assertRequestContext(context, request);
    return context;
  }

  async provision(input: Parameters<AuthenticatedTrustedOperatorRuntimeBackend["provision"]>[0]): Promise<TrustedOperatorRuntimeLease> {
    const context = await this.contextFor(input.request);
    const expiresAt = timestamp(input.expiresAt, "expiresAt");
    if (Date.parse(expiresAt) > Date.parse(context.expiresAt)) fail("AUTHORITY_BINDING_MISMATCH", "runtime lease expiry outlives the authenticated context");
    return this.channel.provision({ ...input, context, expiresAt });
  }

  async readiness(input: Parameters<AuthenticatedTrustedOperatorRuntimeBackend["readiness"]>[0]): Promise<TrustedOperatorRuntimeReadiness> {
    const context = await this.contextFor(input.request);
    assertLeaseContext(context, input.lease);
    return this.channel.readiness({ ...input, context });
  }

  async execute(input: Parameters<AuthenticatedTrustedOperatorRuntimeBackend["execute"]>[0]): Promise<TrustedOperatorRuntimeExecutionReadback> {
    const context = await this.contextFor(input.request);
    assertLeaseContext(context, input.lease);
    return this.channel.execute({ ...input, context });
  }

  async reconcileExecution(input: Parameters<AuthenticatedTrustedOperatorRuntimeBackend["reconcileExecution"]>[0]): Promise<TrustedOperatorRuntimeReconciliation> {
    const context = await this.contextFor(input.request);
    assertLeaseContext(context, input.lease);
    return this.channel.reconcileExecution({ ...input, context });
  }

  async retire(input: Parameters<AuthenticatedTrustedOperatorRuntimeBackend["retire"]>[0]): Promise<void> {
    const context = validateContext(await this.channel.readContext());
    assertLeaseContext(context, input.lease);
    await this.channel.retire({ ...input, context });
  }
}
