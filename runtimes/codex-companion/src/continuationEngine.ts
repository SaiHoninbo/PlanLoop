import fs from "node:fs/promises";
import path from "node:path";

/**
 * Canonical continuation decision engine for the execution companion.
 *
 * PlanLoopMCP remains a pre-execution handoff layer. This downstream lane
 * consumes an explicit Human authority record, schedules safe READY work, and
 * decides when a real Material Gate requires a new Human decision. It never
 * grants authority, calls Cloud, or mutates Git by itself.
 */

export const CONTINUATION_ENGINE_CONTRACT_VERSION = 1 as const;

/** Durable material-gate wait metadata is intentionally separate from
 * material authorization.  It records what must arrive, never the secret
 * itself, so a suspended execution can be resumed without a new Goal turn. */
export const MATERIAL_GATE_CONTINUATION_CONTRACT_VERSION = 1 as const;

export const EXECUTION_RESILIENCE_CONTRACT_VERSION = 1 as const;

export const EXECUTION_RESILIENCE_STATUSES = [
  "RUNNING", "PAUSED", "WAITING_EXTERNAL_CAPACITY", "WAITING_EXTERNAL_DEPENDENCY",
  "RECOVERING", "FAIL_CLOSED", "COMPLETED",
] as const;
export type ExecutionResilienceStatus = (typeof EXECUTION_RESILIENCE_STATUSES)[number];

export const EXECUTION_RESILIENCE_REASONS = [
  "NONE", "USAGE_LIMIT_EXHAUSTED", "QUOTA_EXHAUSTED", "RATE_LIMITED", "CAPACITY_EXHAUSTED",
  "EXTERNAL_DEPENDENCY", "TRANSIENT_RETRY", "RETRY_EXHAUSTED", "HEARTBEAT_TIMEOUT",
  "EXECUTOR_DEAD", "LEASE_LOST", "MATERIAL_GATE_REQUIRED", "UNKNOWN_EXECUTOR_STATE", "COMPLETED",
] as const;
export type ExecutionResilienceReason = (typeof EXECUTION_RESILIENCE_REASONS)[number];

/** Durable same-Goal execution supervision state. It is observational and
 * resumable metadata; it never grants authority or chooses a new executor. */
export interface ExecutionResilienceState {
  readonly contractVersion: typeof EXECUTION_RESILIENCE_CONTRACT_VERSION;
  readonly goalId: string;
  readonly repositoryId: string;
  readonly executionRunId: string;
  readonly executorId: string;
  readonly authorityRevision: number;
  readonly status: ExecutionResilienceStatus;
  readonly reason: ExecutionResilienceReason;
  readonly retryAfterMs: number | null;
  readonly resetAt: string | null;
  readonly lastMeaningfulProgressAt: string;
  readonly lastEventAt: string;
  readonly heartbeatTimeoutMs: number;
  readonly recoveryAttempts: number;
  readonly maxRecoveryAttempts: number;
  readonly updatedAt: string;
}

export const CONTINUATION_OUTCOMES = [
  "CONTINUE_READY_LANES", "WAIT_FOR_DEPENDENCY", "BLOCK_LANE_ONLY", "AUTO_REPAIR",
  "RUN_VERIFIER", "CLOSE_LANE", "CLOSE_GOAL", "DISCOVER_SUCCESSOR", "ADMIT_SUCCESSOR",
  "HUMAN_MATERIAL_GATE", "WAITING_FOR_MATERIAL", "FAIL_CLOSED",
] as const;
export type ContinuationOutcome = (typeof CONTINUATION_OUTCOMES)[number];

export const CONTINUATION_CAPABILITIES = [
  "LOCAL_REPO_READONLY", "LOCAL_SOURCE_WRITE", "TEST_BUILD", "AUTO_REPAIR",
  "INDEPENDENT_VERIFIER", "GIT_LIFECYCLE", "CLOUD_SYNC", "PLUGIN_SYNC",
  "MULTI_AGENT", "EXTERNAL_MCP_CONNECTORS",
] as const;
export type ContinuationCapability = (typeof CONTINUATION_CAPABILITIES)[number];

export const MATERIAL_OPERATIONS = [
  "PUSH", "PR", "MERGE", "RELEASE", "DEPLOY", "PRODUCTION_MUTATION",
  "PRODUCTION_DB_MUTATION", "SCHEMA_MIGRATION", "SECRET_ACCESS",
  "EXTERNAL_INFRASTRUCTURE_MUTATION", "CLOUDFLARE_TUNNEL_DNS_MUTATION",
  "NEW_AUTHORITY_SCOPE", "NEW_CAPABILITY_AUTHORITY", "PRIVILEGED_SYSTEM_INTEGRATION",
  "TRUSTED_OPERATOR_RUNTIME_PROVISIONING", "NATIVE_ACCOUNT_ACTIVATION",
  "PASSWORD_CREDENTIAL_MATERIALIZATION",
] as const;
export type MaterialOperation = (typeof MATERIAL_OPERATIONS)[number];
export type NonMaterialOperation = "NONE" | "READ" | "TEST" | "BUILD" | "RUNTIME_PROBE" | "EVIDENCE_COLLECTION" | "AUTO_REPAIR" | "LOCAL_COMMIT" | "COMMIT";
export type ContinuationOperation = MaterialOperation | NonMaterialOperation;

export const MATERIAL_AUTHORIZATION_STATUSES = ["ACTIVE", "CONSUMED", "EXPIRED", "REVOKED"] as const;
export type MaterialAuthorizationStatus = (typeof MATERIAL_AUTHORIZATION_STATUSES)[number];
export type MaterialAuthorizationReplayPolicy = "REPLAYABLE_UNTIL_CONSUMED" | "SINGLE_USE";

export interface MaterialAuthorizationGrant {
  contractVersion: typeof CONTINUATION_ENGINE_CONTRACT_VERSION;
  approvalRef: string;
  goalId: string;
  operation: MaterialOperation;
  scopeDigest: string;
  targetDigest: string | null;
  planDigest: string | null;
  authorityRevision: number;
  approvedAt: string;
  expiresAt: string | null;
  status: MaterialAuthorizationStatus;
  replayPolicy: MaterialAuthorizationReplayPolicy;
  replayCount: number;
  lastReplayedAt: string | null;
  consumedAt: string | null;
  consumedBy: string | null;
  consumptionRef: string | null;
}

export interface CreateMaterialAuthorizationGrantInput {
  approvalRef: string;
  goalId: string;
  operation: MaterialOperation;
  scopeDigest: string;
  targetDigest?: string | null;
  planDigest?: string | null;
  authorityRevision: number;
  approvedAt?: string;
  expiresAt?: string | null;
  replayPolicy?: MaterialAuthorizationReplayPolicy;
}

export interface MaterialAuthorizationRequest {
  goalId: string;
  operation: string;
  scopeDigest: string;
  targetDigest?: string | null;
  planDigest?: string | null;
  authorityRevision: number;
}

export type MaterialAuthorizationValidationReason =
  | "PASS"
  | "MISSING_APPROVAL"
  | "INVALID_RECORD"
  | "EXPIRED_APPROVAL"
  | "REVOKED_APPROVAL"
  | "CONSUMED_APPROVAL"
  | "GOAL_MISMATCH"
  | "OPERATION_MISMATCH"
  | "SCOPE_DIGEST_MISMATCH"
  | "TARGET_DIGEST_MISMATCH"
  | "PLAN_DIGEST_MISMATCH"
  | "AUTHORITY_REVISION_MISMATCH";

export interface MaterialAuthorizationValidation {
  valid: boolean;
  reason: MaterialAuthorizationValidationReason;
}

export type AuthorityRecordState = "ACTIVE" | "SUPERSEDED" | "INVALIDATED";

export interface AuthoritySatisfactionRecord {
  contractVersion: typeof CONTINUATION_ENGINE_CONTRACT_VERSION;
  recordId: string;
  goalId: string;
  workspaceId: string | null;
  repositoryId: string;
  approvedScope: readonly string[];
  allowedCapabilities: readonly ContinuationCapability[];
  authorityRevision: number;
  approvedBy: string;
  approvalEvidenceRef: string;
  approvedAt: string;
  validUntil: string | null;
  materialBoundaryPolicy: "HUMAN_REQUIRED";
  supersessionState: AuthorityRecordState;
  invalidationReason: string | null;
  sourceAuthority: "HUMAN";
  executionContextId: string;
}

export interface CreateAuthoritySatisfactionRecordInput {
  recordId: string;
  goalId: string;
  workspaceId?: string | null;
  repositoryId: string;
  approvedScope: readonly string[];
  allowedCapabilities: readonly ContinuationCapability[];
  authorityRevision: number;
  approvedBy: string;
  approvalEvidenceRef: string;
  approvedAt?: string;
  validUntil?: string | null;
  executionContextId: string;
}

export interface AuthorityEnvelopeRequest {
  goalId: string;
  workspaceId?: string | null;
  repositoryId: string;
  scope: readonly string[];
  capabilities: readonly ContinuationCapability[];
  authorityRevision: number;
  scopeDigest?: string;
  targetDigest?: string | null;
  planDigest?: string | null;
}

export type AuthorityValidationReason =
  | "PASS" | "MISSING_APPROVAL" | "EXPIRED_APPROVAL" | "SUPERSEDED_APPROVAL"
  | "INVALIDATED_APPROVAL" | "GOAL_MISMATCH" | "REPOSITORY_MISMATCH"
  | "WORKSPACE_MISMATCH" | "SCOPE_EXPANSION" | "CAPABILITY_EXPANSION"
  | "AUTHORITY_REVISION_MISMATCH" | "INVALID_RECORD";

export interface AuthorityValidation { valid: boolean; reason: AuthorityValidationReason; }

export type LaneMode = "READONLY" | "WRITER" | "VERIFIER" | "REPAIR";
export type LaneStatus = "READY" | "RUNNING" | "PASS" | "FAIL" | "BLOCKED" | "WAITING";
export interface ContinuationLane {
  laneId: string;
  mode: LaneMode;
  status: LaneStatus;
  dependencies: readonly string[];
  scope: readonly string[];
  requiredCapabilities?: readonly ContinuationCapability[];
  repairable?: boolean;
  materialGate?: boolean;
}
export interface ScheduleBatch {
  mode: "PARALLEL_READ_ONLY" | "PARALLEL_VERIFIER" | "SINGLE_SERIAL_WRITER";
  laneIds: readonly string[];
}
export interface ReadyDagSchedule {
  batches: readonly ScheduleBatch[];
  readyLaneIds: readonly string[];
  blockedLaneIds: readonly string[];
}

export interface CriterionState {
  criterionId: string;
  status: "PASS" | "PENDING" | "NOT_PROVEN" | "BLOCKED";
  required: boolean;
  materialGate?: boolean;
}
export interface ClosureEvaluation {
  state: "LANE_COMPLETE" | "PHASE_COMPLETE" | "GOAL_COMPLETE" | "IN_PROGRESS" | "BLOCKED_LANE" | "BLOCKED_MATERIAL_GATE" | "NOT_PROVEN" | "FAIL_CLOSED";
  reason: string;
}

