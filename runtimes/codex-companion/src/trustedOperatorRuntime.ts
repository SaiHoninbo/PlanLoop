import {
  validateMaterialAuthorization,
  type MaterialAuthorizationGrant,
  type MaterialAuthorizationRequest,
  type MaterialOperation,
} from "./continuationEngine.js";
import { createHash, randomUUID } from "node:crypto";

/**
 * PlanLoop-owned contract for a short-lived trusted operator runtime.
 *
 * The broker is deliberately an orchestration boundary.  It does not create
 * identity, mint credentials, or decide whether a Human approval is needed.
 * A provider supplied by the authenticated Cloud/operator environment owns
 * those implementation details and returns only redacted capability
 * references.  This keeps the product contract reusable without promoting a
 * local fixture, environment variable, or manifest into authority.
 */

export const TRUSTED_OPERATOR_RUNTIME_CONTRACT_VERSION = 1 as const;

export type TrustedOperatorRuntimeState = "ACTIVE" | "RETIRED" | "RETIREMENT_PENDING";

export interface TrustedOperatorRuntimeRequest extends MaterialAuthorizationRequest {
  readonly goalId: string;
  readonly operation: MaterialOperation;
  readonly scopeDigest: string;
  readonly targetDigest: string | null;
  readonly planDigest: string | null;
  readonly authorityRevision: number;
}

export interface TrustedOperatorCapabilityReference {
  readonly capabilityId: string;
  readonly reference: string;
  readonly expiresAt: string;
}

export interface TrustedOperatorRuntimeLease {
  readonly contractVersion: typeof TRUSTED_OPERATOR_RUNTIME_CONTRACT_VERSION;
  readonly runtimeId: string;
  readonly leaseId: string;
  readonly goalId: string;
  readonly scopeDigest: string;
  readonly targetDigest: string | null;
  readonly planDigest: string | null;
  readonly authorityRevision: number;
  readonly issuedAt: string;
  readonly expiresAt: string;
  readonly state: TrustedOperatorRuntimeState;
  readonly capabilityReferences: readonly TrustedOperatorCapabilityReference[];
}

export interface TrustedOperatorRuntimeProvisionInput {
  readonly request: TrustedOperatorRuntimeRequest;
  readonly approvalRef: string;
  readonly expiresAt: string;
}

export interface TrustedOperatorRuntimeReadiness {
  readonly runtimeId: string;
  readonly leaseId: string;
  readonly ready: true;
  readonly checkedAt: string;
  readonly authorityRevision: number;
}

export interface TrustedOperatorRuntimeExecutionReadback {
  readonly executionId: string;
  readonly executionOperationId: string;
  readonly operationDigest: string;
  readonly dispatchRef: string;
  readonly leaseId: string;
  readonly operation: MaterialOperation;
  readonly goalId: string;
  readonly scopeDigest: string;
  readonly targetDigest: string | null;
  readonly planDigest: string | null;
  readonly authorityRevision: number;
  readonly status: "PASS";
  readonly completedAt: string;
  readonly evidenceRef: string;
}

export interface TrustedOperatorRuntimeExecutionIdentity {
  readonly executionOperationId: string;
  readonly operationDigest: string;
  readonly dispatchRef: string;
  readonly runtimeId: string;
  readonly leaseId: string;
  readonly goalId: string;
  readonly operation: MaterialOperation;
  readonly scopeDigest: string;
  readonly targetDigest: string | null;
  readonly planDigest: string | null;
  readonly authorityRevision: number;
  readonly leaseIssuedAt: string;
  readonly leaseExpiresAt: string;
}

export interface TrustedOperatorRuntimeExecutionIntent {
  readonly identity: TrustedOperatorRuntimeExecutionIdentity;
  readonly authorizationRef: string;
  readonly consumptionRef: string;
}

export type TrustedOperatorRuntimeReconciliationStatus = "COMPLETED" | "PROVEN_NOT_APPLIED" | "UNKNOWN";

export interface TrustedOperatorRuntimeCompletedReconciliation {
  readonly status: "COMPLETED";
  readonly readback: TrustedOperatorRuntimeExecutionReadback;
}

export interface TrustedOperatorRuntimeProvenNotAppliedReconciliation {
  readonly status: "PROVEN_NOT_APPLIED";
  /** Provider-owned positive absence proof. Missing evidence is invalid. */
  readonly authoritativeEvidenceRef: string;
}

export interface TrustedOperatorRuntimeUnknownReconciliation {
  readonly status: "UNKNOWN";
  readonly reason?: string;
}

export type TrustedOperatorRuntimeReconciliation =
  | TrustedOperatorRuntimeCompletedReconciliation
  | TrustedOperatorRuntimeProvenNotAppliedReconciliation
  | TrustedOperatorRuntimeUnknownReconciliation;

