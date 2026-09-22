import { createHash } from "node:crypto";
import {
  MATERIAL_OPERATIONS,
  type MaterialAuthorizationGrant,
  type MaterialOperation,
} from "./continuationEngine.js";
import type {
  TrustedOperatorCapabilityReference,
  TrustedOperatorRuntimeExecutionIdentity,
  TrustedOperatorRuntimeExecutionReadback,
  TrustedOperatorRuntimeLease,
  TrustedOperatorRuntimeProvider,
  TrustedOperatorRuntimeReadiness,
  TrustedOperatorRuntimeReconciliation,
  TrustedOperatorRuntimeRequest,
} from "./trustedOperatorRuntime.js";

/**
 * The only backend accepted by the production-shaped adapter. A deployment
 * supplies this channel after authenticating the Cloud/operator custody
 * boundary; the adapter never discovers credentials or invents authority.
 */
export const AUTHENTICATED_TRUSTED_OPERATOR_CHANNEL_KIND = "AUTHENTICATED_CLOUD_TRUSTED_OPERATOR_CHANNEL" as const;

export interface AuthenticatedTrustedOperatorRuntimeBackend {
  readonly kind: typeof AUTHENTICATED_TRUSTED_OPERATOR_CHANNEL_KIND;
  provision(input: {
    readonly request: TrustedOperatorRuntimeRequest;
    readonly approvalRef: string;
    readonly expiresAt: string;
  }): Promise<TrustedOperatorRuntimeLease>;
  readiness(input: { readonly lease: TrustedOperatorRuntimeLease; readonly request: TrustedOperatorRuntimeRequest }): Promise<TrustedOperatorRuntimeReadiness>;
  execute(input: {
    readonly lease: TrustedOperatorRuntimeLease;
    readonly request: TrustedOperatorRuntimeRequest;
    readonly execution: TrustedOperatorRuntimeExecutionIdentity;
    readonly authorization: MaterialAuthorizationGrant;
    readonly capabilityReferences: readonly TrustedOperatorCapabilityReference[];
  }): Promise<TrustedOperatorRuntimeExecutionReadback>;
  reconcileExecution(input: {
    readonly lease: TrustedOperatorRuntimeLease;
    readonly request: TrustedOperatorRuntimeRequest;
    readonly execution: TrustedOperatorRuntimeExecutionIdentity;
  }): Promise<TrustedOperatorRuntimeReconciliation>;
  retire(input: { readonly lease: TrustedOperatorRuntimeLease; readonly reason: "COMPLETED" | "FAILED" | "EXPIRED" | "CANCELLED" }): Promise<void>;
}

export class AuthenticatedTrustedOperatorRuntimeProviderError extends Error {
  constructor(readonly code: "BACKEND_NOT_AUTHENTICATED" | "BINDING_MISMATCH" | "READINESS_MISMATCH" | "READBACK_INVALID" | "RECONCILIATION_INVALID" | "CAPABILITY_REFERENCE_INVALID" | "RETIREMENT_FAILED", message: string) {
    super(message);
    this.name = "AuthenticatedTrustedOperatorRuntimeProviderError";
  }
}

function fail(code: AuthenticatedTrustedOperatorRuntimeProviderError["code"], message: string): never {
  throw new AuthenticatedTrustedOperatorRuntimeProviderError(code, message);
}

