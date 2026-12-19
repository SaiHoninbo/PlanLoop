import { createHash } from "node:crypto";
import {
  GOAL_LIFECYCLE_STATUSES,
  GOAL_RUNTIME_DISPOSITIONS,
  PROVIDER_GOAL_STATES,
  canonicalGoalVersionBytes,
  engineeringIntentDigest,
  parseGoalContractPayloadByVersion,
  parseEngineeringIntentByVersion,
  parseEngineeringIntentBootstrap,
  type GoalLifecycleStatus,
  type GoalRuntimeDisposition,
  type ProviderGoalState,
  type EngineeringIntentPayload,
  type EngineeringIntentBootstrapContext,
  type ManagedRepositoryTool,
  type VersionedGoalContractPayload,
} from "@planloop/shared-contracts";
import * as z from "zod";
import {
  assertExecutionRecoveryReadbackIdentity,
  executionRecoveryDiagnosticSchema,
  executionRecoveryReadbackSchema,
  projectExecutionRecoveryDiagnostic,
  type ExecutionRecoveryDiagnostic,
  type ExecutionRecoveryReadback,
  type ExecutionRecoveryReadbackInput,
} from "./executionRecoveryReadback.js";

const MAX_BEARER_BYTES = 8_192;
const DEFAULT_TIMEOUT_MS = 5_000;
const DEFAULT_MAX_RESPONSE_BYTES = 512 * 1024;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/iu;
const INTENT_ID = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/u;
const DIGEST = /^[a-f0-9]{64}$/iu;
const MANAGED_REPOSITORY_DIAGNOSTIC_CODES = [
  "MANAGED_REPOSITORY_TOOL_INVALID",
  "MANAGED_REPOSITORY_SESSION_UNAVAILABLE",
  "MEMBERSHIP_DEVICE_BINDING_INVALID",
  "MANAGED_REPOSITORY_AUTHORITY_STALE",
  "REPOSITORY_ALIAS_NOT_FOUND",
  "REPOSITORY_ALIAS_AMBIGUOUS",
  "MANAGED_REPOSITORY_TRANSPORT_UNAVAILABLE",
  "MANAGED_REPOSITORY_READ_DENIED",
  "MANAGED_REPOSITORY_DIAGNOSTIC_UNAVAILABLE",
  "MANAGED_REPOSITORY_CAPABILITY_REVOKE_FAILED",
  "CAPABILITY_STALE",
  "ATTESTATION_STALE",
  "GOAL_TERMINAL",
  "FRESH_PROVIDER_ACTIVE_READBACK_REQUIRED",
] as const;
const MANAGED_REPOSITORY_FAILURE_STAGES = [
  "SESSION_SELECTION",
  "AUTHORITY_BINDING",
  "REPOSITORY_ALIAS",
  "MANAGED_TUNNEL",
  "CAPABILITY_POLICY",
  "PRE_DISPATCH_RECHECK",
  "ROUTE_UNEXPECTED",
  "CAPABILITY_CLEANUP",
] as const;
const MANAGED_REPOSITORY_DIAGNOSTIC_HTTP_STATUS: Record<(typeof MANAGED_REPOSITORY_DIAGNOSTIC_CODES)[number], number> = {
  MANAGED_REPOSITORY_TOOL_INVALID: 400,
  MANAGED_REPOSITORY_SESSION_UNAVAILABLE: 409,
  MEMBERSHIP_DEVICE_BINDING_INVALID: 403,
  MANAGED_REPOSITORY_AUTHORITY_STALE: 409,
  REPOSITORY_ALIAS_NOT_FOUND: 404,
  REPOSITORY_ALIAS_AMBIGUOUS: 409,
  MANAGED_REPOSITORY_TRANSPORT_UNAVAILABLE: 503,
  MANAGED_REPOSITORY_READ_DENIED: 403,
  MANAGED_REPOSITORY_DIAGNOSTIC_UNAVAILABLE: 503,
  MANAGED_REPOSITORY_CAPABILITY_REVOKE_FAILED: 503,
  CAPABILITY_STALE: 401,
  ATTESTATION_STALE: 409,
  GOAL_TERMINAL: 409,
  FRESH_PROVIDER_ACTIVE_READBACK_REQUIRED: 409,
};
const managedRepositoryAdmissionFailureCodeSchema = z.enum([
  "MANAGED_REPOSITORY_TOOL_INVALID",
  "MANAGED_REPOSITORY_SESSION_UNAVAILABLE",
  "MEMBERSHIP_DEVICE_BINDING_INVALID",
  "MANAGED_REPOSITORY_AUTHORITY_STALE",
  "REPOSITORY_ALIAS_NOT_FOUND",
  "REPOSITORY_ALIAS_AMBIGUOUS",
  "MANAGED_REPOSITORY_TRANSPORT_UNAVAILABLE",
  "MANAGED_REPOSITORY_READ_DENIED",
  "MANAGED_REPOSITORY_DIAGNOSTIC_UNAVAILABLE",
  "MANAGED_REPOSITORY_CAPABILITY_REVOKE_FAILED",
  "CAPABILITY_STALE",
  "ATTESTATION_STALE",
  "GOAL_TERMINAL",
  "FRESH_PROVIDER_ACTIVE_READBACK_REQUIRED",
]);
const managedRepositoryCheckStatusSchema = z.enum(["CONFIRMED", "FAILED", "NOT_PROVEN"]);
const sessionSelectionCheckSchema = z.discriminatedUnion("status", [
  z.object({ status: z.literal("CONFIRMED"), candidateCount: z.literal(1) }).strict(),
  z.object({ status: z.literal("FAILED"), candidateCount: z.union([z.literal(0), z.literal(1), z.literal(2)]) }).strict(),
  z.object({ status: z.literal("NOT_PROVEN"), candidateCount: z.literal(0) }).strict(),
]);
const goalRepoBindingCheckSchema = z.discriminatedUnion("status", [
  z.object({ status: z.literal("CONFIRMED"), consistent: z.literal(true) }).strict(),
  z.object({ status: z.literal("FAILED"), consistent: z.literal(false) }).strict(),
  z.object({ status: z.literal("NOT_PROVEN"), consistent: z.null() }).strict(),
]);
const formalGoalAuthorityCheckSchema = z.discriminatedUnion("status", [
  z.object({ status: z.literal("CONFIRMED") }).strict(),
  z.object({ status: z.literal("FAILED"), failureCode: z.enum(["ATTESTATION_STALE", "GOAL_TERMINAL", "FRESH_PROVIDER_ACTIVE_READBACK_REQUIRED"]) }).strict(),
  z.object({ status: z.literal("NOT_PROVEN") }).strict(),
]);
const deviceLeaseCheckSchema = z.discriminatedUnion("status", [
  z.object({ status: z.literal("CONFIRMED"), active: z.literal(true) }).strict(),
  z.object({ status: z.literal("FAILED"), active: z.literal(false) }).strict(),
  z.object({ status: z.literal("NOT_PROVEN"), active: z.null() }).strict(),
]);
const endpointRegistrationCheckSchema = z.discriminatedUnion("status", [
  z.object({ status: z.literal("CONFIRMED"), active: z.literal(true), unique: z.literal(true) }).strict(),
  z.object({ status: z.literal("FAILED"), active: z.literal(false), unique: z.union([z.literal(true), z.null()]) }).strict(),
  z.object({ status: z.literal("NOT_PROVEN"), active: z.null(), unique: z.null() }).strict(),
]);
const repositoryAliasCheckSchema = z.object({
  status: managedRepositoryCheckStatusSchema,
  unique: z.boolean().nullable(),
  matchesBoundRepository: z.boolean().nullable(),
}).strict().refine(value => value.status === "CONFIRMED"
  ? value.unique === true && value.matchesBoundRepository === true
  : value.status === "NOT_PROVEN"
    ? value.unique === null && value.matchesBoundRepository === null
    : (value.unique === false && (value.matchesBoundRepository === false || value.matchesBoundRepository === null))
      || (value.unique === true && value.matchesBoundRepository === false));