export interface SuccessorCandidate {
  kind?: "SAME_GOAL_CONTINUATION" | "NEW_GOAL";
  goalId: string;
  workspaceId?: string | null;
  repositoryId: string;
  scope: readonly string[];
  capabilities: readonly ContinuationCapability[];
  authorityRevision: number;
  source: "PM_APPROVED" | "ROADMAP" | "DERIVED";
}
export interface SuccessorDiscoveryInput {
  explicitPmApproved?: SuccessorCandidate | null;
  roadmapSuccessor?: SuccessorCandidate | null;
  derivedSuccessor?: SuccessorCandidate | null;
}
export interface SuccessorDiscoveryResult {
  state: "FOUND" | "NO_SUCCESSOR" | "INVALID";
  candidate: SuccessorCandidate | null;
  source: SuccessorCandidate["source"] | null;
}
export interface SuccessorAdmissionResult { state: "PASS" | "HUMAN_GATE_REQUIRED" | "FAIL_CLOSED"; reason: string; }

export interface ContinuationEvaluationInput {
  authority: AuthoritySatisfactionRecord | null;
  request: AuthorityEnvelopeRequest;
  materialAuthorization?: MaterialAuthorizationGrant | null;
  operation?: ContinuationOperation;
  lanes: readonly ContinuationLane[];
  criteria?: readonly CriterionState[];
  successor?: SuccessorCandidate | null;
  unknownState?: boolean;
}
export interface ContinuationEvaluation {
  outcome: ContinuationOutcome;
  reason: string;
  authority: AuthorityValidation;
  schedule: ReadyDagSchedule;
  materialAuthorization?: MaterialAuthorizationValidation;
}

export interface ContinuationCheckpoint {
  checkpointVersion: typeof CONTINUATION_ENGINE_CONTRACT_VERSION;
  goalId: string;
  repositoryId: string;
  authorityRecordId: string;
  lanes: readonly ContinuationLane[];
  criteria: readonly CriterionState[];
  lastOutcome: ContinuationOutcome;
  updatedAt: string;
  materialAuthorization?: MaterialAuthorizationGrant | null;
  executionResilience?: ExecutionResilienceState | null;
  materialRequirement?: MaterialGateRequirement | null;
}

export type MaterialGateRequirementStatus = "WAITING" | "SATISFIED" | "INVALIDATED";

/** Non-secret, exact identity of the material that may resume one execution. */
export interface MaterialGateRequirement {
  readonly contractVersion: typeof MATERIAL_GATE_CONTINUATION_CONTRACT_VERSION;
  readonly requirementId: string;
  readonly goalId: string;
  readonly repositoryId: string;
  readonly action: string;
  readonly authorityRevision: number;
  readonly scopeDigest: string;
  readonly targetDigest: string | null;
  readonly planDigest: string | null;
  readonly requiredMaterial: readonly string[];
  readonly environment: string;
  readonly freshnessRequirement: "FRESH_REQUIRED";
  readonly acquisitionChannel: string | null;
  readonly materialOwner: string | null;
  readonly notificationState: "PENDING" | "EMITTED";
  readonly handoffState: "NOT_SENT" | "SENT" | "UNRESOLVED";
  readonly lastMeaningfulStateTransitionAt: string;
  readonly createdAt: string;
  readonly status: MaterialGateRequirementStatus;
  readonly satisfiedAt: string | null;
}

export interface CreateMaterialGateRequirementInput {
  readonly requirementId: string;
  readonly goalId: string;
  readonly repositoryId: string;
  readonly action: string;
  readonly authorityRevision: number;
  readonly scopeDigest: string;
  readonly targetDigest?: string | null;
  readonly planDigest?: string | null;
  readonly requiredMaterial: readonly string[];
  readonly environment?: string;
  readonly acquisitionChannel?: string | null;
  readonly materialOwner?: string | null;
  readonly createdAt?: string;
}

/** An event contains only redacted provenance/freshness metadata. */
export interface MaterialReadyEvent {
  readonly contractVersion: typeof MATERIAL_GATE_CONTINUATION_CONTRACT_VERSION;
  readonly requirementId: string;
  readonly goalId: string;
  readonly repositoryId: string;
  readonly action: string;
  readonly authorityRevision: number;
  readonly scopeDigest: string;
  readonly targetDigest: string | null;
  readonly planDigest: string | null;
  readonly environment: string;
  readonly materialRevision: string;
  readonly provenanceRef: string;
  readonly observedAt: string;
}

export interface MaterialReadyValidation {
  readonly valid: boolean;
  readonly reason:
    | "PASS"
    | "INVALID_RECORD"
    | "REQUIREMENT_MISMATCH"
    | "AUTHORITY_REVISION_MISMATCH"
    | "SCOPE_DIGEST_MISMATCH"
    | "TARGET_DIGEST_MISMATCH"
    | "PLAN_DIGEST_MISMATCH"
    | "STALE_EVENT";
}

export interface LaneRunResult {
  laneId: string;
  status: "PASS" | "FAIL";
  reason?: string;
}

export interface ContinuationCoordinatorInput {
  authority: AuthoritySatisfactionRecord | null;
  request: AuthorityEnvelopeRequest;
  materialAuthorization?: MaterialAuthorizationGrant | null;
  materialRequirement?: MaterialGateRequirement | null;
  lanes: readonly ContinuationLane[];
  criteria?: readonly CriterionState[];
  operation?: ContinuationOperation;
  successor?: SuccessorCandidate | null;
  executionResilience?: ExecutionResilienceState | null;
}

export interface ContinuationCoordinatorResult {
  before: ContinuationEvaluation;
  after: ContinuationEvaluation;
  lanes: readonly ContinuationLane[];
  results: readonly LaneRunResult[];
  checkpoint: ContinuationCheckpoint | null;
}

export interface ContinuationRunResult extends ContinuationCoordinatorResult {
  turns: number;
  /** The owner-facing wait notification is emitted once per unchanged requirement. */
  materialWaitNotification?: "EMIT" | "SUPPRESS";
}

const IDENTIFIER = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/u;
const SAFE_PATH = /^(?!\/)(?!.*(?:^|\/)\.\.(?:\/|$))(?!.*\\)(?!.*\/\/)[^\u0000-\u001f\u007f]{1,512}$/u;
const DIGEST = /^[a-f0-9]{64}$/iu;
const unique = <T>(values: readonly T[]): T[] => [...new Set(values)];

function identifier(value: string, field: string): string {
  if (typeof value !== "string" || !IDENTIFIER.test(value)) throw new Error(`${field} must be a safe identifier`);
  return value;
}
function timestamp(value: string, field: string): string {
  if (typeof value !== "string" || !Number.isFinite(Date.parse(value))) throw new Error(`${field} must be a valid timestamp`);
  return new Date(value).toISOString();
}
function scope(values: readonly string[], field: string): readonly string[] {
  if (values.length === 0) throw new Error(`${field} must not be empty`);
  const result = unique(values.map((value, index) => {
    if (typeof value !== "string" || !SAFE_PATH.test(value)) throw new Error(`${field}[${index}] must be a relative safe path`);
    return value;
  }));
  if (result.length !== values.length) throw new Error(`${field} contains duplicates`);
  return result;
}
function capabilities(values: readonly ContinuationCapability[], field: string): readonly ContinuationCapability[] {
  if (values.length === 0) throw new Error(`${field} must not be empty`);
  const result = unique(values);
  if (result.length !== values.length) throw new Error(`${field} contains duplicates`);
  for (const value of result) if (!(CONTINUATION_CAPABILITIES as readonly string[]).includes(value)) throw new Error(`${field} contains unknown capability`);
  return result;
}

function exactKeys(value: Record<string, unknown>, allowed: readonly string[], label: string): void {
  for (const key of Object.keys(value)) if (!allowed.includes(key)) throw new Error(`${label} contains unknown field ${key}`);
}

function requiredKeys(value: Record<string, unknown>, required: readonly string[], label: string): void {
  for (const key of required) if (!Object.prototype.hasOwnProperty.call(value, key)) throw new Error(`${label} is missing ${key}`);
}

const AUTHORITY_KEYS = ["contractVersion", "recordId", "goalId", "workspaceId", "repositoryId", "approvedScope", "allowedCapabilities", "authorityRevision", "approvedBy", "approvalEvidenceRef", "approvedAt", "validUntil", "materialBoundaryPolicy", "supersessionState", "invalidationReason", "sourceAuthority", "executionContextId"] as const;
const REQUEST_KEYS = ["goalId", "workspaceId", "repositoryId", "scope", "capabilities", "authorityRevision", "scopeDigest", "targetDigest", "planDigest"] as const;
const LANE_KEYS = ["laneId", "mode", "status", "dependencies", "scope", "requiredCapabilities", "repairable", "materialGate"] as const;
const CRITERION_KEYS = ["criterionId", "status", "required", "materialGate"] as const;
const MATERIAL_AUTHORIZATION_KEYS = ["contractVersion", "approvalRef", "goalId", "operation", "scopeDigest", "targetDigest", "planDigest", "authorityRevision", "approvedAt", "expiresAt", "status", "replayPolicy", "replayCount", "lastReplayedAt", "consumedAt", "consumedBy", "consumptionRef"] as const;
const MATERIAL_GATE_REQUIREMENT_KEYS = ["contractVersion", "requirementId", "goalId", "repositoryId", "action", "authorityRevision", "scopeDigest", "targetDigest", "planDigest", "requiredMaterial", "environment", "freshnessRequirement", "acquisitionChannel", "materialOwner", "notificationState", "handoffState", "lastMeaningfulStateTransitionAt", "createdAt", "status", "satisfiedAt"] as const;

const MATERIAL_TEXT = /^[A-Za-z0-9][A-Za-z0-9_.:_-]{0,255}$/u;

function materialText(value: unknown, field: string): string {
  if (typeof value !== "string" || !MATERIAL_TEXT.test(value)) throw new Error(`${field} must be a safe material identifier`);
  return value;
}

function materialList(values: readonly string[], field: string): readonly string[] {
  if (!Array.isArray(values) || values.length === 0) throw new Error(`${field} must not be empty`);
  const result = values.map((value, index) => materialText(value, `${field}[${index}]`));
  if (new Set(result).size !== result.length) throw new Error(`${field} contains duplicates`);
  return result;
}

function materialGateAction(value: unknown, field = "action"): string {
  return materialText(value, field);
}

function materialGateTimestamp(value: unknown, field: string): string {
  return timestamp(value as string, field);
}

export function createMaterialGateRequirement(input: CreateMaterialGateRequirementInput): MaterialGateRequirement {
  if (!Number.isSafeInteger(input.authorityRevision) || input.authorityRevision < 1) {
    throw new Error("material requirement authorityRevision must be positive");
  }
  const createdAt = materialGateTimestamp(input.createdAt ?? new Date().toISOString(), "createdAt");
  return {
    contractVersion: MATERIAL_GATE_CONTINUATION_CONTRACT_VERSION,
    requirementId: materialText(input.requirementId, "requirementId"),
    goalId: identifier(input.goalId, "goalId"),
    repositoryId: identifier(input.repositoryId, "repositoryId"),
    action: materialGateAction(input.action),
    authorityRevision: input.authorityRevision,
    scopeDigest: digest(input.scopeDigest, "scopeDigest"),
    targetDigest: optionalDigest(input.targetDigest, "targetDigest"),
    planDigest: optionalDigest(input.planDigest, "planDigest"),
    requiredMaterial: materialList(input.requiredMaterial, "requiredMaterial"),
    environment: materialText(input.environment ?? "UNKNOWN", "environment"),
    freshnessRequirement: "FRESH_REQUIRED",
    acquisitionChannel: input.acquisitionChannel === undefined || input.acquisitionChannel === null ? null : materialText(input.acquisitionChannel, "acquisitionChannel"),
    materialOwner: input.materialOwner === undefined || input.materialOwner === null ? null : materialText(input.materialOwner, "materialOwner"),
    notificationState: "PENDING",
    handoffState: "NOT_SENT",
    lastMeaningfulStateTransitionAt: createdAt,
    createdAt,
    status: "WAITING",
    satisfiedAt: null,
  };
}