function identifier(value: unknown, field: string): string {
  if (typeof value !== "string" || value.length < 1 || value.length > 512 || value.trim() !== value || /[\u0000-\u001f\u007f]/u.test(value) || !/^[A-Za-z0-9][A-Za-z0-9._:/#?=-]{0,511}$/u.test(value)) fail("READBACK_INVALID", `${field} is invalid`);
  return value;
}

function digest(value: unknown, field: string): string {
  const normalized = identifier(value, field).toLowerCase();
  if (!/^[a-f0-9]{64}$/u.test(normalized)) fail("BINDING_MISMATCH", `${field} must be a SHA-256 digest`);
  return normalized;
}

function timestamp(value: unknown, field: string): string {
  if (typeof value !== "string" || !Number.isFinite(Date.parse(value))) fail("READBACK_INVALID", `${field} is invalid`);
  return new Date(value).toISOString();
}

function safeReference(value: unknown, field: string): string {
  const reference = identifier(value, field);
  if (!/^[A-Za-z0-9][A-Za-z0-9._:/#?=-]{0,511}$/u.test(reference) || /(token|bearer|secret|private.?key|fixture|qualification|disposable|test-runtime|(?:^|[:/])test(?:[:/]|$))/iu.test(reference)) {
    fail("CAPABILITY_REFERENCE_INVALID", `${field} is not a production-safe redacted reference`);
  }
  return reference;
}

function requestBinding(request: TrustedOperatorRuntimeRequest): { goalId: string; operation: MaterialOperation; scopeDigest: string; targetDigest: string | null; planDigest: string | null; authorityRevision: number } {
  const goalId = identifier(request.goalId, "request.goalId");
  if (!(MATERIAL_OPERATIONS as readonly string[]).includes(request.operation)) fail("BINDING_MISMATCH", "request.operation is not a registered material operation");
  const operation = request.operation as MaterialOperation;
  const scopeDigest = digest(request.scopeDigest, "request.scopeDigest");
  const targetDigest = request.targetDigest === null ? null : digest(request.targetDigest, "request.targetDigest");
  const planDigest = request.planDigest === null ? null : digest(request.planDigest, "request.planDigest");
  if (!Number.isSafeInteger(request.authorityRevision) || request.authorityRevision < 1) fail("BINDING_MISMATCH", "request.authorityRevision is invalid");
  return { goalId, operation, scopeDigest, targetDigest, planDigest, authorityRevision: request.authorityRevision };
}

function sameRequestBinding(request: TrustedOperatorRuntimeRequest, value: { goalId: string; operation: MaterialOperation; scopeDigest: string; targetDigest: string | null; planDigest: string | null; authorityRevision: number }): boolean {
  const expected = requestBinding(request);
  return expected.goalId === value.goalId && expected.operation === value.operation && expected.scopeDigest === value.scopeDigest && expected.targetDigest === value.targetDigest && expected.planDigest === value.planDigest && expected.authorityRevision === value.authorityRevision;
}

function sameLeaseBinding(lease: TrustedOperatorRuntimeLease, request: TrustedOperatorRuntimeRequest): void {
  const expected = requestBinding(request);
  if (lease.contractVersion !== 1 || lease.state !== "ACTIVE" || lease.goalId !== expected.goalId || lease.scopeDigest !== expected.scopeDigest || lease.targetDigest !== expected.targetDigest || lease.planDigest !== expected.planDigest || lease.authorityRevision !== expected.authorityRevision) fail("BINDING_MISMATCH", "runtime lease does not match the exact requested operation");
  identifier(lease.runtimeId, "lease.runtimeId");
  identifier(lease.leaseId, "lease.leaseId");
  const issuedAt = Date.parse(timestamp(lease.issuedAt, "lease.issuedAt"));
  const expiresAt = Date.parse(timestamp(lease.expiresAt, "lease.expiresAt"));
  if (expiresAt <= issuedAt) fail("READBACK_INVALID", "runtime lease expiry must follow issuance");
  const now = Date.now();
  if (expiresAt <= now) fail("READBACK_INVALID", "runtime lease is expired");
  validateCapabilityReferences(lease.capabilityReferences, lease.expiresAt);
}

function validateCapabilityReferences(references: readonly TrustedOperatorCapabilityReference[], leaseExpiresAt: string): readonly TrustedOperatorCapabilityReference[] {
  if (!Array.isArray(references) || references.length === 0) fail("CAPABILITY_REFERENCE_INVALID", "runtime returned no scoped capability references");
  const seen = new Set<string>();
  for (const reference of references) {
    const capabilityId = identifier(reference.capabilityId, "capabilityReferences.capabilityId");
    const safe = safeReference(reference.reference, "capabilityReferences.reference");
    const expiresAt = Date.parse(timestamp(reference.expiresAt, "capabilityReferences.expiresAt"));
    if (expiresAt > Date.parse(leaseExpiresAt) || expiresAt <= Date.now() || seen.has(capabilityId) || safe.length === 0) fail("CAPABILITY_REFERENCE_INVALID", "runtime capability reference is invalid or outlives the lease");
    seen.add(capabilityId);
  }
  return references;
}

function operationDigest(request: TrustedOperatorRuntimeRequest): string {
  return createHash("sha256").update(JSON.stringify({ goalId: request.goalId, operation: request.operation, scopeDigest: request.scopeDigest, targetDigest: request.targetDigest, planDigest: request.planDigest, authorityRevision: request.authorityRevision }), "utf8").digest("hex");
}

function sameExecutionIdentity(execution: TrustedOperatorRuntimeExecutionIdentity, lease: TrustedOperatorRuntimeLease, request: TrustedOperatorRuntimeRequest): void {
  sameLeaseBinding(lease, request);
  const expectedDigest = operationDigest(request);
  if (execution.executionOperationId !== `execution-operation-${expectedDigest}` || execution.operationDigest !== expectedDigest || execution.runtimeId !== lease.runtimeId || execution.leaseId !== lease.leaseId || !sameRequestBinding(request, execution)) fail("BINDING_MISMATCH", "execution identity does not match the exact lease and operation");
  identifier(execution.dispatchRef, "execution.dispatchRef");
  timestamp(execution.leaseIssuedAt, "execution.leaseIssuedAt");
  timestamp(execution.leaseExpiresAt, "execution.leaseExpiresAt");
}

function validateReadback(readback: TrustedOperatorRuntimeExecutionReadback, lease: TrustedOperatorRuntimeLease, request: TrustedOperatorRuntimeRequest, execution: TrustedOperatorRuntimeExecutionIdentity): TrustedOperatorRuntimeExecutionReadback {
  if (readback.status !== "PASS" || readback.executionId === undefined || readback.executionOperationId !== execution.executionOperationId || readback.operationDigest !== execution.operationDigest || readback.dispatchRef !== execution.dispatchRef || readback.leaseId !== lease.leaseId || !sameRequestBinding(request, readback)) fail("READBACK_INVALID", "provider execution readback does not match the exact execution identity");
  identifier(readback.executionId, "readback.executionId");
  safeReference(readback.evidenceRef, "readback.evidenceRef");
  timestamp(readback.completedAt, "readback.completedAt");
  return readback;
}

function validateReconciliation(value: TrustedOperatorRuntimeReconciliation, lease: TrustedOperatorRuntimeLease, request: TrustedOperatorRuntimeRequest, execution: TrustedOperatorRuntimeExecutionIdentity): TrustedOperatorRuntimeReconciliation {
  if (!value || typeof value !== "object") fail("RECONCILIATION_INVALID", "provider reconciliation is invalid");
  if (value.status === "COMPLETED") return { status: "COMPLETED", readback: validateReadback(value.readback, lease, request, execution) };
  if (value.status === "PROVEN_NOT_APPLIED") {
    safeReference(value.authoritativeEvidenceRef, "reconciliation.authoritativeEvidenceRef");
    return value;
  }
  if (value.status === "UNKNOWN") return value.reason === undefined ? value : { status: "UNKNOWN", reason: identifier(value.reason, "reconciliation.reason") };
  fail("RECONCILIATION_INVALID", "provider reconciliation status is invalid");
}

/**
 * Thin production-facing provider adapter. It accepts only an authenticated
 * Cloud operator channel and only redacted capability references; all
 * authority decisions and durable journal semantics remain in the existing
 * TrustedOperatorRuntimeBroker.
 */
export class AuthenticatedTrustedOperatorRuntimeProvider implements TrustedOperatorRuntimeProvider {
  private readonly retiredLeases = new Set<string>();

  constructor(private readonly backend: AuthenticatedTrustedOperatorRuntimeBackend) {
    if (!backend || backend.kind !== AUTHENTICATED_TRUSTED_OPERATOR_CHANNEL_KIND) throw new AuthenticatedTrustedOperatorRuntimeProviderError("BACKEND_NOT_AUTHENTICATED", "an authenticated Cloud trusted-operator channel is required");
    for (const method of ["provision", "readiness", "execute", "reconcileExecution", "retire"] as const) if (typeof backend[method] !== "function") throw new AuthenticatedTrustedOperatorRuntimeProviderError("BACKEND_NOT_AUTHENTICATED", `trusted-operator channel is missing ${method}`);
  }

  async provision(input: { readonly request: TrustedOperatorRuntimeRequest; readonly approvalRef: string; readonly expiresAt: string }): Promise<TrustedOperatorRuntimeLease> {
    requestBinding(input.request);
    identifier(input.approvalRef, "approvalRef");
    const expiresAt = timestamp(input.expiresAt, "expiresAt");
    const lease = await this.backend.provision({ ...input, expiresAt });
    sameLeaseBinding(lease, input.request);
    if (Date.parse(lease.expiresAt) > Date.parse(expiresAt)) fail("BINDING_MISMATCH", "provider lease outlives the authorized expiry");
    return lease;
  }

  async readiness(input: { readonly lease: TrustedOperatorRuntimeLease; readonly request: TrustedOperatorRuntimeRequest }): Promise<TrustedOperatorRuntimeReadiness> {
    sameLeaseBinding(input.lease, input.request);
    const result = await this.backend.readiness(input);
    if (!result || result.ready !== true || result.runtimeId !== input.lease.runtimeId || result.leaseId !== input.lease.leaseId || result.authorityRevision !== input.lease.authorityRevision) fail("READINESS_MISMATCH", "provider readiness is outside the exact runtime authority");
    timestamp(result.checkedAt, "readiness.checkedAt");
    return result;
  }

  async execute(input: { readonly lease: TrustedOperatorRuntimeLease; readonly request: TrustedOperatorRuntimeRequest; readonly execution: TrustedOperatorRuntimeExecutionIdentity; readonly authorization: MaterialAuthorizationGrant; readonly capabilityReferences: readonly TrustedOperatorCapabilityReference[] }): Promise<TrustedOperatorRuntimeExecutionReadback> {
    sameExecutionIdentity(input.execution, input.lease, input.request);
    validateCapabilityReferences(input.capabilityReferences, input.lease.expiresAt);
    if (!input.authorization || input.authorization.status !== "CONSUMED" || input.authorization.goalId !== input.request.goalId || input.authorization.operation !== input.request.operation || input.authorization.scopeDigest !== input.request.scopeDigest || input.authorization.targetDigest !== input.request.targetDigest || input.authorization.planDigest !== input.request.planDigest || input.authorization.authorityRevision !== input.request.authorityRevision) fail("BINDING_MISMATCH", "provider execution authorization is outside the exact consumed operation");
    const readback = await this.backend.execute(input);
    return validateReadback(readback, input.lease, input.request, input.execution);
  }

  async reconcileExecution(input: { readonly lease: TrustedOperatorRuntimeLease; readonly request: TrustedOperatorRuntimeRequest; readonly execution: TrustedOperatorRuntimeExecutionIdentity }): Promise<TrustedOperatorRuntimeReconciliation> {
    sameExecutionIdentity(input.execution, input.lease, input.request);
    return validateReconciliation(await this.backend.reconcileExecution(input), input.lease, input.request, input.execution);
  }

  async retire(input: { readonly lease: TrustedOperatorRuntimeLease; readonly reason: "COMPLETED" | "FAILED" | "EXPIRED" | "CANCELLED" }): Promise<void> {
    identifier(input.lease.runtimeId, "lease.runtimeId");
    identifier(input.lease.leaseId, "lease.leaseId");
    if (this.retiredLeases.has(input.lease.leaseId)) return;
    try {
      await this.backend.retire(input);
      this.retiredLeases.add(input.lease.leaseId);
    } catch (error) {
      throw new AuthenticatedTrustedOperatorRuntimeProviderError("RETIREMENT_FAILED", error instanceof Error ? error.message : "trusted operator retirement failed");
    }
  }
}

export function createAuthenticatedTrustedOperatorRuntimeProvider(backend: AuthenticatedTrustedOperatorRuntimeBackend): TrustedOperatorRuntimeProvider {
  return new AuthenticatedTrustedOperatorRuntimeProvider(backend);
}