const requestScopeCheckSchema = z.discriminatedUnion("status", [
  z.object({ status: z.literal("CONFIRMED"), callerMembershipMatchesSession: z.literal(true) }).strict(),
  z.object({ status: z.literal("FAILED"), callerMembershipMatchesSession: z.literal(false) }).strict(),
  z.object({ status: z.literal("NOT_PROVEN"), callerMembershipMatchesSession: z.null() }).strict(),
]);
const managedTunnelBindingCheckSchema = z.object({
  status: managedRepositoryCheckStatusSchema,
  active: z.boolean().nullable(),
  hostnameMatches: z.boolean().nullable(),
}).strict().refine(value => value.status === "CONFIRMED"
  ? value.active === true && value.hostnameMatches === true
  : value.status === "NOT_PROVEN"
    ? value.active === null && value.hostnameMatches === null
    : value.active !== null && value.hostnameMatches !== null && !(value.active && value.hostnameMatches));
const effectiveCapabilityPolicyCheckSchema = z.discriminatedUnion("status", [
  z.object({ status: z.literal("CONFIRMED"), localRepoReadonlyAllowed: z.literal(true) }).strict(),
  z.object({ status: z.literal("FAILED"), localRepoReadonlyAllowed: z.literal(false) }).strict(),
  z.object({ status: z.literal("NOT_PROVEN"), localRepoReadonlyAllowed: z.null() }).strict(),
]);
const revisionMatchCheckSchema = z.discriminatedUnion("status", [
  z.object({ status: z.literal("CONFIRMED"), locationRegistryAuthorityMatch: z.literal(true) }).strict(),
  z.object({ status: z.literal("FAILED"), locationRegistryAuthorityMatch: z.literal(false) }).strict(),
  z.object({ status: z.literal("NOT_PROVEN"), locationRegistryAuthorityMatch: z.null() }).strict(),
]);
export const managedRepositoryAdmissionReadbackSchema = z.object({
  authority: z.literal("NOT_PROVEN"),
  source: z.literal("cloud_control_plane"),
  requestId: z.string().uuid(),
  observedAt: z.string().datetime({ offset: true }),
  executionAuthority: z.literal(false),
  requestScope: requestScopeCheckSchema,
  checks: z.object({
    sessionSelection: sessionSelectionCheckSchema,
    goalRepoBinding: goalRepoBindingCheckSchema,
    formalGoalAuthority: formalGoalAuthorityCheckSchema,
    deviceLease: deviceLeaseCheckSchema,
    endpointRegistration: endpointRegistrationCheckSchema,
    repositoryAlias: repositoryAliasCheckSchema,
    revisions: revisionMatchCheckSchema,
    managedTunnelBinding: managedTunnelBindingCheckSchema,
    effectiveCapabilityPolicy: effectiveCapabilityPolicyCheckSchema,
    dispatchRecheck: z.object({ status: z.literal("NOT_PROVEN"), reason: z.literal("NO_CAPABILITY_ISSUED_BY_DIAGNOSTIC") }).strict(),
  }).strict(),
  failureCode: managedRepositoryAdmissionFailureCodeSchema.optional(),
}).strict();
const managedRepositoryAdmissionEnvelopeSchema = z.object({
  managedRepositoryAdmission: managedRepositoryAdmissionReadbackSchema,
}).passthrough();
const managedRepositoryFailureDiagnosticSchema = z.object({
  requestId: z.string().uuid(),
  failureStage: z.enum(MANAGED_REPOSITORY_FAILURE_STAGES),
  httpStatus: z.number().int().min(400).max(599),
}).strip();
const managedRepositoryErrorResponseSchema = z.object({
  error: z.enum(MANAGED_REPOSITORY_DIAGNOSTIC_CODES),
  diagnostic: managedRepositoryFailureDiagnosticSchema,
}).strip();

export type ManagedRepositoryDiagnosticCode = (typeof MANAGED_REPOSITORY_DIAGNOSTIC_CODES)[number];
export type ManagedRepositoryFailureStage = (typeof MANAGED_REPOSITORY_FAILURE_STAGES)[number];
export interface ManagedRepositoryFailureDiagnostic {
  requestId: string;
  failureStage: ManagedRepositoryFailureStage;
  httpStatus: number;
}
export type ManagedRepositoryAdmissionReadback = z.infer<typeof managedRepositoryAdmissionReadbackSchema>;

async function readManagedRepositoryFailureDiagnostic(response: Response, maxBytes: number): Promise<{
  code: ManagedRepositoryDiagnosticCode;
  diagnostic: ManagedRepositoryFailureDiagnostic;
} | undefined> {
  let value: unknown;
  try {
    value = await readBoundedJson(response, maxBytes);
  } catch {
    return undefined;
  }
  const parsed = managedRepositoryErrorResponseSchema.safeParse(value);
  if (!parsed.success || parsed.data.diagnostic.httpStatus !== response.status
      || MANAGED_REPOSITORY_DIAGNOSTIC_HTTP_STATUS[parsed.data.error] !== response.status) return undefined;
  if ((parsed.data.diagnostic.failureStage === "CAPABILITY_CLEANUP") !== (parsed.data.error === "MANAGED_REPOSITORY_CAPABILITY_REVOKE_FAILED")) return undefined;
  return { code: parsed.data.error, diagnostic: parsed.data.diagnostic };
}