function normalizeMaterialGateRequirement(value: unknown): MaterialGateRequirement | null {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  const raw = value as Record<string, unknown>;
  try {
    exactKeys(raw, MATERIAL_GATE_REQUIREMENT_KEYS, "material gate requirement");
    requiredKeys(raw, ["contractVersion", "requirementId", "goalId", "repositoryId", "action", "authorityRevision", "scopeDigest", "targetDigest", "planDigest", "requiredMaterial", "createdAt", "status", "satisfiedAt"], "material gate requirement");
    if (raw.contractVersion !== MATERIAL_GATE_CONTINUATION_CONTRACT_VERSION) throw new Error("material gate requirement version is unsupported");
    if (raw.status !== "WAITING" && raw.status !== "SATISFIED" && raw.status !== "INVALIDATED") throw new Error("material gate requirement status is invalid");
    const base = createMaterialGateRequirement({
      requirementId: raw.requirementId as string,
      goalId: raw.goalId as string,
      repositoryId: raw.repositoryId as string,
      action: raw.action as string,
      authorityRevision: raw.authorityRevision as number,
      scopeDigest: raw.scopeDigest as string,
      targetDigest: raw.targetDigest as string | null,
      planDigest: raw.planDigest as string | null,
      requiredMaterial: raw.requiredMaterial as string[],
      environment: (raw.environment ?? "UNKNOWN") as string,
      acquisitionChannel: (raw.acquisitionChannel ?? null) as string | null,
      materialOwner: (raw.materialOwner ?? null) as string | null,
      createdAt: raw.createdAt as string,
    });
    const freshnessRequirement = raw.freshnessRequirement === undefined ? "FRESH_REQUIRED" : raw.freshnessRequirement;
    const notificationState = raw.notificationState === undefined ? "PENDING" : raw.notificationState;
    const handoffState = raw.handoffState === undefined ? "NOT_SENT" : raw.handoffState;
    const lastMeaningfulStateTransitionAt = raw.lastMeaningfulStateTransitionAt === undefined
      ? base.createdAt
      : materialGateTimestamp(raw.lastMeaningfulStateTransitionAt, "lastMeaningfulStateTransitionAt");
    if (freshnessRequirement !== "FRESH_REQUIRED") throw new Error("material gate freshness requirement is invalid");
    if (notificationState !== "PENDING" && notificationState !== "EMITTED") throw new Error("material gate notification state is invalid");
    if (handoffState !== "NOT_SENT" && handoffState !== "SENT" && handoffState !== "UNRESOLVED") throw new Error("material gate handoff state is invalid");
    const satisfiedAt = raw.satisfiedAt === null ? null : materialGateTimestamp(raw.satisfiedAt, "satisfiedAt");
    if (raw.status === "WAITING" && satisfiedAt !== null) throw new Error("waiting material requirement cannot be satisfied");
    if (raw.status === "SATISFIED" && satisfiedAt === null) throw new Error("satisfied material requirement needs satisfiedAt");
    if (raw.status === "INVALIDATED" && satisfiedAt !== null) throw new Error("invalidated material requirement cannot be satisfied");
    return {
      ...base,
      freshnessRequirement,
      notificationState,
      handoffState,
      lastMeaningfulStateTransitionAt,
      status: raw.status as MaterialGateRequirementStatus,
      satisfiedAt,
    };
  } catch {
    return null;
  }
}

export function validateMaterialReadyEvent(
  event: MaterialReadyEvent | unknown,
  requirement: MaterialGateRequirement,
): MaterialReadyValidation {
  const normalizedRequirement = normalizeMaterialGateRequirement(requirement);
  if (!normalizedRequirement) return { valid: false, reason: "INVALID_RECORD" };
  if (!event || typeof event !== "object" || Array.isArray(event)) return { valid: false, reason: "INVALID_RECORD" };
  const raw = event as Record<string, unknown>;
  try {
    exactKeys(raw, [
      "contractVersion", "requirementId", "goalId", "repositoryId", "action", "authorityRevision",
      "scopeDigest", "targetDigest", "planDigest", "environment", "materialRevision", "provenanceRef", "observedAt",
    ], "material ready event");
    requiredKeys(raw, [
      "contractVersion", "requirementId", "goalId", "repositoryId", "action", "authorityRevision",
      "scopeDigest", "targetDigest", "planDigest", "environment", "materialRevision", "provenanceRef", "observedAt",
    ], "material ready event");
    if (raw.contractVersion !== MATERIAL_GATE_CONTINUATION_CONTRACT_VERSION) return { valid: false, reason: "INVALID_RECORD" };
    const normalizedEvent = {
      contractVersion: MATERIAL_GATE_CONTINUATION_CONTRACT_VERSION,
      requirementId: materialText(raw.requirementId, "requirementId"),
      goalId: identifier(raw.goalId as string, "goalId"),
      repositoryId: identifier(raw.repositoryId as string, "repositoryId"),
      action: materialGateAction(raw.action),
      authorityRevision: raw.authorityRevision as number,
      scopeDigest: digest(raw.scopeDigest, "scopeDigest"),
      targetDigest: optionalDigest(raw.targetDigest, "targetDigest"),
      planDigest: optionalDigest(raw.planDigest, "planDigest"),
      environment: materialText(raw.environment, "environment"),
      materialRevision: materialText(raw.materialRevision, "materialRevision"),
      provenanceRef: materialText(raw.provenanceRef, "provenanceRef"),
      observedAt: materialGateTimestamp(raw.observedAt, "observedAt"),
    } satisfies MaterialReadyEvent;
    if (!Number.isSafeInteger(normalizedEvent.authorityRevision) || normalizedEvent.authorityRevision < 1) return { valid: false, reason: "INVALID_RECORD" };
    if (normalizedEvent.requirementId !== normalizedRequirement.requirementId || normalizedEvent.goalId !== normalizedRequirement.goalId || normalizedEvent.repositoryId !== normalizedRequirement.repositoryId || normalizedEvent.action !== normalizedRequirement.action) return { valid: false, reason: "REQUIREMENT_MISMATCH" };
    if (normalizedEvent.authorityRevision !== normalizedRequirement.authorityRevision) return { valid: false, reason: "AUTHORITY_REVISION_MISMATCH" };
    if (normalizedEvent.scopeDigest !== normalizedRequirement.scopeDigest) return { valid: false, reason: "SCOPE_DIGEST_MISMATCH" };
    if (normalizedEvent.targetDigest !== normalizedRequirement.targetDigest) return { valid: false, reason: "TARGET_DIGEST_MISMATCH" };
    if (normalizedEvent.planDigest !== normalizedRequirement.planDigest) return { valid: false, reason: "PLAN_DIGEST_MISMATCH" };
    if (normalizedEvent.environment !== normalizedRequirement.environment) return { valid: false, reason: "REQUIREMENT_MISMATCH" };
    if (normalizedRequirement.freshnessRequirement === "FRESH_REQUIRED" && Date.parse(normalizedEvent.observedAt) < Date.parse(normalizedRequirement.createdAt)) return { valid: false, reason: "STALE_EVENT" };
    return { valid: true, reason: "PASS" };
  } catch {
    return { valid: false, reason: "INVALID_RECORD" };
  }
}

export function markMaterialGateRequirementSatisfied(
  requirement: MaterialGateRequirement,
  satisfiedAt = new Date().toISOString(),
): MaterialGateRequirement {
  const normalized = normalizeMaterialGateRequirement(requirement);
  if (!normalized) throw new Error("MATERIAL_GATE_REQUIREMENT_INVALID");
  if (normalized.status === "SATISFIED") return normalized;
  if (normalized.status !== "WAITING") throw new Error("MATERIAL_GATE_REQUIREMENT_NOT_WAITING");
  const completedAt = materialGateTimestamp(satisfiedAt, "satisfiedAt");
  return { ...normalized, status: "SATISFIED", satisfiedAt: completedAt, lastMeaningfulStateTransitionAt: completedAt };
}

function normalizeAuthorityRecord(value: unknown): AuthoritySatisfactionRecord | null {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  const raw = value as Record<string, unknown>;
  try {
    exactKeys(raw, AUTHORITY_KEYS, "authority record");
    requiredKeys(raw, AUTHORITY_KEYS, "authority record");
    if (raw.workspaceId !== null && typeof raw.workspaceId !== "string") throw new Error("workspaceId must be null or a string");
    if (raw.validUntil !== null && typeof raw.validUntil !== "string") throw new Error("validUntil must be null or a string");
    if (raw.invalidationReason !== null && typeof raw.invalidationReason !== "string") throw new Error("invalidationReason must be null or a string");
    if (raw.supersessionState !== "ACTIVE" && raw.supersessionState !== "SUPERSEDED" && raw.supersessionState !== "INVALIDATED") throw new Error("supersessionState is invalid");
    const normalized = createAuthoritySatisfactionRecord(raw as unknown as CreateAuthoritySatisfactionRecordInput);
    if (raw.contractVersion !== CONTINUATION_ENGINE_CONTRACT_VERSION || raw.sourceAuthority !== "HUMAN" || raw.materialBoundaryPolicy !== "HUMAN_REQUIRED") return null;
    return { ...normalized, supersessionState: raw.supersessionState, invalidationReason: raw.invalidationReason as string | null };
  } catch {
    return null;
  }
}

function normalizeAuthorityRequest(value: unknown): AuthorityEnvelopeRequest | null {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  const raw = value as Record<string, unknown>;
  try {
    exactKeys(raw, REQUEST_KEYS, "authority request");
    requiredKeys(raw, ["goalId", "workspaceId", "repositoryId", "scope", "capabilities", "authorityRevision"], "authority request");
    const workspaceId = raw.workspaceId === null ? null : identifier(raw.workspaceId as string, "workspaceId");
    if (!Array.isArray(raw.scope)) throw new Error("scope must be an array");
    if (!Array.isArray(raw.capabilities)) throw new Error("capabilities must be an array");
    if (!Number.isSafeInteger(raw.authorityRevision) || (raw.authorityRevision as number) < 1) throw new Error("authorityRevision must be positive");
    const scopeDigest = raw.scopeDigest === undefined ? undefined : digest(raw.scopeDigest, "scopeDigest");
    const targetDigest = optionalDigest(raw.targetDigest, "targetDigest");
    const planDigest = optionalDigest(raw.planDigest, "planDigest");
    return {
      goalId: identifier(raw.goalId as string, "goalId"),
      workspaceId,
      repositoryId: identifier(raw.repositoryId as string, "repositoryId"),
      scope: scope(raw.scope as string[], "scope"),
      capabilities: capabilities(raw.capabilities as ContinuationCapability[], "capabilities"),
      authorityRevision: raw.authorityRevision as number,
      ...(scopeDigest === undefined ? {} : { scopeDigest }),
      targetDigest,
      planDigest,
    };
  } catch {
    return null;
  }
}