export interface TrustedOperatorRuntimeExecutionJournal {
  /** Must durably acknowledge the intent before provider.execute is called. */
  persistIntent(input: TrustedOperatorRuntimeExecutionIntent): Promise<void>;
  /** Must durably retain the authoritative outcome evidence. */
  recordOutcome(input: {
    readonly identity: TrustedOperatorRuntimeExecutionIdentity;
    readonly reconciliation: TrustedOperatorRuntimeReconciliation;
  }): Promise<void>;
  readPendingExecution(input: {
    readonly executionOperationId: string;
    readonly operationDigest: string;
  }): Promise<TrustedOperatorRuntimeExecutionIntent | null>;
  readOutcome(dispatchRef: string): Promise<TrustedOperatorRuntimeReconciliation | null>;
}

export interface TrustedOperatorRuntimeProvider {
  provision(input: TrustedOperatorRuntimeProvisionInput): Promise<TrustedOperatorRuntimeLease>;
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

/** Existing durable grant store/adaptor. The runtime broker refuses to
 * execute if consumption cannot be committed to the authoritative store. */
export interface TrustedOperatorRuntimeAuthorizationStore {
  consume(input: {
    readonly grant: MaterialAuthorizationGrant;
    readonly consumptionRef: string;
    readonly consumedBy: string;
    readonly consumedAt: string;
  }): Promise<MaterialAuthorizationGrant>;
}

export type TrustedOperatorRuntimeErrorCode =
  | "TRUSTED_OPERATOR_RUNTIME_APPROVAL_REQUIRED"
  | "TRUSTED_OPERATOR_RUNTIME_APPROVAL_INVALID"
  | "TRUSTED_OPERATOR_RUNTIME_REQUEST_MISMATCH"
  | "TRUSTED_OPERATOR_RUNTIME_NOT_READY"
  | "TRUSTED_OPERATOR_RUNTIME_EXPIRED"
  | "TRUSTED_OPERATOR_RUNTIME_READBACK_INVALID"
  | "TRUSTED_OPERATOR_RUNTIME_EXECUTION_JOURNAL_FAILED"
  | "TRUSTED_OPERATOR_RUNTIME_AUTHORIZATION_CONSUMPTION_FAILED"
  | "TRUSTED_OPERATOR_RUNTIME_OUTCOME_UNKNOWN"
  | "TRUSTED_OPERATOR_RUNTIME_REAUTH_REQUIRED"
  | "TRUSTED_OPERATOR_RUNTIME_RETIREMENT_PENDING";

export class TrustedOperatorRuntimeError extends Error {
  constructor(readonly code: TrustedOperatorRuntimeErrorCode, message: string) {
    super(message);
    this.name = "TrustedOperatorRuntimeError";
  }
}

export interface TrustedOperatorRuntimeSnapshot {
  readonly lease: TrustedOperatorRuntimeLease | null;
  readonly readiness: TrustedOperatorRuntimeReadiness | null;
  readonly lastReadback: TrustedOperatorRuntimeExecutionReadback | null;
  readonly lastExecution: TrustedOperatorRuntimeExecutionIdentity | null;
}

export interface TrustedOperatorRuntimeRecoveryResult {
  readonly status: "COMPLETED" | "PROVEN_NOT_APPLIED" | "UNKNOWN";
  readonly readback: TrustedOperatorRuntimeExecutionReadback | null;
}

/**
 * Product-facing request for one bounded trusted-operator action.  Consumers
 * do not provision a runner themselves: the capability owns the
 * provision/readiness/execute/retire sequence while the injected provider
 * remains the custody boundary.
 */
export interface TrustedOperatorRuntimeCapabilityInput {
  readonly request: TrustedOperatorRuntimeRequest;
  readonly runtimeAuthorization: MaterialAuthorizationGrant | null;
  readonly operationAuthorization: MaterialAuthorizationGrant | null;
  readonly expiresAt: string;
  readonly consumedBy: string;
  readonly consumptionRef: string;
}

export interface TrustedOperatorRuntimeCapabilityResult {
  readonly lease: TrustedOperatorRuntimeLease;
  readonly readiness: TrustedOperatorRuntimeReadiness;
  readonly execution: TrustedOperatorRuntimeExecutionReadback;
  readonly retired: true;
}

function fail(code: TrustedOperatorRuntimeErrorCode, message: string): never {
  throw new TrustedOperatorRuntimeError(code, message);
}

function nonEmpty(value: unknown, field: string): string {
  if (typeof value !== "string" || value.length === 0 || value.trim() !== value || value.length > 512) {
    throw new TrustedOperatorRuntimeError("TRUSTED_OPERATOR_RUNTIME_READBACK_INVALID", `${field} is invalid`);
  }
  return value;
}

function digest(value: unknown, field: string): string {
  const result = nonEmpty(value, field).toLowerCase();
  if (!/^[a-f0-9]{64}$/u.test(result)) fail("TRUSTED_OPERATOR_RUNTIME_READBACK_INVALID", `${field} must be a SHA-256 digest`);
  return result;
}

function operationDigest(request: TrustedOperatorRuntimeRequest): string {
  const canonical = JSON.stringify({
    goalId: request.goalId,
    operation: request.operation,
    scopeDigest: request.scopeDigest,
    targetDigest: request.targetDigest,
    planDigest: request.planDigest,
    authorityRevision: request.authorityRevision,
  });
  return createHash("sha256").update(canonical, "utf8").digest("hex");
}

function executionIdentity(request: TrustedOperatorRuntimeRequest, lease: TrustedOperatorRuntimeLease, dispatchRef: string): TrustedOperatorRuntimeExecutionIdentity {
  const digestValue = operationDigest(request);
  return {
    executionOperationId: `execution-operation-${digestValue}`,
    operationDigest: digestValue,
    dispatchRef: identifier(dispatchRef, "execution.dispatchRef"),
    runtimeId: lease.runtimeId,
    leaseId: lease.leaseId,
    goalId: request.goalId,
    operation: request.operation,
    scopeDigest: request.scopeDigest,
    targetDigest: request.targetDigest,
    planDigest: request.planDigest,
    authorityRevision: request.authorityRevision,
    leaseIssuedAt: new Date(lease.issuedAt).toISOString(),
    leaseExpiresAt: new Date(lease.expiresAt).toISOString(),
  };
}

function sameExecutionIdentity(left: TrustedOperatorRuntimeExecutionIdentity, right: TrustedOperatorRuntimeExecutionIdentity): boolean {
  return left.executionOperationId === right.executionOperationId
    && left.operationDigest === right.operationDigest
    && left.dispatchRef === right.dispatchRef
    && left.runtimeId === right.runtimeId
    && left.leaseId === right.leaseId
    && left.goalId === right.goalId
    && left.operation === right.operation
    && left.scopeDigest === right.scopeDigest
    && left.targetDigest === right.targetDigest
    && left.planDigest === right.planDigest
    && left.authorityRevision === right.authorityRevision
    && left.leaseIssuedAt === right.leaseIssuedAt
    && left.leaseExpiresAt === right.leaseExpiresAt;
}

function validateExecutionIdentity(identity: TrustedOperatorRuntimeExecutionIdentity, request: TrustedOperatorRuntimeRequest, lease: TrustedOperatorRuntimeLease): void {
  const expected = executionIdentity(request, lease, identity.dispatchRef);
  if (!sameExecutionIdentity(identity, expected)) fail("TRUSTED_OPERATOR_RUNTIME_READBACK_INVALID", "execution identity does not match the exact request and lease");
}

function validateReconciliation(
  reconciliation: TrustedOperatorRuntimeReconciliation,
  identity: TrustedOperatorRuntimeExecutionIdentity,
  lease: TrustedOperatorRuntimeLease,
  request: TrustedOperatorRuntimeRequest,
): TrustedOperatorRuntimeReconciliation {
  if (!reconciliation || typeof reconciliation !== "object") {
    fail("TRUSTED_OPERATOR_RUNTIME_OUTCOME_UNKNOWN", "trusted operator reconciliation is missing");
  }
  if (reconciliation.status === "COMPLETED") {
    const readback = validateReadback(reconciliation.readback, lease, request, identity);
    return { status: "COMPLETED", readback };
  }
  if (reconciliation.status === "PROVEN_NOT_APPLIED") {
    const evidence = capabilityReference(reconciliation.authoritativeEvidenceRef, "reconciliation.authoritativeEvidenceRef");
    if (!evidence) fail("TRUSTED_OPERATOR_RUNTIME_OUTCOME_UNKNOWN", "authoritative non-application proof is invalid");
    return { status: "PROVEN_NOT_APPLIED", authoritativeEvidenceRef: evidence };
  }
  if (reconciliation.status === "UNKNOWN") return { status: "UNKNOWN", reason: reconciliation.reason === undefined ? undefined : nonEmpty(reconciliation.reason, "reconciliation.reason") };
  fail("TRUSTED_OPERATOR_RUNTIME_OUTCOME_UNKNOWN", "trusted operator reconciliation state is invalid");
}

/** Test-only/explicit local-ephemeral journal. Production-facing callers
 * must inject a durable journal implementation. */
export class InMemoryTrustedOperatorRuntimeExecutionJournal implements TrustedOperatorRuntimeExecutionJournal {
  private readonly intents = new Map<string, TrustedOperatorRuntimeExecutionIntent>();
  private readonly outcomes = new Map<string, TrustedOperatorRuntimeReconciliation>();