const workspaceContextSchema = z.object({
  authority: z.literal("CLOUD_AUTHORITATIVE"),
  source: z.literal("CLOUD_CONTROL_PLANE"),
  workspaces: z.array(z.object({
    organizationId: z.string().regex(UUID),
    workspaceId: z.string().regex(UUID),
    membershipId: z.string().regex(UUID),
    role: z.string().regex(/^.{1,64}$/u),
    displayName: z.string().regex(/^.{1,256}$/u).nullable(),
  })),
  executionAuthorized: z.literal(false),
});

export type EngineeringIntentWorkspaceContext = z.infer<typeof workspaceContextSchema>;

const managedRepositoryToolResult = z.object({
  content: z.array(z.object({ type: z.literal("text"), text: z.string() })),
  structuredContent: z.record(z.string(), z.unknown()).optional(),
  isError: z.boolean().optional(),
}).strict();

const goalLifecycleStatusReadbackSchema = z.object({
  goalId: z.string().regex(UUID),
  workspaceId: z.string().regex(UUID),
  organizationId: z.string().regex(UUID),
  codexGoalId: z.string().max(256).nullable(),
  goalStatus: z.enum(GOAL_LIFECYCLE_STATUSES),
  planloopDisposition: z.enum(GOAL_RUNTIME_DISPOSITIONS).nullable(),
  providerState: z.enum(PROVIDER_GOAL_STATES).nullable(),
}).strip();

export interface EngineeringIntentCreateRequest {
  organizationId: string;
  workspaceId: string;
  payload: unknown;
  payloadDigest: string;
}
export interface EngineeringIntentRevisionAppendRequest {
  intentId: string;
  organizationId: string;
  workspaceId: string;
  expectedCurrentRevision: number;
  payload: unknown;
  payloadDigest: string;
}

export interface GoalLifecycleStatusReadback {
  goalId: string;
  workspaceId: string;
  organizationId: string;
  codexGoalId: string | null;
  goalStatus: GoalLifecycleStatus;
  planloopDisposition: GoalRuntimeDisposition | null;
  providerState: ProviderGoalState | null;
}

const goalAuthorityCurrentReadbackWireSchema = z.object({
  authority: z.literal("CLOUD_AUTHORITATIVE"),
  source: z.literal("cloud_control_plane"),
  goal: z.object({
    goalId: z.string().regex(UUID),
    workspaceId: z.string().regex(UUID),
    organizationId: z.string().regex(UUID),
    codexGoalId: z.string().min(1).max(256),
    planloopDisposition: z.enum(GOAL_RUNTIME_DISPOSITIONS).nullable(),
    providerState: z.enum(PROVIDER_GOAL_STATES).nullable(),
    status: z.string().min(1).max(64),
  }).strict(),
  goalVersion: z.object({
    goalVersionId: z.string().regex(UUID),
    goalVersion: z.number().int().positive(),
    contractDigest: z.string().regex(DIGEST),
    contractSchemaVersion: z.number().int().positive(),
    contractPayload: z.unknown(),
  }).strict(),
  binding: z.object({
    bindingId: z.string().regex(UUID),
    workspaceId: z.string().regex(UUID),
    sessionId: z.string().regex(UUID),
    goalId: z.string().regex(UUID),
    goalVersionId: z.string().regex(UUID),
    goalVersion: z.number().int().positive(),
    legacyActiveGoalRef: z.string().min(1).max(256),
    repositoryId: z.string().regex(UUID),
    canonicalRemoteIdentity: z.string().min(1).max(2_048),
    branch: z.string().min(1).max(255),
    inheritedHead: z.string().regex(/^(?:[a-f0-9]{40}|[a-f0-9]{64})$/iu),
    inheritedStatusDigest: z.string().regex(DIGEST),
    authorityRevision: z.number().int().positive(),
    boundAt: z.string().datetime({ offset: true }),
  }).strict(),
  diagnostics: z.object({
    sessionBinding: z.object({
      bindingPresent: z.boolean(),
      bindingIdMatches: z.boolean().nullable(),
      sessionIdMatches: z.boolean().nullable(),
      repositoryIdMatches: z.boolean().nullable(),
      activeGoalRefMatches: z.boolean().nullable(),
      authorityRevisionMatches: z.boolean().nullable(),
    }).strict(),
    goalVersion: z.object({
      present: z.boolean(),
      goalIdMatches: z.boolean().nullable(),
      versionMatches: z.boolean().nullable(),
      contractDigestMatches: z.boolean().nullable(),
    }).strict(),
    attestation: z.object({
      status: z.enum(["MISSING", "EXPIRED", "CURRENT", "STALE"]),
      observedActive: z.boolean().nullable(),
      expiryValid: z.boolean().nullable(),
      bindingMatches: z.boolean().nullable(),
      sessionMatches: z.boolean().nullable(),
      deviceMatches: z.boolean().nullable(),
      repositoryMatches: z.boolean().nullable(),
      goalVersionMatches: z.boolean().nullable(),
      contractDigestMatches: z.boolean().nullable(),
      providerThreadMatches: z.boolean().nullable(),
      locationRevisionMatches: z.boolean().nullable(),
      pathDigestMatches: z.boolean().nullable(),
      provenanceMatches: z.boolean().nullable(),
    }).strict(),
    locationHistory: z.object({
      currentRevision: z.number().int().positive().nullable(),
      previousRevision: z.number().int().positive().nullable(),
      changedSincePrevious: z.boolean().nullable(),
      pathChangedSinceAttestation: z.boolean().nullable(),
      attestedRevisionMatchesCurrent: z.boolean().nullable(),
      historyAvailable: z.boolean(),
      truncated: z.boolean(),
    }).strict(),
  }).strict(),
}).strict();