function digest(value: unknown, field: string): string {
  if (typeof value !== "string" || !DIGEST.test(value)) throw new Error(`${field} must be a sha256 digest`);
  return value.toLowerCase();
}

function optionalDigest(value: unknown, field: string): string | null {
  if (value === undefined || value === null) return null;
  return digest(value, field);
}

export function createAuthoritySatisfactionRecord(input: CreateAuthoritySatisfactionRecordInput): AuthoritySatisfactionRecord {
  const approvedAt = timestamp(input.approvedAt ?? new Date().toISOString(), "approvedAt");
  const validUntil = input.validUntil === undefined || input.validUntil === null ? null : timestamp(input.validUntil, "validUntil");
  if (!Number.isSafeInteger(input.authorityRevision) || input.authorityRevision < 1) throw new Error("authorityRevision must be positive");
  if (validUntil !== null && Date.parse(validUntil) <= Date.parse(approvedAt)) throw new Error("validUntil must be after approvedAt");
  return {
    contractVersion: CONTINUATION_ENGINE_CONTRACT_VERSION,
    recordId: identifier(input.recordId, "recordId"),
    goalId: identifier(input.goalId, "goalId"),
    workspaceId: input.workspaceId === undefined || input.workspaceId === null ? null : identifier(input.workspaceId, "workspaceId"),
    repositoryId: identifier(input.repositoryId, "repositoryId"),
    approvedScope: scope(input.approvedScope, "approvedScope"),
    allowedCapabilities: capabilities(input.allowedCapabilities, "allowedCapabilities"),
    authorityRevision: input.authorityRevision,
    approvedBy: identifier(input.approvedBy, "approvedBy"),
    approvalEvidenceRef: identifier(input.approvalEvidenceRef, "approvalEvidenceRef"),
    approvedAt,
    validUntil,
    materialBoundaryPolicy: "HUMAN_REQUIRED",
    supersessionState: "ACTIVE",
    invalidationReason: null,
    sourceAuthority: "HUMAN",
    executionContextId: identifier(input.executionContextId, "executionContextId"),
  };
}

function materialOperation(value: unknown, field = "operation"): MaterialOperation {
  if (typeof value !== "string" || !(MATERIAL_OPERATIONS as readonly string[]).includes(value)) throw new Error(`${field} must be a registered material operation`);
  return value as MaterialOperation;
}

export function createMaterialAuthorizationGrant(input: CreateMaterialAuthorizationGrantInput): MaterialAuthorizationGrant {
  const approvedAt = timestamp(input.approvedAt ?? new Date().toISOString(), "approvedAt");
  const expiresAt = input.expiresAt === undefined || input.expiresAt === null ? null : timestamp(input.expiresAt, "expiresAt");
  if (expiresAt !== null && Date.parse(expiresAt) <= Date.parse(approvedAt)) throw new Error("expiresAt must be after approvedAt");
  if (!Number.isSafeInteger(input.authorityRevision) || input.authorityRevision < 1) throw new Error("authorityRevision must be positive");
  const replayPolicy = input.replayPolicy ?? "REPLAYABLE_UNTIL_CONSUMED";
  if (replayPolicy !== "REPLAYABLE_UNTIL_CONSUMED" && replayPolicy !== "SINGLE_USE") throw new Error("replayPolicy is invalid");
  return {
    contractVersion: CONTINUATION_ENGINE_CONTRACT_VERSION,
    approvalRef: identifier(input.approvalRef, "approvalRef"),
    goalId: identifier(input.goalId, "goalId"),
    operation: materialOperation(input.operation),
    scopeDigest: digest(input.scopeDigest, "scopeDigest"),
    targetDigest: input.targetDigest === undefined || input.targetDigest === null ? null : digest(input.targetDigest, "targetDigest"),
    planDigest: input.planDigest === undefined || input.planDigest === null ? null : digest(input.planDigest, "planDigest"),
    authorityRevision: input.authorityRevision,
    approvedAt,
    expiresAt,
    status: "ACTIVE",
    replayPolicy,
    replayCount: 0,
    lastReplayedAt: null,
    consumedAt: null,
    consumedBy: null,
    consumptionRef: null,
  };
}

function normalizeMaterialAuthorizationGrant(value: unknown): MaterialAuthorizationGrant | null {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  const raw = value as Record<string, unknown>;
  try {
    exactKeys(raw, MATERIAL_AUTHORIZATION_KEYS, "material authorization");
    requiredKeys(raw, MATERIAL_AUTHORIZATION_KEYS, "material authorization");
    if (raw.contractVersion !== CONTINUATION_ENGINE_CONTRACT_VERSION) throw new Error("contractVersion is unsupported");
    if (!(MATERIAL_AUTHORIZATION_STATUSES as readonly string[]).includes(raw.status as string)) throw new Error("status is invalid");
    if (raw.replayPolicy !== "REPLAYABLE_UNTIL_CONSUMED" && raw.replayPolicy !== "SINGLE_USE") throw new Error("replayPolicy is invalid");
    if (!Number.isSafeInteger(raw.replayCount) || (raw.replayCount as number) < 0) throw new Error("replayCount is invalid");
    const base = createMaterialAuthorizationGrant({
      approvalRef: raw.approvalRef as string,
      goalId: raw.goalId as string,
      operation: raw.operation as MaterialOperation,
      scopeDigest: raw.scopeDigest as string,
      targetDigest: raw.targetDigest as string | null,
      planDigest: raw.planDigest as string | null,
      authorityRevision: raw.authorityRevision as number,
      approvedAt: raw.approvedAt as string,
      expiresAt: raw.expiresAt as string | null,
      replayPolicy: raw.replayPolicy as MaterialAuthorizationReplayPolicy,
    });
    const lastReplayedAt = raw.lastReplayedAt === null ? null : timestamp(raw.lastReplayedAt as string, "lastReplayedAt");
    const consumedAt = raw.consumedAt === null ? null : timestamp(raw.consumedAt as string, "consumedAt");
    const consumedBy = raw.consumedBy === null ? null : identifier(raw.consumedBy as string, "consumedBy");
    const consumptionRef = raw.consumptionRef === null ? null : identifier(raw.consumptionRef as string, "consumptionRef");
    if (raw.status === "CONSUMED" && (!consumedAt || !consumedBy || !consumptionRef)) throw new Error("consumed authorization must have consumption evidence");
    if (raw.status !== "CONSUMED" && (consumedAt !== null || consumedBy !== null || consumptionRef !== null)) throw new Error("non-consumed authorization cannot have consumption evidence");
    return {
      ...base,
      status: raw.status as MaterialAuthorizationStatus,
      replayCount: raw.replayCount as number,
      lastReplayedAt,
      consumedAt,
      consumedBy,
      consumptionRef,
    };
  } catch {
    return null;
  }
}

function normalizeMaterialAuthorizationRequest(value: MaterialAuthorizationRequest): MaterialAuthorizationRequest | null {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  try {
    const raw = value as unknown as Record<string, unknown>;
    exactKeys(raw, ["goalId", "operation", "scopeDigest", "targetDigest", "planDigest", "authorityRevision"], "material authorization request");
    requiredKeys(raw, ["goalId", "operation", "scopeDigest", "authorityRevision"], "material authorization request");
    if (!Number.isSafeInteger(raw.authorityRevision) || (raw.authorityRevision as number) < 1) throw new Error("authorityRevision is invalid");
    return {
      goalId: identifier(raw.goalId as string, "goalId"),
      operation: materialOperation(raw.operation),
      scopeDigest: digest(raw.scopeDigest, "scopeDigest"),
      targetDigest: optionalDigest(raw.targetDigest, "targetDigest"),
      planDigest: optionalDigest(raw.planDigest, "planDigest"),
      authorityRevision: raw.authorityRevision as number,
    };
  } catch {
    return null;
  }
}

export function validateMaterialAuthorization(
  grant: MaterialAuthorizationGrant | null,
  request: MaterialAuthorizationRequest,
  now = new Date(),
): MaterialAuthorizationValidation {
  if (!grant) return { valid: false, reason: "MISSING_APPROVAL" };
  const normalizedGrant = normalizeMaterialAuthorizationGrant(grant);
  const normalizedRequest = normalizeMaterialAuthorizationRequest(request);
  if (!normalizedGrant || !normalizedRequest) return { valid: false, reason: "INVALID_RECORD" };
  if (normalizedGrant.status === "REVOKED") return { valid: false, reason: "REVOKED_APPROVAL" };
  if (normalizedGrant.status === "CONSUMED") return { valid: false, reason: "CONSUMED_APPROVAL" };
  if (normalizedGrant.status === "EXPIRED" || (normalizedGrant.expiresAt !== null && Date.parse(normalizedGrant.expiresAt) <= now.getTime())) return { valid: false, reason: "EXPIRED_APPROVAL" };
  if (normalizedGrant.goalId !== normalizedRequest.goalId) return { valid: false, reason: "GOAL_MISMATCH" };
  if (normalizedGrant.operation !== normalizedRequest.operation) return { valid: false, reason: "OPERATION_MISMATCH" };
  if (normalizedGrant.scopeDigest !== normalizedRequest.scopeDigest) return { valid: false, reason: "SCOPE_DIGEST_MISMATCH" };
  if (normalizedGrant.targetDigest !== (normalizedRequest.targetDigest ?? null)) return { valid: false, reason: "TARGET_DIGEST_MISMATCH" };
  if (normalizedGrant.planDigest !== (normalizedRequest.planDigest ?? null)) return { valid: false, reason: "PLAN_DIGEST_MISMATCH" };
  if (normalizedGrant.authorityRevision !== normalizedRequest.authorityRevision) return { valid: false, reason: "AUTHORITY_REVISION_MISMATCH" };
  return { valid: true, reason: "PASS" };
}

export function markMaterialAuthorizationReplayed(grant: MaterialAuthorizationGrant, replayedAt = new Date().toISOString()): MaterialAuthorizationGrant {
  const normalized = normalizeMaterialAuthorizationGrant(grant);
  if (!normalized) throw new Error("MATERIAL_AUTHORIZATION_INVALID");
  if (normalized.status !== "ACTIVE") throw new Error("MATERIAL_AUTHORIZATION_NOT_REPLAYABLE");
  if (normalized.replayPolicy === "SINGLE_USE" && normalized.replayCount > 0) throw new Error("MATERIAL_AUTHORIZATION_SINGLE_USE");
  if (normalized.expiresAt !== null && Date.parse(normalized.expiresAt) <= Date.parse(replayedAt)) throw new Error("MATERIAL_AUTHORIZATION_EXPIRED");
  return { ...normalized, replayCount: normalized.replayCount + 1, lastReplayedAt: timestamp(replayedAt, "replayedAt") };
}

export function markMaterialAuthorizationExpired(grant: MaterialAuthorizationGrant, expiredAt = new Date().toISOString()): MaterialAuthorizationGrant {
  const normalized = normalizeMaterialAuthorizationGrant(grant);
  if (!normalized) throw new Error("MATERIAL_AUTHORIZATION_INVALID");
  const at = timestamp(expiredAt, "expiredAt");
  if (normalized.status !== "ACTIVE" || normalized.expiresAt === null || Date.parse(normalized.expiresAt) > Date.parse(at)) throw new Error("MATERIAL_AUTHORIZATION_NOT_EXPIRED");
  return { ...normalized, status: "EXPIRED" };
}

