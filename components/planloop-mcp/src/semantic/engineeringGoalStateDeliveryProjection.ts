import { createHash } from "node:crypto";
import {
  canonicalContractBytes,
  type EngineeringContextAuthoritySummary,
  type EngineeringContextClaimCeiling,
  type EngineeringContextContinuationState,
  type EngineeringContextEvidenceSummary,
  type EngineeringContextLifecyclePhase,
  type EngineeringContextMatrix,
  type EngineeringContextSourceProvenance,
  projectEngineeringRealityGovernance,
  projectFormalRuntimeSelection,
  type EngineeringRealityGovernanceProjection,
  type EngineeringRealityGovernanceProjectionInput,
  type FormalRuntimeObservation,
  type FormalRuntimeSelectionProjection,
} from "@planloop/shared-contracts";

export const ENGINEERING_GOAL_STATE_DELIVERY_KIND = "planloop.engineering-goal-state-delivery" as const;
export const ENGINEERING_GOAL_STATE_DELIVERY_VERSION = 1 as const;

export const ENGINEERING_GOAL_STATE_DELIVERY_STATES = [
  "READY_FOR_RESUME",
  "RECONCILIATION_REQUIRED",
  "PM_DECISION_REQUIRED",
  "NOT_PROVEN",
] as const;
export type EngineeringGoalStateDeliveryState = typeof ENGINEERING_GOAL_STATE_DELIVERY_STATES[number];

export const ENGINEERING_GOAL_STATE_DELIVERY_NEXT_ACTIONS = [
  "CONTINUE_ALLOWED",
  "RECONCILE_AND_CONTINUE",
  "PM_DECISION_REQUIRED",
  "NOT_PROVEN",
] as const;
export type EngineeringGoalStateDeliveryNextAction = typeof ENGINEERING_GOAL_STATE_DELIVERY_NEXT_ACTIONS[number];

export const CRITERION_STATUSES = ["PASS", "PENDING", "NOT_PROVEN", "BLOCKED", "UNKNOWN"] as const;
export type CriterionStatus = typeof CRITERION_STATUSES[number];

export const AGGREGATE_PROGRESS_STATUSES = ["BLOCKED", "NOT_PROVEN", "IN_PROGRESS", "PASS", "N/A"] as const;
export type AggregateProgressStatus = typeof AGGREGATE_PROGRESS_STATUSES[number];

export const GOAL_PROGRESS_STAGES = ["LOCAL", "LIVE", "DELIVERY"] as const;
export type GoalProgressStage = typeof GOAL_PROGRESS_STAGES[number];

export const MATERIAL_GATE_STATUSES = ["NONE", "BLOCKED", "NOT_PROVEN"] as const;
export type MaterialGateStatus = typeof MATERIAL_GATE_STATUSES[number];

/**
 * A bounded, already-authoritative criterion observation.  The projection
 * validates the evidence contract required by PENDING/PASS, but never turns
 * local artifacts or presentation state into authority.
 */
export interface GoalCriterionProgressInput {
  readonly criterionId: string;
  readonly stage: GoalProgressStage;
  readonly status: CriterionStatus;
  readonly applicability: "APPLICABLE" | "UNKNOWN";
  readonly evidenceRefs: readonly string[] | null;
  readonly evidenceRefsValidated: boolean;
  readonly verifiedEvidenceRefs: readonly string[];
}

export interface GoalProgressStageProjection {
  readonly status: AggregateProgressStatus;
  readonly completed: number | null;
  readonly total: number | null;
  readonly percent: number | null;
}

export interface GoalProgressProjection {
  readonly status: AggregateProgressStatus;
  readonly completed: number | null;
  readonly total: number | null;
  readonly percent: number | null;
  readonly stages: Readonly<Record<GoalProgressStage, GoalProgressStageProjection>>;
}

export interface MaterialGateObservation {
  readonly status: MaterialGateStatus;
  /** Only an authoritative positive observation can produce NONE/BLOCKED. */
  readonly authoritative: boolean;
}

