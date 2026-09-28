/**
 * Owner Capability Protocol V1 wire contract.
 *
 * This is a protocol shape and strict parser only. It does not authenticate a
 * local process, validate a current owner binding, or prove a grant usable.
 * The nested MaterialAuthorizationGrant keys intentionally mirror the
 * Companion snapshot exactly; organizationId remains owner/Cloud context.
 */

export const OWNER_CAPABILITY_PROTOCOL_VERSION = 1 as const;
export const OWNER_CAPABILITY_MATERIAL_AUTHORIZATION_REFERENCE = "cloud.material-authorization" as const;
/** Correlation identity for transport failures whose request frame cannot be safely decoded. */
export const OWNER_CAPABILITY_FALLBACK_REQUEST_ID = "invalid-request" as const;
export const OWNER_CAPABILITY_FALLBACK_OPERATION = "unknown" as const;

export const OWNER_CAPABILITY_MATERIAL_AUTHORIZATION_OPERATIONS = [
  "material.authorization.context.read",
  "material.authorization.read",
  "material.authorization.consume",
] as const;

export type OwnerCapabilityMaterialAuthorizationOperation =
  typeof OWNER_CAPABILITY_MATERIAL_AUTHORIZATION_OPERATIONS[number];

export const OWNER_CAPABILITY_REJECTION_CODES = [
  "INVALID_REQUEST",
  "UNSUPPORTED_VERSION",
  "UNSUPPORTED_OPERATION",
  "CAPABILITY_REFERENCE_MISMATCH",
  "RUN_MISMATCH",
  "BINDING_MISMATCH",
  "SESSION_MISMATCH",
  "REPOSITORY_MISMATCH",
  "GOAL_MISMATCH",
  "AUTHORITY_REVISION_MISMATCH",
  "REQUEST_EXPIRED",
  "OWNER_NOT_READY",
] as const;

export type OwnerCapabilityRejectionCode = typeof OWNER_CAPABILITY_REJECTION_CODES[number];

export const MATERIAL_AUTHORIZATION_OPERATIONS = [
  "PUSH",
  "PR",
  "MERGE",
  "RELEASE",
  "DEPLOY",
  "PRODUCTION_MUTATION",
  "PRODUCTION_DB_MUTATION",
  "SCHEMA_MIGRATION",
  "SECRET_ACCESS",
  "EXTERNAL_INFRASTRUCTURE_MUTATION",
  "CLOUDFLARE_TUNNEL_DNS_MUTATION",
  "NEW_AUTHORITY_SCOPE",
  "NEW_CAPABILITY_AUTHORITY",
  "PRIVILEGED_SYSTEM_INTEGRATION",
  "TRUSTED_OPERATOR_RUNTIME_PROVISIONING",
  "NATIVE_ACCOUNT_ACTIVATION",
  "PASSWORD_CREDENTIAL_MATERIALIZATION",
] as const;

export const MATERIAL_AUTHORIZATION_STATUSES = ["ACTIVE", "CONSUMED", "EXPIRED", "REVOKED"] as const;
export const MATERIAL_AUTHORIZATION_REPLAY_POLICIES = ["REPLAYABLE_UNTIL_CONSUMED", "SINGLE_USE"] as const;

/**
 * Strict wire mirror of the existing Companion MaterialAuthorizationGrant.
 * Keep the exact keys, nullability, enum values, and version aligned with that
 * snapshot. This parser validates shape, not authorization applicability.
 */
export interface MaterialAuthorizationGrant {
  readonly contractVersion: 1;
  readonly approvalRef: string;
  readonly goalId: string;
  /** The material action being authorized, distinct from request.operation. */
  readonly operation: typeof MATERIAL_AUTHORIZATION_OPERATIONS[number];
  readonly scopeDigest: string;
  readonly targetDigest: string | null;
  readonly planDigest: string | null;
  readonly authorityRevision: number;
  readonly approvedAt: string;
  readonly expiresAt: string | null;
  readonly status: typeof MATERIAL_AUTHORIZATION_STATUSES[number];
  readonly replayPolicy: typeof MATERIAL_AUTHORIZATION_REPLAY_POLICIES[number];
  readonly replayCount: number;
  readonly lastReplayedAt: string | null;
  readonly consumedAt: string | null;
  readonly consumedBy: string | null;
  readonly consumptionRef: string | null;
}

