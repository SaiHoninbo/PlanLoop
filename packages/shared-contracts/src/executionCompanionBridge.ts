import { createHash } from "node:crypto";
import { canonicalContractBytes } from "./canonical.js";
import { isRelativePathWithinAllowedPath } from "./relativePathScope.js";

export const EXECUTION_COMPANION_BRIDGE_CONTRACT_VERSION = 1 as const;
/** Capability hello V1 can advertise the independently versioned directive V2 envelope. */
export const SUPPORTED_EXECUTION_COMPANION_BRIDGE_VERSIONS = [1, 2] as const;
export const EXECUTION_COMPANION_BRIDGE_PROTOCOL = "execution-companion-bridge" as const;
export const BRIDGE_TIMEOUT_MIN_MS = 100 as const;
export const BRIDGE_TIMEOUT_MAX_MS = 300_000 as const;
export const BRIDGE_RETRY_AFTER_MAX_MS = 86_400_000 as const;
export const BRIDGE_CLOCK_SKEW_MS = 300_000 as const;

export const DIRECTIVE_KINDS = [
  "EXECUTE",
  "READY_FOR_PM",
  "AUTO_REPAIR",
  "CONTINUE_CLOSEOUT",
  "RESUME",
  "CANCEL",
] as const;
export type BridgeDirectiveKind = typeof DIRECTIVE_KINDS[number];

export const OPERATION_CLASSES = ["CHECK", "TEST", "BUILD", "RUNTIME_PROBE", "EVIDENCE_COLLECTION"] as const;
export type BridgeOperationClass = typeof OPERATION_CLASSES[number];

export const BRIDGE_FEATURES = [
  "directive.execute",
  "event.sequence",
  "evidence.collection",
  "lease.fencing",
  "semantic.progress.read",
  "semantic.progress.attempt.report",
] as const;
/** Deprecated wire token accepted from old optional peer hellos but never advertised or negotiated locally. */
const DEPRECATED_BRIDGE_FEATURES = ["thread.resume"] as const;
type DeprecatedBridgeFeature = typeof DEPRECATED_BRIDGE_FEATURES[number];
export type BridgeFeature = typeof BRIDGE_FEATURES[number] | DeprecatedBridgeFeature;
const PARSEABLE_BRIDGE_FEATURES: readonly string[] = [...BRIDGE_FEATURES, ...DEPRECATED_BRIDGE_FEATURES];

export const SAFE_ERROR_CODES = [
  "INVALID_REQUEST",
  "EXPIRED",
  "TIMEOUT",
  "UNAUTHORIZED_SCOPE",
  "STALE_LEASE",
  "CAPABILITY_UNSUPPORTED",
  "REPLAY_DETECTED",
  "SEQUENCE_GAP",
  "IDENTITY_MISMATCH",
  "EVIDENCE_HASH_MISMATCH",
  "INTERNAL_RETRYABLE",
  "USAGE_LIMIT_EXHAUSTED",
  "QUOTA_EXHAUSTED",
  "RATE_LIMITED",
  "CAPACITY_EXHAUSTED",
  "STALL_DETECTED",
  "EXECUTOR_DEAD",
  "LEASE_LOST",
  "EXTERNAL_DEPENDENCY",
  "MATERIAL_GATE_REQUIRED",
] as const;
export type SafeErrorCode = typeof SAFE_ERROR_CODES[number];

const IDENTIFIER = /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/;
const SHA256 = /^[a-f0-9]{64}$/;
const HEX_DIGEST = /^[a-f0-9]{64}$/;
const HEAD_DIGEST = /^(?:[a-f0-9]{40}|[a-f0-9]{64})$/;
const SAFE_TEXT = /^[^\u0000-\u001f\u007f]{1,512}$/;
const ABSOLUTE_OR_ESCAPE = /^(?:[A-Za-z]:[\\/]|[\\/])|(?:^|[\\/])\.\.(?:[\\/]|$)/;
const SECRET_KEY = /(authorization|token|cookie|password|secret|private.?key|credential)/i;

export interface BridgeIdentityRefs {
  workspaceId: string;
  sessionId: string;
  executionRunId: string;
  goalVersionId: string;
  planVersionId: string;
  sliceVersionId: string;
  repositoryBindingId: string;
  authorityRevision: number;
}

export interface DirectiveParameters {
  target?: string;
  testName?: string;
  repairFindingId?: string;
  resumeCursor?: number;
}

export interface DirectiveRequestEnvelope {
  contractVersion: typeof EXECUTION_COMPANION_BRIDGE_CONTRACT_VERSION;
  messageType: "directive.request";
  messageId: string;
  correlationId: string;
  idempotencyKey: string;
  issuedAt: string;
  expiresAt: string;
  timeoutMs: number;
  identity: BridgeIdentityRefs;
  directive: BridgeDirectiveKind;
  operationClass: BridgeOperationClass;
  allowedRelativePaths: readonly string[];
  expectedHead: string;
  requiredCapabilities: readonly BridgeFeature[];
  parameters: DirectiveParameters;
}

export type ExecutionEventType =
  | "RECEIVED"
  | "STARTED"
  | "PROGRESS"
  | "TEST_RESULT"
  | "EVIDENCE_COLLECTED"
  | "COMPLETED"
  | "FAILED"
  | "CANCELLED";
export type ExecutionEventStatus = "ACCEPTED" | "RUNNING" | "SUCCEEDED" | "FAILED" | "CANCELLED" | "PAUSED";

export interface SafeError {
  code: SafeErrorCode;
  retryable: boolean;
  retryAfterMs: number | null;
  /** Optional provider reset boundary; it never authorizes an executor swap. */
  resetAt?: string | null;
  message: string;
}

export interface ExecutionEventEnvelope {
  contractVersion: typeof EXECUTION_COMPANION_BRIDGE_CONTRACT_VERSION;
  messageType: "execution.event";
  eventId: string;
  parentRequestId: string;
  correlationId: string;
  idempotencyKey: string;
  issuedAt: string;
  expiresAt: string;
  executionRunId: string;
  sequence: number;
  eventType: ExecutionEventType;
  status: ExecutionEventStatus;
  leaseId: string;
  fencingToken: number;
  payloadDigest: string;
  summary: string;
  evidenceRefs: readonly string[];
  safeError: SafeError | null;
}

export interface EvidenceCommandMetadata {
  executable: string;
  args: readonly string[];
  redacted: true;
}

export interface G2EvidenceReference {
  schemaVersion: 1;
  workspaceId: string;
  sessionId: string;
  goalVersionId: string;
  planVersionId: string;
  executionRunId: string;
  repositoryBindingId: string;
  criterionId: string;
  subjectDigest: string;
  producedAt: string;
  verifierId: string;
  verifierVersion: string;
  evidenceType: string;
  payloadDigest: string;
  artifactRefs: readonly { artifactId: string; artifactType: string; artifactDigest: string }[];
  authorityRevision: number;
  idempotencyKey: string;
}