const goalAuthorityStoredReadbackSchema = z.object({
  authority: z.literal("NOT_PROVEN"),
  source: z.literal("cloud_control_plane"),
  scope: z.literal("STORED_CURRENT_BINDING_PROJECTION"),
  executionAuthority: z.literal(false),
  bindingAuthority: z.literal("NOT_EVALUATED"),
  reason: z.enum(["STALE_AUTHORITY_REVISION", "REPOSITORY_BINDING_MISMATCH"]),
  organizationId: z.string().regex(UUID),
  workspaceId: z.string().regex(UUID),
  session: z.object({
    sessionId: z.string().regex(UUID),
    status: z.string().min(1).max(64),
    authorityRevision: z.number().int().positive(),
    activeGoalRef: z.string().max(256).nullable(),
  }).strict(),
  binding: z.object({
    bindingId: z.string().regex(UUID),
    goalId: z.string().regex(UUID),
    goalVersionId: z.string().regex(UUID),
    goalVersion: z.number().int().positive(),
    repositoryId: z.string().regex(UUID),
    authorityRevision: z.number().int().positive(),
  }).strict().nullable(),
  diagnostics: goalAuthorityCurrentReadbackWireSchema.shape.diagnostics,
}).strict();

const goalAuthorityCurrentReadbackSummarySchema = z.object({
  authority: goalAuthorityCurrentReadbackWireSchema.shape.authority,
  source: goalAuthorityCurrentReadbackWireSchema.shape.source,
  goal: goalAuthorityCurrentReadbackWireSchema.shape.goal,
  goalVersion: goalAuthorityCurrentReadbackWireSchema.shape.goalVersion.omit({ contractPayload: true }),
  binding: goalAuthorityCurrentReadbackWireSchema.shape.binding,
  diagnostics: goalAuthorityCurrentReadbackWireSchema.shape.diagnostics,
}).strict();

/** JSON-Schema-compatible projection used by MCP; the Cloud parser below
 * remains responsible for validating and stripping the full contract payload.
 */
export const goalAuthorityReadbackOutputSchema = z.union([
  goalAuthorityCurrentReadbackSummarySchema,
  goalAuthorityStoredReadbackSchema,
]);

export const goalAuthorityReadbackSummarySchema = z.union([
  goalAuthorityCurrentReadbackWireSchema.transform(({ goalVersion, ...readback }) => ({
    ...readback,
    goalVersion: {
      goalVersionId: goalVersion.goalVersionId,
      goalVersion: goalVersion.goalVersion,
      contractDigest: goalVersion.contractDigest.toLowerCase(),
      contractSchemaVersion: goalVersion.contractSchemaVersion,
    },
  })),
  goalAuthorityStoredReadbackSchema,
]).readonly();

export type GoalAuthorityReadbackSummary = z.infer<typeof goalAuthorityReadbackSummarySchema>;
export interface GoalAuthorityReadbackResult {
  readback: GoalAuthorityReadbackSummary;
  executionAuthorized: false;
}

const acc2ShadowAttemptAttemptSchema = z.object({
  goalId: z.string().uuid(),
  repositoryId: z.string().uuid(),
  executionRunId: z.string().uuid(),
  authorityRevision: z.number().int().positive(),
  laneId: z.string().min(1).max(128),
  strategyId: z.string().regex(/^acc2-v1-[a-f0-9]{64}$/u),
  turn: z.number().int().positive(),
  attemptOrdinal: z.number().int().positive(),
  completionOrdinal: z.number().int().positive(),
  startedAt: z.string().datetime({ offset: true }),
  completedAt: z.string().datetime({ offset: true }),
}).strict().refine(attempt => attempt.completionOrdinal > attempt.attemptOrdinal, "attempt completion ordinal must follow its start");
const acc2ShadowAuthorityScopeSchema = z.object({
  organizationId: z.string().uuid(), workspaceId: z.string().uuid(), sessionId: z.string().uuid(), membershipId: z.string().uuid(),
  deviceId: z.string().uuid(), goalId: z.string().uuid(), goalVersionId: z.string().uuid(), goalVersionDigest: z.string().regex(DIGEST),
  repositoryId: z.string().uuid(), repositoryBindingId: z.string().uuid(), authorityRevision: z.number().int().positive(),
}).strict();
const acc2ShadowReportScopeSchema = acc2ShadowAuthorityScopeSchema.extend({
  jobId: z.string().uuid(), executionRunId: z.string().uuid(),
}).strict();
const acc2ShadowReportGainSchema = z.object({
  value: z.literal("NOT_PROVEN"),
  sourceRefs: z.array(z.string()).length(0),
  observedAt: z.string().datetime({ offset: true }),
}).strict();
export const acc2ShadowAttemptReportsReadbackSchema = z.object({
  schemaVersion: z.literal(1),
  state: z.literal("PROJECTED"),
  scope: acc2ShadowAuthorityScopeSchema,
  observedThrough: z.string().datetime({ offset: true }),
  reports: z.array(z.object({
    reportId: z.string().uuid(), sequence: z.number().int().positive(), requestId: z.string().uuid(), reportDigest: z.string().regex(DIGEST),
    acceptedAt: z.string().datetime({ offset: true }), source: z.literal("DEVICE_SIGNED_REPORT"), attemptAttribution: z.literal("NOT_PROVEN"),
    scope: acc2ShadowReportScopeSchema, attempt: acc2ShadowAttemptAttemptSchema,
    gains: z.object({
      NEW_EVIDENCE: acc2ShadowReportGainSchema, NEW_STATE: acc2ShadowReportGainSchema,
      NEW_CLAIM: acc2ShadowReportGainSchema, NEW_ARTIFACT: acc2ShadowReportGainSchema,
      NEW_FAILURE_CLASS: acc2ShadowReportGainSchema, NEW_DEPENDENCY: acc2ShadowReportGainSchema,
    }).strict(),
    executionControl: z.literal("NONE"), enforcement: z.literal("DISABLED"),
  }).strict()).max(64),
  nextBeforeSequence: z.number().int().positive().nullable(),
  hasMore: z.boolean(),
  truncated: z.boolean(),
  executionControl: z.literal("NONE"),
  enforcement: z.literal("DISABLED"),
}).strict().refine(readback => readback.hasMore === readback.truncated
  && (readback.hasMore
    ? readback.reports.length > 0 && readback.nextBeforeSequence === readback.reports[0]!.sequence
    : readback.nextBeforeSequence === null)
  && readback.reports.every((report, index) => index === 0 || report.sequence > readback.reports[index - 1]!.sequence),
"ACC-2 report page cursor or ordering is invalid");
export type Acc2ShadowAttemptReportsReadback = z.infer<typeof acc2ShadowAttemptReportsReadbackSchema>;