export function revokeMaterialAuthorization(grant: MaterialAuthorizationGrant): MaterialAuthorizationGrant {
  const normalized = normalizeMaterialAuthorizationGrant(grant);
  if (!normalized) throw new Error("MATERIAL_AUTHORIZATION_INVALID");
  if (normalized.status !== "ACTIVE") throw new Error("MATERIAL_AUTHORIZATION_NOT_ACTIVE");
  return { ...normalized, status: "REVOKED" };
}

export function consumeMaterialAuthorization(
  grant: MaterialAuthorizationGrant,
  consumptionRef: string,
  consumedBy: string,
  consumedAt = new Date().toISOString(),
): MaterialAuthorizationGrant {
  const normalized = normalizeMaterialAuthorizationGrant(grant);
  if (!normalized) throw new Error("MATERIAL_AUTHORIZATION_INVALID");
  const normalizedConsumptionRef = identifier(consumptionRef, "consumptionRef");
  const normalizedConsumedBy = identifier(consumedBy, "consumedBy");
  const normalizedConsumedAt = timestamp(consumedAt, "consumedAt");
  if (normalized.status === "CONSUMED") {
    if (normalized.consumptionRef === normalizedConsumptionRef) return normalized;
    throw new Error("MATERIAL_AUTHORIZATION_ALREADY_CONSUMED");
  }
  if (normalized.status === "REVOKED") throw new Error("MATERIAL_AUTHORIZATION_REVOKED");
  if (normalized.status === "EXPIRED" || (normalized.expiresAt !== null && Date.parse(normalized.expiresAt) <= Date.parse(normalizedConsumedAt))) throw new Error("MATERIAL_AUTHORIZATION_EXPIRED");
  return { ...normalized, status: "CONSUMED", consumedAt: normalizedConsumedAt, consumedBy: normalizedConsumedBy, consumptionRef: normalizedConsumptionRef };
}

const subset = <T>(requested: readonly T[], approved: readonly T[]): boolean => {
  const allowed = new Set(approved);
  return requested.every(value => allowed.has(value));
};

export function validateAuthorityEnvelope(authority: AuthoritySatisfactionRecord | null, request: AuthorityEnvelopeRequest, now = new Date()): AuthorityValidation {
  if (!authority) return { valid: false, reason: "MISSING_APPROVAL" };
  const normalizedAuthority = normalizeAuthorityRecord(authority);
  const normalizedRequest = normalizeAuthorityRequest(request);
  if (!normalizedAuthority || !normalizedRequest) return { valid: false, reason: "INVALID_RECORD" };
  if (normalizedAuthority.supersessionState === "SUPERSEDED") return { valid: false, reason: "SUPERSEDED_APPROVAL" };
  if (normalizedAuthority.supersessionState === "INVALIDATED") return { valid: false, reason: "INVALIDATED_APPROVAL" };
  if (normalizedAuthority.validUntil !== null && Date.parse(normalizedAuthority.validUntil) <= now.getTime()) return { valid: false, reason: "EXPIRED_APPROVAL" };
  if (normalizedAuthority.goalId !== normalizedRequest.goalId) return { valid: false, reason: "GOAL_MISMATCH" };
  if (normalizedAuthority.repositoryId !== normalizedRequest.repositoryId) return { valid: false, reason: "REPOSITORY_MISMATCH" };
  if ((normalizedAuthority.workspaceId ?? null) !== (normalizedRequest.workspaceId ?? null)) return { valid: false, reason: "WORKSPACE_MISMATCH" };
  if (normalizedAuthority.authorityRevision !== normalizedRequest.authorityRevision) return { valid: false, reason: "AUTHORITY_REVISION_MISMATCH" };
  if (!subset(normalizedRequest.scope, normalizedAuthority.approvedScope)) return { valid: false, reason: "SCOPE_EXPANSION" };
  if (!subset(normalizedRequest.capabilities, normalizedAuthority.allowedCapabilities)) return { valid: false, reason: "CAPABILITY_EXPANSION" };
  return { valid: true, reason: "PASS" };
}

export function classifyMaterialOperation(operation: ContinuationOperation | undefined): "MATERIAL_GATE" | "NON_MATERIAL" | "UNKNOWN" {
  if (operation === undefined || ["NONE", "READ", "TEST", "BUILD", "RUNTIME_PROBE", "EVIDENCE_COLLECTION", "AUTO_REPAIR", "LOCAL_COMMIT", "COMMIT"].includes(operation as never)) return "NON_MATERIAL";
  if ((MATERIAL_OPERATIONS as readonly string[]).includes(operation)) return "MATERIAL_GATE";
  return "UNKNOWN";
}

function requiredCapability(operation: ContinuationOperation | undefined): ContinuationCapability | null {
  switch (operation) {
    case "READ": return "LOCAL_REPO_READONLY";
    case "TEST":
    case "BUILD":
    case "RUNTIME_PROBE": return "TEST_BUILD";
    case "EVIDENCE_COLLECTION": return "INDEPENDENT_VERIFIER";
    case "AUTO_REPAIR": return "AUTO_REPAIR";
    case "LOCAL_COMMIT":
    case "COMMIT": return "GIT_LIFECYCLE";
    default: return null;
  }
}

function requiredCapabilitiesForLane(lane: ContinuationLane): readonly ContinuationCapability[] {
  if (lane.requiredCapabilities) return lane.requiredCapabilities;
  switch (lane.mode) {
    case "READONLY": return ["LOCAL_REPO_READONLY"];
    case "WRITER": return ["LOCAL_SOURCE_WRITE"];
    case "VERIFIER": return ["INDEPENDENT_VERIFIER"];
    case "REPAIR": return ["AUTO_REPAIR"];
  }
}

function laneAuthorityReason(lane: ContinuationLane, request: AuthorityEnvelopeRequest): string | null {
  if (!subset(lane.scope, request.scope)) return `Lane ${lane.laneId} expands the approved scope.`;
  if (!subset(requiredCapabilitiesForLane(lane), request.capabilities)) return `Lane ${lane.laneId} requires a capability outside the approved envelope.`;
  return null;
}

function depsPass(lane: ContinuationLane, byId: Map<string, ContinuationLane>): boolean {
  return lane.dependencies.every(dependency => byId.get(dependency)?.status === "PASS");
}

export function scheduleReadyLanes(lanes: readonly ContinuationLane[]): ReadyDagSchedule {
  const laneIds = lanes.map(lane => lane && typeof lane === "object" ? lane.laneId : "");
  if (new Set(laneIds).size !== laneIds.length) throw new Error("INVALID_SCHEDULER_STATE: duplicate lane id");
  const byId = new Map(lanes.map(lane => [lane.laneId, lane]));
  for (const lane of lanes) {
    if (!lane || typeof lane !== "object" || Array.isArray(lane)) throw new Error("INVALID_SCHEDULER_STATE: malformed lane");
    const rawLane = lane as unknown as Record<string, unknown>;
    exactKeys(rawLane, LANE_KEYS, "lane");
    requiredKeys(rawLane, ["laneId", "mode", "status", "dependencies", "scope"], "lane");
    if (!IDENTIFIER.test(lane.laneId) || !("READONLY" === lane.mode || "WRITER" === lane.mode || "VERIFIER" === lane.mode || "REPAIR" === lane.mode) || !("READY" === lane.status || "RUNNING" === lane.status || "PASS" === lane.status || "FAIL" === lane.status || "BLOCKED" === lane.status || "WAITING" === lane.status) || !Array.isArray(lane.dependencies) || !Array.isArray(lane.scope) || (lane.materialGate !== undefined && typeof lane.materialGate !== "boolean") || (lane.repairable !== undefined && typeof lane.repairable !== "boolean") || (lane.requiredCapabilities !== undefined && !Array.isArray(lane.requiredCapabilities))) throw new Error("INVALID_SCHEDULER_STATE: malformed lane");
    scope(lane.scope, `lane ${lane.laneId} scope`);
    if (lane.requiredCapabilities) capabilities(lane.requiredCapabilities, `lane ${lane.laneId} capabilities`);
    for (const dependency of lane.dependencies) if (typeof dependency !== "string" || !IDENTIFIER.test(dependency)) throw new Error("INVALID_SCHEDULER_STATE: malformed dependency");
    if (lane.dependencies.includes(lane.laneId)) throw new Error("INVALID_SCHEDULER_STATE: self dependency");
    for (const dependency of lane.dependencies) if (!byId.has(dependency)) throw new Error("INVALID_SCHEDULER_STATE: missing dependency");
  }
  const visiting = new Set<string>();
  const visited = new Set<string>();
  const visit = (laneId: string): void => {
    if (visiting.has(laneId)) throw new Error("INVALID_SCHEDULER_STATE: dependency cycle");
    if (visited.has(laneId)) return;
    visiting.add(laneId);
    for (const dependency of byId.get(laneId)?.dependencies ?? []) visit(dependency);
    visiting.delete(laneId);
    visited.add(laneId);
  };
  for (const laneId of laneIds) visit(laneId);
  const ready = lanes.filter(lane => lane.status === "READY" && depsPass(lane, byId));
  const blocked = lanes.filter(lane => lane.status === "BLOCKED" || (lane.status === "READY" && !depsPass(lane, byId))).map(lane => lane.laneId);
  const batches: ScheduleBatch[] = [];
  const readonlyIds = ready.filter(lane => lane.mode === "READONLY").map(lane => lane.laneId);
  const verifierIds = ready.filter(lane => lane.mode === "VERIFIER").map(lane => lane.laneId);
  if (readonlyIds.length > 0) batches.push({ mode: "PARALLEL_READ_ONLY", laneIds: readonlyIds });
  if (verifierIds.length > 0) batches.push({ mode: "PARALLEL_VERIFIER", laneIds: verifierIds });
  for (const lane of ready.filter(lane => lane.mode === "WRITER" || lane.mode === "REPAIR")) batches.push({ mode: "SINGLE_SERIAL_WRITER", laneIds: [lane.laneId] });
  return { batches, readyLaneIds: ready.map(lane => lane.laneId), blockedLaneIds: blocked };
}

/** Execute one already-authorized schedule; readonly/verifier batches fan out, writers stay serial. */
export async function runReadySchedule(
  schedule: ReadyDagSchedule,
  lanes: readonly ContinuationLane[],
  runner: (lane: ContinuationLane) => Promise<LaneRunResult>,
): Promise<readonly LaneRunResult[]> {
  const expected = scheduleReadyLanes(lanes);
  validateReadySchedule(schedule, expected);
  const byId = new Map(lanes.map(lane => [lane.laneId, lane]));
  const results: LaneRunResult[] = [];
  for (const batch of schedule.batches) {
    const batchLanes = batch.laneIds.map(laneId => byId.get(laneId));
    if (batchLanes.some(lane => !lane)) throw new Error("INVALID_SCHEDULER_STATE: batch references unknown lane");
    const resolved = batchLanes as ContinuationLane[];
    const runOne = async (lane: ContinuationLane): Promise<LaneRunResult> => {
      const result = await runner(lane);
      if (!result || result.laneId !== lane.laneId || (result.status !== "PASS" && result.status !== "FAIL")) throw new Error("CONTINUATION_RUNNER_RESULT_INVALID");
      return result;
    };
    const batchResults = batch.mode === "SINGLE_SERIAL_WRITER"
      ? [await runOne(resolved[0])]
      : await Promise.all(resolved.map(lane => runOne(lane)));
    results.push(...batchResults);
  }
  return results;
}