export type EvidenceVerificationStatus = "UNVERIFIED" | "VERIFIED" | "REJECTED";

export interface EvidenceEnvelope {
  contractVersion: typeof EXECUTION_COMPANION_BRIDGE_CONTRACT_VERSION;
  messageType: "evidence.envelope";
  evidenceId: string;
  correlationId: string;
  executionRunId: string;
  kind: string;
  relativePath: string;
  sha256: string;
  byteLength: number;
  capturedAt: string;
  commandMetadata: EvidenceCommandMetadata;
  /** Transport reference; Cloud remains the authority for receivedAt, verifiedAt and expiresAt. */
  g2Reference: G2EvidenceReference;
  exitCode: number | null;
  baselineDigest: string;
  canonicalHead: string;
  connectorVisible: boolean;
  verificationStatus: EvidenceVerificationStatus;
  verifierIds: readonly string[];
}

export interface WriterLease {
  contractVersion: typeof EXECUTION_COMPANION_BRIDGE_CONTRACT_VERSION;
  messageType: "writer.lease";
  leaseId: string;
  ownerId: string;
  repositoryBindingId: string;
  executionRunId: string;
  scopeDigest: string;
  expectedHead: string;
  allowedRelativePaths: readonly string[];
  issuedAt: string;
  expiresAt: string;
  renewBy: string;
  epoch: number;
  fencingToken: number;
}

export interface CapabilityHello {
  contractVersion: typeof EXECUTION_COMPANION_BRIDGE_CONTRACT_VERSION;
  messageType: "capability.hello";
  nodeId: string;
  role: "PLANLOOP_CONTROL_PLANE" | "EXECUTION_COMPANION" | "CODEX_APP_SERVER_ADAPTER";
  supportedVersions: readonly number[];
  features: readonly BridgeFeature[];
  requiredFeatures: readonly BridgeFeature[];
  issuedAt: string;
  expiresAt: string;
}

export interface CapabilityNegotiation {
  contractVersion: typeof EXECUTION_COMPANION_BRIDGE_CONTRACT_VERSION;
  peerNodeId: string;
  acceptedFeatures: readonly BridgeFeature[];
  expiresAt: string;
}

/**
 * Authenticated Desktop owner binding for the sibling Companion process.
 *
 * This envelope carries only Cloud readback identity and fixed capability
 * references.  It deliberately contains no bearer, cookie, secret, command,
 * or callback implementation; the Desktop remains the credential owner and
 * the Companion must still receive its concrete owner callbacks separately.
 */
export interface CompanionOwnerBinding {
  contractVersion: typeof EXECUTION_COMPANION_BRIDGE_CONTRACT_VERSION;
  messageType: "owner.binding";
  bindingId: string;
  ownerRole: "DESKTOP_AUTHENTICATED_CLOUD_OWNER";
  organizationId: string;
  workspaceId: string;
  sessionId: string;
  deviceId: string;
  repositoryId: string;
  goalId: string;
  goalVersionId: string;
  goalRepoBindingId: string;
  expectedHead: string;
  authorityRevision: number;
  writerLeaseId: string;
  writerEpoch: number;
  writerFencingToken: number;
  capabilityReferences: {
    workContextReader: "cloud.work-context.reader";
    writerAdmission: "cloud.writer.admission";
    runtimeChannels: "cloud.trusted-runtime.channels";
    materialAuthorization: "cloud.material-authorization";
  };
  issuedAt: string;
  expiresAt: string;
}

/**
 * A distinct, per-run Cloud admission readback.  The owner binding establishes
 * the Desktop identity/callback relationship; this envelope carries the
 * execution-scoped WriterLease that the Companion must enforce.  It contains
 * no bearer, credential, command, or runtime callback implementation.
 */
export interface ExecutionAdmissionBinding {
  contractVersion: typeof EXECUTION_COMPANION_BRIDGE_CONTRACT_VERSION;
  messageType: "execution.admission.binding";
  requestId: string;
  ownerBindingId: string;
  organizationId: string;
  workspaceId: string;
  sessionId: string;
  deviceId: string;
  repositoryId: string;
  goalId: string;
  goalVersionId: string;
  repositoryBindingId: string;
  authorityRevision: number;
  scopeApprovalId: string;
  /** Cloud-claimed EngineeringExecutionJob identity, when this admission is job-backed. */
  engineeringExecutionJobId?: string;
  /** Requires this Job/Run to match an existing, positively observed local recovery journal. */
  recoveryRequired?: true;
  /** Cloud-projected dispatch scope that must match that journal exactly. */
  recoveryRequestedPaths?: readonly string[];
  writerLease: WriterLease;
}

export interface ExecutionAdmissionBindingAccepted {
  contractVersion: typeof EXECUTION_COMPANION_BRIDGE_CONTRACT_VERSION;
  messageType: "execution.admission.binding.accepted";
  requestId: string;
  executionRunId: string;
  leaseId: string;
  scopeDigest: string;
  expectedHead: string;
  expiresAt: string;
}

export interface CompanionOwnerBindingAccepted {
  contractVersion: typeof EXECUTION_COMPANION_BRIDGE_CONTRACT_VERSION;
  messageType: "owner.binding.accepted";
  bindingId: string;
  authorityRevision: number;
  expiresAt: string;
}

export interface ThreadBinding {
  contractVersion: typeof EXECUTION_COMPANION_BRIDGE_CONTRACT_VERSION;
  messageType: "thread.binding";
  bindingId: string;
  provider: "codex-app-server";
  threadId: string;
  executionRunId: string;
  repositoryBindingId: string;
  expectedHead: string;
  authorityRevision: number;
  lastEventSequence: number;
  resumeCursor: number;
  boundAt: string;
  expiresAt: string;
  bindingDigest: string;
}

export interface ThreadResumeRequest {
  contractVersion: typeof EXECUTION_COMPANION_BRIDGE_CONTRACT_VERSION;
  messageType: "thread.resume";
  messageId: string;
  correlationId: string;
  bindingId: string;
  idempotencyKey: string;
  executionRunId: string;
  repositoryBindingId: string;
  expectedHead: string;
  authorityRevision: number;
  lastEventSequence: number;
  expiresAt: string;
  requestedAt: string;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}

function assertKnownKeys(input: Record<string, unknown>, keys: ReadonlySet<string>, label: string): void {
  for (const key of Object.keys(input)) {
    if (!keys.has(key)) throw new Error(`${label}: unknown field ${key}`);
  }
}

function requiredIdentifier(value: unknown, field: string): string {
  if (typeof value !== "string" || !IDENTIFIER.test(value)) throw new Error(`Invalid bridge field: ${field}`);
  return value;
}

