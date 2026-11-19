import { BRIDGE_FEATURES, type BridgeFeature, type BridgeDirectiveKind } from "./executionCompanionBridge.js";

/**
 * Current execution directive identity. Bridge V1 remains frozen for historical
 * compatibility; V2 reflects the product model and deliberately has no slice
 * identity because no current product owner produces one.
 */
export const EXECUTION_COMPANION_BRIDGE_V2_CONTRACT_VERSION = 2 as const;
export const OPERATION_CLASSES_V2 = [
  "CHECK",
  "TEST",
  "BUILD",
  "RUNTIME_PROBE",
  "EVIDENCE_COLLECTION",
  "SOURCE_MUTATION",
] as const;
export type BridgeOperationClassV2 = typeof OPERATION_CLASSES_V2[number];

export interface BridgeIdentityRefsV2 {
  workspaceId: string;
  sessionId: string;
  executionRunId: string;
  goalVersionId: string;
  planVersionId: string;
  repositoryBindingId: string;
  authorityRevision: number;
}

export interface DirectiveParametersV2 {
  /** The human-approved, bounded action from ExecutionPlanV2. */
  action: string;
}

export interface DirectiveRequestEnvelopeV2 {
  contractVersion: typeof EXECUTION_COMPANION_BRIDGE_V2_CONTRACT_VERSION;
  messageType: "directive.request";
  messageId: string;
  correlationId: string;
  idempotencyKey: string;
  issuedAt: string;
  expiresAt: string;
  timeoutMs: number;
  identity: BridgeIdentityRefsV2;
  directive: BridgeDirectiveKind;
  operationClass: BridgeOperationClassV2;
  allowedRelativePaths: readonly string[];
  expectedHead: string;
  /** Bridge features only; product capabilities such as LOCAL_SOURCE_WRITE stay owner-side. */
  requiredCapabilities: readonly BridgeFeature[];
  parameters: DirectiveParametersV2;
}

const IDENTIFIER = /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/u;
const HEAD = /^(?:[a-f0-9]{40}|[a-f0-9]{64})$/u;
const CONTROL = /[\u0000-\u001f\u007f]/u;
const DIRECTIVES = ["EXECUTE", "READY_FOR_PM", "AUTO_REPAIR", "CONTINUE_CLOSEOUT", "RESUME", "CANCEL"] as const;
const REQUEST_KEYS = new Set([
  "contractVersion", "messageType", "messageId", "correlationId", "idempotencyKey", "issuedAt", "expiresAt", "timeoutMs",
  "identity", "directive", "operationClass", "allowedRelativePaths", "expectedHead", "requiredCapabilities", "parameters",
]);
const IDENTITY_KEYS = new Set([
  "workspaceId", "sessionId", "executionRunId", "goalVersionId", "planVersionId", "repositoryBindingId", "authorityRevision",
]);

function record(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}

function exactKeys(value: Record<string, unknown>, expected: ReadonlySet<string>, label: string): void {
  for (const key of Object.keys(value)) if (!expected.has(key)) throw new Error(`${label}: unknown field ${key}`);
  for (const key of expected) if (!(key in value)) throw new Error(`${label}: missing field ${key}`);
}

function identifier(value: unknown, field: string): string {
  if (typeof value !== "string" || !IDENTIFIER.test(value)) throw new Error(`Invalid Bridge V2 field: ${field}`);
  return value;
}

function timestamp(value: unknown, field: string): string {
  if (typeof value !== "string" || !Number.isFinite(Date.parse(value))) throw new Error(`Invalid Bridge V2 timestamp: ${field}`);
  return value;
}

function safeAction(value: unknown): string {
  if (typeof value !== "string" || value.length === 0 || value.length > 512 || value.trim() !== value || CONTROL.test(value)) {
    throw new Error("Invalid Bridge V2 action");
  }
  return value;
}

function parseIdentityV2(input: unknown): BridgeIdentityRefsV2 {
  if (!record(input)) throw new Error("Invalid Bridge V2 identity");
  exactKeys(input, IDENTITY_KEYS, "Invalid Bridge V2 identity");
  if (typeof input.authorityRevision !== "number" || !Number.isSafeInteger(input.authorityRevision) || input.authorityRevision < 1) {
    throw new Error("Invalid Bridge V2 authority revision");
  }
  return {
    workspaceId: identifier(input.workspaceId, "workspaceId"),
    sessionId: identifier(input.sessionId, "sessionId"),
    executionRunId: identifier(input.executionRunId, "executionRunId"),
    goalVersionId: identifier(input.goalVersionId, "goalVersionId"),
    planVersionId: identifier(input.planVersionId, "planVersionId"),
    repositoryBindingId: identifier(input.repositoryBindingId, "repositoryBindingId"),
    authorityRevision: input.authorityRevision,
  };
}

