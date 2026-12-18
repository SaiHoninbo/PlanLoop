import fs from "node:fs/promises";
import { constants as fsConstants, realpathSync } from "node:fs";
import path from "node:path";
import { randomUUID } from "node:crypto";
import {
  compileMinimumSufficientExecutionCapsuleV1,
  deriveAccelerationTraceLatencyBreakdownV1,
  evaluateAgentAccelerationShadowV1,
  isAccelerationTraceEventV1,
  type AccelerationTraceEventV1,
  type AccelerationTraceObserverV1,
  type AgentAccelerationSemanticOutputsV1,
  type AgentAccelerationShadowEvaluationV1,
  type FastExecutionModeV1,
  type MinimumSufficientExecutionCapsuleV1,
  type MinimumSufficientExecutionCapsuleV1Input,
  type NoNewEvidenceShadowEvaluationV1,
  type ImpactScopedVerificationContextV1,
  type ImpactScopedVerificationShadowPlanV1,
} from "@planloop/shared-contracts";
import {
  createContinuationProgressAttemptBufferV1,
  observeContinuationNoNewEvidenceShadowV1,
  retainCompletedContinuationAttemptV1,
  type ContinuationNoNewEvidenceInputV1,
  type ContinuationProgressAttemptBufferV1,
} from "./continuationNoNewEvidenceShadowV1.js";
export type { ContinuationNoNewEvidenceInputV1 } from "./continuationNoNewEvidenceShadowV1.js";
import {
  observeContinuationImpactScopedVerificationShadowV1,
  type ContinuationImpactScopedVerificationInputV1,
} from "./continuationImpactScopedVerificationShadowV1.js";
import {
  validatePersistedExecutorIdentityEvidenceV1,
  type PersistedExecutorIdentityEvidenceV1,
} from "./orphanDispositionEvidence.js";
export type { ContinuationImpactScopedVerificationInputV1 } from "./continuationImpactScopedVerificationShadowV1.js";

/**
 * Canonical continuation decision engine for the execution companion.
 *
 * PlanLoopMCP remains a pre-execution handoff layer. This downstream lane
 * consumes an explicit Human authority record, schedules safe READY work, and
 * decides when a real Material Gate requires a new Human decision. It never
 * grants authority, calls Cloud, or mutates Git by itself.
 */

export const CONTINUATION_ENGINE_CONTRACT_VERSION = 1 as const;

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
  "HUMAN_MATERIAL_GATE", "FAIL_CLOSED",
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
  /** Stable ACC-2 identity emitted by the versioned Goal DAG compiler. */
  semanticStrategyIdV1?: string;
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
  checkpointVersion: typeof CONTINUATION_ENGINE_CONTRACT_VERSION | 2;
  goalId: string;
  repositoryId: string;
  authorityRecordId: string;
  /**
   * Owner-projected stable Job/Run identity for same-execution resume. This is
   * local checkpoint correlation only; a fresh Cloud Goal-DAG readback is
   * still required before any lane can execute.
   */
  executionRunBindingV1?: ContinuationExecutionRunBindingV1 | null;
  /** Prevents another mutation in this Run after a settled Writer or Repair. */
  mutationSettled?: true;
  lanes: readonly ContinuationLane[];
  criteria: readonly CriterionState[];
  lastOutcome: ContinuationOutcome;
  updatedAt: string;
  materialAuthorization?: MaterialAuthorizationGrant | null;
  executionResilience?: ExecutionResilienceState | null;
  /** Versioned process identity evidence; observational only, never execution authority. */
  executorEvidence?: PersistedExecutorIdentityEvidenceV1 | null;
}

export interface LaneRunResult {
  laneId: string;
  status: "PASS" | "FAIL";
  reason?: string;
}

export interface ContinuationExecutionRunBindingV1 {
  readonly contractVersion: 1;
  readonly organizationId: string;
  readonly workspaceId: string;
  readonly sessionId: string;
  readonly deviceId: string;
  readonly goalId: string;
  readonly goalVersionId: string;
  readonly goalVersionDigest: string;
  readonly repositoryId: string;
  readonly repositoryBindingId: string;
  readonly jobId: string;
  readonly executionRunId: string;
  readonly scopeDigest: string;
  readonly semanticRevision: number;
  readonly authorityRevision: number;
}

export interface ContinuationCoordinatorInput {
  authority: AuthoritySatisfactionRecord | null;
  request: AuthorityEnvelopeRequest;
  /**
   * Ephemeral, owner-validated execution Run identity for ACC-2 attempt
   * correlation only. It is omitted from governance evaluation and checkpoints.
   */
  progressExecutionRunIdV1?: string;
  /**
   * Fresh owner-composed identity used only to bind a durable checkpoint to
   * the exact Job/Run. It is validated and never grants execution authority.
   */
  executionRunBindingV1?: ContinuationExecutionRunBindingV1;
  mutationSettled?: true;
  materialAuthorization?: MaterialAuthorizationGrant | null;
  lanes: readonly ContinuationLane[];
  criteria?: readonly CriterionState[];
  operation?: ContinuationOperation;
  successor?: SuccessorCandidate | null;
  executionResilience?: ExecutionResilienceState | null;
  /** Same-checkpoint executor identity evidence; observational only. */
  executorEvidence?: PersistedExecutorIdentityEvidenceV1 | null;
  /** Optional ACC-1 comparison inputs are projections only and never enter evaluation/checkpoints. */
  accelerationV1?: ContinuationAccelerationInputV1;
  /** ACC-2 is an optional observation sidecar, never governance or checkpoint state. */
  accelerationNoNewEvidenceV1?: ContinuationNoNewEvidenceInputV1;
  /** ACC-3 only proposes a verifier plan after Normal execution; it cannot skip tests. */
  accelerationDeltaVerificationV1?: ContinuationImpactScopedVerificationInputV1;
}

export interface ContinuationAccelerationShadowInputV1 {
  readonly mode: FastExecutionModeV1;
  /** Static capsule is retained for direct coordinator callers; managed product wiring recompiles from fresh input. */
  readonly capsule?: MinimumSufficientExecutionCapsuleV1;
  /** Recompile an immutable projection from the current authoritative snapshot for this comparison. */
  readonly compileFreshCapsule?: true;
  /** Must load one coherent fresh Normal/capsule projection after the normal turn. */
  readonly readCurrentProjection: (normalPath: ContinuationAccelerationNormalPathV1) => Promise<ContinuationAccelerationShadowProjectionV1> | ContinuationAccelerationShadowProjectionV1;
}

/** Read-only summary of the just-completed Normal path passed to ACC providers. */
export interface ContinuationAccelerationNormalPathV1 {
  readonly before: ContinuationEvaluation;
  readonly after: ContinuationEvaluation;
  readonly lanes: readonly ContinuationLane[];
  readonly results: readonly LaneRunResult[];
  readonly authority: AuthoritySatisfactionRecord | null;
  readonly request: AuthorityEnvelopeRequest;
  readonly criteria: readonly CriterionState[];
  readonly operation: ContinuationOperation | undefined;
}