function requiredOpaque(value: unknown, field: string): string {
  return requiredIdentifier(value, field);
}

function requiredTimestamp(value: unknown, field: string): string {
  if (typeof value !== "string" || !Number.isFinite(Date.parse(value))) throw new Error(`Invalid bridge timestamp: ${field}`);
  return value;
}

function requiredRevision(value: unknown, field: string): number {
  if (typeof value !== "number" || !Number.isSafeInteger(value) || value < 1) throw new Error(`Invalid bridge revision: ${field}`);
  return value;
}

function requiredSequence(value: unknown, field: string): number {
  if (typeof value !== "number" || !Number.isSafeInteger(value) || value < 0) throw new Error(`Invalid bridge sequence: ${field}`);
  return value;
}

function requiredDigest(value: unknown, field: string): string {
  if (typeof value !== "string" || !HEX_DIGEST.test(value)) throw new Error(`Invalid bridge digest: ${field}`);
  return value;
}

function requiredHeadDigest(value: unknown, field: string): string {
  if (typeof value !== "string" || !HEAD_DIGEST.test(value)) throw new Error(`Invalid bridge HEAD digest: ${field}`);
  return value;
}

function parseTimeWindow(issuedAt: string, expiresAt: string, timeoutMs: number): void {
  if (Date.parse(expiresAt) < Date.parse(issuedAt)) throw new Error("Bridge expiry precedes issue time");
  if (!Number.isInteger(timeoutMs) || timeoutMs < BRIDGE_TIMEOUT_MIN_MS || timeoutMs > BRIDGE_TIMEOUT_MAX_MS) {
    throw new Error("Bridge timeout is outside the bounded range");
  }
}

function requiredTimeout(value: unknown): number {
  if (typeof value !== "number") throw new Error("Invalid bridge timeout");
  if (!Number.isInteger(value) || value < BRIDGE_TIMEOUT_MIN_MS || value > BRIDGE_TIMEOUT_MAX_MS) {
    throw new Error("Bridge timeout is outside the bounded range");
  }
  return value;
}

function parsePath(value: unknown, field: string): string {
  if (typeof value !== "string" || value.length === 0 || value.length > 512 || ABSOLUTE_OR_ESCAPE.test(value)) {
    throw new Error(`Invalid bridge relative path: ${field}`);
  }
  return value;
}

function parsePaths(value: unknown, field: string): readonly string[] {
  if (!Array.isArray(value) || value.length > 256) throw new Error(`Invalid bridge paths: ${field}`);
  const paths = value.map((item) => parsePath(item, field));
  if (new Set(paths).size !== paths.length) throw new Error(`Duplicate bridge path: ${field}`);
  return paths;
}

function parseFeatures(value: unknown, field: string): readonly BridgeFeature[] {
  if (!Array.isArray(value)) throw new Error(`Invalid bridge features: ${field}`);
  const features = value.map((item) => {
    if (typeof item !== "string" || !PARSEABLE_BRIDGE_FEATURES.includes(item)) throw new Error(`Unsupported bridge feature: ${field}`);
    return item as BridgeFeature;
  });
  if (new Set(features).size !== features.length) throw new Error(`Duplicate bridge feature: ${field}`);
  return features;
}

function parseIdentity(value: unknown): BridgeIdentityRefs {
  if (!isRecord(value)) throw new Error("Invalid bridge identity refs");
  const keys = new Set(["workspaceId", "sessionId", "executionRunId", "goalVersionId", "planVersionId", "sliceVersionId", "repositoryBindingId", "authorityRevision"]);
  assertKnownKeys(value, keys, "Invalid bridge identity refs");
  return {
    workspaceId: requiredIdentifier(value.workspaceId, "workspaceId"),
    sessionId: requiredIdentifier(value.sessionId, "sessionId"),
    executionRunId: requiredIdentifier(value.executionRunId, "executionRunId"),
    goalVersionId: requiredIdentifier(value.goalVersionId, "goalVersionId"),
    planVersionId: requiredIdentifier(value.planVersionId, "planVersionId"),
    sliceVersionId: requiredIdentifier(value.sliceVersionId, "sliceVersionId"),
    repositoryBindingId: requiredIdentifier(value.repositoryBindingId, "repositoryBindingId"),
    authorityRevision: requiredRevision(value.authorityRevision, "authorityRevision"),
  };
}

function parseParameters(value: unknown): DirectiveParameters {
  if (!isRecord(value)) throw new Error("Invalid bridge directive parameters");
  const keys = new Set(["target", "testName", "repairFindingId", "resumeCursor"]);
  assertKnownKeys(value, keys, "Invalid bridge directive parameters");
  const result: DirectiveParameters = {};
  for (const key of ["target", "testName", "repairFindingId"] as const) {
    if (value[key] !== undefined) result[key] = requiredIdentifier(value[key], key);
  }
  if (value.resumeCursor !== undefined) result.resumeCursor = requiredSequence(value.resumeCursor, "resumeCursor");
  return result;
}

const DIRECTIVE_KEYS = new Set([
  "contractVersion", "messageType", "messageId", "correlationId", "idempotencyKey", "issuedAt", "expiresAt", "timeoutMs",
  "identity", "directive", "operationClass", "allowedRelativePaths", "expectedHead", "requiredCapabilities", "parameters",
]);

export function parseDirectiveRequest(input: unknown): DirectiveRequestEnvelope {
  if (!isRecord(input)) throw new Error("Invalid bridge directive request");
  assertKnownKeys(input, DIRECTIVE_KEYS, "Invalid bridge directive request");
  if (input.contractVersion !== EXECUTION_COMPANION_BRIDGE_CONTRACT_VERSION || input.messageType !== "directive.request") throw new Error("Unsupported bridge directive version or type");
  const issuedAt = requiredTimestamp(input.issuedAt, "issuedAt");
  const expiresAt = requiredTimestamp(input.expiresAt, "expiresAt");
  if (Date.parse(expiresAt) < Date.parse(issuedAt)) throw new Error("Bridge event expiry precedes issue time");
  const timeoutMs = requiredTimeout(input.timeoutMs);
  parseTimeWindow(issuedAt, expiresAt, timeoutMs);
  if (typeof input.directive !== "string" || !(DIRECTIVE_KINDS as readonly string[]).includes(input.directive)) throw new Error("Unsupported bridge directive");
  if (typeof input.operationClass !== "string" || !(OPERATION_CLASSES as readonly string[]).includes(input.operationClass)) throw new Error("Unsupported bridge operation class");
  const expectedHead = requiredHeadDigest(input.expectedHead, "expectedHead");
  return {
    contractVersion: EXECUTION_COMPANION_BRIDGE_CONTRACT_VERSION,
    messageType: "directive.request",
    messageId: requiredOpaque(input.messageId, "messageId"),
    correlationId: requiredOpaque(input.correlationId, "correlationId"),
    idempotencyKey: requiredOpaque(input.idempotencyKey, "idempotencyKey"),
    issuedAt,
    expiresAt,
    timeoutMs,
    identity: parseIdentity(input.identity),
    directive: input.directive as BridgeDirectiveKind,
    operationClass: input.operationClass as BridgeOperationClass,
    allowedRelativePaths: parsePaths(input.allowedRelativePaths, "allowedRelativePaths"),
    expectedHead,
    requiredCapabilities: parseFeatures(input.requiredCapabilities, "requiredCapabilities"),
    parameters: parseParameters(input.parameters),
  };
}