export interface OwnerCapabilityRequestEnvelope {
  readonly protocolVersion: 1;
  /** Correlates one IPC exchange; it is not the Cloud consume idempotency key. */
  readonly requestId: string;
  readonly runId: string;
  readonly bindingId: string;
  readonly sessionId: string;
  readonly repositoryId: string;
  readonly goalId: string;
  readonly authorityRevision: number;
  readonly capabilityReference: typeof OWNER_CAPABILITY_MATERIAL_AUTHORIZATION_REFERENCE;
  /** Request metadata only; never an authorization input. */
  readonly requestedAt: string;
  /** IPC request deadline, distinct from owner context and grant expiry. */
  readonly requestExpiresAt: string;
}

export type OwnerCapabilityRequest =
  | (OwnerCapabilityRequestEnvelope & {
      readonly operation: "material.authorization.context.read";
    })
  | (OwnerCapabilityRequestEnvelope & {
      readonly operation: "material.authorization.read";
      readonly grant: MaterialAuthorizationGrant;
    })
  | (OwnerCapabilityRequestEnvelope & {
      readonly operation: "material.authorization.consume";
      readonly grant: MaterialAuthorizationGrant;
      /** Stable Cloud mutation identity across IPC retries and reconciliation. */
      readonly consumptionRef: string;
      readonly consumedBy: string;
      /** Companion-side consume intent time, not Cloud ledger consumedAt. */
      readonly consumedAt: string;
    });

export interface OwnerCapabilityMaterialAuthorizationContext {
  readonly authenticated: true;
  readonly organizationId: string;
  readonly workspaceId: string;
  readonly sessionId: string;
  readonly deviceId: string;
  readonly repositoryId: string;
  readonly goalId: string;
  readonly authorityRevision: number;
  readonly contextExpiresAt: string;
  readonly capabilityReference: typeof OWNER_CAPABILITY_MATERIAL_AUTHORIZATION_REFERENCE;
}

interface OwnerCapabilityResponseEnvelope {
  readonly protocolVersion: 1;
  readonly requestId: string;
  readonly operation: OwnerCapabilityMaterialAuthorizationOperation;
}

export type OwnerCapabilitySuccessResponse =
  | (OwnerCapabilityResponseEnvelope & {
      readonly operation: "material.authorization.context.read";
      readonly result: "OK";
      readonly context: OwnerCapabilityMaterialAuthorizationContext;
    })
  | (OwnerCapabilityResponseEnvelope & {
      readonly operation: "material.authorization.read";
      readonly result: "OK";
      readonly grant: MaterialAuthorizationGrant;
    })
  | (OwnerCapabilityResponseEnvelope & {
      readonly operation: "material.authorization.consume";
      readonly result: "OK";
      /** Contains Cloud ledger state, including its authoritative consumedAt. */
      readonly grant: MaterialAuthorizationGrant;
    });

export type OwnerCapabilityRejectedResponse = {
  readonly protocolVersion: 1;
  readonly requestId: string;
  /** Unknown but syntactically valid operations may be echoed on rejection. */
  readonly operation: string;
  readonly result: "REJECTED";
  readonly errorCode: OwnerCapabilityRejectionCode;
};

export type OwnerCapabilityResponse = OwnerCapabilitySuccessResponse | OwnerCapabilityRejectedResponse;

export class OwnerCapabilityProtocolV1Error extends Error {
  constructor(readonly code: OwnerCapabilityRejectionCode) {
    super(code);
    this.name = "OwnerCapabilityProtocolV1Error";
  }
}