export type EngineeringIntentCloudErrorCode =
  | "AUTH_REQUIRED"
  | "FORBIDDEN"
  | "NOT_FOUND"
  | "CONFLICT"
  | "CLOUD_UNAVAILABLE"
  | "CLOUD_TIMEOUT"
  | "CLOUD_RESPONSE_INVALID"
  | "CLOUD_REQUEST_FAILED"
  | "INTENT_PAYLOAD_INVALID"
  | "INTENT_DIGEST_MISMATCH"
  | ManagedRepositoryDiagnosticCode;

export class EngineeringIntentCloudError extends Error {
  readonly code: EngineeringIntentCloudErrorCode;
  readonly httpStatus: number;
  readonly diagnostic?: ManagedRepositoryFailureDiagnostic;
  readonly authorityReasonCode?: string;

  constructor(code: EngineeringIntentCloudErrorCode, message: string, httpStatus = 502, diagnostic?: ManagedRepositoryFailureDiagnostic, authorityReasonCode?: string) {
    super(message);
    this.name = "EngineeringIntentCloudError";
    this.code = code;
    this.httpStatus = httpStatus;
    this.diagnostic = diagnostic;
    this.authorityReasonCode = authorityReasonCode;
  }
}

export interface EngineeringIntentCloudClientOptions {
  baseUrl: string;
  fetchImpl?: typeof fetch;
  timeoutMs?: number;
  maxResponseBytes?: number;
}

function validateBearer(value: string): string {
  if (typeof value !== "string" || !/^Bearer\s+\S+$/u.test(value) || Buffer.byteLength(value, "utf8") > MAX_BEARER_BYTES) {
    throw new EngineeringIntentCloudError("AUTH_REQUIRED", "A human bearer token is required.", 401);
  }
  return value;
}

function validateUuid(value: string, field: string): void {
  if (typeof value !== "string" || !UUID.test(value)) {
    throw new EngineeringIntentCloudError("CLOUD_REQUEST_FAILED", `${field} is invalid.`, 400);
  }
}

function validateIntentId(value: string): void {
  if (typeof value !== "string" || !INTENT_ID.test(value)) {
    throw new EngineeringIntentCloudError("CLOUD_REQUEST_FAILED", "intentId is invalid.", 400);
  }
}

function validateDigest(value: string, field: string): void {
  if (typeof value !== "string" || !DIGEST.test(value)) {
    throw new EngineeringIntentCloudError("CLOUD_REQUEST_FAILED", `${field} is invalid.`, 400);
  }
}

function validatePayload(payload: unknown, expectedDigest: string): EngineeringIntentPayload {
  let parsed: EngineeringIntentPayload;
  try {
    parsed = parseEngineeringIntentByVersion(payload);
  } catch {
    throw new EngineeringIntentCloudError("INTENT_PAYLOAD_INVALID", "Engineering Intent payload is invalid.", 400);
  }
  validateDigest(expectedDigest, "payloadDigest");
  if (engineeringIntentDigest(parsed) !== expectedDigest.toLowerCase()) {
    throw new EngineeringIntentCloudError("INTENT_DIGEST_MISMATCH", "payloadDigest does not match the canonical Engineering Intent payload.", 409);
  }
  return parsed;
}

function mapHttpError(
  status: number,
  diagnostic?: { code: ManagedRepositoryDiagnosticCode; diagnostic: ManagedRepositoryFailureDiagnostic },
  authorityReasonCode?: string,
): EngineeringIntentCloudError {
  if (diagnostic) {
    const message = status === 401 ? "Cloud authentication was rejected."
      : status === 403 ? "Cloud authorization was rejected."
        : status === 404 ? "The requested Engineering Intent was not found."
          : status >= 500 ? "Engineering Intent Cloud is unavailable."
            : "Engineering Intent Cloud rejected the request.";
    return new EngineeringIntentCloudError(diagnostic.code, message, status, diagnostic.diagnostic, authorityReasonCode);
  }
  if (status === 401) return new EngineeringIntentCloudError("AUTH_REQUIRED", "Cloud authentication was rejected.", 401, undefined, authorityReasonCode);
  if (status === 403) return new EngineeringIntentCloudError("FORBIDDEN", "Cloud authorization was rejected.", 403, undefined, authorityReasonCode);
  if (status === 404) return new EngineeringIntentCloudError("NOT_FOUND", "The requested Engineering Intent was not found.", 404, undefined, authorityReasonCode);
  if (status === 409) return new EngineeringIntentCloudError("CONFLICT", "The Engineering Intent operation conflicted with current state.", 409, undefined, authorityReasonCode);
  if (status >= 500) return new EngineeringIntentCloudError("CLOUD_UNAVAILABLE", "Engineering Intent Cloud is unavailable.", 503, undefined, authorityReasonCode);
  return new EngineeringIntentCloudError("CLOUD_REQUEST_FAILED", "Engineering Intent Cloud rejected the request.", status >= 400 ? status : 502, undefined, authorityReasonCode);
}

async function readBoundedJson(response: Response, maxBytes: number): Promise<unknown> {
  const declared = response.headers.get("content-length");
  if (declared && Number.isFinite(Number(declared)) && Number(declared) > maxBytes) {
    throw new EngineeringIntentCloudError("CLOUD_RESPONSE_INVALID", "Cloud response exceeds the bounded response size.", 502);
  }
  const text = await response.text();
  if (Buffer.byteLength(text, "utf8") > maxBytes) {
    throw new EngineeringIntentCloudError("CLOUD_RESPONSE_INVALID", "Cloud response exceeds the bounded response size.", 502);
  }
  try {
    return JSON.parse(text);
  } catch {
    throw new EngineeringIntentCloudError("CLOUD_RESPONSE_INVALID", "Cloud response is not valid JSON.", 502);
  }
}

function assertObject(value: unknown): void {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    throw new EngineeringIntentCloudError("CLOUD_RESPONSE_INVALID", "Cloud response is malformed.", 502);
  }
}

export class EngineeringIntentCloudClient {
  private readonly baseUrl: URL;
  private readonly fetchImpl: typeof fetch;
  private readonly timeoutMs: number;
  private readonly maxResponseBytes: number;