function parseSafeError(value: unknown): SafeError | null {
  if (value === null) return null;
  if (!isRecord(value)) throw new Error("Invalid bridge safe error");
  assertKnownKeys(value, new Set(["code", "retryable", "retryAfterMs", "resetAt", "message"]), "Invalid bridge safe error");
  if (typeof value.code !== "string" || !(SAFE_ERROR_CODES as readonly string[]).includes(value.code)) throw new Error("Invalid bridge safe error code");
  if (typeof value.retryable !== "boolean") throw new Error("Invalid bridge safe error retryability");
  if (value.retryAfterMs !== null && (typeof value.retryAfterMs !== "number" || !Number.isSafeInteger(value.retryAfterMs) || value.retryAfterMs < 0 || value.retryAfterMs > BRIDGE_RETRY_AFTER_MAX_MS)) throw new Error("Invalid bridge retry delay");
  if (value.resetAt !== undefined && value.resetAt !== null) requiredTimestamp(value.resetAt, "resetAt");
  if (typeof value.message !== "string" || !SAFE_TEXT.test(value.message) || SECRET_KEY.test(value.message)) throw new Error("Unsafe bridge error message");
  return { code: value.code as SafeErrorCode, retryable: value.retryable, retryAfterMs: value.retryAfterMs as number | null, ...(value.resetAt === undefined ? {} : { resetAt: value.resetAt as string | null }), message: value.message };
}

const EVENT_KEYS = new Set([
  "contractVersion", "messageType", "eventId", "parentRequestId", "correlationId", "idempotencyKey", "issuedAt", "expiresAt", "executionRunId", "sequence", "eventType", "status", "leaseId", "fencingToken", "payloadDigest", "summary", "evidenceRefs", "safeError",
]);
const EVENT_TYPES = new Set<ExecutionEventType>(["RECEIVED", "STARTED", "PROGRESS", "TEST_RESULT", "EVIDENCE_COLLECTED", "COMPLETED", "FAILED", "CANCELLED"]);
const EVENT_STATUSES = new Set<ExecutionEventStatus>(["ACCEPTED", "RUNNING", "SUCCEEDED", "FAILED", "CANCELLED", "PAUSED"]);

export function parseExecutionEvent(input: unknown, now?: number): ExecutionEventEnvelope {
  if (!isRecord(input)) throw new Error("Invalid bridge execution event");
  assertKnownKeys(input, EVENT_KEYS, "Invalid bridge execution event");
  if (input.contractVersion !== EXECUTION_COMPANION_BRIDGE_CONTRACT_VERSION || input.messageType !== "execution.event") throw new Error("Unsupported bridge event version or type");
  if (typeof input.eventType !== "string" || !EVENT_TYPES.has(input.eventType as ExecutionEventType)) throw new Error("Unsupported bridge event type");
  if (typeof input.status !== "string" || !EVENT_STATUSES.has(input.status as ExecutionEventStatus)) throw new Error("Unsupported bridge event status");
  if (typeof input.fencingToken !== "number" || !Number.isSafeInteger(input.fencingToken) || input.fencingToken < 1) throw new Error("Invalid bridge fencing token");
  if (typeof input.summary !== "string" || !SAFE_TEXT.test(input.summary) || SECRET_KEY.test(input.summary)) throw new Error("Unsafe bridge event summary");
  if (!Array.isArray(input.evidenceRefs) || input.evidenceRefs.some((value) => typeof value !== "string" || !IDENTIFIER.test(value))) throw new Error("Invalid bridge evidence references");
  const issuedAt = requiredTimestamp(input.issuedAt, "issuedAt");
  const expiresAt = requiredTimestamp(input.expiresAt, "expiresAt");
  if (Date.parse(expiresAt) < Date.parse(issuedAt)) throw new Error("Bridge event expiry precedes issue time");
  if (now !== undefined && Date.parse(issuedAt) > now + BRIDGE_CLOCK_SKEW_MS) throw new Error("Bridge event is issued too far in the future");
  return {
    contractVersion: EXECUTION_COMPANION_BRIDGE_CONTRACT_VERSION,
    messageType: "execution.event",
    eventId: requiredOpaque(input.eventId, "eventId"),
    parentRequestId: requiredOpaque(input.parentRequestId, "parentRequestId"),
    correlationId: requiredOpaque(input.correlationId, "correlationId"),
    idempotencyKey: requiredOpaque(input.idempotencyKey, "idempotencyKey"),
    issuedAt,
    expiresAt,
    executionRunId: requiredIdentifier(input.executionRunId, "executionRunId"),
    sequence: requiredSequence(input.sequence, "sequence"),
    eventType: input.eventType as ExecutionEventType,
    status: input.status as ExecutionEventStatus,
    leaseId: requiredOpaque(input.leaseId, "leaseId"),
    fencingToken: input.fencingToken,
    payloadDigest: requiredDigest(input.payloadDigest, "payloadDigest"),
    summary: input.summary,
    evidenceRefs: input.evidenceRefs as string[],
    safeError: parseSafeError(input.safeError),
  };
}

const EVIDENCE_KEYS = new Set([
  "contractVersion", "messageType", "evidenceId", "correlationId", "executionRunId", "kind", "relativePath", "sha256", "byteLength", "capturedAt", "commandMetadata", "g2Reference", "exitCode", "baselineDigest", "canonicalHead", "connectorVisible", "verificationStatus", "verifierIds",
]);