export interface ContinuationAccelerationShadowProjectionV1 {
  /** Rebuilt from current authoritative inputs, not reused from the saved capsule. */
  readonly currentCapsuleInput: MinimumSufficientExecutionCapsuleV1Input;
  readonly normalSourceVersions: MinimumSufficientExecutionCapsuleV1Input["sourceVersions"];
  /** Projection from the Normal Governed Path's existing semantic outputs. */
  readonly normalSemanticOutputs: AgentAccelerationSemanticOutputsV1;
}

export interface ContinuationAccelerationInputV1 {
  readonly onTraceEvent?: AccelerationTraceObserverV1;
  readonly shadow?: ContinuationAccelerationShadowInputV1;
}

export interface ContinuationAccelerationObservationV1 {
  readonly traceEvents: readonly AccelerationTraceEventV1[];
  readonly latencyBreakdown: ReturnType<typeof deriveAccelerationTraceLatencyBreakdownV1>;
  readonly shadowEvaluation: AgentAccelerationShadowEvaluationV1 | null;
}

export interface ContinuationCoordinatorResult {
  before: ContinuationEvaluation;
  after: ContinuationEvaluation;
  lanes: readonly ContinuationLane[];
  results: readonly LaneRunResult[];
  checkpoint: ContinuationCheckpoint | null;
  /** Observation-only result sidecar. Never serialized into the checkpoint. */
  accelerationV1?: ContinuationAccelerationObservationV1;
  accelerationNoNewEvidenceV1?: NoNewEvidenceShadowEvaluationV1;
  accelerationDeltaVerificationV1?: ImpactScopedVerificationShadowPlanV1;
}

export interface ContinuationRunResult extends ContinuationCoordinatorResult {
  turns: number;
}

const ACCELERATION_TRACE_STRATEGY_V1 = "NORMAL_GOVERNED_CONTINUATION_V1";
const ACCELERATION_SHADOW_PROJECTION_READ_TIMEOUT_MS = 250;

async function readCurrentAccelerationProjectionWithTimeoutV1(
  readCurrentProjection: ContinuationAccelerationShadowInputV1["readCurrentProjection"],
  normalPath: ContinuationAccelerationNormalPathV1,
): Promise<ContinuationAccelerationShadowProjectionV1> {
  let timeout: ReturnType<typeof setTimeout> | null = null;
  try {
    const timeoutPromise = new Promise<never>((_, reject) => {
      timeout = setTimeout(() => reject(new Error("SHADOW_PROJECTION_READ_TIMEOUT")), ACCELERATION_SHADOW_PROJECTION_READ_TIMEOUT_MS);
    });
    return await Promise.race([
      Promise.resolve().then(() => readCurrentProjection(normalPath)),
      timeoutPromise,
    ]);
  } finally {
    if (timeout !== null) clearTimeout(timeout);
  }
}

function notComparableAccelerationShadowV1(mode: FastExecutionModeV1, reason: string): AgentAccelerationShadowEvaluationV1 {
  const disabled = mode === "DISABLED";
  return Object.freeze({
    contractVersion: 1,
    eligibility: Object.freeze({
      contractVersion: 1,
      mode: disabled ? "DISABLED" : "SHADOW",
      disposition: disabled ? "DISABLED" : "NORMAL_GOVERNED_PATH",
      executionControl: "NONE",
      reasonCodes: Object.freeze([reason]),
    }),
    comparison: disabled ? null : Object.freeze({
      contractVersion: 1,
      state: "NOT_COMPARABLE",
      divergedOutputs: Object.freeze([]),
      reasonCodes: Object.freeze([reason]),
    }),
    capsuleDigest: null,
    normalPathDisposition: "CONTINUE_NORMAL_GOVERNED_PATH",
    executionControl: "NONE",
  });
}

function exactContinuationTraceRunId(input: ContinuationCoordinatorInput, authority: AuthoritySatisfactionRecord | null): string | null {
  const state = input.executionResilience;
  if (!state || !authority
    || state.goalId !== input.request.goalId
    || state.repositoryId !== input.request.repositoryId
    || state.authorityRevision !== input.request.authorityRevision
    || authority.goalId !== input.request.goalId
    || authority.repositoryId !== input.request.repositoryId
    || authority.authorityRevision !== input.request.authorityRevision
    || !IDENTIFIER.test(state.executionRunId)) return null;
  try {
    validateExecutionResilienceState(state);
  } catch {
    return null;
  }
  return state.executionRunId;
}

function coordinatorShadowContextMatches(
  input: ContinuationCoordinatorInput,
  before: ContinuationEvaluation,
  capsule: MinimumSufficientExecutionCapsuleV1,
  currentProjection: ContinuationAccelerationShadowProjectionV1,
): boolean {
  const authority = input.authority;
  const projection = currentProjection.currentCapsuleInput;
  const normal = currentProjection.normalSemanticOutputs;
  if (!authority || capsule.identity.goalId !== input.request.goalId
    || capsule.identity.repositoryId !== input.request.repositoryId
    || projection.identity.goalId !== input.request.goalId
    || projection.identity.repositoryId !== input.request.repositoryId
    || projection.authority.authorityRevision !== input.request.authorityRevision
    || projection.authority.authorityRevision !== authority.authorityRevision
    || projection.authority.scopeApprovalId !== authority.approvalEvidenceRef
    || projection.continuation.readyLaneSet.slice().sort().join("\u0000") !== before.schedule.readyLaneIds.slice().sort().join("\u0000")
    || projection.continuation.blockedLaneSet.slice().sort().join("\u0000") !== before.schedule.blockedLaneIds.slice().sort().join("\u0000")) return false;
  return normal.AUTHORITY_DISPOSITION.authorityRevision === input.request.authorityRevision
    && normal.AUTHORITY_DISPOSITION.scopeApprovalId === authority.approvalEvidenceRef
    && normal.AUTHORITY_DISPOSITION.disposition === (before.authority.valid ? "AUTHORIZED" : "BLOCKED")
    && normal.READY_LANE_SET.slice().sort().join("\u0000") === before.schedule.readyLaneIds.slice().sort().join("\u0000");
}

function continuationAccelerationObservation(
  traceEvents: readonly AccelerationTraceEventV1[],
  shadowEvaluation: AgentAccelerationShadowEvaluationV1 | null,
): ContinuationAccelerationObservationV1 {
  return Object.freeze({
    traceEvents: Object.freeze([...traceEvents]),
    latencyBreakdown: deriveAccelerationTraceLatencyBreakdownV1(traceEvents),
    shadowEvaluation,
  });
}

function mergeContinuationAccelerationRun(
  result: ContinuationCoordinatorResult,
  traceEvents: readonly AccelerationTraceEventV1[],
  shadowEvaluation: AgentAccelerationShadowEvaluationV1 | null,
): ContinuationCoordinatorResult {
  if (!result.accelerationV1 && traceEvents.length === 0 && shadowEvaluation === null) return result;
  return {
    ...result,
    accelerationV1: continuationAccelerationObservation(traceEvents, shadowEvaluation),
  };
}