const IDENTIFIER = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/u;
const SHA256_DIGEST = /^[a-f0-9]{64}$/iu;
const CANONICAL_UTC_TIMESTAMP = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/u;
const MAX_SAFE_INTEGER = Number.MAX_SAFE_INTEGER;

const REQUEST_ENVELOPE_KEYS = [
  "protocolVersion", "requestId", "runId", "bindingId", "sessionId", "repositoryId", "goalId",
  "authorityRevision", "capabilityReference", "requestedAt", "requestExpiresAt", "operation",
] as const;
const GRANT_KEYS = [
  "contractVersion", "approvalRef", "goalId", "operation", "scopeDigest", "targetDigest", "planDigest",
  "authorityRevision", "approvedAt", "expiresAt", "status", "replayPolicy", "replayCount",
  "lastReplayedAt", "consumedAt", "consumedBy", "consumptionRef",
] as const;
const CONTEXT_KEYS = [
  "authenticated", "organizationId", "workspaceId", "sessionId", "deviceId", "repositoryId", "goalId",
  "authorityRevision", "contextExpiresAt", "capabilityReference",
] as const;

type RecordValue = Record<string, unknown>;

function fail(code: OwnerCapabilityRejectionCode): never {
  throw new OwnerCapabilityProtocolV1Error(code);
}