  async persistIntent(input: TrustedOperatorRuntimeExecutionIntent): Promise<void> {
    if (this.intents.has(input.identity.dispatchRef)) throw new Error("TRUSTED_OPERATOR_RUNTIME_DISPATCH_REF_REPLAY");
    this.intents.set(input.identity.dispatchRef, input);
  }

  async recordOutcome(input: { readonly identity: TrustedOperatorRuntimeExecutionIdentity; readonly reconciliation: TrustedOperatorRuntimeReconciliation }): Promise<void> {
    const intent = this.intents.get(input.identity.dispatchRef);
    if (!intent || !sameExecutionIdentity(intent.identity, input.identity)) throw new Error("TRUSTED_OPERATOR_RUNTIME_EXECUTION_INTENT_MISSING");
    this.outcomes.set(input.identity.dispatchRef, input.reconciliation);
  }

  async readPendingExecution(input: { readonly executionOperationId: string; readonly operationDigest: string }): Promise<TrustedOperatorRuntimeExecutionIntent | null> {
    const pending = [...this.intents.values()].filter(intent => intent.identity.executionOperationId === input.executionOperationId && intent.identity.operationDigest === input.operationDigest && !this.outcomes.has(intent.identity.dispatchRef));
    if (pending.length > 1) throw new Error("TRUSTED_OPERATOR_RUNTIME_EXECUTION_JOURNAL_CONFLICT");
    return pending[0] ?? null;
  }