function continuationInputWithLanes(
  input: ContinuationCoordinatorInput,
  lanes: readonly ContinuationLane[],
): ContinuationCoordinatorInput {
  return {
    authority: input.authority,
    request: input.request,
    ...(input.progressExecutionRunIdV1 === undefined ? {} : { progressExecutionRunIdV1: input.progressExecutionRunIdV1 }),
    ...(input.executionRunBindingV1 === undefined ? {} : { executionRunBindingV1: input.executionRunBindingV1 }),
    ...(input.mutationSettled === true ? { mutationSettled: true } : {}),
    materialAuthorization: input.materialAuthorization,
    lanes,
    ...(input.criteria === undefined ? {} : { criteria: input.criteria }),
    ...(input.operation === undefined ? {} : { operation: input.operation }),
    ...(input.successor === undefined ? {} : { successor: input.successor }),
    ...(input.executionResilience === undefined ? {} : { executionResilience: input.executionResilience }),
  };
}

function dispatchAccelerationTraceEventsBestEffort(
  config: ContinuationAccelerationInputV1 | undefined,
  events: readonly AccelerationTraceEventV1[],
): void {
  if (!config || events.length === 0) return;
  let observer: AccelerationTraceObserverV1 | undefined;
  try {
    observer = config.onTraceEvent;
  } catch {
    return;
  }
  if (!observer) return;
  for (const event of events) {
    try {
      setImmediate(() => {
        try {
          void Promise.resolve(observer?.(event)).catch(() => undefined);
        } catch {
          // An observation sink is never on the continuation decision path.
        }
      });
    } catch {
      // Failure to schedule an observation is intentionally ignored.
    }
  }
}

function dispatchInputAccelerationTraceEventsBestEffort(
  input: ContinuationCoordinatorInput,
  events: readonly AccelerationTraceEventV1[],
): void {
  let config: ContinuationAccelerationInputV1 | undefined;
  try {
    config = input.accelerationV1;
  } catch {
    return;
  }
  dispatchAccelerationTraceEventsBestEffort(config, events);
}

async function continuationAccelerationObservationForTurn(
  input: ContinuationCoordinatorInput,
  before: ContinuationEvaluation,
  executable: boolean,
  traceRunId: string | null,
  events: readonly AccelerationTraceEventV1[],
  evaluateShadow: boolean,
  dispatchTrace: boolean,
  configurationInput: ContinuationCoordinatorInput = input,
  normalPath: ContinuationAccelerationNormalPathV1 = continuationAccelerationNormalPathV1(input, before, before, input.lanes, []),
): Promise<ContinuationAccelerationObservationV1 | null> {
  if (!evaluateShadow && !dispatchTrace) {
    if (events.length === 0) return null;
    try {
      return continuationAccelerationObservation(events, null);
    } catch {
      return continuationAccelerationObservation([], null);
    }
  }
  let config: ContinuationAccelerationInputV1 | undefined;
  let configReadFailed = false;
  try {
    config = configurationInput.accelerationV1;
  } catch {
    configReadFailed = true;
  }
  let shadowInput: ContinuationAccelerationShadowInputV1 | undefined;
  let shadowInputReadFailed = false;
  if (evaluateShadow) {
    try {
      shadowInput = config?.shadow;
    } catch {
      shadowInputReadFailed = true;
    }
  }
  if (traceRunId === null && config === undefined && !configReadFailed) return null;

  let shadowEvaluation: AgentAccelerationShadowEvaluationV1 | null = null;
  if (evaluateShadow && (configReadFailed || shadowInputReadFailed)) {
    shadowEvaluation = notComparableAccelerationShadowV1("SHADOW", "SHADOW_COMPILER_ERROR");
  } else if (evaluateShadow && shadowInput) {
    try {
      const mode = shadowInput.mode;
      if (!executable) {
        shadowEvaluation = notComparableAccelerationShadowV1(mode, "NORMAL_PATH_NOT_EXECUTABLE");
      } else {
        const currentProjection = await readCurrentAccelerationProjectionWithTimeoutV1(shadowInput.readCurrentProjection, normalPath);
        const compilation = shadowInput.compileFreshCapsule === true
          ? compileMinimumSufficientExecutionCapsuleV1(currentProjection.currentCapsuleInput)
          : shadowInput.capsule
            ? { state: "COMPILED" as const, capsule: shadowInput.capsule, reasonCodes: [] as const }
            : { state: "NOT_PROVEN" as const, capsule: null, reasonCodes: ["SHADOW_CAPSULE_NOT_PROVEN"] };
        shadowEvaluation = compilation.state !== "COMPILED"
          ? notComparableAccelerationShadowV1(mode, compilation.reasonCodes[0] ?? "SHADOW_CAPSULE_NOT_PROVEN")
          : coordinatorShadowContextMatches(input, before, compilation.capsule, currentProjection)
            ? evaluateAgentAccelerationShadowV1({ ...currentProjection, mode, capsule: compilation.capsule })
            : notComparableAccelerationShadowV1(mode, "CURRENT_GOVERNED_CONTEXT_MISMATCH");
      }
    } catch (error) {
      const reasonCode = error instanceof Error && error.message === "SHADOW_PROJECTION_READ_TIMEOUT"
        ? "SHADOW_PROJECTION_READ_TIMEOUT"
        : "SHADOW_COMPILER_ERROR";
      shadowEvaluation = notComparableAccelerationShadowV1("SHADOW", reasonCode);
    }
  }
  if (dispatchTrace) dispatchAccelerationTraceEventsBestEffort(config, events);
  try {
    return continuationAccelerationObservation(events, shadowEvaluation);
  } catch {
    return continuationAccelerationObservation([], shadowEvaluation);
  }
}

const IDENTIFIER = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/u;
const SAFE_PATH = /^(?!\/)(?!.*(?:^|\/)\.\.(?:\/|$))(?!.*\\)(?!.*\/\/)[^\u0000-\u001f\u007f]{1,512}$/u;
const DIGEST = /^[a-f0-9]{64}$/iu;
const MAX_CONTINUATION_CHECKPOINT_BYTES = 1_048_576;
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

const CONTINUATION_EXECUTION_RUN_BINDING_V1_KEYS = [
  "contractVersion", "organizationId", "workspaceId", "sessionId", "deviceId", "goalId", "goalVersionId",
  "goalVersionDigest", "repositoryId", "repositoryBindingId", "jobId", "executionRunId", "scopeDigest", "semanticRevision", "authorityRevision",
] as const;