export interface EngineeringGoalStateDeliveryProjectionOptions {
  readonly criteria?: readonly GoalCriterionProgressInput[];
  readonly authoritativeNotApplicableStages?: readonly GoalProgressStage[];
  readonly materialGate?: MaterialGateObservation;
  readonly verifiedGateCount?: number | null;
  /** Optional already-reconciled governance readback; never inferred here. */
  readonly engineeringRealityGovernance?: EngineeringRealityGovernanceProjectionInput;
  /** Runtime lane facts are evidence-only; authority remains Cloud-owned. */
  readonly mcpRuntime?: {
    readonly formal?: FormalRuntimeObservation;
    readonly legacyDiagnostic?: FormalRuntimeObservation;
  };
}

export interface EngineeringGoalStateDeliveryProjection {
  readonly kind: typeof ENGINEERING_GOAL_STATE_DELIVERY_KIND;
  readonly version: typeof ENGINEERING_GOAL_STATE_DELIVERY_VERSION;
  readonly state: EngineeringGoalStateDeliveryState;
  readonly goal: {
    readonly status: EngineeringContextMatrix["workIdentity"]["status"];
    readonly goalId: string | null;
    readonly goalVersionId: string | null;
    readonly repositoryBindingId: string | null;
  };
  readonly lifecyclePhase: {
    readonly status: EngineeringContextMatrix["lifecyclePhase"]["status"];
    readonly value: EngineeringContextLifecyclePhase | null;
  };
  readonly decision: {
    readonly continuation: EngineeringContextContinuationState | "NOT_PROVEN";
    readonly identity: EngineeringContextSourceProvenance | null;
  };
  readonly evidenceSummary: EngineeringContextEvidenceSummary | null;
  readonly authoritySummary: EngineeringContextAuthoritySummary | null;
  readonly blockers: readonly string[];
  readonly nextAction: EngineeringGoalStateDeliveryNextAction;
  readonly claimCeiling: EngineeringContextClaimCeiling;
  readonly provenance: readonly EngineeringContextSourceProvenance[];
  readonly projectionAuthority: { readonly canGrantExecution: false };
  readonly criteriaProgress: GoalProgressProjection;
  readonly verifiedGateCount: number | null;
  readonly currentCheckpoint: EngineeringContextLifecyclePhase | null;
  readonly nextExecutionPath: EngineeringGoalStateDeliveryNextAction;
  readonly materialGate: MaterialGateStatus;
  readonly gitCustody: EngineeringContextAuthoritySummary["writer"] | "NOT_PROVEN";
  readonly verifierState: EngineeringContextEvidenceSummary["verification"] | "NOT_PROVEN";
  readonly runtimeReadiness: EngineeringContextMatrix["runtimeCapability"]["value"];
  readonly engineeringRealityGovernance: EngineeringRealityGovernanceProjection;
  /** Formal 8888 and legacy 8787 are projected separately; no fallback. */
  readonly runtimeSelection: FormalRuntimeSelectionProjection;
  readonly sourceMatrixDigest: string;
  readonly contentDigest: string;
}

function digest(value: unknown): string {
  return createHash("sha256")
    .update(Buffer.from(canonicalContractBytes("ENGINEERING_GOAL_STATE_DELIVERY", [["payload", JSON.stringify(value)]])))
    .digest("hex");
}

function decisionIdentity(matrix: EngineeringContextMatrix): EngineeringContextSourceProvenance | null {
  if (matrix.continuationDecision === "NOT_PROVEN") return null;
  return matrix.provenance.find(item => item.sourceReference === "cloud_engineering_work_status_readback")
    ?? matrix.provenance[matrix.provenance.length - 1]
    ?? null;
}

function goalIdentity(matrix: EngineeringContextMatrix): EngineeringGoalStateDeliveryProjection["goal"] {
  const value = matrix.workIdentity.value;
  return {
    status: matrix.workIdentity.status,
    goalId: value?.goalId ?? null,
    goalVersionId: value?.goalVersionId ?? null,
    repositoryBindingId: value?.repositoryBindingId ?? null,
  };
}