function isRecord(value: unknown): value is RecordValue {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function exactKeys(value: RecordValue, expected: readonly string[]): void {
  const actual = Object.keys(value);
  if (actual.length !== expected.length || actual.some((key) => !expected.includes(key))) fail("INVALID_REQUEST");
}

function required(value: RecordValue, key: string): unknown {
  if (!Object.prototype.hasOwnProperty.call(value, key)) fail("INVALID_REQUEST");
  return value[key];
}

function identifier(value: unknown): string {
  if (typeof value !== "string" || !IDENTIFIER.test(value)) fail("INVALID_REQUEST");
  return value;
}

function integer(value: unknown, minimum: number): number {
  if (typeof value !== "number" || !Number.isSafeInteger(value) || value < minimum || value > MAX_SAFE_INTEGER) {
    fail("INVALID_REQUEST");
  }
  return value;
}

function timestamp(value: unknown): string {
  if (typeof value !== "string" || !CANONICAL_UTC_TIMESTAMP.test(value)) fail("INVALID_REQUEST");
  const milliseconds = Date.parse(value);
  if (!Number.isFinite(milliseconds) || new Date(milliseconds).toISOString() !== value) fail("INVALID_REQUEST");
  return value;
}

function nullableTimestamp(value: unknown): string | null {
  return value === null ? null : timestamp(value);
}

function digest(value: unknown, nullable: boolean): string | null {
  if (nullable && value === null) return null;
  if (typeof value !== "string" || !SHA256_DIGEST.test(value)) fail("INVALID_REQUEST");
  return value.toLowerCase();
}

function oneOf<T extends string>(value: unknown, values: readonly T[]): T {
  if (typeof value !== "string" || !values.includes(value as T)) fail("INVALID_REQUEST");
  return value as T;
}

function parseGrant(value: unknown): MaterialAuthorizationGrant {
  if (!isRecord(value)) fail("INVALID_REQUEST");
  exactKeys(value, GRANT_KEYS);
  const contractVersion = integer(required(value, "contractVersion"), 1);
  if (contractVersion !== 1) fail("INVALID_REQUEST");
  const status = oneOf(required(value, "status"), MATERIAL_AUTHORIZATION_STATUSES);
  const consumedAt = nullableTimestamp(required(value, "consumedAt"));
  const consumedBy = required(value, "consumedBy") === null ? null : identifier(value.consumedBy);
  const consumptionRef = required(value, "consumptionRef") === null ? null : identifier(value.consumptionRef);
  if (status === "CONSUMED" && (!consumedAt || !consumedBy || !consumptionRef)) fail("INVALID_REQUEST");
  if (status !== "CONSUMED" && (consumedAt !== null || consumedBy !== null || consumptionRef !== null)) fail("INVALID_REQUEST");
  const replayCount = integer(required(value, "replayCount"), 0);
  return {
    contractVersion: 1,
    approvalRef: identifier(required(value, "approvalRef")),
    goalId: identifier(required(value, "goalId")),
    operation: oneOf(required(value, "operation"), MATERIAL_AUTHORIZATION_OPERATIONS),
    scopeDigest: digest(required(value, "scopeDigest"), false) as string,
    targetDigest: digest(required(value, "targetDigest"), true),
    planDigest: digest(required(value, "planDigest"), true),
    authorityRevision: integer(required(value, "authorityRevision"), 1),
    approvedAt: timestamp(required(value, "approvedAt")),
    expiresAt: nullableTimestamp(required(value, "expiresAt")),
    status,
    replayPolicy: oneOf(required(value, "replayPolicy"), MATERIAL_AUTHORIZATION_REPLAY_POLICIES),
    replayCount,
    lastReplayedAt: nullableTimestamp(required(value, "lastReplayedAt")),
    consumedAt,
    consumedBy,
    consumptionRef,
  };
}

function parseContext(value: unknown): OwnerCapabilityMaterialAuthorizationContext {
  if (!isRecord(value)) fail("INVALID_REQUEST");
  exactKeys(value, CONTEXT_KEYS);
  if (required(value, "authenticated") !== true) fail("INVALID_REQUEST");
  const capabilityReference = required(value, "capabilityReference");
  if (capabilityReference !== OWNER_CAPABILITY_MATERIAL_AUTHORIZATION_REFERENCE) fail("CAPABILITY_REFERENCE_MISMATCH");
  return {
    authenticated: true,
    organizationId: identifier(required(value, "organizationId")),
    workspaceId: identifier(required(value, "workspaceId")),
    sessionId: identifier(required(value, "sessionId")),
    deviceId: identifier(required(value, "deviceId")),
    repositoryId: identifier(required(value, "repositoryId")),
    goalId: identifier(required(value, "goalId")),
    authorityRevision: integer(required(value, "authorityRevision"), 1),
    contextExpiresAt: timestamp(required(value, "contextExpiresAt")),
    capabilityReference: OWNER_CAPABILITY_MATERIAL_AUTHORIZATION_REFERENCE,
  };
}

function parseRequestEnvelope(value: RecordValue): OwnerCapabilityRequestEnvelope {
  const protocolVersion = integer(required(value, "protocolVersion"), 1);
  if (protocolVersion !== OWNER_CAPABILITY_PROTOCOL_VERSION) fail("UNSUPPORTED_VERSION");
  const capabilityReference = required(value, "capabilityReference");
  if (capabilityReference !== OWNER_CAPABILITY_MATERIAL_AUTHORIZATION_REFERENCE) fail("CAPABILITY_REFERENCE_MISMATCH");
  const requestedAt = timestamp(required(value, "requestedAt"));
  const requestExpiresAt = timestamp(required(value, "requestExpiresAt"));
  return {
    protocolVersion: OWNER_CAPABILITY_PROTOCOL_VERSION,
    requestId: identifier(required(value, "requestId")),
    runId: identifier(required(value, "runId")),
    bindingId: identifier(required(value, "bindingId")),
    sessionId: identifier(required(value, "sessionId")),
    repositoryId: identifier(required(value, "repositoryId")),
    goalId: identifier(required(value, "goalId")),
    authorityRevision: integer(required(value, "authorityRevision"), 1),
    capabilityReference: OWNER_CAPABILITY_MATERIAL_AUTHORIZATION_REFERENCE,
    requestedAt,
    requestExpiresAt,
  };
}

/** Parse and shape-check a request. `now` is injected so deadline checks are deterministic. */
export function parseOwnerCapabilityRequest(value: unknown, now: Date): OwnerCapabilityRequest {
  if (!isRecord(value) || !Number.isFinite(now.getTime())) fail("INVALID_REQUEST");
  const protocolVersion = integer(required(value, "protocolVersion"), 1);
  if (protocolVersion !== OWNER_CAPABILITY_PROTOCOL_VERSION) fail("UNSUPPORTED_VERSION");
  const operationValue = required(value, "operation");
  const operation = identifier(operationValue);
  const knownOperation = (OWNER_CAPABILITY_MATERIAL_AUTHORIZATION_OPERATIONS as readonly string[]).includes(operation);
  const expectedKeys = knownOperation
    ? operation === "material.authorization.context.read"
      ? REQUEST_ENVELOPE_KEYS
      : operation === "material.authorization.read"
        ? [...REQUEST_ENVELOPE_KEYS, "grant"]
        : [...REQUEST_ENVELOPE_KEYS, "grant", "consumptionRef", "consumedBy", "consumedAt"]
    : REQUEST_ENVELOPE_KEYS;
  exactKeys(value, expectedKeys);
  const envelope = parseRequestEnvelope(value);
  if (Date.parse(envelope.requestExpiresAt) <= now.getTime()) fail("REQUEST_EXPIRED");
  if (!knownOperation) fail("UNSUPPORTED_OPERATION");
  if (operation === "material.authorization.context.read") return { ...envelope, operation };
  const grant = parseGrant(required(value, "grant"));
  if (operation === "material.authorization.read") return { ...envelope, operation, grant };
  const consumedAt = timestamp(required(value, "consumedAt"));
  return {
    ...envelope,
    operation: "material.authorization.consume",
    grant,
    consumptionRef: identifier(required(value, "consumptionRef")),
    consumedBy: identifier(required(value, "consumedBy")),
    consumedAt,
  };
}

/** Parse a typed success response or the bounded V1 rejected envelope. */
export function parseOwnerCapabilityResponse(value: unknown): OwnerCapabilityResponse {
  if (!isRecord(value)) fail("INVALID_REQUEST");
  const protocolVersion = integer(required(value, "protocolVersion"), 1);
  if (protocolVersion !== OWNER_CAPABILITY_PROTOCOL_VERSION) fail("UNSUPPORTED_VERSION");
  const requestId = identifier(required(value, "requestId"));
  const operation = identifier(required(value, "operation"));
  const result = required(value, "result");
  if (result === "REJECTED") {
    exactKeys(value, ["protocolVersion", "requestId", "operation", "result", "errorCode"]);
    return {
      protocolVersion: OWNER_CAPABILITY_PROTOCOL_VERSION,
      requestId,
      operation,
      result,
      errorCode: oneOf(required(value, "errorCode"), OWNER_CAPABILITY_REJECTION_CODES),
    };
  }
  if (result !== "OK") fail("INVALID_REQUEST");
  if (!(OWNER_CAPABILITY_MATERIAL_AUTHORIZATION_OPERATIONS as readonly string[]).includes(operation)) fail("UNSUPPORTED_OPERATION");
  if (operation === "material.authorization.context.read") {
    exactKeys(value, ["protocolVersion", "requestId", "operation", "result", "context"]);
    return {
      protocolVersion: OWNER_CAPABILITY_PROTOCOL_VERSION,
      requestId,
      operation,
      result,
      context: parseContext(required(value, "context")),
    };
  }
  exactKeys(value, ["protocolVersion", "requestId", "operation", "result", "grant"]);
  const grant = parseGrant(required(value, "grant"));
  if (operation === "material.authorization.read") {
    return {
      protocolVersion: OWNER_CAPABILITY_PROTOCOL_VERSION,
      requestId,
      operation: "material.authorization.read",
      result: "OK",
      grant,
    };
  }
  return {
    protocolVersion: OWNER_CAPABILITY_PROTOCOL_VERSION,
    requestId,
    operation: "material.authorization.consume",
    result: "OK",
    grant,
  };
}