function validateReadySchedule(schedule: ReadyDagSchedule, expected: ReadyDagSchedule): void {
  if (!schedule || typeof schedule !== "object" || Array.isArray(schedule)) throw new Error("INVALID_SCHEDULER_STATE: malformed schedule");
  const rawSchedule = schedule as unknown as Record<string, unknown>;
  exactKeys(rawSchedule, ["batches", "readyLaneIds", "blockedLaneIds"], "schedule");
  requiredKeys(rawSchedule, ["batches", "readyLaneIds", "blockedLaneIds"], "schedule");
  if (!Array.isArray(schedule.batches) || !Array.isArray(schedule.readyLaneIds) || !Array.isArray(schedule.blockedLaneIds)) throw new Error("INVALID_SCHEDULER_STATE: malformed schedule");
  const seen = new Set<string>();
  for (const batch of schedule.batches) {
    if (!batch || typeof batch !== "object" || Array.isArray(batch)) throw new Error("INVALID_SCHEDULER_STATE: malformed schedule batch");
    const rawBatch = batch as unknown as Record<string, unknown>;
    exactKeys(rawBatch, ["mode", "laneIds"], "schedule batch");
    requiredKeys(rawBatch, ["mode", "laneIds"], "schedule batch");
    if (!(batch.mode === "PARALLEL_READ_ONLY" || batch.mode === "PARALLEL_VERIFIER" || batch.mode === "SINGLE_SERIAL_WRITER") || !Array.isArray(batch.laneIds) || batch.laneIds.length === 0) throw new Error("INVALID_SCHEDULER_STATE: malformed schedule batch");
    for (const laneId of batch.laneIds) {
      if (typeof laneId !== "string" || seen.has(laneId)) throw new Error("INVALID_SCHEDULER_STATE: duplicate or malformed scheduled lane");
      seen.add(laneId);
    }
  }
  const same = (left: unknown, right: unknown): boolean => JSON.stringify(left) === JSON.stringify(right);
  if (!same(schedule.batches, expected.batches) || !same(schedule.readyLaneIds, expected.readyLaneIds) || !same(schedule.blockedLaneIds, expected.blockedLaneIds)) throw new Error("INVALID_SCHEDULER_STATE: schedule is not current for lane state");
}

export function evaluateClosure(criteria: readonly CriterionState[], lanes: readonly ContinuationLane[]): ClosureEvaluation {
  if (criteria.length === 0) return { state: "NOT_PROVEN", reason: "No authoritative Goal criteria are present." };
  if (criteria.some(criterion => criterion.status === "BLOCKED" && criterion.materialGate)) return { state: "BLOCKED_MATERIAL_GATE", reason: "A required criterion is blocked by a material gate." };
  if (criteria.some(criterion => criterion.status === "BLOCKED")) return { state: "BLOCKED_LANE", reason: "A criterion is blocked while unrelated lanes may continue." };
  const required = criteria.filter(criterion => criterion.required);
  if (required.length === 0 || required.some(criterion => criterion.status !== "PASS")) return { state: "IN_PROGRESS", reason: "Required criteria are not all PASS." };
  if (lanes.some(lane => lane.status === "FAIL")) return { state: "IN_PROGRESS", reason: "A lane failed and requires repair or verification." };
  if (lanes.some(lane => ["READY", "RUNNING", "WAITING"].includes(lane.status))) return { state: "PHASE_COMPLETE", reason: "Criteria pass but executable lanes remain." };
  return { state: "GOAL_COMPLETE", reason: "All required criteria PASS and no executable lane remains." };
}

export function discoverSuccessor(input: SuccessorDiscoveryInput): SuccessorDiscoveryResult {
  const candidates: Array<{ candidate: SuccessorCandidate | null | undefined; expectedSource: SuccessorCandidate["source"] }> = [
    { candidate: input.explicitPmApproved, expectedSource: "PM_APPROVED" },
    { candidate: input.roadmapSuccessor, expectedSource: "ROADMAP" },
    { candidate: input.derivedSuccessor, expectedSource: "DERIVED" },
  ];
  for (const entry of candidates) {
    if (entry.candidate === null || entry.candidate === undefined) continue;
    if (entry.candidate.source !== entry.expectedSource) return { state: "INVALID", candidate: null, source: null };
    return { state: "FOUND", candidate: entry.candidate, source: entry.candidate.source };
  }
  return { state: "NO_SUCCESSOR", candidate: null, source: null };
}

export function admitSuccessor(authority: AuthoritySatisfactionRecord | null, candidate: SuccessorCandidate | null, now = new Date()): SuccessorAdmissionResult {
  if (!candidate) return { state: "FAIL_CLOSED", reason: "No successor candidate was supplied." };
  if (!IDENTIFIER.test(candidate.goalId) || !IDENTIFIER.test(candidate.repositoryId) || (candidate.workspaceId !== undefined && candidate.workspaceId !== null && !IDENTIFIER.test(candidate.workspaceId)) || !Array.isArray(candidate.scope) || !Array.isArray(candidate.capabilities) || !Number.isSafeInteger(candidate.authorityRevision) || candidate.authorityRevision < 1 || !(candidate.source === "PM_APPROVED" || candidate.source === "ROADMAP" || candidate.source === "DERIVED")) return { state: "FAIL_CLOSED", reason: "Successor candidate is malformed." };
  try { scope(candidate.scope, "successor scope"); capabilities(candidate.capabilities, "successor capabilities"); } catch (error) { return { state: "FAIL_CLOSED", reason: error instanceof Error ? error.message : "Successor candidate is malformed." }; }
  const kind = candidate.kind ?? "SAME_GOAL_CONTINUATION";
  if (kind !== "SAME_GOAL_CONTINUATION" && kind !== "NEW_GOAL") return { state: "FAIL_CLOSED", reason: "Successor candidate kind is unknown." };
  if (kind === "SAME_GOAL_CONTINUATION" && authority && candidate.goalId !== authority.goalId) return { state: "HUMAN_GATE_REQUIRED", reason: "A same-Goal continuation cannot change Goal identity." };
  if (kind === "NEW_GOAL" && authority && candidate.goalId === authority.goalId) return { state: "FAIL_CLOSED", reason: "A new-Goal successor must have distinct Goal identity." };
  const validation = validateAuthorityEnvelope(authority, { goalId: candidate.goalId, workspaceId: candidate.workspaceId, repositoryId: candidate.repositoryId, scope: candidate.scope, capabilities: candidate.capabilities, authorityRevision: candidate.authorityRevision }, now);
  if (kind === "NEW_GOAL" && validation.reason === "GOAL_MISMATCH") return { state: "HUMAN_GATE_REQUIRED", reason: "A new Goal successor requires a new Human authority boundary." };
  if (validation.valid) return { state: "PASS", reason: "Successor is inside the active authority envelope." };
  if (["MISSING_APPROVAL", "GOAL_MISMATCH", "REPOSITORY_MISMATCH", "WORKSPACE_MISMATCH", "SCOPE_EXPANSION", "CAPABILITY_EXPANSION"].includes(validation.reason)) return { state: "HUMAN_GATE_REQUIRED", reason: `Successor requires a new Human authority boundary: ${validation.reason}.` };
  return { state: "FAIL_CLOSED", reason: `Successor admission denied: ${validation.reason}.` };
}

export function evaluateContinuation(input: ContinuationEvaluationInput, now = new Date()): ContinuationEvaluation {
  const schedule = scheduleReadyLanes(input.lanes);
  const authority = validateAuthorityEnvelope(input.authority, input.request, now);
  if (input.unknownState) return { outcome: "FAIL_CLOSED", reason: "Unknown continuation state denies execution.", authority, schedule };
  if (!authority.valid) return { outcome: authority.reason === "MISSING_APPROVAL" ? "HUMAN_MATERIAL_GATE" : "FAIL_CLOSED", reason: `Continuation authority is not valid: ${authority.reason}.`, authority, schedule };
  const operationClass = classifyMaterialOperation(input.operation);
  const materialAuthorization = operationClass === "MATERIAL_GATE"
    ? input.request.scopeDigest
      ? validateMaterialAuthorization(input.materialAuthorization ?? null, {
        goalId: input.request.goalId,
        operation: input.operation as string,
        scopeDigest: input.request.scopeDigest,
        targetDigest: input.request.targetDigest ?? null,
        planDigest: input.request.planDigest ?? null,
        authorityRevision: input.request.authorityRevision,
      }, now)
      : { valid: false, reason: "MISSING_APPROVAL" as const }
    : undefined;
  if (materialAuthorization && !materialAuthorization.valid) {
    if (materialAuthorization.reason === "INVALID_RECORD" && input.materialAuthorization) {
      return { outcome: "FAIL_CLOSED", reason: "Material authorization request is malformed.", authority, schedule, materialAuthorization };
    }
    return { outcome: "HUMAN_MATERIAL_GATE", reason: `Material operation requires exact approval: ${materialAuthorization.reason}.`, authority, schedule, materialAuthorization };
  }
  for (const lane of input.lanes.filter(lane => lane.status === "READY")) {
    const laneReason = laneAuthorityReason(lane, input.request);
    if (laneReason) return { outcome: "FAIL_CLOSED", reason: laneReason, authority, schedule };
    if (lane.materialGate && !materialAuthorization?.valid) return { outcome: "HUMAN_MATERIAL_GATE", reason: `Lane ${lane.laneId} is marked as a material gate.`, authority, schedule, materialAuthorization };
  }
  if (operationClass === "UNKNOWN") return { outcome: "FAIL_CLOSED", reason: "Unknown protected operation denies continuation.", authority, schedule };
  const operationCapability = requiredCapability(input.operation);
  if (operationCapability && !input.request.capabilities.includes(operationCapability)) return { outcome: "FAIL_CLOSED", reason: `Operation ${input.operation} requires capability ${operationCapability}.`, authority, schedule };
  if (input.lanes.some(lane => lane.status === "FAIL" && lane.repairable !== false)) {
    if (!input.lanes.some(lane => lane.mode === "REPAIR" && lane.status === "READY")) return { outcome: "FAIL_CLOSED", reason: "A repairable failure has no READY repair lane.", authority, schedule };
    return { outcome: "AUTO_REPAIR", reason: "A concrete repairable lane failure is ready for the single writer.", authority, schedule };
  }
  const byId = new Map(input.lanes.map(lane => [lane.laneId, lane]));
  if (input.lanes.some(lane => lane.mode === "VERIFIER" && lane.status === "READY" && depsPass(lane, byId))) return { outcome: "RUN_VERIFIER", reason: "Independent verifier lane is ready.", authority, schedule };
  if (schedule.readyLaneIds.length > 0) return { outcome: "CONTINUE_READY_LANES", reason: materialAuthorization?.valid ? "REUSE_APPROVAL: exact material authorization remains valid and READY work can continue." : "At least one independent READY lane can continue.", authority, schedule, materialAuthorization };
  if (input.lanes.some(lane => lane.status === "BLOCKED")) return { outcome: "BLOCK_LANE_ONLY", reason: "A lane is blocked and no unrelated READY lane remains.", authority, schedule };
  if (input.lanes.some(lane => lane.status === "RUNNING" || lane.status === "WAITING")) return { outcome: "WAIT_FOR_DEPENDENCY", reason: "Continuation is waiting for an active dependency.", authority, schedule };
  const closure = evaluateClosure(input.criteria ?? [], input.lanes);
  if (closure.state === "GOAL_COMPLETE") {
    if (input.successor === undefined) return { outcome: "DISCOVER_SUCCESSOR", reason: "Goal criteria are complete; successor discovery is the next event.", authority, schedule };
    if (input.successor === null) return { outcome: "CLOSE_GOAL", reason: "Goal criteria are complete and successor discovery found no candidate.", authority, schedule };
    const successor = admitSuccessor(input.authority, input.successor, now);
    if (successor.state === "HUMAN_GATE_REQUIRED") return { outcome: "HUMAN_MATERIAL_GATE", reason: successor.reason, authority, schedule };
    if (successor.state === "FAIL_CLOSED") return { outcome: "FAIL_CLOSED", reason: successor.reason, authority, schedule };
    return { outcome: "ADMIT_SUCCESSOR", reason: successor.reason, authority, schedule };
  }
  if (closure.state === "PHASE_COMPLETE" || closure.state === "LANE_COMPLETE") return { outcome: "CLOSE_LANE", reason: closure.reason, authority, schedule };
  return { outcome: "WAIT_FOR_DEPENDENCY", reason: closure.reason, authority, schedule };
}