  constructor(options: EngineeringIntentCloudClientOptions) {
    let parsed: URL;
    try { parsed = new URL(options.baseUrl); } catch { throw new Error("Engineering Intent Cloud URL must be an absolute credential-free origin."); }
    const loopbackHttp = parsed.protocol === "http:" && ["127.0.0.1", "localhost", "[::1]"].includes(parsed.hostname);
    if ((parsed.protocol !== "https:" && !loopbackHttp) || parsed.username || parsed.password || parsed.search || parsed.hash || (parsed.pathname !== "" && parsed.pathname !== "/")) {
      throw new Error("Engineering Intent Cloud URL must be a credential-free HTTPS origin (or loopback HTTP origin).");
    }
    parsed.pathname = "/";
    this.baseUrl = parsed;
    this.fetchImpl = options.fetchImpl ?? fetch;
    this.timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
    this.maxResponseBytes = options.maxResponseBytes ?? DEFAULT_MAX_RESPONSE_BYTES;
    if (!Number.isInteger(this.timeoutMs) || this.timeoutMs < 100 || this.timeoutMs > 30_000) throw new Error("Engineering Intent Cloud timeout must be between 100 and 30000 ms.");
    if (!Number.isInteger(this.maxResponseBytes) || this.maxResponseBytes < 1_024 || this.maxResponseBytes > 4 * 1024 * 1024) throw new Error("Engineering Intent Cloud response bound is invalid.");
  }

