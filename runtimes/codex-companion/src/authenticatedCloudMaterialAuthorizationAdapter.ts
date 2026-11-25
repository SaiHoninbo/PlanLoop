import type { MaterialAuthorizationGrant } from "./continuationEngine.js";
import type { TrustedOperatorRuntimeAuthorizationStore } from "./trustedOperatorRuntime.js";
import type { MaterialOperationProposal, PendingMaterialOperationEvent } from "@planloop/shared-contracts";

export const AUTHENTICATED_CLOUD_MATERIAL_AUTHORIZATION_CHANNEL_KIND = "AUTHENTICATED_CLOUD_MATERIAL_AUTHORIZATION_CHANNEL" as const;
export const AUTHENTICATED_CLOUD_MATERIAL_AUTHORIZATION_ADAPTER_KIND = "AUTHENTICATED_CLOUD_MATERIAL_AUTHORIZATION_ADAPTER" as const;

export interface AuthenticatedCloudMaterialAuthorizationContext {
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

export interface AuthenticatedCloudMaterialAuthorizationChannel {
  readonly kind: typeof AUTHENTICATED_CLOUD_MATERIAL_AUTHORIZATION_CHANNEL_KIND;
  readContext(): Promise<AuthenticatedCloudMaterialAuthorizationContext>;
  request(input: {
    readonly context: AuthenticatedCloudMaterialAuthorizationContext;
    readonly proposal: MaterialOperationProposal;
  }): Promise<unknown>;
  /** Read the exact Cloud ledger state after an ambiguous consume transport result. */
  read(input: {
    readonly context: AuthenticatedCloudMaterialAuthorizationContext;
    readonly grant: MaterialAuthorizationGrant;
  }): Promise<unknown>;
  consume(input: {
    readonly context: AuthenticatedCloudMaterialAuthorizationContext;
    readonly grant: MaterialAuthorizationGrant;
    readonly consumptionRef: string;
    readonly consumedBy: string;
    readonly consumedAt: string;
  }): Promise<unknown>;
}

export interface AuthenticatedCloudMaterialAuthorizationExpectedContext {
  readonly organizationId: string;
  readonly workspaceId: string;
  readonly sessionId: string;
  readonly deviceId: string;
  readonly repositoryId: string;
  readonly goalId: string;
  readonly authorityRevision: number;
}

export type AuthenticatedCloudMaterialAuthorizationAdapterErrorCode = "CHANNEL_NOT_AUTHENTICATED" | "AUTHENTICATED_CONTEXT_INVALID" | "AUTHORITY_BINDING_MISMATCH" | "CONSUMED_READBACK_INVALID" | "CONSUME_UNAVAILABLE" | "REQUEST_READBACK_INVALID";

export class AuthenticatedCloudMaterialAuthorizationAdapterError extends Error {
  constructor(readonly code: AuthenticatedCloudMaterialAuthorizationAdapterErrorCode, message: string) {
    super(message);
    this.name = "AuthenticatedCloudMaterialAuthorizationAdapterError";
  }
}

function fail(code: AuthenticatedCloudMaterialAuthorizationAdapterErrorCode, message: string): never {
  throw new AuthenticatedCloudMaterialAuthorizationAdapterError(code, message);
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

function validateContext(value: AuthenticatedCloudMaterialAuthorizationContext): AuthenticatedCloudMaterialAuthorizationContext {
  if (!value || value.authenticated !== true) fail("AUTHENTICATED_CONTEXT_INVALID", "fresh authenticated material-authorization context is required");
  identifier(value.organizationId, "context.organizationId");
  identifier(value.workspaceId, "context.workspaceId");
  identifier(value.sessionId, "context.sessionId");
  identifier(value.deviceId, "context.deviceId");
  identifier(value.repositoryId, "context.repositoryId");
  identifier(value.goalId, "context.goalId");
  if (!Number.isSafeInteger(value.authorityRevision) || value.authorityRevision < 1) fail("AUTHENTICATED_CONTEXT_INVALID", "context.authorityRevision is invalid");
  const expiresAt = timestamp(value.expiresAt, "context.expiresAt");
  if (Date.parse(expiresAt) <= Date.now()) fail("AUTHENTICATED_CONTEXT_INVALID", "material-authorization context is expired");
  safeReference(value.capabilityReference, "context.capabilityReference");
  return { ...value, expiresAt };
}

function assertExpectedContext(context: AuthenticatedCloudMaterialAuthorizationContext, expected: AuthenticatedCloudMaterialAuthorizationExpectedContext): void {
  if (context.organizationId !== expected.organizationId || context.workspaceId !== expected.workspaceId || context.sessionId !== expected.sessionId || context.deviceId !== expected.deviceId || context.repositoryId !== expected.repositoryId || context.goalId !== expected.goalId || context.authorityRevision !== expected.authorityRevision) fail("AUTHORITY_BINDING_MISMATCH", "authenticated material-authorization context is outside the exact Cloud authority");
}

function sameGrantBinding(left: MaterialAuthorizationGrant, right: MaterialAuthorizationGrant): boolean {
  return left.contractVersion === right.contractVersion
    && left.approvalRef === right.approvalRef
    && left.goalId === right.goalId
    && left.operation === right.operation
    && left.scopeDigest === right.scopeDigest
    && left.targetDigest === right.targetDigest
    && left.planDigest === right.planDigest
    && left.authorityRevision === right.authorityRevision;
}

function validateConsumedReadback(value: unknown, input: { readonly grant: MaterialAuthorizationGrant; readonly organizationId: string; readonly consumedBy: string; readonly consumptionRef: string }): MaterialAuthorizationGrant {
  if (!value || typeof value !== "object" || Array.isArray(value)) fail("CONSUMED_READBACK_INVALID", "Cloud consume readback is not a grant");
  const grant = value as MaterialAuthorizationGrant;
  const organizationId = (grant as MaterialAuthorizationGrant & { readonly organizationId?: unknown }).organizationId;
  if (organizationId !== input.organizationId || !sameGrantBinding(grant, input.grant) || grant.status !== "CONSUMED" || grant.consumedBy !== input.consumedBy || grant.consumptionRef !== input.consumptionRef || typeof grant.consumedAt !== "string" || !Number.isFinite(Date.parse(grant.consumedAt)) || typeof grant.approvedAt !== "string" || typeof grant.replayPolicy !== "string" || !Number.isSafeInteger(grant.replayCount) || grant.replayCount < 0) {
    fail("CONSUMED_READBACK_INVALID", "Cloud consume readback does not prove the exact consumed grant");
  }
  return grant;
}

function validateRequestedEvent(
  value: unknown,
  input: { readonly context: AuthenticatedCloudMaterialAuthorizationContext; readonly proposal: MaterialOperationProposal },
): PendingMaterialOperationEvent {
  if (!value || typeof value !== "object" || Array.isArray(value)) fail("REQUEST_READBACK_INVALID", "Cloud material operation request readback is not an event");
  const event = value as PendingMaterialOperationEvent;
  const digest = (candidate: unknown): candidate is string => typeof candidate === "string" && /^[a-f0-9]{64}$/iu.test(candidate);
  const createdAt = typeof event.createdAt === "string" ? Date.parse(event.createdAt) : Number.NaN;
  const expiresAt = typeof event.expiresAt === "string" ? Date.parse(event.expiresAt) : Number.NaN;
  if (event.source !== "CLOUD_AUTHORITATIVE"
      || event.organizationId !== input.context.organizationId
      || event.workspaceId !== input.context.workspaceId
      || event.sessionId !== input.context.sessionId
      || event.deviceId !== input.context.deviceId
      || event.repositoryId !== input.context.repositoryId
      || event.goalId !== input.context.goalId
      || event.authorityRevision !== input.context.authorityRevision
      || event.operation !== input.proposal.operation
      || event.targetDescription !== input.proposal.targetDescription
      || event.scopeDescription !== input.proposal.scopeDescription
      || event.planDescription !== input.proposal.planDescription
      || !digest(event.scopeDigest) || !digest(event.targetDigest) || !digest(event.planDigest)
      || !Number.isFinite(createdAt) || !Number.isFinite(expiresAt)
      || createdAt > Date.now() + 5_000 || expiresAt <= Date.now() || expiresAt - createdAt > 5 * 60_000) {
    fail("REQUEST_READBACK_INVALID", "Cloud material operation event does not match the exact active owner request");
  }
  for (const [field, candidate] of [
    ["eventId", event.eventId], ["organizationId", event.organizationId], ["workspaceId", event.workspaceId],
    ["sessionId", event.sessionId], ["deviceId", event.deviceId], ["repositoryId", event.repositoryId], ["goalId", event.goalId],
  ] as const) identifier(candidate, "event." + field);
  return event;
}

/**
 * Concrete Cloud-authoritative consume adapter. It delegates the state
 * transition to the authenticated Cloud channel and only returns a consumed
 * grant after exact readback validation. It has no local ledger fallback.
 */
export class AuthenticatedCloudMaterialAuthorizationAdapter implements TrustedOperatorRuntimeAuthorizationStore {
  readonly kind = AUTHENTICATED_CLOUD_MATERIAL_AUTHORIZATION_ADAPTER_KIND;

  constructor(
    private readonly channel: AuthenticatedCloudMaterialAuthorizationChannel,
    private readonly expectedContext: AuthenticatedCloudMaterialAuthorizationExpectedContext,
  ) {
    if (!channel || channel.kind !== AUTHENTICATED_CLOUD_MATERIAL_AUTHORIZATION_CHANNEL_KIND) fail("CHANNEL_NOT_AUTHENTICATED", "an authenticated Cloud material-authorization channel is required");
    for (const method of ["readContext", "request", "read", "consume"] as const) if (typeof channel[method] !== "function") fail("CHANNEL_NOT_AUTHENTICATED", "material-authorization channel is missing " + method);
    for (const field of ["organizationId", "workspaceId", "sessionId", "deviceId", "repositoryId", "goalId"] as const) identifier(expectedContext[field], `expectedContext.${field}`);
    if (!Number.isSafeInteger(expectedContext.authorityRevision) || expectedContext.authorityRevision < 1) fail("AUTHORITY_BINDING_MISMATCH", "expectedContext.authorityRevision is invalid");
  }

  async request(proposal: MaterialOperationProposal): Promise<PendingMaterialOperationEvent> {
    const context = validateContext(await this.channel.readContext());
    assertExpectedContext(context, this.expectedContext);
    try {
      return validateRequestedEvent(await this.channel.request({ context, proposal }), { context, proposal });
    } catch (error) {
      if (error instanceof AuthenticatedCloudMaterialAuthorizationAdapterError) throw error;
      throw new AuthenticatedCloudMaterialAuthorizationAdapterError(
        "REQUEST_READBACK_INVALID",
        error instanceof Error ? error.message : "Cloud material operation request is unavailable",
      );
    }
  }

  async consume(input: Parameters<TrustedOperatorRuntimeAuthorizationStore["consume"]>[0]): Promise<MaterialAuthorizationGrant> {
    const context = validateContext(await this.channel.readContext());
    assertExpectedContext(context, this.expectedContext);
    if (input.grant.goalId !== this.expectedContext.goalId || input.grant.authorityRevision !== this.expectedContext.authorityRevision) fail("AUTHORITY_BINDING_MISMATCH", "material authorization is outside the exact Cloud authority");
    const consumedAt = timestamp(input.consumedAt, "consumedAt");
    let readback: unknown;
    try {
      readback = await this.channel.consume({ ...input, context, consumedAt });
    } catch (error) {
      // A transport failure may occur after Cloud committed ACTIVE → CONSUMED.
      // Reconcile through the authoritative read path before reporting an
      // unknown outcome; never retry or synthesize a local terminal state.
      try {
        const reconciled = await this.channel.read({ context, grant: input.grant });
        if (reconciled && typeof reconciled === "object" && !Array.isArray(reconciled) && (reconciled as { readonly status?: unknown }).status === "CONSUMED") {
          return validateConsumedReadback(reconciled, {
            grant: input.grant,
            organizationId: this.expectedContext.organizationId,
            consumedBy: input.consumedBy,
            consumptionRef: input.consumptionRef,
          });
        }
      } catch {
        // Readback failure leaves the outcome unknown and remains fail-closed.
      }
      throw new AuthenticatedCloudMaterialAuthorizationAdapterError("CONSUME_UNAVAILABLE", error instanceof Error ? error.message : "Cloud material authorization consume is unavailable");
    }
    return validateConsumedReadback(readback, { grant: input.grant, organizationId: this.expectedContext.organizationId, consumedBy: input.consumedBy, consumptionRef: input.consumptionRef });
  }
}