function blockers(matrix: EngineeringContextMatrix): string[] {
  const result: string[] = [];
  const identity = goalIdentity(matrix);
  if (identity.status !== "PROVEN" || !identity.goalId || !identity.goalVersionId || !identity.repositoryBindingId) result.push("GOAL_IDENTITY_NOT_PROVEN");
  if (matrix.lifecyclePhase.status !== "PROVEN" || matrix.lifecyclePhase.value === null) result.push("LIFECYCLE_PHASE_NOT_PROVEN");
  if (matrix.repositoryReality.goalWorktreeBinding !== "PROVEN") result.push("GOAL_WORKTREE_BINDING_NOT_PROVEN");
  if (matrix.repositoryReality.observationCoherence !== "COHERENT") result.push("REPOSITORY_OBSERVATION_NOT_COHERENT");
  const evidence = matrix.evidenceSummary.value;
  if (!evidence || evidence.freshness !== "FRESH") result.push(evidence?.freshness === "STALE" ? "EVIDENCE_STALE" : "EVIDENCE_FRESHNESS_NOT_PROVEN");
  if (!evidence || evidence.applicability !== "PROVEN") result.push("EVIDENCE_APPLICABILITY_NOT_PROVEN");
  if (matrix.continuationDecision === "NOT_PROVEN") result.push("CONTINUATION_NOT_PROVEN");
  if (matrix.continuationDecision === "RECONCILE_AND_CONTINUE") result.push("CONTINUATION_RECONCILIATION_REQUIRED");
  if (matrix.continuationDecision === "PM_DECISION_REQUIRED") result.push("PM_DECISION_REQUIRED");
  if (matrix.authoritySummary.status !== "PROVEN" || !matrix.authoritySummary.value || matrix.authoritySummary.value.writer !== "AUTHORIZED") result.push("WRITER_AUTHORITY_NOT_PROVEN");
  if (matrix.authoritySummary.status !== "PROVEN" || !matrix.authoritySummary.value || matrix.authoritySummary.value.observedExecutionAuthorization !== "AUTHORIZED") result.push("EXECUTION_AUTHORITY_NOT_PROVEN");
  return result;
}

function nextAction(matrix: EngineeringContextMatrix, blockerList: readonly string[]): EngineeringGoalStateDeliveryNextAction {
  if (matrix.continuationDecision === "PM_DECISION_REQUIRED") return "PM_DECISION_REQUIRED";
  if (matrix.continuationDecision === "RECONCILE_AND_CONTINUE") return "RECONCILE_AND_CONTINUE";
  if (matrix.continuationDecision !== "CONTINUE_ALLOWED") return "NOT_PROVEN";
  const blockingIdentity = blockerList.some(reason => ["GOAL_IDENTITY_NOT_PROVEN", "LIFECYCLE_PHASE_NOT_PROVEN", "GOAL_WORKTREE_BINDING_NOT_PROVEN", "REPOSITORY_OBSERVATION_NOT_COHERENT", "EVIDENCE_FRESHNESS_NOT_PROVEN", "EVIDENCE_STALE", "EVIDENCE_APPLICABILITY_NOT_PROVEN"].includes(reason));
  return blockingIdentity ? "NOT_PROVEN" : "CONTINUE_ALLOWED";
}

function isGoalProgressStage(value: unknown): value is GoalProgressStage {
  return (GOAL_PROGRESS_STAGES as readonly unknown[]).includes(value);
}

function isCriterionStatus(value: unknown): value is CriterionStatus {
  return (CRITERION_STATUSES as readonly unknown[]).includes(value);
}

function evidenceContractValid(input: GoalCriterionProgressInput): boolean {
  return input.evidenceRefsValidated === true
    && Array.isArray(input.evidenceRefs)
    && input.evidenceRefs.every(item => typeof item === "string" && item.trim().length > 0);
}