function parseG2EvidenceReference(value: unknown): G2EvidenceReference {
  if (!isRecord(value)) throw new Error("Invalid G2 evidence reference");
  const keys = new Set(["schemaVersion", "workspaceId", "sessionId", "goalVersionId", "planVersionId", "executionRunId", "repositoryBindingId", "criterionId", "subjectDigest", "producedAt", "verifierId", "verifierVersion", "evidenceType", "payloadDigest", "artifactRefs", "authorityRevision", "idempotencyKey"]);
  assertKnownKeys(value, keys, "Invalid G2 evidence reference");
  if (value.schemaVersion !== 1) throw new Error("Unsupported G2 evidence schema");
  if (!Array.isArray(value.artifactRefs) || value.artifactRefs.length > 256) throw new Error("Invalid G2 evidence artifact references");
  const artifactRefs = value.artifactRefs.map((artifact) => {
    if (!isRecord(artifact)) throw new Error("Invalid G2 artifact reference");
    assertKnownKeys(artifact, new Set(["artifactId", "artifactType", "artifactDigest"]), "Invalid G2 artifact reference");
    return {
      artifactId: requiredOpaque(artifact.artifactId, "artifactId"),
      artifactType: requiredIdentifier(artifact.artifactType, "artifactType"),
      artifactDigest: requiredDigest(artifact.artifactDigest, "artifactDigest"),
    };
  });
  return {
    schemaVersion: 1,
    workspaceId: requiredIdentifier(value.workspaceId, "workspaceId"),
    sessionId: requiredIdentifier(value.sessionId, "sessionId"),
    goalVersionId: requiredIdentifier(value.goalVersionId, "goalVersionId"),
    planVersionId: requiredIdentifier(value.planVersionId, "planVersionId"),
    executionRunId: requiredIdentifier(value.executionRunId, "executionRunId"),
    repositoryBindingId: requiredIdentifier(value.repositoryBindingId, "repositoryBindingId"),
    criterionId: requiredIdentifier(value.criterionId, "criterionId"),
    subjectDigest: requiredDigest(value.subjectDigest, "subjectDigest"),
    producedAt: requiredTimestamp(value.producedAt, "producedAt"),
    verifierId: requiredOpaque(value.verifierId, "verifierId"),
    verifierVersion: requiredIdentifier(value.verifierVersion, "verifierVersion"),
    evidenceType: requiredIdentifier(value.evidenceType, "evidenceType"),
    payloadDigest: requiredDigest(value.payloadDigest, "payloadDigest"),
    artifactRefs,
    authorityRevision: requiredRevision(value.authorityRevision, "authorityRevision"),
    idempotencyKey: requiredOpaque(value.idempotencyKey, "idempotencyKey"),
  };
}

export function redactCommandMetadata(input: { executable: string; args: readonly string[] }): EvidenceCommandMetadata {
  if (typeof input.executable !== "string" || input.executable.length === 0 || input.executable.length > 256 || /[\u0000-\u001f\u007f]/.test(input.executable) || SECRET_KEY.test(input.executable) || input.args.some((arg) => typeof arg !== "string" || arg.length > 256 || SECRET_KEY.test(arg))) throw new Error("Unsafe command metadata");
  return { executable: input.executable, args: [...input.args], redacted: true };
}

export function parseEvidenceEnvelope(input: unknown): EvidenceEnvelope {
  if (!isRecord(input)) throw new Error("Invalid bridge evidence envelope");
  assertKnownKeys(input, EVIDENCE_KEYS, "Invalid bridge evidence envelope");
  if (input.contractVersion !== EXECUTION_COMPANION_BRIDGE_CONTRACT_VERSION || input.messageType !== "evidence.envelope") throw new Error("Unsupported bridge evidence version or type");
  if (!isRecord(input.commandMetadata)) throw new Error("Invalid bridge evidence command metadata");
  assertKnownKeys(input.commandMetadata, new Set(["executable", "args", "redacted"]), "Invalid bridge command metadata");
  if (input.commandMetadata.redacted !== true) throw new Error("Bridge command metadata must be redacted");
  if (!Array.isArray(input.commandMetadata.args)) throw new Error("Invalid bridge command metadata args");
  const commandMetadata = redactCommandMetadata({ executable: input.commandMetadata.executable as string, args: input.commandMetadata.args as string[] });
  if (typeof input.byteLength !== "number" || !Number.isSafeInteger(input.byteLength) || input.byteLength < 0) throw new Error("Invalid bridge evidence byte length");
  if (input.exitCode !== null && (typeof input.exitCode !== "number" || !Number.isInteger(input.exitCode))) throw new Error("Invalid bridge evidence exit code");
  if (typeof input.kind !== "string" || !IDENTIFIER.test(input.kind)) throw new Error("Invalid bridge evidence kind");
  if (typeof input.connectorVisible !== "boolean") throw new Error("Invalid bridge connector visibility");
  if (typeof input.verificationStatus !== "string" || !(["UNVERIFIED", "VERIFIED", "REJECTED"] as const).includes(input.verificationStatus as EvidenceVerificationStatus)) throw new Error("Invalid bridge verification status");
  if (!Array.isArray(input.verifierIds) || input.verifierIds.some((value) => typeof value !== "string" || !IDENTIFIER.test(value))) throw new Error("Invalid bridge verifier IDs");
  return {
    contractVersion: EXECUTION_COMPANION_BRIDGE_CONTRACT_VERSION,
    messageType: "evidence.envelope",
    evidenceId: requiredOpaque(input.evidenceId, "evidenceId"),
    correlationId: requiredOpaque(input.correlationId, "correlationId"),
    executionRunId: requiredIdentifier(input.executionRunId, "executionRunId"),
    kind: input.kind,
    relativePath: parsePath(input.relativePath, "relativePath"),
    sha256: requiredDigest(input.sha256, "sha256"),
    byteLength: input.byteLength,
    capturedAt: requiredTimestamp(input.capturedAt, "capturedAt"),
    commandMetadata,
    g2Reference: parseG2EvidenceReference(input.g2Reference),
    exitCode: input.exitCode as number | null,
    baselineDigest: requiredDigest(input.baselineDigest, "baselineDigest"),
    canonicalHead: requiredHeadDigest(input.canonicalHead, "canonicalHead"),
    connectorVisible: input.connectorVisible,
    verificationStatus: input.verificationStatus as EvidenceVerificationStatus,
    verifierIds: input.verifierIds as string[],
  };
}

const LEASE_KEYS = new Set(["contractVersion", "messageType", "leaseId", "ownerId", "repositoryBindingId", "executionRunId", "scopeDigest", "expectedHead", "allowedRelativePaths", "issuedAt", "expiresAt", "renewBy", "epoch", "fencingToken"]);