function validateContinuationExecutionRunBindingV1(value: ContinuationExecutionRunBindingV1): void {
  if (!value || typeof value !== "object" || Array.isArray(value)) throw new Error("CONTINUATION_EXECUTION_RUN_BINDING_INVALID");
  const raw = value as unknown as Record<string, unknown>;
  exactKeys(raw, CONTINUATION_EXECUTION_RUN_BINDING_V1_KEYS, "continuation execution Run binding");
  requiredKeys(raw, CONTINUATION_EXECUTION_RUN_BINDING_V1_KEYS, "continuation execution Run binding");
  if (value.contractVersion !== 1) throw new Error("CONTINUATION_EXECUTION_RUN_BINDING_VERSION_UNSUPPORTED");
  for (const field of ["organizationId", "workspaceId", "sessionId", "deviceId", "goalId", "goalVersionId", "repositoryId", "repositoryBindingId", "jobId", "executionRunId"] as const) {
    identifier(value[field], `continuation execution Run binding.${field}`);
  }
  if (typeof value.goalVersionDigest !== "string" || !DIGEST.test(value.goalVersionDigest)
    || typeof value.scopeDigest !== "string" || !DIGEST.test(value.scopeDigest)) {
    throw new Error("CONTINUATION_EXECUTION_RUN_BINDING_DIGEST_INVALID");
  }
  if (!Number.isSafeInteger(value.semanticRevision) || value.semanticRevision < 0) {
    throw new Error("CONTINUATION_EXECUTION_RUN_BINDING_SEMANTIC_REVISION_INVALID");
  }
  if (!Number.isSafeInteger(value.authorityRevision) || value.authorityRevision < 1) {
    throw new Error("CONTINUATION_EXECUTION_RUN_BINDING_AUTHORITY_INVALID");
  }
}

/**
 * A resumed cursor may cross an authority revision only when the fresh owner
 * readback still binds the same GoalVersion, repository, scope, Job and Run.
 */
function matchesContinuationExecutionRunBindingV1(
  saved: ContinuationExecutionRunBindingV1,
  current: ContinuationExecutionRunBindingV1,
): boolean {
  try {
    validateContinuationExecutionRunBindingV1(saved);
    validateContinuationExecutionRunBindingV1(current);
  } catch {
    return false;
  }
  return saved.organizationId === current.organizationId
    && saved.workspaceId === current.workspaceId
    && saved.sessionId === current.sessionId
    && saved.deviceId === current.deviceId
    && saved.goalId === current.goalId
    && saved.goalVersionId === current.goalVersionId
    && saved.goalVersionDigest.toLowerCase() === current.goalVersionDigest.toLowerCase()
    && saved.repositoryId === current.repositoryId
    && saved.repositoryBindingId === current.repositoryBindingId
    && saved.jobId === current.jobId
    && saved.executionRunId === current.executionRunId
    && saved.scopeDigest.toLowerCase() === current.scopeDigest.toLowerCase()
    && current.semanticRevision >= saved.semanticRevision
    && current.authorityRevision >= saved.authorityRevision;
}

const AUTHORITY_KEYS = ["contractVersion", "recordId", "goalId", "workspaceId", "repositoryId", "approvedScope", "allowedCapabilities", "authorityRevision", "approvedBy", "approvalEvidenceRef", "approvedAt", "validUntil", "materialBoundaryPolicy", "supersessionState", "invalidationReason", "sourceAuthority", "executionContextId"] as const;
const REQUEST_KEYS = ["goalId", "workspaceId", "repositoryId", "scope", "capabilities", "authorityRevision", "scopeDigest", "targetDigest", "planDigest"] as const;
const LANE_KEYS = ["laneId", "mode", "status", "dependencies", "scope", "semanticStrategyIdV1", "requiredCapabilities", "repairable", "materialGate"] as const;
const CRITERION_KEYS = ["criterionId", "status", "required", "materialGate"] as const;
const MATERIAL_AUTHORIZATION_KEYS = ["contractVersion", "approvalRef", "goalId", "operation", "scopeDigest", "targetDigest", "planDigest", "authorityRevision", "approvedAt", "expiresAt", "status", "replayPolicy", "replayCount", "lastReplayedAt", "consumedAt", "consumedBy", "consumptionRef"] as const;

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