/** Durable exact-scope material approval record used by continuation readback. */
export class FileMaterialAuthorizationStore {
  constructor(private readonly filePath: string) {}

  async write(grant: MaterialAuthorizationGrant): Promise<void> {
    const normalized = normalizeMaterialAuthorizationGrant(grant);
    if (!normalized) throw new Error("MATERIAL_AUTHORIZATION_INVALID");
    await fs.mkdir(path.dirname(this.filePath), { recursive: true, mode: 0o700 });
    const temporaryPath = `${this.filePath}.${process.pid}.${Date.now()}.tmp`;
    const handle = await fs.open(temporaryPath, "w", 0o600);
    try {
      await handle.writeFile(`${JSON.stringify(normalized, null, 2)}\n`, "utf8");
      await handle.sync();
    } finally {
      await handle.close();
    }
    await fs.rename(temporaryPath, this.filePath);
    const directoryHandle = await fs.open(path.dirname(this.filePath), "r");
    try { await directoryHandle.sync(); } finally { await directoryHandle.close(); }
  }

  async read(): Promise<MaterialAuthorizationGrant | null> {
    try {
      const raw = JSON.parse(await fs.readFile(this.filePath, "utf8")) as MaterialAuthorizationGrant;
      const normalized = normalizeMaterialAuthorizationGrant(raw);
      if (!normalized) throw new Error("MATERIAL_AUTHORIZATION_INVALID");
      return normalized;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") return null;
      throw error;
    }
  }

  async markReplayed(replayedAt = new Date().toISOString()): Promise<MaterialAuthorizationGrant> {
    const current = await this.read();
    if (!current) throw new Error("MATERIAL_AUTHORIZATION_MISSING");
    const next = markMaterialAuthorizationReplayed(current, replayedAt);
    await this.write(next);
    return next;
  }

  async consume(consumptionRef: string, consumedBy: string, consumedAt = new Date().toISOString()): Promise<MaterialAuthorizationGrant> {
    const current = await this.read();
    if (!current) throw new Error("MATERIAL_AUTHORIZATION_MISSING");
    const next = consumeMaterialAuthorization(current, consumptionRef, consumedBy, consumedAt);
    await this.write(next);
    return next;
  }

  async expire(expiredAt = new Date().toISOString()): Promise<MaterialAuthorizationGrant> {
    const current = await this.read();
    if (!current) throw new Error("MATERIAL_AUTHORIZATION_MISSING");
    const next = markMaterialAuthorizationExpired(current, expiredAt);
    await this.write(next);
    return next;
  }

  async revoke(): Promise<MaterialAuthorizationGrant> {
    const current = await this.read();
    if (!current) throw new Error("MATERIAL_AUTHORIZATION_MISSING");
    const next = revokeMaterialAuthorization(current);
    await this.write(next);
    return next;
  }
}

export class FileAuthoritySatisfactionStore {
  constructor(private readonly filePath: string) {}

  async write(record: AuthoritySatisfactionRecord): Promise<void> {
    const normalizedRecord = normalizeAuthorityRecord(record);
    if (!normalizedRecord) throw new Error("AUTHORITY_RECORD_INVALID");
    const normalized = {
      ...normalizedRecord,
      supersessionState: record.supersessionState,
      invalidationReason: record.invalidationReason ?? null,
    } satisfies AuthoritySatisfactionRecord;
    await fs.mkdir(path.dirname(this.filePath), { recursive: true, mode: 0o700 });
    const temporaryPath = `${this.filePath}.${process.pid}.${Date.now()}.tmp`;
    const handle = await fs.open(temporaryPath, "w", 0o600);
    try {
      await handle.writeFile(`${JSON.stringify(normalized, null, 2)}\n`, "utf8");
      await handle.sync();
    } finally {
      await handle.close();
    }
    await fs.rename(temporaryPath, this.filePath);
    const directoryHandle = await fs.open(path.dirname(this.filePath), "r");
    try { await directoryHandle.sync(); } finally { await directoryHandle.close(); }
  }

  async read(): Promise<AuthoritySatisfactionRecord | null> {
    try {
      const raw = JSON.parse(await fs.readFile(this.filePath, "utf8")) as AuthoritySatisfactionRecord;
      const normalized = normalizeAuthorityRecord(raw);
      if (!normalized) throw new Error("AUTHORITY_RECORD_INVALID");
      return normalized;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") return null;
      throw error;
    }
  }
}

/** Durable, reconstructable continuation cursor used across restart/handoff. */
export class FileContinuationCheckpointStore {
  constructor(private readonly filePath: string) {}

  async write(checkpoint: ContinuationCheckpoint): Promise<void> {
    exactKeys(checkpoint as unknown as Record<string, unknown>, ["checkpointVersion", "goalId", "repositoryId", "authorityRecordId", "lanes", "criteria", "lastOutcome", "updatedAt", "materialAuthorization", "executionResilience", "materialRequirement"], "continuation checkpoint");
    if (checkpoint.checkpointVersion !== CONTINUATION_ENGINE_CONTRACT_VERSION) throw new Error("CONTINUATION_CHECKPOINT_VERSION_UNSUPPORTED");
    validateCheckpointState(checkpoint);
    const normalized = {
      ...checkpoint,
      goalId: identifier(checkpoint.goalId, "goalId"),
      repositoryId: identifier(checkpoint.repositoryId, "repositoryId"),
      authorityRecordId: identifier(checkpoint.authorityRecordId, "authorityRecordId"),
      updatedAt: timestamp(checkpoint.updatedAt, "updatedAt"),
      ...(checkpoint.materialAuthorization === undefined ? {} : { materialAuthorization: checkpoint.materialAuthorization }),
      ...(checkpoint.executionResilience === undefined ? {} : { executionResilience: checkpoint.executionResilience }),
      ...(checkpoint.materialRequirement === undefined ? {} : { materialRequirement: checkpoint.materialRequirement === null ? null : normalizeMaterialGateRequirement(checkpoint.materialRequirement) }),
    };
    await fs.mkdir(path.dirname(this.filePath), { recursive: true, mode: 0o700 });
    const temporaryPath = `${this.filePath}.${process.pid}.${Date.now()}.tmp`;
    const handle = await fs.open(temporaryPath, "w", 0o600);
    try {
      await handle.writeFile(`${JSON.stringify(normalized, null, 2)}\n`, "utf8");
      await handle.sync();
    } finally {
      await handle.close();
    }
    await fs.rename(temporaryPath, this.filePath);
    const directoryHandle = await fs.open(path.dirname(this.filePath), "r");
    try { await directoryHandle.sync(); } finally { await directoryHandle.close(); }
  }

  async read(): Promise<ContinuationCheckpoint | null> {
    try {
      const value = JSON.parse(await fs.readFile(this.filePath, "utf8")) as ContinuationCheckpoint;
      if (!value || typeof value !== "object" || Array.isArray(value)) throw new Error("INVALID_CONTINUATION_CHECKPOINT");
      exactKeys(value as unknown as Record<string, unknown>, ["checkpointVersion", "goalId", "repositoryId", "authorityRecordId", "lanes", "criteria", "lastOutcome", "updatedAt", "materialAuthorization", "executionResilience", "materialRequirement"], "continuation checkpoint");
      if (value.checkpointVersion !== CONTINUATION_ENGINE_CONTRACT_VERSION) throw new Error("CONTINUATION_CHECKPOINT_VERSION_UNSUPPORTED");
      validateCheckpointState(value);
      return {
        ...value,
        goalId: identifier(value.goalId, "goalId"),
        repositoryId: identifier(value.repositoryId, "repositoryId"),
        authorityRecordId: identifier(value.authorityRecordId, "authorityRecordId"),
        updatedAt: timestamp(value.updatedAt, "updatedAt"),
        ...(value.materialAuthorization === undefined ? {} : { materialAuthorization: value.materialAuthorization === null ? null : normalizeMaterialAuthorizationGrant(value.materialAuthorization) }),
        ...(value.executionResilience === undefined ? {} : { executionResilience: value.executionResilience }),
        ...(value.materialRequirement === undefined ? {} : { materialRequirement: value.materialRequirement === null ? null : normalizeMaterialGateRequirement(value.materialRequirement) }),
      };
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") return null;
      throw error;
    }
  }
}

function validateCheckpointState(checkpoint: ContinuationCheckpoint): void {
  if (!checkpoint || typeof checkpoint !== "object" || Array.isArray(checkpoint) || !Array.isArray(checkpoint.lanes) || !Array.isArray(checkpoint.criteria)) throw new Error("INVALID_CONTINUATION_CHECKPOINT: malformed shape");
  identifier(checkpoint.goalId, "goalId");
  identifier(checkpoint.repositoryId, "repositoryId");
  identifier(checkpoint.authorityRecordId, "authorityRecordId");
  timestamp(checkpoint.updatedAt, "updatedAt");
  scheduleReadyLanes(checkpoint.lanes);
  const criterionIds = checkpoint.criteria.map(criterion => criterion.criterionId);
  if (criterionIds.some(value => typeof value !== "string" || value.length === 0) || new Set(criterionIds).size !== criterionIds.length) throw new Error("INVALID_CONTINUATION_CHECKPOINT: criterion identity");
  for (const criterion of checkpoint.criteria) {
    if (!criterion || typeof criterion !== "object" || Array.isArray(criterion)) throw new Error("INVALID_CONTINUATION_CHECKPOINT: criterion state");
    const rawCriterion = criterion as unknown as Record<string, unknown>;
    exactKeys(rawCriterion, CRITERION_KEYS, "criterion");
    requiredKeys(rawCriterion, ["criterionId", "status", "required"], "criterion");
    identifier(criterion.criterionId, "criterionId");
    if (!("PASS" === criterion.status || "PENDING" === criterion.status || "NOT_PROVEN" === criterion.status || "BLOCKED" === criterion.status) || typeof criterion.required !== "boolean" || (criterion.materialGate !== undefined && typeof criterion.materialGate !== "boolean")) throw new Error("INVALID_CONTINUATION_CHECKPOINT: criterion state");
  }
  if (checkpoint.materialAuthorization !== undefined && checkpoint.materialAuthorization !== null && !normalizeMaterialAuthorizationGrant(checkpoint.materialAuthorization)) throw new Error("INVALID_CONTINUATION_CHECKPOINT: material authorization");
  if (checkpoint.executionResilience !== undefined && checkpoint.executionResilience !== null) validateExecutionResilienceState(checkpoint.executionResilience);
  if (checkpoint.materialRequirement !== undefined && checkpoint.materialRequirement !== null) {
    const requirement = normalizeMaterialGateRequirement(checkpoint.materialRequirement);
    if (!requirement) throw new Error("INVALID_CONTINUATION_CHECKPOINT: material requirement");
    if (requirement.goalId !== checkpoint.goalId || requirement.repositoryId !== checkpoint.repositoryId) throw new Error("INVALID_CONTINUATION_CHECKPOINT: material requirement identity");
    if (requirement.status === "WAITING" && checkpoint.lastOutcome !== "WAITING_FOR_MATERIAL") throw new Error("INVALID_CONTINUATION_CHECKPOINT: waiting requirement outcome mismatch");
    if (requirement.status !== "WAITING" && checkpoint.lastOutcome === "WAITING_FOR_MATERIAL") throw new Error("INVALID_CONTINUATION_CHECKPOINT: terminal requirement outcome mismatch");
  }
  if (!(CONTINUATION_OUTCOMES as readonly string[]).includes(checkpoint.lastOutcome)) throw new Error("INVALID_CONTINUATION_CHECKPOINT: last outcome");
}