function passEvidenceValid(input: GoalCriterionProgressInput): boolean {
  return evidenceContractValid(input)
    && Array.isArray(input.verifiedEvidenceRefs)
    && input.verifiedEvidenceRefs.length > 0
    && input.verifiedEvidenceRefs.every(item => typeof item === "string" && item.trim().length > 0);
}

function normalizedCriterionStatus(input: GoalCriterionProgressInput, duplicateId: boolean): CriterionStatus {
  if (duplicateId || typeof input.criterionId !== "string" || input.criterionId.trim().length === 0) return "NOT_PROVEN";
  if (!isGoalProgressStage(input.stage) || input.applicability !== "APPLICABLE") return "NOT_PROVEN";
  if (!isCriterionStatus(input.status)) return "NOT_PROVEN";
  if (input.status === "PASS") return passEvidenceValid(input) ? "PASS" : "NOT_PROVEN";
  if (input.status === "PENDING") return evidenceContractValid(input) ? "PENDING" : "NOT_PROVEN";
  if (input.status === "BLOCKED") return "BLOCKED";
  return "NOT_PROVEN";
}

function emptyStageProjection(status: AggregateProgressStatus): GoalProgressStageProjection {
  return { status, completed: null, total: null, percent: null };
}

function roundPercent(completed: number, total: number): number {
  return Math.round((completed / total) * 10000) / 100;
}

function aggregateStatuses(statuses: readonly CriterionStatus[], authoritativeNotApplicable: boolean): GoalProgressStageProjection {
  if (authoritativeNotApplicable) return emptyStageProjection("N/A");
  if (statuses.length === 0) return emptyStageProjection("NOT_PROVEN");
  const hasBlocked = statuses.includes("BLOCKED");
  const hasUnproven = statuses.includes("NOT_PROVEN");
  const total = statuses.length;
  const completed = statuses.filter(status => status === "PASS").length;
  if (hasBlocked && hasUnproven) return emptyStageProjection("BLOCKED");
  if (hasBlocked) return { status: "BLOCKED", completed, total, percent: roundPercent(completed, total) };
  if (hasUnproven) return emptyStageProjection("NOT_PROVEN");
  if (statuses.includes("PENDING")) return { status: "IN_PROGRESS", completed, total, percent: roundPercent(completed, total) };
  return { status: "PASS", completed, total, percent: roundPercent(completed, total) };
}

/**
 * Aggregate authoritative Goal criteria.  UNKNOWN is normalized to
 * NOT_PROVEN before precedence is evaluated, and incomplete truth never
 * produces a partial percentage.
 */
export function aggregateGoalCriterionProgress(
  criteria: readonly GoalCriterionProgressInput[] = [],
  authoritativeNotApplicableStages: readonly GoalProgressStage[] = [],
): GoalProgressProjection {
  const ids = new Set<string>();
  const duplicateIds = new Set<string>();
  let invalidCriterionCount = 0;
  criteria.forEach(item => {
    const id = typeof item?.criterionId === "string" ? item.criterionId.trim() : "";
    if (id && ids.has(id)) duplicateIds.add(id);
    if (id) ids.add(id);
  });
  const byStage = new Map<GoalProgressStage, CriterionStatus[]>(GOAL_PROGRESS_STAGES.map(stage => [stage, []]));
  criteria.forEach(item => {
    const stage = item?.stage;
    const id = typeof item?.criterionId === "string" ? item.criterionId.trim() : "";
    if (!isGoalProgressStage(stage) || !id) {
      invalidCriterionCount += 1;
      return;
    }
    byStage.get(stage)?.push(normalizedCriterionStatus(item, duplicateIds.has(id)));
  });
  const notApplicable = new Set(authoritativeNotApplicableStages.filter(isGoalProgressStage));
  const stages = Object.fromEntries(GOAL_PROGRESS_STAGES.map(stage => [
    stage,
    aggregateStatuses(byStage.get(stage) ?? [], notApplicable.has(stage)),
  ])) as Readonly<Record<GoalProgressStage, GoalProgressStageProjection>>;
  const applicableStatuses = [
    ...GOAL_PROGRESS_STAGES.flatMap(stage => notApplicable.has(stage) ? [] : (byStage.get(stage) ?? [])),
    ...Array.from({ length: invalidCriterionCount }, () => "NOT_PROVEN" as const),
  ];
  const overall = applicableStatuses.length === 0 && GOAL_PROGRESS_STAGES.every(stage => notApplicable.has(stage))
    ? emptyStageProjection("N/A")
    : aggregateStatuses(applicableStatuses, false);
  return {
    status: overall.status,
    completed: overall.completed,
    total: overall.total,
    percent: overall.percent,
    stages,
  };
}