function parseRelativePath(value: unknown): string {
  if (typeof value !== "string" || value.length === 0 || value.length > 512
    || value.includes("\\") || value.startsWith("/") || /^[A-Za-z]:[\\/]/u.test(value) || CONTROL.test(value)
    || value.split("/").some(segment => segment === ".." || segment === "." || segment === "")) {
    throw new Error("Invalid Bridge V2 relative path");
  }
  return value;
}

/** Strict parser for the bounded V2 source-mutation request profile. */
export function parseDirectiveRequestV2(input: unknown): DirectiveRequestEnvelopeV2 {
  if (!record(input)) throw new Error("Invalid Bridge V2 directive request");
  exactKeys(input, REQUEST_KEYS, "Invalid Bridge V2 directive request");
  if (input.contractVersion !== EXECUTION_COMPANION_BRIDGE_V2_CONTRACT_VERSION || input.messageType !== "directive.request") {
    throw new Error("Unsupported Bridge V2 directive request version or type");
  }
  if (typeof input.directive !== "string" || !(DIRECTIVES as readonly string[]).includes(input.directive)) throw new Error("Unsupported Bridge V2 directive");
  if (input.directive !== "EXECUTE" && input.directive !== "CONTINUE_CLOSEOUT") throw new Error("Unsupported Bridge V2 directive execution policy");
  if (input.operationClass !== "SOURCE_MUTATION") throw new Error("Unsupported Bridge V2 operation class");

  const issuedAt = timestamp(input.issuedAt, "issuedAt");
  const expiresAt = timestamp(input.expiresAt, "expiresAt");
  if (Date.parse(expiresAt) <= Date.parse(issuedAt)) throw new Error("Invalid Bridge V2 request expiry");
  if (typeof input.timeoutMs !== "number" || !Number.isSafeInteger(input.timeoutMs) || input.timeoutMs < 100 || input.timeoutMs > 300_000) {
    throw new Error("Invalid Bridge V2 timeout");
  }
  if (!Array.isArray(input.allowedRelativePaths) || input.allowedRelativePaths.length === 0 || input.allowedRelativePaths.length > 64) {
    throw new Error("Invalid Bridge V2 source-mutation scope");
  }
  const allowedRelativePaths = input.allowedRelativePaths.map(parseRelativePath);
  if (new Set(allowedRelativePaths).size !== allowedRelativePaths.length) throw new Error("Duplicate Bridge V2 relative path");
  if (!Array.isArray(input.requiredCapabilities) || input.requiredCapabilities.some(value => typeof value !== "string" || !(BRIDGE_FEATURES as readonly string[]).includes(value))) {
    throw new Error("Invalid Bridge V2 required bridge features");
  }
  const requiredCapabilities = input.requiredCapabilities as BridgeFeature[];
  if (new Set(requiredCapabilities).size !== requiredCapabilities.length) throw new Error("Duplicate Bridge V2 required bridge feature");
  if (!requiredCapabilities.includes("directive.execute") || !requiredCapabilities.includes("lease.fencing")) {
    throw new Error("Bridge V2 source mutation requires directive execution and lease fencing features");
  }
  if (!record(input.parameters)) throw new Error("Invalid Bridge V2 directive parameters");
  exactKeys(input.parameters, new Set(["action"]), "Invalid Bridge V2 directive parameters");
  if (typeof input.expectedHead !== "string" || !HEAD.test(input.expectedHead)) throw new Error("Invalid Bridge V2 expected HEAD");

  return {
    contractVersion: EXECUTION_COMPANION_BRIDGE_V2_CONTRACT_VERSION,
    messageType: "directive.request",
    messageId: identifier(input.messageId, "messageId"),
    correlationId: identifier(input.correlationId, "correlationId"),
    idempotencyKey: identifier(input.idempotencyKey, "idempotencyKey"),
    issuedAt,
    expiresAt,
    timeoutMs: input.timeoutMs,
    identity: parseIdentityV2(input.identity),
    directive: input.directive as BridgeDirectiveKind,
    operationClass: "SOURCE_MUTATION",
    allowedRelativePaths,
    expectedHead: input.expectedHead,
    requiredCapabilities,
    parameters: { action: safeAction(input.parameters.action) },
  };
}