export function validateExecutionResilienceState(state: ExecutionResilienceState): void {
  if (!state || typeof state !== "object" || Array.isArray(state)) throw new Error("INVALID_EXECUTION_RESILIENCE_STATE");
  exactKeys(state as unknown as Record<string, unknown>, [
    "contractVersion", "goalId", "repositoryId", "executionRunId", "executorId", "status", "reason", "retryAfterMs", "resetAt",
    "authorityRevision",
    "lastMeaningfulProgressAt", "lastEventAt", "heartbeatTimeoutMs", "recoveryAttempts", "maxRecoveryAttempts", "updatedAt",
  ], "execution resilience state");
  requiredKeys(state as unknown as Record<string, unknown>, [
    "contractVersion", "goalId", "repositoryId", "executionRunId", "executorId", "status", "reason", "retryAfterMs", "resetAt",
    "authorityRevision",
    "lastMeaningfulProgressAt", "lastEventAt", "heartbeatTimeoutMs", "recoveryAttempts", "maxRecoveryAttempts", "updatedAt",
  ], "execution resilience state");
  if (state.contractVersion !== EXECUTION_RESILIENCE_CONTRACT_VERSION) throw new Error("EXECUTION_RESILIENCE_VERSION_UNSUPPORTED");
  identifier(state.goalId, "executionResilience.goalId");
  identifier(state.repositoryId, "executionResilience.repositoryId");
  identifier(state.executionRunId, "executionResilience.executionRunId");
  identifier(state.executorId, "executionResilience.executorId");
  if (!Number.isSafeInteger(state.authorityRevision) || state.authorityRevision < 1) throw new Error("INVALID_EXECUTION_RESILIENCE_AUTHORITY");
  if (!(EXECUTION_RESILIENCE_STATUSES as readonly string[]).includes(state.status)) throw new Error("INVALID_EXECUTION_RESILIENCE_STATUS");
  if (!(EXECUTION_RESILIENCE_REASONS as readonly string[]).includes(state.reason)) throw new Error("INVALID_EXECUTION_RESILIENCE_REASON");
  if (state.retryAfterMs !== null && (!Number.isSafeInteger(state.retryAfterMs) || state.retryAfterMs < 0 || state.retryAfterMs > 86_400_000)) throw new Error("INVALID_EXECUTION_RESILIENCE_RETRY");
  if (state.resetAt !== null) timestamp(state.resetAt, "executionResilience.resetAt");
  timestamp(state.lastMeaningfulProgressAt, "executionResilience.lastMeaningfulProgressAt");
  timestamp(state.lastEventAt, "executionResilience.lastEventAt");
  timestamp(state.updatedAt, "executionResilience.updatedAt");
  if (!Number.isSafeInteger(state.heartbeatTimeoutMs) || state.heartbeatTimeoutMs < 1_000 || state.heartbeatTimeoutMs > 86_400_000) throw new Error("INVALID_EXECUTION_RESILIENCE_HEARTBEAT");
  if (!Number.isSafeInteger(state.recoveryAttempts) || state.recoveryAttempts < 0 || state.recoveryAttempts > 256) throw new Error("INVALID_EXECUTION_RESILIENCE_ATTEMPTS");
  if (!Number.isSafeInteger(state.maxRecoveryAttempts) || state.maxRecoveryAttempts < 0 || state.maxRecoveryAttempts > 256 || state.recoveryAttempts > state.maxRecoveryAttempts) throw new Error("INVALID_EXECUTION_RESILIENCE_MAX_ATTEMPTS");
}

/**
 * One bounded continuation turn. Repeated turns are driven by the existing
 * event bridge; this coordinator never fabricates an event or a new Goal.
 */
export class ContinuationCoordinator {
  constructor(
    private readonly checkpointStore?: FileContinuationCheckpointStore,
    private readonly materialAuthorizationStore?: FileMaterialAuthorizationStore,
  ) {}

  async advance(
    input: ContinuationCoordinatorInput,
    runner: (lane: ContinuationLane) => Promise<LaneRunResult>,
    now = new Date(),
  ): Promise<ContinuationCoordinatorResult> {
    // An omitted grant means "read the durable continuation record" when a
    // store is configured. An explicit null remains an intentional denial and
    // must not be silently replaced by a persisted approval.
    const needsMaterialAuthorization = classifyMaterialOperation(input.operation) === "MATERIAL_GATE"
      || input.lanes.some(lane => lane.materialGate === true);
    const materialAuthorization = input.materialAuthorization === undefined && needsMaterialAuthorization && this.materialAuthorizationStore
      ? await this.materialAuthorizationStore.read()
      : input.materialAuthorization;
    const effectiveInput = { ...input, materialAuthorization };
    const before = evaluateContinuation({
      authority: effectiveInput.authority,
      request: effectiveInput.request,
      materialAuthorization: effectiveInput.materialAuthorization,
      operation: effectiveInput.operation,
      lanes: effectiveInput.lanes,
      criteria: effectiveInput.criteria,
      successor: effectiveInput.successor,
    }, now);
    const executable = before.outcome === "CONTINUE_READY_LANES" || before.outcome === "AUTO_REPAIR" || before.outcome === "RUN_VERIFIER";
    if (!executable) {
      const checkpoint = this.checkpointStore && before.authority.valid && effectiveInput.authority
        ? this.makeCheckpoint(effectiveInput, effectiveInput.lanes, effectiveInput.criteria ?? [], before.outcome, now, effectiveInput.authority)
        : null;
      if (checkpoint && this.checkpointStore) await this.checkpointStore.write(checkpoint);
      return { before, after: before, lanes: effectiveInput.lanes, results: [], checkpoint };
    }

    const results = await runReadySchedule(before.schedule, effectiveInput.lanes, runner);
    const resultById = new Map(results.map(result => [result.laneId, result]));
    const lanes = effectiveInput.lanes.map(lane => {
      const result = resultById.get(lane.laneId);
      return result ? { ...lane, status: result.status } : lane;
    });
    const after = evaluateContinuation({
      authority: effectiveInput.authority,
      request: effectiveInput.request,
      materialAuthorization: effectiveInput.materialAuthorization,
      operation: effectiveInput.operation,
      lanes,
      criteria: effectiveInput.criteria,
      successor: effectiveInput.successor,
    }, now);
    const checkpoint = this.checkpointStore && after.authority.valid && effectiveInput.authority
      ? this.makeCheckpoint(effectiveInput, lanes, effectiveInput.criteria ?? [], after.outcome, now, effectiveInput.authority)
      : null;
    if (checkpoint && this.checkpointStore) await this.checkpointStore.write(checkpoint);
    return { before, after, lanes, results, checkpoint };
  }

  private makeCheckpoint(
    input: ContinuationCoordinatorInput,
    lanes: readonly ContinuationLane[],
    criteria: readonly CriterionState[],
    lastOutcome: ContinuationOutcome,
    updatedAt: Date,
    authority: AuthoritySatisfactionRecord,
  ): ContinuationCheckpoint {
    return {
      checkpointVersion: CONTINUATION_ENGINE_CONTRACT_VERSION,
      goalId: input.request.goalId,
      repositoryId: input.request.repositoryId,
      authorityRecordId: authority.recordId,
      lanes,
      criteria,
      lastOutcome,
      updatedAt: updatedAt.toISOString(),
      ...(input.materialAuthorization === undefined ? {} : { materialAuthorization: input.materialAuthorization }),
      ...(input.executionResilience === undefined ? {} : { executionResilience: input.executionResilience }),
      ...(input.materialRequirement === undefined ? {} : { materialRequirement: input.materialRequirement }),
    };
  }

  async runUntilStop(
    input: ContinuationCoordinatorInput,
    runner: (lane: ContinuationLane) => Promise<LaneRunResult>,
    now = new Date(),
    maxTurns = 32,
  ): Promise<ContinuationRunResult> {
    if (!Number.isSafeInteger(maxTurns) || maxTurns < 1 || maxTurns > 256) throw new Error("CONTINUATION_MAX_TURNS_INVALID");
    let current = input;
    let last: ContinuationCoordinatorResult | null = null;
    for (let turn = 1; turn <= maxTurns; turn += 1) {
      last = await this.advance(current, runner, turn === 1 ? now : new Date());
      const continueOutcomes = new Set<ContinuationOutcome>(["CONTINUE_READY_LANES", "AUTO_REPAIR", "RUN_VERIFIER"]);
      if (!continueOutcomes.has(last.after.outcome) || last.results.length === 0) return { ...last, turns: turn };
      current = { ...current, lanes: last.lanes };
    }
    if (!last) throw new Error("CONTINUATION_NO_TURN");
    const terminalAfter: ContinuationEvaluation = {
      ...last.after,
      outcome: "FAIL_CLOSED",
      reason: "Continuation turn limit reached without a terminal outcome.",
    };
    const terminalCheckpoint = last.checkpoint
      ? { ...last.checkpoint, lastOutcome: "FAIL_CLOSED" as const, updatedAt: new Date().toISOString() }
      : null;
    if (terminalCheckpoint && this.checkpointStore) await this.checkpointStore.write(terminalCheckpoint);
    return {
      ...last,
      turns: maxTurns,
      after: terminalAfter,
      checkpoint: terminalCheckpoint,
    };
  }

  async resumeFromCheckpoint(
    checkpoint: ContinuationCheckpoint,
    authority: AuthoritySatisfactionRecord | null,
    request: AuthorityEnvelopeRequest,
    runner: (lane: ContinuationLane) => Promise<LaneRunResult>,
    now = new Date(),
  ): Promise<ContinuationRunResult> {
    validateCheckpointState(checkpoint);
    if (checkpoint.goalId !== request.goalId || checkpoint.repositoryId !== request.repositoryId || !authority || checkpoint.authorityRecordId !== authority.recordId) {
      throw new Error("CONTINUATION_REBIND_MISMATCH");
    }
    return this.runUntilStop({ authority, request, materialAuthorization: checkpoint.materialAuthorization, executionResilience: checkpoint.executionResilience, materialRequirement: checkpoint.materialRequirement, lanes: checkpoint.lanes, criteria: checkpoint.criteria }, runner, now);
  }
}