export function parseWriterLease(input: unknown): WriterLease {
  if (!isRecord(input)) throw new Error("Invalid bridge writer lease");
  assertKnownKeys(input, LEASE_KEYS, "Invalid bridge writer lease");
  if (input.contractVersion !== EXECUTION_COMPANION_BRIDGE_CONTRACT_VERSION || input.messageType !== "writer.lease") throw new Error("Unsupported bridge lease version or type");
  const issuedAt = requiredTimestamp(input.issuedAt, "issuedAt");
  const expiresAt = requiredTimestamp(input.expiresAt, "expiresAt");
  const renewBy = requiredTimestamp(input.renewBy, "renewBy");
  if (Date.parse(expiresAt) <= Date.parse(issuedAt) || Date.parse(renewBy) < Date.parse(issuedAt) || Date.parse(renewBy) > Date.parse(expiresAt)) throw new Error("Invalid bridge lease time window");
  return {
    contractVersion: EXECUTION_COMPANION_BRIDGE_CONTRACT_VERSION,
    messageType: "writer.lease",
    leaseId: requiredOpaque(input.leaseId, "leaseId"),
    ownerId: requiredOpaque(input.ownerId, "ownerId"),
    repositoryBindingId: requiredIdentifier(input.repositoryBindingId, "repositoryBindingId"),
    executionRunId: requiredIdentifier(input.executionRunId, "executionRunId"),
    scopeDigest: requiredDigest(input.scopeDigest, "scopeDigest"),
    expectedHead: requiredHeadDigest(input.expectedHead, "expectedHead"),
    allowedRelativePaths: parsePaths(input.allowedRelativePaths, "allowedRelativePaths"),
    issuedAt,
    expiresAt,
    renewBy,
    epoch: requiredRevision(input.epoch, "epoch"),
    fencingToken: requiredRevision(input.fencingToken, "fencingToken"),
  };
}

const EXECUTION_ADMISSION_BINDING_KEYS = new Set([
  "contractVersion", "messageType", "requestId", "ownerBindingId", "organizationId", "workspaceId",
  "sessionId", "deviceId", "repositoryId", "goalId", "goalVersionId", "repositoryBindingId",
  "authorityRevision", "scopeApprovalId", "engineeringExecutionJobId", "recoveryRequired", "recoveryRequestedPaths", "writerLease",
]);

/** Strictly parses the separate execution authority handoff from Desktop. */
export function parseExecutionAdmissionBinding(input: unknown, now = Date.now()): ExecutionAdmissionBinding {
  if (!isRecord(input)) throw new Error("Invalid execution admission binding");
  assertKnownKeys(input, EXECUTION_ADMISSION_BINDING_KEYS, "Invalid execution admission binding");
  if (input.contractVersion !== EXECUTION_COMPANION_BRIDGE_CONTRACT_VERSION || input.messageType !== "execution.admission.binding") {
    throw new Error("Unsupported execution admission binding version or type");
  }
  const recoveryRequired = input.recoveryRequired === true;
  if (input.recoveryRequired !== undefined && input.recoveryRequired !== true) {
    throw new Error("Invalid execution admission recovery flag");
  }
  if (recoveryRequired !== (input.recoveryRequestedPaths !== undefined)
    || (recoveryRequired && input.engineeringExecutionJobId === undefined)) {
    throw new Error("Execution admission recovery scope is incomplete");
  }
  const recoveryRequestedPaths = recoveryRequired ? parsePaths(input.recoveryRequestedPaths, "recoveryRequestedPaths") : undefined;
  if (recoveryRequestedPaths && (recoveryRequestedPaths.length === 0
    || JSON.stringify(recoveryRequestedPaths) !== JSON.stringify([...recoveryRequestedPaths].sort()))) {
    throw new Error("Execution admission recovery paths are empty or unordered");
  }
  const writerLease = parseWriterLease(input.writerLease);
  const binding: ExecutionAdmissionBinding = {
    contractVersion: EXECUTION_COMPANION_BRIDGE_CONTRACT_VERSION,
    messageType: "execution.admission.binding",
    requestId: requiredIdentifier(input.requestId, "requestId"),
    ownerBindingId: requiredOpaque(input.ownerBindingId, "ownerBindingId"),
    organizationId: requiredIdentifier(input.organizationId, "organizationId"),
    workspaceId: requiredIdentifier(input.workspaceId, "workspaceId"),
    sessionId: requiredIdentifier(input.sessionId, "sessionId"),
    deviceId: requiredIdentifier(input.deviceId, "deviceId"),
    repositoryId: requiredIdentifier(input.repositoryId, "repositoryId"),
    goalId: requiredIdentifier(input.goalId, "goalId"),
    goalVersionId: requiredIdentifier(input.goalVersionId, "goalVersionId"),
    repositoryBindingId: requiredIdentifier(input.repositoryBindingId, "repositoryBindingId"),
    authorityRevision: requiredRevision(input.authorityRevision, "authorityRevision"),
    scopeApprovalId: requiredIdentifier(input.scopeApprovalId, "scopeApprovalId"),
    ...(input.engineeringExecutionJobId === undefined
      ? {}
      : { engineeringExecutionJobId: requiredIdentifier(input.engineeringExecutionJobId, "engineeringExecutionJobId") }),
    ...(recoveryRequired ? { recoveryRequired: true as const, recoveryRequestedPaths } : {}),
    writerLease,
  };
  if (writerLease.ownerId !== binding.deviceId
    || writerLease.repositoryBindingId !== binding.repositoryBindingId) {
    throw new Error("Execution admission binding does not match its active WriterLease");
  }
  if (recoveryRequestedPaths?.some(requested => !writerLease.allowedRelativePaths.some(allowed => isRelativePathWithinAllowedPath(requested, allowed)))) {
    throw new Error("Execution admission recovery scope exceeds its WriterLease");
  }
  if (Date.parse(writerLease.expiresAt) <= now) throw new Error("Execution admission binding WriterLease expired");
  assertLeaseUsable(writerLease, now);
  return binding;
}

export function assertLeaseUsable(lease: WriterLease, now = Date.now(), fencingToken = lease.fencingToken): void {
  if (now < Date.parse(lease.issuedAt) - BRIDGE_CLOCK_SKEW_MS) throw new Error("Writer lease is not active yet");
  if (now >= Date.parse(lease.expiresAt)) throw new Error("Writer lease expired");
  if (fencingToken !== lease.fencingToken) throw new Error("Writer lease fencing token is stale");
}

const HELLO_KEYS = new Set(["contractVersion", "messageType", "nodeId", "role", "supportedVersions", "features", "requiredFeatures", "issuedAt", "expiresAt"]);
const ROLES = new Set(["PLANLOOP_CONTROL_PLANE", "EXECUTION_COMPANION", "CODEX_APP_SERVER_ADAPTER"]);

const OWNER_BINDING_KEYS = new Set([
  "contractVersion", "messageType", "bindingId", "ownerRole", "organizationId", "workspaceId", "sessionId", "deviceId",
  "repositoryId", "goalId", "goalVersionId", "goalRepoBindingId", "expectedHead", "authorityRevision", "writerLeaseId",
  "writerEpoch", "writerFencingToken", "capabilityReferences", "issuedAt", "expiresAt",
]);
const OWNER_CAPABILITY_KEYS = new Set(["workContextReader", "writerAdmission", "runtimeChannels", "materialAuthorization"]);