  async readOutcome(dispatchRef: string): Promise<TrustedOperatorRuntimeReconciliation | null> {
    return this.outcomes.get(dispatchRef) ?? null;
  }
}

function timestamp(value: unknown, field: string): string {
  const result = nonEmpty(value, field);
  if (!Number.isFinite(Date.parse(result))) fail("TRUSTED_OPERATOR_RUNTIME_READBACK_INVALID", `${field} must be an ISO timestamp`);
  return new Date(result).toISOString();
}

function identifier(value: unknown, field: string): string {
  const result = nonEmpty(value, field);
  if (!/^[A-Za-z0-9][A-Za-z0-9._:-]{0,255}$/u.test(result)) fail("TRUSTED_OPERATOR_RUNTIME_READBACK_INVALID", `${field} is not a safe identifier`);
  return result;
}

function capabilityReference(value: unknown, field: string): string {
  const result = nonEmpty(value, field);
  // References may be URI-like (for example capability://runtime/1), but
  // never carry a raw token, whitespace, or control character.
  if (!/^[A-Za-z0-9][A-Za-z0-9._:/#?=-]{0,511}$/u.test(result) || /(token|bearer|secret|private.?key)/iu.test(result)) {
    fail("TRUSTED_OPERATOR_RUNTIME_READBACK_INVALID", `${field} is not a safe capability reference`);
  }
  return result;
}

function exactRequest(request: TrustedOperatorRuntimeRequest): TrustedOperatorRuntimeRequest {
  const goalId = identifier(request.goalId, "request.goalId");
  const operation = identifier(request.operation, "request.operation") as MaterialOperation;
  const scopeDigest = digest(request.scopeDigest, "request.scopeDigest");
  const targetDigest = request.targetDigest === undefined || request.targetDigest === null ? null : digest(request.targetDigest, "request.targetDigest");
  const planDigest = request.planDigest === undefined || request.planDigest === null ? null : digest(request.planDigest, "request.planDigest");
  if (!Number.isSafeInteger(request.authorityRevision) || request.authorityRevision < 1) fail("TRUSTED_OPERATOR_RUNTIME_REQUEST_MISMATCH", "request authority revision is invalid");
  return { goalId, operation, scopeDigest, targetDigest, planDigest, authorityRevision: request.authorityRevision };
}

function sameRequest(left: TrustedOperatorRuntimeRequest, right: TrustedOperatorRuntimeRequest): boolean {
  return left.goalId === right.goalId
    && left.operation === right.operation
    && left.scopeDigest === right.scopeDigest
    && left.targetDigest === right.targetDigest
    && left.planDigest === right.planDigest
    && left.authorityRevision === right.authorityRevision;
}

function validateRuntimeProvisioningApproval(
  authorization: MaterialAuthorizationGrant | null,
  request: TrustedOperatorRuntimeRequest,
  now: Date,
): MaterialAuthorizationGrant {
  if (!authorization) fail("TRUSTED_OPERATOR_RUNTIME_APPROVAL_REQUIRED", "trusted operator runtime provisioning requires Human approval");
  const provisioningRequest: MaterialAuthorizationRequest = {
    ...request,
    operation: "TRUSTED_OPERATOR_RUNTIME_PROVISIONING",
  };
  const validation = validateMaterialAuthorization(authorization, provisioningRequest, now);
  if (!validation.valid) fail("TRUSTED_OPERATOR_RUNTIME_APPROVAL_INVALID", `trusted operator runtime approval is not valid: ${validation.reason}`);
  return authorization;
}

function validateLease(lease: TrustedOperatorRuntimeLease, request: TrustedOperatorRuntimeRequest, now: Date): void {
  identifier(lease.runtimeId, "lease.runtimeId");
  identifier(lease.leaseId, "lease.leaseId");
  if (lease.contractVersion !== TRUSTED_OPERATOR_RUNTIME_CONTRACT_VERSION || lease.state !== "ACTIVE") fail("TRUSTED_OPERATOR_RUNTIME_NOT_READY", "trusted operator runtime lease is not active");
  if (!sameRequest({ ...request, operation: request.operation }, {
    goalId: lease.goalId,
    operation: request.operation,
    scopeDigest: lease.scopeDigest,
    targetDigest: lease.targetDigest,
    planDigest: lease.planDigest,
    authorityRevision: lease.authorityRevision,
  })) fail("TRUSTED_OPERATOR_RUNTIME_REQUEST_MISMATCH", "runtime lease does not match the requested Goal operation");
  const issuedAt = Date.parse(timestamp(lease.issuedAt, "lease.issuedAt"));
  const expiresAt = Date.parse(timestamp(lease.expiresAt, "lease.expiresAt"));
  if (expiresAt <= issuedAt) fail("TRUSTED_OPERATOR_RUNTIME_READBACK_INVALID", "runtime lease expiry must follow issuance");
  if (expiresAt <= now.getTime()) fail("TRUSTED_OPERATOR_RUNTIME_EXPIRED", "trusted operator runtime lease has expired");
}

function validateCapabilityReferences(references: readonly TrustedOperatorCapabilityReference[], now: Date, leaseExpiresAt?: string): readonly TrustedOperatorCapabilityReference[] {
  if (!Array.isArray(references) || references.length === 0) fail("TRUSTED_OPERATOR_RUNTIME_READBACK_INVALID", "trusted runtime returned no scoped capability references");
  const ids = new Set<string>();
  for (const reference of references) {
    const id = identifier(reference.capabilityId, "capabilityReferences.capabilityId");
    capabilityReference(reference.reference, "capabilityReferences.reference");
    const expiresAt = Date.parse(timestamp(reference.expiresAt, "capabilityReferences.expiresAt"));
    if (expiresAt <= now.getTime()) fail("TRUSTED_OPERATOR_RUNTIME_EXPIRED", "a scoped capability reference is expired");
    if (leaseExpiresAt !== undefined && expiresAt > Date.parse(leaseExpiresAt)) fail("TRUSTED_OPERATOR_RUNTIME_READBACK_INVALID", "a scoped capability reference outlives its runtime lease");
    if (ids.has(id)) fail("TRUSTED_OPERATOR_RUNTIME_READBACK_INVALID", "duplicate scoped capability reference");
    ids.add(id);
  }
  return references;
}

function sameAuthorizationBinding(left: MaterialAuthorizationGrant, right: MaterialAuthorizationGrant): boolean {
  return left.approvalRef === right.approvalRef
    && left.goalId === right.goalId
    && left.operation === right.operation
    && left.scopeDigest === right.scopeDigest
    && left.targetDigest === right.targetDigest
    && left.planDigest === right.planDigest
    && left.authorityRevision === right.authorityRevision;
}

function validateReadback(
  readback: TrustedOperatorRuntimeExecutionReadback,
  lease: TrustedOperatorRuntimeLease,
  request: TrustedOperatorRuntimeRequest,
  identity: TrustedOperatorRuntimeExecutionIdentity,
): TrustedOperatorRuntimeExecutionReadback {
  validateExecutionIdentity(identity, request, lease);
  identifier(readback.executionId, "readback.executionId");
  identifier(readback.executionOperationId, "readback.executionOperationId");
  digest(readback.operationDigest, "readback.operationDigest");
  identifier(readback.dispatchRef, "readback.dispatchRef");
  identifier(readback.leaseId, "readback.leaseId");
  identifier(readback.goalId, "readback.goalId");
  capabilityReference(readback.evidenceRef, "readback.evidenceRef");
  if (readback.status !== "PASS" || readback.leaseId !== lease.leaseId || !sameRequest(request, readback)
    || readback.executionOperationId !== identity.executionOperationId
    || readback.operationDigest !== identity.operationDigest
    || readback.dispatchRef !== identity.dispatchRef) {
    fail("TRUSTED_OPERATOR_RUNTIME_READBACK_INVALID", "trusted operator execution readback does not match the admitted request");
  }
  timestamp(readback.completedAt, "readback.completedAt");
  return readback;
}

/**
 * Reusable PlanLoop-owned lifecycle for approved trusted operator execution.
 * The provider is the only custody boundary.  This class never receives raw
 * secrets and never treats a local fixture manifest as production authority.
 */
export class TrustedOperatorRuntimeBroker {
  private activeLease: TrustedOperatorRuntimeLease | null = null;
  private activeRequest: TrustedOperatorRuntimeRequest | null = null;
  private readinessResult: TrustedOperatorRuntimeReadiness | null = null;
  private lastExecutionReadback: TrustedOperatorRuntimeExecutionReadback | null = null;
  private lastExecutionIdentity: TrustedOperatorRuntimeExecutionIdentity | null = null;

  constructor(
    private readonly provider: TrustedOperatorRuntimeProvider,
    private readonly authorizationStore: TrustedOperatorRuntimeAuthorizationStore,
    private readonly now: () => Date = () => new Date(),
    private readonly executionJournal: TrustedOperatorRuntimeExecutionJournal = new InMemoryTrustedOperatorRuntimeExecutionJournal(),
    private readonly dispatchRefFactory: () => string = () => `dispatch-${randomUUID()}`,
  ) {}

  snapshot(): TrustedOperatorRuntimeSnapshot {
    return {
      lease: this.activeLease,
      readiness: this.readinessResult,
      lastReadback: this.lastExecutionReadback,
      lastExecution: this.lastExecutionIdentity,
    };
  }

  async provision(
    requestInput: TrustedOperatorRuntimeRequest,
    authorization: MaterialAuthorizationGrant | null,
    expiresAt: string,
  ): Promise<TrustedOperatorRuntimeLease> {
    const request = exactRequest(requestInput);
    const now = this.now();
    validateRuntimeProvisioningApproval(authorization, request, now);
    if (this.activeLease) {
      if (this.activeRequest && sameRequest(this.activeRequest, request)) return this.activeLease;
      fail("TRUSTED_OPERATOR_RUNTIME_REQUEST_MISMATCH", "another trusted operator runtime lease is already active");
    }
    const expiryMs = Date.parse(timestamp(expiresAt, "expiresAt"));
    if (expiryMs <= now.getTime()) fail("TRUSTED_OPERATOR_RUNTIME_EXPIRED", "trusted operator runtime expiry is not in the future");
    const lease = await this.provider.provision({ request, approvalRef: authorization!.approvalRef, expiresAt: new Date(expiryMs).toISOString() });
    if (!lease || lease.state !== "ACTIVE" || lease.goalId !== request.goalId || lease.scopeDigest !== request.scopeDigest || lease.targetDigest !== request.targetDigest || lease.planDigest !== request.planDigest || lease.authorityRevision !== request.authorityRevision) {
      fail("TRUSTED_OPERATOR_RUNTIME_READBACK_INVALID", "trusted operator provider returned a lease outside the requested binding");
    }
    validateLease({ ...lease, state: "ACTIVE" }, request, now);
    validateCapabilityReferences(lease.capabilityReferences, now, lease.expiresAt);
    this.activeLease = { ...lease, state: "ACTIVE" };
    this.activeRequest = request;
    this.readinessResult = null;
    this.lastExecutionReadback = null;
    this.lastExecutionIdentity = null;
    return this.activeLease;
  }

  async ensureReady(): Promise<TrustedOperatorRuntimeReadiness> {
    if (!this.activeLease || !this.activeRequest) fail("TRUSTED_OPERATOR_RUNTIME_NOT_READY", "trusted operator runtime has not been provisioned");
    validateLease(this.activeLease, this.activeRequest, this.now());
    const result = await this.provider.readiness({ lease: this.activeLease, request: this.activeRequest });
    if (!result || result.ready !== true || result.runtimeId !== this.activeLease.runtimeId || result.leaseId !== this.activeLease.leaseId || result.authorityRevision !== this.activeLease.authorityRevision) {
      fail("TRUSTED_OPERATOR_RUNTIME_NOT_READY", "trusted operator runtime readiness was not proven");
    }
    this.readinessResult = result;
    return result;
  }

  async execute(
    requestInput: TrustedOperatorRuntimeRequest,
    authorization: MaterialAuthorizationGrant | null,
    consumedBy: string,
    consumptionRef: string,
  ): Promise<TrustedOperatorRuntimeExecutionReadback> {
    const request = exactRequest(requestInput);
    if (!this.activeLease || !this.activeRequest || !sameRequest(this.activeRequest, request)) fail("TRUSTED_OPERATOR_RUNTIME_REQUEST_MISMATCH", "trusted operator runtime is not bound to this exact operation");
    validateLease(this.activeLease, request, this.now());
    if (!this.readinessResult) await this.ensureReady();
    if (!authorization) fail("TRUSTED_OPERATOR_RUNTIME_APPROVAL_REQUIRED", "bounded execution requires the exact material approval");
    const validation = validateMaterialAuthorization(authorization, request, this.now());
    if (!validation.valid) fail("TRUSTED_OPERATOR_RUNTIME_APPROVAL_INVALID", `bounded execution approval is not valid: ${validation.reason}`);
    const references = validateCapabilityReferences(this.activeLease.capabilityReferences, this.now(), this.activeLease.expiresAt);
    const identity = executionIdentity(request, this.activeLease, this.dispatchRefFactory());
    this.lastExecutionIdentity = identity;
    try {
      await this.executionJournal.persistIntent({ identity, authorizationRef: authorization.approvalRef, consumptionRef });
    } catch (error) {
      fail("TRUSTED_OPERATOR_RUNTIME_EXECUTION_JOURNAL_FAILED", error instanceof Error ? error.message : "durable execution intent was not persisted");
    }
    let consumed: MaterialAuthorizationGrant;
    try {
      consumed = await this.authorizationStore.consume({
        grant: authorization,
        consumptionRef,
        consumedBy,
        consumedAt: this.now().toISOString(),
      });
    } catch (error) {
      fail("TRUSTED_OPERATOR_RUNTIME_AUTHORIZATION_CONSUMPTION_FAILED", error instanceof Error ? error.message : "durable material authorization consumption failed");
    }
    if (!sameAuthorizationBinding(consumed, authorization) || consumed.status !== "CONSUMED" || consumed.consumptionRef !== consumptionRef || consumed.consumedBy !== consumedBy) {
      fail("TRUSTED_OPERATOR_RUNTIME_READBACK_INVALID", "durable material authorization consumption was not proven");
    }
    let reason: "COMPLETED" | "FAILED" = "FAILED";
    try {
      let reconciliation: TrustedOperatorRuntimeReconciliation;
      try {
        const rawReadback = await this.provider.execute({ lease: this.activeLease, request, execution: identity, authorization: consumed, capabilityReferences: references });
        reconciliation = { status: "COMPLETED", readback: validateReadback(rawReadback, this.activeLease, request, identity) };
      } catch (error) {
        reconciliation = await this.reconcileAfterPossibleDispatch(identity, request, error);
      }
      await this.recordOutcome(identity, reconciliation);
      if (reconciliation.status === "COMPLETED") {
        this.lastExecutionReadback = reconciliation.readback;
        reason = "COMPLETED";
        return reconciliation.readback;
      }
      if (reconciliation.status === "PROVEN_NOT_APPLIED") {
        fail("TRUSTED_OPERATOR_RUNTIME_REAUTH_REQUIRED", `execution was proven not applied; a new exact authorization is required (${reconciliation.authoritativeEvidenceRef})`);
      }
      fail("TRUSTED_OPERATOR_RUNTIME_OUTCOME_UNKNOWN", reconciliation.reason ? `execution outcome is unknown: ${reconciliation.reason}` : "execution outcome is unknown; redispatch is forbidden");
    } finally {
      await this.retire(reason);
    }
  }

  /**
   * Reconcile an intent that survived a process restart before dispatch. The
   * journal is consulted first and the provider is never re-dispatched from
   * this path. A durable COMPLETED receipt is adopted; PROVEN_NOT_APPLIED
   * and UNKNOWN remain terminal fail-closed outcomes.
   */
  async recoverPending(requestInput: TrustedOperatorRuntimeRequest): Promise<TrustedOperatorRuntimeRecoveryResult | null> {
    const request = exactRequest(requestInput);
    if (this.activeLease || this.activeRequest) fail("TRUSTED_OPERATOR_RUNTIME_REQUEST_MISMATCH", "cannot recover while another trusted operator runtime is active");
    const digestValue = operationDigest(request);
    let pending: TrustedOperatorRuntimeExecutionIntent | null;
    try {
      pending = await this.executionJournal.readPendingExecution({
        executionOperationId: `execution-operation-${digestValue}`,
        operationDigest: digestValue,
      });
    } catch (error) {
      fail("TRUSTED_OPERATOR_RUNTIME_EXECUTION_JOURNAL_FAILED", error instanceof Error ? error.message : "durable execution journal could not be read");
    }
    if (!pending) return null;

    const identity = pending.identity;
    identifier(pending.authorizationRef, "journal.authorizationRef");
    identifier(pending.consumptionRef, "journal.consumptionRef");
    const lease: TrustedOperatorRuntimeLease = {
      contractVersion: TRUSTED_OPERATOR_RUNTIME_CONTRACT_VERSION,
      runtimeId: identifier(identity.runtimeId, "journal.identity.runtimeId"),
      leaseId: identifier(identity.leaseId, "journal.identity.leaseId"),
      goalId: request.goalId,
      scopeDigest: request.scopeDigest,
      targetDigest: request.targetDigest,
      planDigest: request.planDigest,
      authorityRevision: request.authorityRevision,
      issuedAt: timestamp(identity.leaseIssuedAt, "journal.identity.leaseIssuedAt"),
      expiresAt: timestamp(identity.leaseExpiresAt, "journal.identity.leaseExpiresAt"),
      state: "ACTIVE",
      capabilityReferences: [],
    };
    validateLease(lease, request, this.now());
    validateExecutionIdentity(identity, request, lease);
    if (identity.executionOperationId !== `execution-operation-${digestValue}` || identity.operationDigest !== digestValue) {
      fail("TRUSTED_OPERATOR_RUNTIME_EXECUTION_JOURNAL_FAILED", "pending execution identity does not match the requested operation digest");
    }
    this.activeLease = lease;
    this.activeRequest = request;
    this.readinessResult = null;
    this.lastExecutionIdentity = identity;
    let reconciliation: TrustedOperatorRuntimeReconciliation;
    let recoveryReason: "COMPLETED" | "FAILED" = "FAILED";
    try {
      reconciliation = await this.reconcileAfterPossibleDispatch(identity, request, new Error("restart recovery"));
      await this.recordOutcome(identity, reconciliation);
      if (reconciliation.status === "COMPLETED") {
        this.lastExecutionReadback = reconciliation.readback;
        recoveryReason = "COMPLETED";
        return { status: "COMPLETED", readback: reconciliation.readback };
      }
      if (reconciliation.status === "PROVEN_NOT_APPLIED") {
        fail("TRUSTED_OPERATOR_RUNTIME_REAUTH_REQUIRED", `execution was proven not applied; a new exact authorization is required (${reconciliation.authoritativeEvidenceRef})`);
      }
      fail("TRUSTED_OPERATOR_RUNTIME_OUTCOME_UNKNOWN", reconciliation.reason ? `execution outcome is unknown: ${reconciliation.reason}` : "execution outcome is unknown; redispatch is forbidden");
    } finally {
      await this.retire(recoveryReason);
    }
  }

  private async reconcileAfterPossibleDispatch(
    identity: TrustedOperatorRuntimeExecutionIdentity,
    request: TrustedOperatorRuntimeRequest,
    originalError: unknown,
  ): Promise<TrustedOperatorRuntimeReconciliation> {
    if (!this.activeLease) return { status: "UNKNOWN", reason: "runtime lease disappeared before reconciliation" };
    try {
      const raw = await this.provider.reconcileExecution({ lease: this.activeLease, request, execution: identity });
      return validateReconciliation(raw, identity, this.activeLease, request);
    } catch (error) {
      const detail = error instanceof Error ? error.message : originalError instanceof Error ? originalError.message : "reconciliation unavailable";
      return { status: "UNKNOWN", reason: detail };
    }
  }

  private async recordOutcome(identity: TrustedOperatorRuntimeExecutionIdentity, reconciliation: TrustedOperatorRuntimeReconciliation): Promise<void> {
    try {
      await this.executionJournal.recordOutcome({ identity, reconciliation });
    } catch (error) {
      fail("TRUSTED_OPERATOR_RUNTIME_EXECUTION_JOURNAL_FAILED", error instanceof Error ? error.message : "execution outcome was not durably recorded");
    }
  }

  async retire(reason: "COMPLETED" | "FAILED" | "EXPIRED" | "CANCELLED" = "CANCELLED"): Promise<void> {
    if (!this.activeLease) return;
    const lease = this.activeLease;
    try {
      await this.provider.retire({ lease, reason });
      this.activeLease = null;
      this.activeRequest = null;
      this.readinessResult = null;
      this.lastExecutionIdentity = null;
    } catch (error) {
      this.activeLease = { ...lease, state: "RETIREMENT_PENDING" };
      throw new TrustedOperatorRuntimeError("TRUSTED_OPERATOR_RUNTIME_RETIREMENT_PENDING", error instanceof Error ? error.message : "trusted operator runtime retirement failed");
    }
  }
}

/**
 * PlanLoop-owned reusable capability for an approved bounded operator action.
 *
 * This is intentionally a thin product surface over the existing broker, not
 * a second authority or provider implementation.  A production caller wires
 * an authenticated provider and the existing durable authorization store;
 * this class never discovers credentials, accepts raw secrets, or silently
 * changes executor scope.  Any lease left active by a provision/readiness
 * failure is retired before the failure is returned to the caller.
 */
export class PlanLoopTrustedOperatorRuntimeCapability {
  constructor(
    private readonly provider: TrustedOperatorRuntimeProvider,
    private readonly authorizationStore: TrustedOperatorRuntimeAuthorizationStore,
    private readonly executionJournal: TrustedOperatorRuntimeExecutionJournal,
    private readonly now: () => Date = () => new Date(),
  ) {
    if (!executionJournal || typeof executionJournal.persistIntent !== "function" || typeof executionJournal.recordOutcome !== "function" || typeof executionJournal.readPendingExecution !== "function" || typeof executionJournal.readOutcome !== "function") {
      throw new TrustedOperatorRuntimeError("TRUSTED_OPERATOR_RUNTIME_EXECUTION_JOURNAL_FAILED", "product trusted operator runtime capability requires an explicit execution journal");
    }
  }

  async execute(input: TrustedOperatorRuntimeCapabilityInput): Promise<TrustedOperatorRuntimeCapabilityResult> {
    const broker = new TrustedOperatorRuntimeBroker(this.provider, this.authorizationStore, this.now, this.executionJournal);
    let lease: TrustedOperatorRuntimeLease | null = null;
    try {
      lease = await broker.provision(input.request, input.runtimeAuthorization, input.expiresAt);
      const readiness = await broker.ensureReady();
      const execution = await broker.execute(
        input.request,
        input.operationAuthorization,
        input.consumedBy,
        input.consumptionRef,
      );
      return { lease, readiness, execution, retired: true };
    } catch (error) {
      if (broker.snapshot().lease) {
        try {
          await broker.retire("FAILED");
        } catch (retirementError) {
          // Retirement-pending is the safety-critical fact; do not mask it
          // with the earlier provision/readiness/execute error.
          throw retirementError;
        }
      }
      throw error;
    }
  }

  /** Resume a same-operation intent after a process restart. The durable
   * journal is consulted before any provider dispatch and terminal outcomes
   * are adopted without reopening the operation. */
  async recoverPending(request: TrustedOperatorRuntimeRequest): Promise<TrustedOperatorRuntimeRecoveryResult | null> {
    const broker = new TrustedOperatorRuntimeBroker(this.provider, this.authorizationStore, this.now, this.executionJournal);
    return broker.recoverPending(request);
  }
}