function materialGateStatus(observation: MaterialGateObservation | undefined): MaterialGateStatus {
  if (!observation || observation.authoritative !== true) return "NOT_PROVEN";
  if (observation.status === "NONE" || observation.status === "BLOCKED") return observation.status;
  return "NOT_PROVEN";
}

/**
 * Build a bounded handoff/readback summary from the existing Matrix. This is
 * evidence-only: it never grants execution, writer, runtime, or PM authority.
 */
export function projectEngineeringGoalStateDelivery(
  matrix: EngineeringContextMatrix,
  options: EngineeringGoalStateDeliveryProjectionOptions = {},
): EngineeringGoalStateDeliveryProjection {
  const blockerList = blockers(matrix);
  const action = nextAction(matrix, blockerList);
  const state: EngineeringGoalStateDeliveryState = action === "PM_DECISION_REQUIRED"
    ? "PM_DECISION_REQUIRED"
    : action === "RECONCILE_AND_CONTINUE"
      ? "RECONCILIATION_REQUIRED"
      : action === "CONTINUE_ALLOWED"
        ? "READY_FOR_RESUME"
        : "NOT_PROVEN";
  const criteriaProgress = aggregateGoalCriterionProgress(
    options.criteria ?? [],
    options.authoritativeNotApplicableStages ?? [],
  );
  const engineeringRealityGovernance = projectEngineeringRealityGovernance(options.engineeringRealityGovernance);
  const runtimeSelection = projectFormalRuntimeSelection(
    options.mcpRuntime?.formal,
    options.mcpRuntime?.legacyDiagnostic,
  );
  const core = {
    kind: ENGINEERING_GOAL_STATE_DELIVERY_KIND,
    version: ENGINEERING_GOAL_STATE_DELIVERY_VERSION,
    state,
    goal: goalIdentity(matrix),
    lifecyclePhase: { status: matrix.lifecyclePhase.status, value: matrix.lifecyclePhase.value },
    decision: { continuation: matrix.continuationDecision, identity: decisionIdentity(matrix) },
    evidenceSummary: matrix.evidenceSummary.value,
    authoritySummary: matrix.authoritySummary.value,
    blockers: blockerList,
    nextAction: action,
    claimCeiling: matrix.claimCeiling,
    provenance: [...matrix.provenance],
    projectionAuthority: { canGrantExecution: false as const },
    criteriaProgress,
    verifiedGateCount: options.verifiedGateCount ?? null,
    currentCheckpoint: matrix.lifecyclePhase.status === "PROVEN" ? matrix.lifecyclePhase.value : null,
    nextExecutionPath: action,
    materialGate: materialGateStatus(options.materialGate),
    gitCustody: matrix.authoritySummary.status === "PROVEN" && matrix.authoritySummary.value
      ? matrix.authoritySummary.value.writer
      : "NOT_PROVEN",
    verifierState: matrix.evidenceSummary.status === "PROVEN" && matrix.evidenceSummary.value
      ? matrix.evidenceSummary.value.verification
      : "NOT_PROVEN",
    runtimeReadiness: matrix.runtimeCapability.value,
    engineeringRealityGovernance,
    runtimeSelection,
    sourceMatrixDigest: matrix.contentDigest,
  };
  return { ...core, contentDigest: digest(core) };
}