export function parseCompanionOwnerBinding(input: unknown, now?: number): CompanionOwnerBinding {
  if (!isRecord(input)) throw new Error("Invalid Companion owner binding");
  assertKnownKeys(input, OWNER_BINDING_KEYS, "Invalid Companion owner binding");
  if (input.contractVersion !== EXECUTION_COMPANION_BRIDGE_CONTRACT_VERSION || input.messageType !== "owner.binding") {
    throw new Error("Unsupported Companion owner binding version or type");
  }
  if (input.ownerRole !== "DESKTOP_AUTHENTICATED_CLOUD_OWNER") throw new Error("Invalid Companion owner binding role");
  const capabilities = input.capabilityReferences;
  if (!isRecord(capabilities)) throw new Error("Invalid Companion owner capability references");
  assertKnownKeys(capabilities, OWNER_CAPABILITY_KEYS, "Invalid Companion owner capability references");
  if (capabilities.workContextReader !== "cloud.work-context.reader"
    || capabilities.writerAdmission !== "cloud.writer.admission"
    || capabilities.runtimeChannels !== "cloud.trusted-runtime.channels"
    || capabilities.materialAuthorization !== "cloud.material-authorization") {
    throw new Error("Unsupported Companion owner capability reference");
  }
  const issuedAt = requiredTimestamp(input.issuedAt, "issuedAt");
  const expiresAt = requiredTimestamp(input.expiresAt, "expiresAt");
  if (Date.parse(expiresAt) <= Date.parse(issuedAt)) throw new Error("Companion owner binding expiry is invalid");
  if (now !== undefined && Date.parse(expiresAt) <= now) throw new Error("Companion owner binding expired");
  const authorityRevision = requiredRevision(input.authorityRevision, "authorityRevision");
  const writerEpoch = requiredRevision(input.writerEpoch, "writerEpoch");
  const writerFencingToken = requiredRevision(input.writerFencingToken, "writerFencingToken");
  return {
    contractVersion: EXECUTION_COMPANION_BRIDGE_CONTRACT_VERSION,
    messageType: "owner.binding",
    bindingId: requiredOpaque(input.bindingId, "bindingId"),
    ownerRole: "DESKTOP_AUTHENTICATED_CLOUD_OWNER",
    organizationId: requiredIdentifier(input.organizationId, "organizationId"),
    workspaceId: requiredIdentifier(input.workspaceId, "workspaceId"),
    sessionId: requiredIdentifier(input.sessionId, "sessionId"),
    deviceId: requiredIdentifier(input.deviceId, "deviceId"),
    repositoryId: requiredIdentifier(input.repositoryId, "repositoryId"),
    goalId: requiredIdentifier(input.goalId, "goalId"),
    goalVersionId: requiredIdentifier(input.goalVersionId, "goalVersionId"),
    goalRepoBindingId: requiredIdentifier(input.goalRepoBindingId, "goalRepoBindingId"),
    expectedHead: requiredHeadDigest(input.expectedHead, "expectedHead"),
    authorityRevision,
    writerLeaseId: requiredOpaque(input.writerLeaseId, "writerLeaseId"),
    writerEpoch,
    writerFencingToken,
    capabilityReferences: {
      workContextReader: "cloud.work-context.reader",
      writerAdmission: "cloud.writer.admission",
      runtimeChannels: "cloud.trusted-runtime.channels",
      materialAuthorization: "cloud.material-authorization",
    },
    issuedAt,
    expiresAt,
  };
}

export function parseCapabilityHello(input: unknown): CapabilityHello {
  if (!isRecord(input)) throw new Error("Invalid bridge capability hello");
  assertKnownKeys(input, HELLO_KEYS, "Invalid bridge capability hello");
  if (input.contractVersion !== EXECUTION_COMPANION_BRIDGE_CONTRACT_VERSION || input.messageType !== "capability.hello") throw new Error("Unsupported bridge capability version or type");
  if (typeof input.role !== "string" || !ROLES.has(input.role)) throw new Error("Invalid bridge capability role");
  if (!Array.isArray(input.supportedVersions) || input.supportedVersions.length === 0
    || input.supportedVersions.some((version) => !SUPPORTED_EXECUTION_COMPANION_BRIDGE_VERSIONS.includes(version as 1 | 2))
    || new Set(input.supportedVersions).size !== input.supportedVersions.length) {
    throw new Error("Unsupported bridge capability version");
  }
  const issuedAt = requiredTimestamp(input.issuedAt, "issuedAt");
  const expiresAt = requiredTimestamp(input.expiresAt, "expiresAt");
  if (Date.parse(expiresAt) < Date.parse(issuedAt)) throw new Error("Invalid bridge capability expiry");
  return {
    contractVersion: EXECUTION_COMPANION_BRIDGE_CONTRACT_VERSION,
    messageType: "capability.hello",
    nodeId: requiredOpaque(input.nodeId, "nodeId"),
    role: input.role as CapabilityHello["role"],
    supportedVersions: [...input.supportedVersions] as number[],
    features: parseFeatures(input.features, "features"),
    requiredFeatures: parseFeatures(input.requiredFeatures, "requiredFeatures"),
    issuedAt,
    expiresAt,
  };
}

export function negotiateCapabilities(local: CapabilityHello, peer: CapabilityHello, now = Date.now()): CapabilityNegotiation {
  if (Date.parse(local.expiresAt) <= now) throw new Error("Local capability hello expired");
  if (Date.parse(peer.expiresAt) <= now) throw new Error("Peer capability hello expired");
  if (!peer.supportedVersions.includes(EXECUTION_COMPANION_BRIDGE_CONTRACT_VERSION) || !local.supportedVersions.includes(EXECUTION_COMPANION_BRIDGE_CONTRACT_VERSION)) throw new Error("No compatible bridge contract version");
  const acceptedFeatures = peer.features.filter((feature) => local.features.includes(feature));
  const missing = [...peer.requiredFeatures, ...local.requiredFeatures].filter((feature, index, all) => all.indexOf(feature) === index && !acceptedFeatures.includes(feature));
  if (missing.length > 0) throw new Error(`Required bridge capability unavailable: ${missing.join(",")}`);
  const expiresAt = new Date(Math.min(Date.parse(local.expiresAt), Date.parse(peer.expiresAt))).toISOString();
  return { contractVersion: EXECUTION_COMPANION_BRIDGE_CONTRACT_VERSION, peerNodeId: peer.nodeId, acceptedFeatures, expiresAt };
}

const BINDING_KEYS = new Set(["contractVersion", "messageType", "bindingId", "provider", "threadId", "executionRunId", "repositoryBindingId", "expectedHead", "authorityRevision", "lastEventSequence", "resumeCursor", "boundAt", "expiresAt", "bindingDigest"]);

