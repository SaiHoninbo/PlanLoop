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

/**
 * Build a bounded handoff/readback summary from the existing Matrix. This is
 * evidence-only: it never grants execution, writer, runtime, or PM authority.
 */
export function projectEngineeringGoalStateDelivery(matrix: EngineeringContextMatrix): EngineeringGoalStateDeliveryProjection {
  const blockerList = blockers(matrix);
  const action = nextAction(matrix, blockerList);
  const state: EngineeringGoalStateDeliveryState = action === "PM_DECISION_REQUIRED"
    ? "PM_DECISION_REQUIRED"
    : action === "RECONCILE_AND_CONTINUE"
      ? "RECONCILIATION_REQUIRED"
      : action === "CONTINUE_ALLOWED"
        ? "READY_FOR_RESUME"
        : "NOT_PROVEN";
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
    sourceMatrixDigest: matrix.contentDigest,
  };
  return { ...core, contentDigest: digest(core) };
}