function continuationAccelerationNormalPathV1(
  input: ContinuationCoordinatorInput,
  before: ContinuationEvaluation,
  after: ContinuationEvaluation,
  lanes: readonly ContinuationLane[],
  results: readonly LaneRunResult[],
): ContinuationAccelerationNormalPathV1 {
  return Object.freeze({
    before,
    after,
    lanes: Object.freeze([...lanes]),
    results: Object.freeze([...results]),
    authority: input.authority,
    request: input.request,
    criteria: Object.freeze([...(input.criteria ?? [])]),
    operation: input.operation,
  });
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
    if (!IDENTIFIER.test(lane.laneId) || !("READONLY" === lane.mode || "WRITER" === lane.mode || "VERIFIER" === lane.mode || "REPAIR" === lane.mode) || !("READY" === lane.status || "RUNNING" === lane.status || "PASS" === lane.status || "FAIL" === lane.status || "BLOCKED" === lane.status || "WAITING" === lane.status) || !Array.isArray(lane.dependencies) || !Array.isArray(lane.scope) || (lane.semanticStrategyIdV1 !== undefined && (typeof lane.semanticStrategyIdV1 !== "string" || !/^acc2-v1-[a-f0-9]{64}$/u.test(lane.semanticStrategyIdV1))) || (lane.materialGate !== undefined && typeof lane.materialGate !== "boolean") || (lane.repairable !== undefined && typeof lane.repairable !== "boolean") || (lane.requiredCapabilities !== undefined && !Array.isArray(lane.requiredCapabilities))) throw new Error("INVALID_SCHEDULER_STATE: malformed lane");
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

/** Execute one already-authorized schedule with dependency-driven admission.
 * Non-writer lanes are not held behind category batches; writer/repair lanes
 * share one serial slot. The supplied schedule is still validated as the
 * current authority-scoped starting snapshot before any runner is invoked.
 */
export async function runReadySchedule(
  schedule: ReadyDagSchedule,
  lanes: readonly ContinuationLane[],
  runner: (lane: ContinuationLane) => Promise<LaneRunResult>,
): Promise<readonly LaneRunResult[]> {
  const expected = scheduleReadyLanes(lanes);
  validateReadySchedule(schedule, expected);
  const current = lanes.map(lane => ({ ...lane, dependencies: [...lane.dependencies], scope: [...lane.scope] }));
  const results: LaneRunResult[] = [];
  const active = new Map<string, Promise<{ laneId: string; ok: true; result: LaneRunResult } | { laneId: string; ok: false; error: unknown }>>();
  let writerActive = false;
  let firstError: unknown;
  let hasError = false;

  const startReady = (): void => {
    if (hasError) return;
    const byId = new Map(current.map(lane => [lane.laneId, lane]));
    for (const lane of current) {
      if (lane.status !== "READY" || !depsPass(lane, byId)) continue;
      const isWriter = lane.mode === "WRITER" || lane.mode === "REPAIR";
      if (isWriter && writerActive) continue;
      lane.status = "RUNNING";
      if (isWriter) writerActive = true;
      const task = (async (): Promise<{ laneId: string; ok: true; result: LaneRunResult } | { laneId: string; ok: false; error: unknown }> => {
        try {
          const result = await runner(lane);
          if (!result || result.laneId !== lane.laneId || (result.status !== "PASS" && result.status !== "FAIL")) throw new Error("CONTINUATION_RUNNER_RESULT_INVALID");
          return { laneId: lane.laneId, ok: true, result };
        } catch (error) {
          return { laneId: lane.laneId, ok: false, error };
        }
      })();
      active.set(lane.laneId, task);
    }
  };

  startReady();
  while (active.size > 0) {
    const settled = await Promise.race(active.values());
    active.delete(settled.laneId);
    const lane = current.find(candidate => candidate.laneId === settled.laneId);
    if (!lane) throw new Error("INVALID_SCHEDULER_STATE: completed lane is unknown");
    if (lane.mode === "WRITER" || lane.mode === "REPAIR") writerActive = false;
    if (!settled.ok) {
      if (!hasError) {
        hasError = true;
        firstError = settled.error;
      }
      continue;
    }
    lane.status = settled.result.status;
    results.push(settled.result);
    startReady();
  }
  if (hasError) throw firstError;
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

const CONTINUATION_CHECKPOINT_KEYS = [
  "checkpointVersion", "goalId", "repositoryId", "authorityRecordId", "executionRunBindingV1", "mutationSettled",
  "lanes", "criteria", "lastOutcome", "updatedAt", "materialAuthorization", "executionResilience", "executorEvidence",
] as const;

/** Durable, reconstructable continuation cursor used across restart/handoff. */
export class FileContinuationCheckpointStore {
  private filePath: string;

  constructor(filePath: string) {
    if (!path.isAbsolute(filePath) || filePath.includes("\0") || path.resolve(filePath) !== filePath) {
      throw new Error("CONTINUATION_CHECKPOINT_PATH_INVALID");
    }
    const basename = path.basename(filePath);
    if (!basename || basename === "." || basename === "..") throw new Error("CONTINUATION_CHECKPOINT_PATH_INVALID");
    try {
      this.filePath = path.join(realpathSync(path.dirname(filePath)), basename);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw new Error("CONTINUATION_CHECKPOINT_DIRECTORY_UNAVAILABLE");
      this.filePath = filePath;
    }
  }

  private async ensurePrivateDirectory(): Promise<void> {
    const directory = path.dirname(this.filePath);
    await fs.mkdir(directory, { recursive: true, mode: 0o700 });
    const info = await fs.lstat(directory);
    if (!info.isDirectory() || info.isSymbolicLink()
      || (typeof process.getuid === "function" && info.uid !== process.getuid())
      || (info.mode & 0o077) !== 0) {
      throw new Error("CONTINUATION_CHECKPOINT_DIRECTORY_INSECURE");
    }
    const canonicalDirectory = await fs.realpath(directory);
    this.filePath = path.join(canonicalDirectory, path.basename(this.filePath));
  }

  async write(checkpoint: ContinuationCheckpoint): Promise<void> {
    exactKeys(checkpoint as unknown as Record<string, unknown>, CONTINUATION_CHECKPOINT_KEYS, "continuation checkpoint");
    if (checkpoint.checkpointVersion !== CONTINUATION_ENGINE_CONTRACT_VERSION && checkpoint.checkpointVersion !== 2) throw new Error("CONTINUATION_CHECKPOINT_VERSION_UNSUPPORTED");
    if (checkpoint.executorEvidence !== undefined && checkpoint.executorEvidence !== null && checkpoint.checkpointVersion !== 2) {
      throw new Error("EXECUTOR_EVIDENCE_REQUIRES_CHECKPOINT_V2");
    }
    if (checkpoint.executionRunBindingV1 !== undefined && checkpoint.executionRunBindingV1 !== null && checkpoint.checkpointVersion !== 2) {
      throw new Error("CONTINUATION_EXECUTION_RUN_BINDING_REQUIRES_CHECKPOINT_V2");
    }
    validateCheckpointState(checkpoint);
    const persistenceLanes = checkpoint.lanes.map(({ semanticStrategyIdV1: _strategyId, ...lane }) => lane);
    const normalized = {
      ...checkpoint,
      lanes: persistenceLanes,
      goalId: identifier(checkpoint.goalId, "goalId"),
      repositoryId: identifier(checkpoint.repositoryId, "repositoryId"),
      authorityRecordId: identifier(checkpoint.authorityRecordId, "authorityRecordId"),
      updatedAt: timestamp(checkpoint.updatedAt, "updatedAt"),
      ...(checkpoint.materialAuthorization === undefined ? {} : { materialAuthorization: checkpoint.materialAuthorization }),
      ...(checkpoint.executionRunBindingV1 === undefined ? {} : { executionRunBindingV1: checkpoint.executionRunBindingV1 }),
      ...(checkpoint.executionResilience === undefined ? {} : { executionResilience: checkpoint.executionResilience }),
      ...(checkpoint.executorEvidence === undefined ? {} : { executorEvidence: checkpoint.executorEvidence }),
    };
    await this.ensurePrivateDirectory();
    const temporaryPath = `${this.filePath}.${process.pid}.${randomUUID()}.tmp`;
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
    let handle: Awaited<ReturnType<typeof fs.open>> | undefined;
    try {
      await this.ensurePrivateDirectory();
      const priorInfo = await fs.lstat(this.filePath);
      if (!priorInfo.isFile() || priorInfo.isSymbolicLink()
        || (typeof process.getuid === "function" && priorInfo.uid !== process.getuid())
        || (priorInfo.mode & 0o777) !== 0o600
        || priorInfo.size < 2 || priorInfo.size > MAX_CONTINUATION_CHECKPOINT_BYTES) {
        throw new Error("CONTINUATION_CHECKPOINT_FILE_INSECURE");
      }
      handle = await fs.open(this.filePath, fsConstants.O_RDONLY | (fsConstants.O_NOFOLLOW ?? 0));
      const openedInfo = await handle.stat();
      if (!openedInfo.isFile() || openedInfo.dev !== priorInfo.dev || openedInfo.ino !== priorInfo.ino
        || (typeof process.getuid === "function" && openedInfo.uid !== process.getuid())
        || (openedInfo.mode & 0o777) !== 0o600
        || openedInfo.size < 2 || openedInfo.size > MAX_CONTINUATION_CHECKPOINT_BYTES) {
        throw new Error("CONTINUATION_CHECKPOINT_FILE_CHANGED_OR_INSECURE");
      }
      const boundedBytes = Buffer.allocUnsafe(MAX_CONTINUATION_CHECKPOINT_BYTES + 1);
      const { bytesRead } = await handle.read(boundedBytes, 0, boundedBytes.byteLength, 0);
      if (bytesRead !== openedInfo.size || bytesRead > MAX_CONTINUATION_CHECKPOINT_BYTES) {
        throw new Error("CONTINUATION_CHECKPOINT_FILE_CHANGED_OR_OVERSIZED");
      }
      const checkpointJSON = new TextDecoder("utf-8", { fatal: true }).decode(boundedBytes.subarray(0, bytesRead));
      const value = JSON.parse(checkpointJSON) as ContinuationCheckpoint;
      if (!value || typeof value !== "object" || Array.isArray(value)) throw new Error("INVALID_CONTINUATION_CHECKPOINT");
      exactKeys(value as unknown as Record<string, unknown>, CONTINUATION_CHECKPOINT_KEYS, "continuation checkpoint");
      if (value.checkpointVersion !== CONTINUATION_ENGINE_CONTRACT_VERSION && value.checkpointVersion !== 2) throw new Error("CONTINUATION_CHECKPOINT_VERSION_UNSUPPORTED");
      if (value.executorEvidence !== undefined && value.executorEvidence !== null && value.checkpointVersion !== 2) {
        throw new Error("EXECUTOR_EVIDENCE_REQUIRES_CHECKPOINT_V2");
      }
      if (value.executionRunBindingV1 !== undefined && value.executionRunBindingV1 !== null && value.checkpointVersion !== 2) {
        throw new Error("CONTINUATION_EXECUTION_RUN_BINDING_REQUIRES_CHECKPOINT_V2");
      }
      validateCheckpointState(value);
      const checkpointLanes = value.lanes.map(({ semanticStrategyIdV1: _strategyId, ...lane }) => lane);
      return {
        ...value,
        lanes: checkpointLanes,
        goalId: identifier(value.goalId, "goalId"),
        repositoryId: identifier(value.repositoryId, "repositoryId"),
        authorityRecordId: identifier(value.authorityRecordId, "authorityRecordId"),
        updatedAt: timestamp(value.updatedAt, "updatedAt"),
        ...(value.materialAuthorization === undefined ? {} : { materialAuthorization: value.materialAuthorization === null ? null : normalizeMaterialAuthorizationGrant(value.materialAuthorization) }),
        ...(value.executionRunBindingV1 === undefined ? {} : { executionRunBindingV1: value.executionRunBindingV1 }),
        ...(value.executionResilience === undefined ? {} : { executionResilience: value.executionResilience }),
        ...(value.executorEvidence === undefined ? {} : { executorEvidence: value.executorEvidence }),
      };
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") return null;
      throw error;
    } finally {
      await handle?.close();
    }
  }
}

function validateCheckpointState(checkpoint: ContinuationCheckpoint): void {
  if (!checkpoint || typeof checkpoint !== "object" || Array.isArray(checkpoint) || !Array.isArray(checkpoint.lanes) || !Array.isArray(checkpoint.criteria)) throw new Error("INVALID_CONTINUATION_CHECKPOINT: malformed shape");
  if (checkpoint.checkpointVersion !== CONTINUATION_ENGINE_CONTRACT_VERSION && checkpoint.checkpointVersion !== 2) throw new Error("CONTINUATION_CHECKPOINT_VERSION_UNSUPPORTED");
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
  if (checkpoint.executionRunBindingV1 !== undefined && checkpoint.executionRunBindingV1 !== null) {
    if (checkpoint.checkpointVersion !== 2) throw new Error("CONTINUATION_EXECUTION_RUN_BINDING_REQUIRES_CHECKPOINT_V2");
    validateContinuationExecutionRunBindingV1(checkpoint.executionRunBindingV1);
    if (checkpoint.executionRunBindingV1.goalId !== checkpoint.goalId
      || checkpoint.executionRunBindingV1.repositoryId !== checkpoint.repositoryId) {
      throw new Error("CONTINUATION_EXECUTION_RUN_BINDING_CHECKPOINT_IDENTITY_MISMATCH");
    }
  }
  if (checkpoint.mutationSettled !== undefined && (!checkpoint.executionRunBindingV1 || checkpoint.mutationSettled !== true)) {
    throw new Error("INVALID_CONTINUATION_CHECKPOINT: settled mutation requires exact Run binding");
  }
  if (checkpoint.executorEvidence !== undefined && checkpoint.executorEvidence !== null) {
    if (checkpoint.checkpointVersion !== 2) throw new Error("EXECUTOR_EVIDENCE_REQUIRES_CHECKPOINT_V2");
    validatePersistedExecutorIdentityEvidenceV1(checkpoint.executorEvidence);
    if (checkpoint.executorEvidence.goalId !== checkpoint.goalId || checkpoint.executorEvidence.repositoryId !== checkpoint.repositoryId) {
      throw new Error("EXECUTOR_EVIDENCE_CHECKPOINT_IDENTITY_MISMATCH");
    }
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
    const attempts = createContinuationProgressAttemptBufferV1();
    const result = await this.advanceInternal(input, runner, now, true, true, attempts, 1);
    return this.withAccelerationObservations(input, attempts, result);
  }

  private async advanceInternal(
    input: ContinuationCoordinatorInput,
    runner: (lane: ContinuationLane) => Promise<LaneRunResult>,
    now: Date,
    evaluateShadow: boolean,
    dispatchTrace: boolean,
    progressAttempts: ContinuationProgressAttemptBufferV1,
    turn: number,
  ): Promise<ContinuationCoordinatorResult> {
    // An omitted grant means "read the durable continuation record" when a
    // store is configured. An explicit null remains an intentional denial and
    // must not be silently replaced by a persisted approval.
    const needsMaterialAuthorization = classifyMaterialOperation(input.operation) === "MATERIAL_GATE"
      || input.lanes.some(lane => lane.materialGate === true);
    const materialAuthorization = input.materialAuthorization === undefined && needsMaterialAuthorization && this.materialAuthorizationStore
      ? await this.materialAuthorizationStore.read()
      : input.materialAuthorization;
    // Keep optional ACC fields out of the governance input projection. In
    // particular, reading an ACC accessor must not prevent normal evaluation.
    const effectiveInput: ContinuationCoordinatorInput = {
      authority: input.authority,
      request: input.request,
      ...(input.progressExecutionRunIdV1 === undefined ? {} : { progressExecutionRunIdV1: input.progressExecutionRunIdV1 }),
      ...(input.executionRunBindingV1 === undefined ? {} : { executionRunBindingV1: input.executionRunBindingV1 }),
      ...(input.mutationSettled === true ? { mutationSettled: true } : {}),
      materialAuthorization,
      lanes: input.lanes,
      ...(input.criteria === undefined ? {} : { criteria: input.criteria }),
      ...(input.operation === undefined ? {} : { operation: input.operation }),
      ...(input.successor === undefined ? {} : { successor: input.successor }),
      ...(input.executionResilience === undefined ? {} : { executionResilience: input.executionResilience }),
    };
    const before = evaluateContinuation({
      authority: effectiveInput.authority,
      request: effectiveInput.request,
      materialAuthorization: effectiveInput.materialAuthorization,
      operation: effectiveInput.operation,
      lanes: effectiveInput.lanes,
      criteria: effectiveInput.criteria,
      successor: effectiveInput.successor,
    }, now);
    // ACC-0/ACC-1 keep their existing resilience-bound trace identity. The
    // optional owner-supplied progress Run is an ephemeral ACC-2-only join key
    // and must match the already accepted authority context exactly.
    const traceRunId = before.authority.valid ? exactContinuationTraceRunId(effectiveInput, effectiveInput.authority) : null;
    const requestedProgressRunId = effectiveInput.progressExecutionRunIdV1;
    const progressRunId = requestedProgressRunId === undefined
      ? traceRunId
      : before.authority.valid
        && effectiveInput.authority !== null
        && IDENTIFIER.test(requestedProgressRunId)
        && effectiveInput.authority.executionContextId === requestedProgressRunId
        ? requestedProgressRunId
        : null;
    const recordProgressAttempt = requestedProgressRunId === undefined
      ? traceRunId !== null
      : progressRunId !== null;
    const accelerationTraceEvents: AccelerationTraceEventV1[] = [];
    const executable = before.outcome === "CONTINUE_READY_LANES" || before.outcome === "AUTO_REPAIR" || before.outcome === "RUN_VERIFIER";
    if (!executable) {
      const checkpoint = this.checkpointStore && before.authority.valid && effectiveInput.authority
        ? this.makeCheckpoint(effectiveInput, effectiveInput.lanes, effectiveInput.criteria ?? [], before.outcome, now, effectiveInput.authority)
        : null;
      if (checkpoint && this.checkpointStore) await this.checkpointStore.write(checkpoint);
      const result: ContinuationCoordinatorResult = { before, after: before, lanes: effectiveInput.lanes, results: [], checkpoint };
      const accelerationV1 = await continuationAccelerationObservationForTurn(
        input,
        before,
        executable,
        traceRunId,
        accelerationTraceEvents,
        evaluateShadow,
        dispatchTrace,
        input,
        continuationAccelerationNormalPathV1(effectiveInput, before, before, effectiveInput.lanes, []),
      );
      return accelerationV1 ? { ...result, accelerationV1 } : result;
    }

    const observedRunner = async (lane: ContinuationLane): Promise<LaneRunResult> => {
      if (!traceRunId && !recordProgressAttempt) return runner(lane);
      let startedAt: string | null = null;
      let startMonotonicMs: number | null = null;
      const attemptOrdinal = ++progressAttempts.eventOrdinal;
      try {
        startedAt = new Date().toISOString();
        startMonotonicMs = performance.now();
      } catch {
        // Clock failure omits this observation but never skips the lane.
        progressAttempts.incomplete = true;
      }
      let failed = false;
      try {
        const result = await runner(lane);
        failed = result.status === "FAIL";
        return result;
      } catch (error) {
        failed = true;
        throw error;
      } finally {
        const completionOrdinal = ++progressAttempts.eventOrdinal;
        if (startedAt !== null && startMonotonicMs !== null) {
          const completedAt = new Date().toISOString();
          if (recordProgressAttempt && progressRunId) try {
            retainCompletedContinuationAttemptV1(progressAttempts, {
              goalId: effectiveInput.request.goalId,
              repositoryId: effectiveInput.request.repositoryId,
              executionRunId: progressRunId,
              authorityRevision: effectiveInput.request.authorityRevision,
              laneId: lane.laneId,
              // ACC-2 accepts only the exact strategy identity compiled into
              // this lane. ACC-0's Normal trace identity is never substituted.
              ...(lane.semanticStrategyIdV1 ? { strategyId: lane.semanticStrategyIdV1 } : {}),
              turn,
              attemptOrdinal,
              completionOrdinal,
              startedAt,
              completedAt,
            });
          } catch {
            // Missing/malformed ACC-2 identity cannot invalidate lane result.
            progressAttempts.incomplete = true;
          }
          if (traceRunId) try {
            const durationMs = Math.max(0, Math.round(performance.now() - startMonotonicMs));
          const eventClass = lane.mode === "VERIFIER" ? "VERIFICATION_EXECUTION"
            : lane.mode === "REPAIR" ? "REPAIR_EXECUTION"
              : "USEFUL_EXECUTION";
          const classificationReason = eventClass === "VERIFICATION_EXECUTION" ? "REQUIRED_VERIFICATION_EXECUTED"
            : eventClass === "REPAIR_EXECUTION" ? "REPAIR_EXECUTED"
              : failed ? "NORMAL_GOVERNED_LANE_FAILED" : "NORMAL_GOVERNED_LANE_COMPLETED";
          const event: AccelerationTraceEventV1 = Object.freeze({
            goalId: effectiveInput.request.goalId,
            executionRunId: traceRunId,
            laneId: lane.laneId,
            strategyId: ACCELERATION_TRACE_STRATEGY_V1,
            eventClass,
            startedAt,
            completedAt,
            durationMs,
            classificationReason,
            provenance: "OBSERVED",
            sourceRefs: Object.freeze(["continuationEngine.runReadySchedule", "continuationEngine.laneResult"]),
            latencyDisposition: "UNKNOWN",
          });
          if (isAccelerationTraceEventV1(event)) {
            accelerationTraceEvents.push(event);
          }
          } catch {
            // ACC-0 trace construction is observation-only and retains its
            // original resilience-derived identity.
          }
        }
      }
    };
    const results = await runReadySchedule(before.schedule, effectiveInput.lanes, observedRunner);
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
    const result: ContinuationCoordinatorResult = { before, after, lanes, results, checkpoint };
    const accelerationV1 = await continuationAccelerationObservationForTurn(
      input,
      before,
      executable,
      traceRunId,
      accelerationTraceEvents,
      evaluateShadow,
      dispatchTrace,
      input,
      continuationAccelerationNormalPathV1(effectiveInput, before, after, lanes, results),
    );
    return accelerationV1 ? { ...result, accelerationV1 } : result;
  }

  private async withAccelerationObservations<T extends ContinuationCoordinatorResult>(
    input: ContinuationCoordinatorInput,
    attempts: ContinuationProgressAttemptBufferV1,
    result: T,
  ): Promise<T> {
    let context: ImpactScopedVerificationContextV1 | null = null;
    try {
      const executionRunId = exactContinuationTraceRunId(input, input.authority);
      if (result.before.authority.valid && executionRunId) context = Object.freeze({
        goalId: input.request.goalId, repositoryId: input.request.repositoryId, executionRunId,
        authorityRevision: input.request.authorityRevision,
        observedAt: new Date().toISOString(),
        normalVerifierLaneIds: Object.freeze([...new Set(result.lanes.filter(lane => lane.mode === "VERIFIER").map(lane => lane.laneId))].sort()),
      });
    } catch { /* Missing observation identity never affects a completed Normal result. */ }
    const [progress, verification] = await Promise.all([
      observeContinuationNoNewEvidenceShadowV1(() => input.accelerationNoNewEvidenceV1, attempts),
      observeContinuationImpactScopedVerificationShadowV1(() => input.accelerationDeltaVerificationV1, context),
    ]);
    return {
      ...result,
      ...(progress ? { accelerationNoNewEvidenceV1: progress } : {}),
      ...(verification ? { accelerationDeltaVerificationV1: verification } : {}),
    };
  }

  private makeCheckpoint(
    input: ContinuationCoordinatorInput,
    lanes: readonly ContinuationLane[],
    criteria: readonly CriterionState[],
    lastOutcome: ContinuationOutcome,
    updatedAt: Date,
    authority: AuthoritySatisfactionRecord,
  ): ContinuationCheckpoint {
    // ACC-2 strategy identity is derived from fresh Goal/Repo/Authority inputs.
    // Keep it out of the strict V1/V2 checkpoint payload so older readers stay
    // compatible; after restart, missing identity correctly remains NOT_PROVEN
    // until the Goal DAG is freshly compiled again.
    const checkpointLanes = lanes.map(({ semanticStrategyIdV1: _strategyId, ...lane }) => lane);
    const mutationSettled = input.executionRunBindingV1 !== undefined && (input.mutationSettled === true
      || lanes.some(lane => (lane.mode === "WRITER" || lane.mode === "REPAIR")
        && (lane.status === "PASS" || lane.status === "FAIL")));
    return {
      checkpointVersion: input.executorEvidence || input.executionRunBindingV1 ? 2 : CONTINUATION_ENGINE_CONTRACT_VERSION,
      goalId: input.request.goalId,
      repositoryId: input.request.repositoryId,
      authorityRecordId: authority.recordId,
      ...(input.executionRunBindingV1 === undefined ? {} : { executionRunBindingV1: input.executionRunBindingV1 }),
      ...(mutationSettled ? { mutationSettled: true } : {}),
      lanes: checkpointLanes,
      criteria,
      lastOutcome,
      updatedAt: updatedAt.toISOString(),
      ...(input.materialAuthorization === undefined ? {} : { materialAuthorization: input.materialAuthorization }),
      ...(input.executionResilience === undefined ? {} : { executionResilience: input.executionResilience }),
      ...(input.executorEvidence === undefined ? {} : { executorEvidence: input.executorEvidence }),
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
    const accelerationTraceEvents: AccelerationTraceEventV1[] = [];
    const progressAttempts = createContinuationProgressAttemptBufferV1();
    for (let turn = 1; turn <= maxTurns; turn += 1) {
      // ACC-1 is deferred until all Normal turns finish so projection I/O can
      // never consume authority lifetime between governed turns.
      last = await this.advanceInternal(current, runner, turn === 1 ? now : new Date(), false, false, progressAttempts, turn);
      if (last.accelerationV1) {
        accelerationTraceEvents.push(...last.accelerationV1.traceEvents);
      }
      const continueOutcomes = new Set<ContinuationOutcome>(["CONTINUE_READY_LANES", "AUTO_REPAIR", "RUN_VERIFIER"]);
      if (!continueOutcomes.has(last.after.outcome) || last.results.length === 0) {
        const stoppedInput = continuationInputWithLanes(current, last.lanes);
        const shadowObservation = await continuationAccelerationObservationForTurn(
          stoppedInput,
          last.after,
          last.after.outcome !== "HUMAN_MATERIAL_GATE" && last.after.outcome !== "FAIL_CLOSED",
          exactContinuationTraceRunId(stoppedInput, stoppedInput.authority ?? null),
          [],
          true,
          false,
          input,
          continuationAccelerationNormalPathV1(stoppedInput, last.before, last.after, last.lanes, last.results),
        );
        dispatchInputAccelerationTraceEventsBestEffort(input, accelerationTraceEvents);
        return this.withAccelerationObservations(input, progressAttempts, {
          ...mergeContinuationAccelerationRun(last, accelerationTraceEvents, shadowObservation?.shadowEvaluation ?? null),
          turns: turn,
        });
      }
      current = continuationInputWithLanes(current, last.lanes);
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
    const stoppedInput = continuationInputWithLanes(current, last.lanes);
    const shadowObservation = await continuationAccelerationObservationForTurn(
      stoppedInput,
      terminalAfter,
      false,
      exactContinuationTraceRunId(stoppedInput, stoppedInput.authority ?? null),
      [],
      true,
      false,
      input,
      continuationAccelerationNormalPathV1(stoppedInput, last.before, terminalAfter, last.lanes, last.results),
    );
    dispatchInputAccelerationTraceEventsBestEffort(input, accelerationTraceEvents);
    return this.withAccelerationObservations(input, progressAttempts, {
      ...mergeContinuationAccelerationRun(last, accelerationTraceEvents, shadowObservation?.shadowEvaluation ?? null),
      turns: maxTurns,
      after: terminalAfter,
      checkpoint: terminalCheckpoint,
    });
  }

  async resumeFromCheckpoint(
    checkpoint: ContinuationCheckpoint,
    authority: AuthoritySatisfactionRecord | null,
    request: AuthorityEnvelopeRequest,
    runner: (lane: ContinuationLane) => Promise<LaneRunResult>,
    now = new Date(),
    readAccelerationNoNewEvidenceV1?: () => ContinuationNoNewEvidenceInputV1 | undefined,
    currentExecutionRunBindingV1?: ContinuationExecutionRunBindingV1,
    progressExecutionRunIdV1?: string,
  ): Promise<ContinuationRunResult> {
    validateCheckpointState(checkpoint);
    if (checkpoint.goalId !== request.goalId || checkpoint.repositoryId !== request.repositoryId || !authority || checkpoint.authorityRecordId !== authority.recordId) {
      throw new Error("CONTINUATION_REBIND_MISMATCH");
    }
    if (checkpoint.executionRunBindingV1 || currentExecutionRunBindingV1) {
      if (!checkpoint.executionRunBindingV1 || !currentExecutionRunBindingV1
        || currentExecutionRunBindingV1.executionRunId !== authority.executionContextId
        || !matchesContinuationExecutionRunBindingV1(checkpoint.executionRunBindingV1, currentExecutionRunBindingV1)) {
        throw new Error("CONTINUATION_CHECKPOINT_EXECUTION_RUN_BINDING_MISMATCH");
      }
    }
    const resumedInput: ContinuationCoordinatorInput = {
      authority,
      request,
      ...(progressExecutionRunIdV1 === undefined ? {} : { progressExecutionRunIdV1 }),
      ...(currentExecutionRunBindingV1 === undefined ? {} : { executionRunBindingV1: currentExecutionRunBindingV1 }),
      ...(checkpoint.mutationSettled === true ? { mutationSettled: true } : {}),
      materialAuthorization: checkpoint.materialAuthorization,
      executionResilience: checkpoint.executionResilience,
      executorEvidence: checkpoint.executorEvidence,
      lanes: checkpoint.lanes,
      criteria: checkpoint.criteria,
    };
    if (readAccelerationNoNewEvidenceV1) {
      // Keep this owner-supplied observer ephemeral and lazy: it is read only
      // after the resumed Normal turn and checkpoint write have completed.
      Object.defineProperty(resumedInput, "accelerationNoNewEvidenceV1", {
        get: readAccelerationNoNewEvidenceV1,
      });
    }
    return this.runUntilStop(resumedInput, runner, now);
  }
}