export function parseThreadBinding(input: unknown): ThreadBinding {
  if (!isRecord(input)) throw new Error("Invalid bridge thread binding");
  assertKnownKeys(input, BINDING_KEYS, "Invalid bridge thread binding");
  if (input.contractVersion !== EXECUTION_COMPANION_BRIDGE_CONTRACT_VERSION || input.messageType !== "thread.binding" || input.provider !== "codex-app-server") throw new Error("Unsupported bridge thread binding");
  const boundAt = requiredTimestamp(input.boundAt, "boundAt");
  const expiresAt = requiredTimestamp(input.expiresAt, "expiresAt");
  if (Date.parse(expiresAt) <= Date.parse(boundAt)) throw new Error("Invalid bridge thread binding expiry");
  return {
    contractVersion: EXECUTION_COMPANION_BRIDGE_CONTRACT_VERSION,
    messageType: "thread.binding",
    bindingId: requiredOpaque(input.bindingId, "bindingId"),
    provider: "codex-app-server",
    threadId: requiredOpaque(input.threadId, "threadId"),
    executionRunId: requiredIdentifier(input.executionRunId, "executionRunId"),
    repositoryBindingId: requiredIdentifier(input.repositoryBindingId, "repositoryBindingId"),
    expectedHead: requiredHeadDigest(input.expectedHead, "expectedHead"),
    authorityRevision: requiredRevision(input.authorityRevision, "authorityRevision"),
    lastEventSequence: requiredSequence(input.lastEventSequence, "lastEventSequence"),
    resumeCursor: requiredSequence(input.resumeCursor, "resumeCursor"),
    boundAt,
    expiresAt,
    bindingDigest: requiredDigest(input.bindingDigest, "bindingDigest"),
  };
}

const RESUME_KEYS = new Set(["contractVersion", "messageType", "messageId", "correlationId", "bindingId", "idempotencyKey", "executionRunId", "repositoryBindingId", "expectedHead", "authorityRevision", "lastEventSequence", "expiresAt", "requestedAt"]);

export function parseThreadResumeRequest(input: unknown): ThreadResumeRequest {
  if (!isRecord(input)) throw new Error("Invalid bridge thread resume request");
  assertKnownKeys(input, RESUME_KEYS, "Invalid bridge thread resume request");
  if (input.contractVersion !== EXECUTION_COMPANION_BRIDGE_CONTRACT_VERSION || input.messageType !== "thread.resume") throw new Error("Unsupported bridge thread resume");
  return {
    contractVersion: EXECUTION_COMPANION_BRIDGE_CONTRACT_VERSION,
    messageType: "thread.resume",
    messageId: requiredOpaque(input.messageId, "messageId"),
    correlationId: requiredOpaque(input.correlationId, "correlationId"),
    bindingId: requiredOpaque(input.bindingId, "bindingId"),
    idempotencyKey: requiredOpaque(input.idempotencyKey, "idempotencyKey"),
    executionRunId: requiredIdentifier(input.executionRunId, "executionRunId"),
    repositoryBindingId: requiredIdentifier(input.repositoryBindingId, "repositoryBindingId"),
    expectedHead: requiredHeadDigest(input.expectedHead, "expectedHead"),
    authorityRevision: requiredRevision(input.authorityRevision, "authorityRevision"),
    lastEventSequence: requiredSequence(input.lastEventSequence, "lastEventSequence"),
    expiresAt: requiredTimestamp(input.expiresAt, "expiresAt"),
    requestedAt: requiredTimestamp(input.requestedAt, "requestedAt"),
  };
}

export function assertThreadResume(binding: ThreadBinding, request: ThreadResumeRequest, now = Date.now()): void {
  if (Date.parse(binding.expiresAt) <= now) throw new Error("Thread binding expired");
  if (Date.parse(request.expiresAt) <= now || Date.parse(request.expiresAt) < Date.parse(request.requestedAt)) throw new Error("Thread resume request expired");
  if (binding.bindingId !== request.bindingId || binding.executionRunId !== request.executionRunId || binding.repositoryBindingId !== request.repositoryBindingId) throw new Error("Thread binding identity mismatch");
  if (binding.expectedHead !== request.expectedHead || binding.authorityRevision !== request.authorityRevision) throw new Error("Thread binding authority mismatch");
  if (request.lastEventSequence !== binding.lastEventSequence) throw new Error("Thread resume sequence cursor mismatch");
}

function stableValue(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(stableValue);
  if (isRecord(value)) return Object.fromEntries(Object.keys(value).sort().map((key) => [key, stableValue(value[key])]));
  return value;
}

export function computePayloadDigest(value: unknown): string {
  const canonical = JSON.stringify(stableValue(value));
  return createHash("sha256").update(canonicalContractBytes("EXECUTION_COMPANION_BRIDGE", [["payload", canonical]])).digest("hex");
}

/** Digest the parsed envelope fields, excluding the caller-supplied payloadDigest. */
export function computeExecutionEventEnvelopeDigest(event: ExecutionEventEnvelope): string {
  const { payloadDigest: _payloadDigest, ...canonicalEnvelope } = event;
  return computePayloadDigest(canonicalEnvelope);
}

/** Digest the identity-bearing evidence fields for replay comparison. */
export function computeEvidenceIdentityDigest(evidence: EvidenceEnvelope): string {
  return computePayloadDigest({
    evidenceId: evidence.evidenceId,
    correlationId: evidence.correlationId,
    executionRunId: evidence.executionRunId,
    kind: evidence.kind,
    relativePath: evidence.relativePath,
    sha256: evidence.sha256,
    byteLength: evidence.byteLength,
    capturedAt: evidence.capturedAt,
    g2Reference: evidence.g2Reference,
    exitCode: evidence.exitCode,
    baselineDigest: evidence.baselineDigest,
    canonicalHead: evidence.canonicalHead,
    connectorVisible: evidence.connectorVisible,
    verificationStatus: evidence.verificationStatus,
    verifierIds: evidence.verifierIds,
  });
}

export function redactSafeError(error: SafeError): SafeError {
  const safeMessage = error.message.replace(/(?:authorization|token|cookie|password|secret|private.?key|credential)\s*[:=]\s*[^\s,;]+/gi, "[REDACTED]");
  return { ...error, message: safeMessage.slice(0, 512) };
}

export function assertNoArbitraryShell(value: unknown): void {
  if (Array.isArray(value)) {
    for (const item of value) assertNoArbitraryShell(item);
    return;
  }
  if (!isRecord(value)) return;
  for (const key of Object.keys(value)) {
    if (key === "shell" || key === "command" || key === "script" || key === "argv") throw new Error("Arbitrary shell execution is not part of the bridge contract");
    if (SECRET_KEY.test(key)) throw new Error("Secrets are not part of the bridge contract");
    assertNoArbitraryShell(value[key]);
  }
}