  private async request(
    bearer: string, path: string, init: RequestInit,
    limits: { timeoutMs: number; maxResponseBytes: number; managedRepositoryDiagnostics?: boolean; recoveryErrorCodes?: boolean } = { timeoutMs: this.timeoutMs, maxResponseBytes: this.maxResponseBytes },
  ): Promise<unknown> {
    validateBearer(bearer);
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), limits.timeoutMs);
    try {
      let response: Response;
      try {
        response = await this.fetchImpl(new URL(path, this.baseUrl), {
          ...init,
          redirect: "error",
          credentials: "omit",
          signal: controller.signal,
          headers: {
            accept: "application/json",
            ...(init.body ? { "content-type": "application/json" } : {}),
            ...(init.headers ?? {}),
            authorization: bearer,
          },
        });
      } catch {
        if (controller.signal.aborted) throw new EngineeringIntentCloudError("CLOUD_TIMEOUT", "Engineering Intent Cloud request timed out.", 504);
        throw new EngineeringIntentCloudError("CLOUD_UNAVAILABLE", "Engineering Intent Cloud could not be reached.", 503);
      }
      if (!response.ok) {
        const diagnostic = limits.managedRepositoryDiagnostics
          ? await readManagedRepositoryFailureDiagnostic(response, limits.maxResponseBytes)
          : undefined;
        let authorityReasonCode: string | undefined;
        if (limits.recoveryErrorCodes) {
          try {
            const errorPayload = await readBoundedJson(response, limits.maxResponseBytes);
            const parsed = z.object({ error: z.string().regex(/^[A-Z][A-Z0-9_]{0,63}$/u) }).passthrough().safeParse(errorPayload);
            if (parsed.success) authorityReasonCode = parsed.data.error;
          } catch {
            // Keep the status-only Cloud error when the bounded safe code cannot be verified.
          }
        }
        throw mapHttpError(response.status, diagnostic, authorityReasonCode);
      }
      return await readBoundedJson(response, limits.maxResponseBytes);
    } finally {
      clearTimeout(timer);
    }
  }

  async readWorkspaceContext(bearer: string, workspaceMcp: boolean | "cloudflareAccess" = false): Promise<EngineeringIntentWorkspaceContext> {
    const path = workspaceMcp === "cloudflareAccess" ? "/v1/pm/bootstrap?cloudflareAccess=true"
      : workspaceMcp ? "/v1/pm/bootstrap?workspaceMcp=true" : "/v1/pm/bootstrap";
    const payload = await this.request(bearer, path, { method: "GET" });
    const context = workspaceContextSchema.safeParse(payload);
    if (!context.success) {
      throw new EngineeringIntentCloudError("CLOUD_RESPONSE_INVALID", "Cloud PM workspace context is malformed.", 502);
    }
    return context.data;
  }

  async callManagedRepositoryTool(bearer: string, input: {
    workspaceId: string; repositoryAlias: string; tool: ManagedRepositoryTool; arguments: Record<string, unknown>;
  }) {
    const value = await this.request(bearer, "/v1/workspace-mcp/repository-tool", {
      method: "POST", body: JSON.stringify(input),
    }, { timeoutMs: 22_000, maxResponseBytes: 2 * 1024 * 1024, managedRepositoryDiagnostics: true });
    const parsed = managedRepositoryToolResult.safeParse(value);
    if (!parsed.success) throw new EngineeringIntentCloudError("CLOUD_RESPONSE_INVALID", "Managed repository tool response is malformed.", 502);
    return parsed.data;
  }

  async readManagedRepositoryAdmissionDiagnostic(bearer: string, input: {
    workspaceId: string; sessionId: string; repositoryAlias: string;
  }): Promise<ManagedRepositoryAdmissionReadback> {
    validateUuid(input.workspaceId, "workspaceId");
    validateUuid(input.sessionId, "sessionId");
    if (typeof input.repositoryAlias !== "string" || !/^[a-z0-9][a-z0-9._-]{0,63}$/u.test(input.repositoryAlias)) {
      throw new EngineeringIntentCloudError("CLOUD_REQUEST_FAILED", "repositoryAlias is invalid.", 400);
    }
    const query = new URLSearchParams({
      workspaceId: input.workspaceId,
      diagnostics: "1",
      repositoryAlias: input.repositoryAlias,
    });
    const payload = await this.request(
      bearer,
      `/v1/admin/sessions/${encodeURIComponent(input.sessionId)}/goal-authority-readback?${query.toString()}`,
      { method: "GET" },
    );
    const parsed = managedRepositoryAdmissionEnvelopeSchema.safeParse(payload);
    if (!parsed.success) {
      throw new EngineeringIntentCloudError("CLOUD_RESPONSE_INVALID", "Cloud managed-repository diagnostic readback is malformed.", 502);
    }
    return parsed.data.managedRepositoryAdmission;
  }

  async readExecutionRecoveryReadback(bearer: string, input: ExecutionRecoveryReadbackInput): Promise<ExecutionRecoveryReadback> {
    validateUuid(input.workspaceId, "workspaceId");
    validateUuid(input.sessionId, "sessionId");
    validateUuid(input.jobId, "jobId");
    validateUuid(input.executionRunId, "executionRunId");
    if (input.mode !== undefined && input.mode !== "dispatched-reconciliation") {
      throw new EngineeringIntentCloudError("CLOUD_REQUEST_FAILED", "mode is invalid.", 400);
    }
    const query = new URLSearchParams({
      workspaceId: input.workspaceId,
      sessionId: input.sessionId,
      executionRunId: input.executionRunId,
      ...(input.mode ? { mode: input.mode } : {}),
    });
    const payload = await this.request(
      bearer,
      `/v1/engineering-execution-jobs/${encodeURIComponent(input.jobId)}/recovery-readback?${query.toString()}`,
      { method: "GET" },
      { timeoutMs: this.timeoutMs, maxResponseBytes: this.maxResponseBytes, recoveryErrorCodes: true },
    );
    const parsed = executionRecoveryReadbackSchema.safeParse(payload);
    if (!parsed.success) {
      throw new EngineeringIntentCloudError("CLOUD_RESPONSE_INVALID", "Cloud execution Recovery readback is malformed.", 502);
    }
    try {
      assertExecutionRecoveryReadbackIdentity(parsed.data, input);
    } catch {
      throw new EngineeringIntentCloudError("CLOUD_RESPONSE_INVALID", "Cloud execution Recovery readback identity does not match the request.", 502);
    }
    return parsed.data;
  }

  async readExecutionRecoveryDiagnostics(bearer: string, input: ExecutionRecoveryReadbackInput & {
    repositoryAlias: string;
    primaryFailureCode: string;
  }): Promise<ExecutionRecoveryDiagnostic> {
    validateUuid(input.workspaceId, "workspaceId");
    validateUuid(input.sessionId, "sessionId");
    validateUuid(input.jobId, "jobId");
    validateUuid(input.executionRunId, "executionRunId");
    if (typeof input.repositoryAlias !== "string" || !/^[a-z0-9][a-z0-9._-]{0,63}$/u.test(input.repositoryAlias)) {
      throw new EngineeringIntentCloudError("CLOUD_REQUEST_FAILED", "repositoryAlias is invalid.", 400);
    }
    const query = new URLSearchParams({ workspaceId: input.workspaceId, diagnostics: "1", repositoryAlias: input.repositoryAlias });
    const payload = await this.request(
      bearer,
      `/v1/admin/sessions/${encodeURIComponent(input.sessionId)}/goal-authority-readback?${query.toString()}`,
      { method: "GET" },
      { timeoutMs: this.timeoutMs, maxResponseBytes: this.maxResponseBytes },
    );
    let projected: ExecutionRecoveryDiagnostic;
    try {
      projected = projectExecutionRecoveryDiagnostic(payload, input, input.primaryFailureCode);
    } catch {
      throw new EngineeringIntentCloudError("CLOUD_RESPONSE_INVALID", "Cloud historical Recovery diagnostics are malformed.", 502);
    }
    const parsed = executionRecoveryDiagnosticSchema.safeParse(projected);
    if (!parsed.success) throw new EngineeringIntentCloudError("CLOUD_RESPONSE_INVALID", "Cloud historical Recovery diagnostics are malformed.", 502);
    return parsed.data;
  }

  async readBootstrap(bearer: string, intentId: string, workspaceId: string): Promise<EngineeringIntentBootstrapContext> {
    validateIntentId(intentId);
    validateUuid(workspaceId, "workspaceId");
    const query = new URLSearchParams({ intentId, workspaceId });
    const payload = await this.request(bearer, `/v1/pm/bootstrap?${query.toString()}`, { method: "GET" });
    try {
      return parseEngineeringIntentBootstrap(payload);
    } catch {
      throw new EngineeringIntentCloudError("CLOUD_RESPONSE_INVALID", "Cloud PM bootstrap response is malformed.", 502);
    }
  }

  async readGoalLifecycle(bearer: string, goalId: string, workspaceId: string): Promise<GoalLifecycleStatusReadback> {
    validateUuid(goalId, "goalId");
    validateUuid(workspaceId, "workspaceId");
    const query = new URLSearchParams({ workspaceId });
    const payload = await this.request(
      bearer,
      `/v1/goals/${encodeURIComponent(goalId)}/lifecycle?${query.toString()}`,
      { method: "GET" },
    );
    const parsed = goalLifecycleStatusReadbackSchema.safeParse(payload);
    if (!parsed.success || parsed.data.goalId !== goalId || parsed.data.workspaceId !== workspaceId) {
      throw new EngineeringIntentCloudError("CLOUD_RESPONSE_INVALID", "Cloud Goal lifecycle readback is malformed or mismatched.", 502);
    }
    return parsed.data;
  }

  /** Owner/Admin-only readback of current or stored GoalRepoBinding state.
   * This returns a bounded identity summary, never the full Goal contract or
   * any execution capability. Cloud independently enforces the admin role.
   */
  async readGoalAuthority(
    bearer: string,
    sessionId: string,
    workspaceId: string,
  ): Promise<GoalAuthorityReadbackResult> {
    validateUuid(sessionId, "sessionId");
    validateUuid(workspaceId, "workspaceId");
    const normalizedSessionId = sessionId.toLowerCase();
    const normalizedWorkspaceId = workspaceId.toLowerCase();
    const query = new URLSearchParams({ workspaceId: normalizedWorkspaceId });
    const payload = await this.request(
      bearer,
      `/v1/admin/sessions/${encodeURIComponent(normalizedSessionId)}/goal-authority-readback?${query.toString()}`,
      { method: "GET" },
    );
    const envelope = z.object({ readback: z.unknown() }).strict().safeParse(payload);
    if (!envelope.success) throw new EngineeringIntentCloudError("CLOUD_RESPONSE_INVALID", "Cloud Goal authority readback envelope is malformed.", 502);
    const currentWire = goalAuthorityCurrentReadbackWireSchema.safeParse(envelope.data.readback);
    if (currentWire.success) {
      let contractPayload: VersionedGoalContractPayload;
      try {
        contractPayload = parseGoalContractPayloadByVersion(
          currentWire.data.goalVersion.contractPayload,
          currentWire.data.goalVersion.contractSchemaVersion,
        );
      } catch {
        throw new EngineeringIntentCloudError("CLOUD_RESPONSE_INVALID", "Cloud GoalVersion contract payload is malformed.", 502);
      }
      const contractDigest = createHash("sha256")
        .update(canonicalGoalVersionBytes(contractPayload, currentWire.data.goalVersion.contractSchemaVersion))
        .digest("hex");
      if (contractDigest !== currentWire.data.goalVersion.contractDigest.toLowerCase()) {
        throw new EngineeringIntentCloudError("CLOUD_RESPONSE_INVALID", "Cloud GoalVersion contract digest does not match its payload.", 502);
      }
    }
    const parsed = goalAuthorityReadbackSummarySchema.safeParse(envelope.data.readback);
    if (!parsed.success) throw new EngineeringIntentCloudError("CLOUD_RESPONSE_INVALID", "Cloud Goal authority readback is malformed.", 502);
    const readback = parsed.data;
    if (readback.authority === "CLOUD_AUTHORITATIVE") {
      if (readback.binding.sessionId !== normalizedSessionId
        || readback.binding.workspaceId !== normalizedWorkspaceId
        || readback.goal.workspaceId !== normalizedWorkspaceId
        || readback.goalVersion.goalVersionId !== readback.binding.goalVersionId
        || readback.goal.goalId !== readback.binding.goalId
        || readback.binding.goalVersion !== readback.goalVersion.goalVersion) {
        throw new EngineeringIntentCloudError("CLOUD_RESPONSE_INVALID", "Cloud Goal authority readback identity is mismatched.", 502);
      }
    } else if (readback.session.sessionId !== normalizedSessionId || readback.workspaceId !== normalizedWorkspaceId) {
      throw new EngineeringIntentCloudError("CLOUD_RESPONSE_INVALID", "Cloud stored-binding projection identity is mismatched.", 502);
    }
    return { readback, executionAuthorized: false };
  }

  /** Reads a bounded, Cloud-verified device-signed ACC-2 Shadow history page.
   * The reports are telemetry only; every gain remains NOT_PROVEN and no
   * execution authority is returned. */
  async readAcc2ShadowAttemptReports(
    bearer: string,
    input: { goalId: string; workspaceId: string; sessionId: string; limit?: number; beforeSequence?: number },
  ): Promise<{ readback: Acc2ShadowAttemptReportsReadback; executionAuthorized: false }> {
    validateUuid(input.goalId, "goalId");
    validateUuid(input.workspaceId, "workspaceId");
    validateUuid(input.sessionId, "sessionId");
    const limit = input.limit ?? 64;
    if (!Number.isSafeInteger(limit) || limit < 1 || limit > 64
      || (input.beforeSequence !== undefined && (!Number.isSafeInteger(input.beforeSequence) || input.beforeSequence < 1))) {
      throw new EngineeringIntentCloudError("CLOUD_REQUEST_FAILED", "ACC-2 report page parameters are invalid.", 400);
    }
    const query = new URLSearchParams({
      workspaceId: input.workspaceId.toLowerCase(),
      sessionId: input.sessionId.toLowerCase(),
      limit: String(limit),
    });
    if (input.beforeSequence !== undefined) query.set("beforeSequence", String(input.beforeSequence));
    const payload = await this.request(bearer,
      `/v1/goals/${encodeURIComponent(input.goalId.toLowerCase())}/acc2-shadow-attempt-reports?${query.toString()}`,
      { method: "GET" });
    const parsed = acc2ShadowAttemptReportsReadbackSchema.safeParse(payload);
    if (!parsed.success) throw new EngineeringIntentCloudError("CLOUD_RESPONSE_INVALID", "Cloud ACC-2 Shadow report readback is malformed.", 502);
    const readback = parsed.data;
    if (readback.scope.goalId !== input.goalId.toLowerCase()
      || readback.scope.workspaceId !== input.workspaceId.toLowerCase()
      || readback.scope.sessionId !== input.sessionId.toLowerCase()
      || readback.reports.some(report => report.scope.organizationId !== readback.scope.organizationId
        || report.scope.workspaceId !== readback.scope.workspaceId
        || report.scope.sessionId !== readback.scope.sessionId
        || report.scope.membershipId !== readback.scope.membershipId
        || report.scope.deviceId !== readback.scope.deviceId
        || report.scope.goalId !== readback.scope.goalId
        || report.scope.goalVersionId !== readback.scope.goalVersionId
        || report.scope.goalVersionDigest !== readback.scope.goalVersionDigest
        || report.scope.repositoryId !== readback.scope.repositoryId
        || report.scope.repositoryBindingId !== readback.scope.repositoryBindingId
        || report.scope.authorityRevision !== readback.scope.authorityRevision
        || report.attempt.goalId !== readback.scope.goalId
        || report.attempt.repositoryId !== readback.scope.repositoryId
        || report.attempt.authorityRevision !== readback.scope.authorityRevision)) {
      throw new EngineeringIntentCloudError("CLOUD_RESPONSE_INVALID", "Cloud ACC-2 report history identity does not match the request scope.", 502);
    }
    return { readback, executionAuthorized: false };
  }

  async createIntent(bearer: string, input: EngineeringIntentCreateRequest): Promise<EngineeringIntentBootstrapContext> {
    validateUuid(input.organizationId, "organizationId");
    validateUuid(input.workspaceId, "workspaceId");
    const payload = validatePayload(input.payload, input.payloadDigest);
    const response = await this.request(bearer, "/v1/engineering-intents", {
      method: "POST",
      body: JSON.stringify({ organizationId: input.organizationId, workspaceId: input.workspaceId, payload, payloadDigest: input.payloadDigest.toLowerCase() }),
    });
    assertObject(response);
    return this.readBootstrap(bearer, payload.intentId, input.workspaceId);
  }

  async appendRevision(bearer: string, input: EngineeringIntentRevisionAppendRequest): Promise<EngineeringIntentBootstrapContext> {
    validateUuid(input.organizationId, "organizationId");
    validateUuid(input.workspaceId, "workspaceId");
    validateIntentId(input.intentId);
    if (!Number.isInteger(input.expectedCurrentRevision) || input.expectedCurrentRevision < 1) {
      throw new EngineeringIntentCloudError("CLOUD_REQUEST_FAILED", "expectedCurrentRevision must be positive.", 400);
    }
    const payload = validatePayload(input.payload, input.payloadDigest);
    if (payload.intentId !== input.intentId) {
      throw new EngineeringIntentCloudError("CLOUD_REQUEST_FAILED", "revision payload intentId does not match the requested Intent.", 400);
    }
    const response = await this.request(bearer, `/v1/engineering-intents/${encodeURIComponent(input.intentId)}/revisions`, {
      method: "POST",
      body: JSON.stringify({ organizationId: input.organizationId, workspaceId: input.workspaceId, expectedCurrentRevision: input.expectedCurrentRevision, payload, payloadDigest: input.payloadDigest.toLowerCase() }),
    });
    assertObject(response);
    return this.readBootstrap(bearer, input.intentId, input.workspaceId);
  }
}
