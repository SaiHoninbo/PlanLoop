import {
  ContinuationCoordinator,
  type AuthorityEnvelopeRequest,
  type AuthoritySatisfactionRecord,
  type ContinuationCheckpoint,
  type ContinuationCoordinatorInput,
  type ContinuationLane,
  type ContinuationRunResult,
  type FileContinuationCheckpointStore,
  type LaneRunResult,
  type MaterialGateRequirement,
  type MaterialReadyEvent,
  evaluateContinuation,
  markMaterialGateRequirementSatisfied,
  validateMaterialReadyEvent,
} from "./continuationEngine.js";

/**
 * Owner-side proof that a material-ready event came from the approved
 * staging/material channel.  The continuation engine deliberately does not
 * grant authority based on an event payload alone.
 */
export interface MaterialGateReadinessVerifier {
  (input: { requirement: MaterialGateRequirement; event: MaterialReadyEvent }): Promise<{ valid: boolean; reason?: string }>;
}

export interface MaterialGateContinuationHooks {
  /** Release/park the active writer or executor only after the wait is durable. */
  readonly releaseForWait?: (input: { checkpoint: ContinuationCheckpoint; requirement: MaterialGateRequirement }) => Promise<void>;
}

export type MaterialGateRunResult =
  | {
    state: "RESUMED";
    result: ContinuationRunResult;
  }
  | {
    state: "WAITING_FOR_MATERIAL";
    result: ContinuationRunResult;
    checkpoint: ContinuationCheckpoint;
    requirement: MaterialGateRequirement;
  };

export type MaterialGateResumeResult =
  | { state: "RESUMED"; result: ContinuationRunResult }
  | { state: "WAITING_FOR_MATERIAL"; reason: string; requirement: MaterialGateRequirement }
  | { state: "ALREADY_RESUMED" }
  | { state: "NO_WAITING_CHECKPOINT" }
  | { state: "FAIL_CLOSED"; reason: string };

export interface ResumeMaterialGateInput {
  readonly event: MaterialReadyEvent;
  readonly authority: AuthoritySatisfactionRecord | null;
  readonly request: AuthorityEnvelopeRequest;
  readonly runner: (lane: ContinuationLane) => Promise<LaneRunResult>;
  readonly executionAction: string;
  readonly readinessVerifier: MaterialGateReadinessVerifier;
  readonly now?: Date;
}

function requirementIdentityMatches(
  checkpoint: ContinuationCheckpoint,
  requirement: MaterialGateRequirement,
): boolean {
  return checkpoint.goalId === requirement.goalId && checkpoint.repositoryId === requirement.repositoryId;
}

function sameRequirementIdentity(left: MaterialGateRequirement, right: MaterialGateRequirement): boolean {
  return left.requirementId === right.requirementId
    && left.goalId === right.goalId
    && left.repositoryId === right.repositoryId
    && left.action === right.action
    && left.authorityRevision === right.authorityRevision
    && left.scopeDigest === right.scopeDigest
    && left.targetDigest === right.targetDigest
    && left.planDigest === right.planDigest
    && left.environment === right.environment
    && left.freshnessRequirement === right.freshnessRequirement
    && left.acquisitionChannel === right.acquisitionChannel
    && left.materialOwner === right.materialOwner
    && left.createdAt === right.createdAt
    && left.requiredMaterial.length === right.requiredMaterial.length
    && left.requiredMaterial.every((value, index) => value === right.requiredMaterial[index]);
}

function markWaitNotification(requirement: MaterialGateRequirement, now: Date): MaterialGateRequirement {
  if (requirement.notificationState === "EMITTED") return requirement;
  return {
    ...requirement,
    notificationState: "EMITTED",
    handoffState: requirement.materialOwner || requirement.acquisitionChannel ? "SENT" : "UNRESOLVED",
    lastMeaningfulStateTransitionAt: now.toISOString(),
  };
}

function syntheticWaitingResult(
  input: ContinuationCoordinatorInput,
  checkpoint: ContinuationCheckpoint,
  notification: "EMIT" | "SUPPRESS",
  now: Date,
): ContinuationRunResult {
  const evaluation = evaluateContinuation({
    authority: input.authority,
    request: input.request,
    materialAuthorization: input.materialAuthorization,
    operation: input.operation,
    lanes: checkpoint.lanes,
    criteria: checkpoint.criteria,
    successor: input.successor,
  }, now);
  return {
    before: evaluation,
    after: {
      ...evaluation,
      outcome: "WAITING_FOR_MATERIAL",
      reason: "Required material is unavailable; the same execution is durably waiting.",
    },
    lanes: checkpoint.lanes,
    results: [],
    checkpoint,
    turns: 0,
    materialWaitNotification: notification,
  };
}

/**
 * Durable same-Goal wait/resume primitive for a material boundary.  It is a
 * thin owner-side adapter around the existing continuation coordinator, not a
 * second orchestrator or authority subsystem.
 */
export class MaterialGateContinuationRuntime {
  constructor(
    private readonly checkpointStore: FileContinuationCheckpointStore,
    private readonly coordinator = new ContinuationCoordinator(checkpointStore),
    private readonly now: () => Date = () => new Date(),
    private readonly hooks: MaterialGateContinuationHooks = {},
  ) {}

  async runUntilMaterialBoundary(
    input: ContinuationCoordinatorInput,
    runner: (lane: ContinuationLane) => Promise<LaneRunResult>,
    requirement: MaterialGateRequirement,
    now = this.now(),
  ): Promise<MaterialGateRunResult> {
    if (!input.authority || input.authority.goalId !== requirement.goalId || input.authority.repositoryId !== requirement.repositoryId || input.request.goalId !== requirement.goalId || input.request.repositoryId !== requirement.repositoryId || input.authority.authorityRevision !== requirement.authorityRevision || input.request.authorityRevision !== requirement.authorityRevision) {
      throw new Error("MATERIAL_GATE_REQUIREMENT_REBIND_MISMATCH");
    }
    if (input.request.scopeDigest !== requirement.scopeDigest || (input.request.targetDigest ?? null) !== requirement.targetDigest || (input.request.planDigest ?? null) !== requirement.planDigest) {
      throw new Error("MATERIAL_GATE_REQUIREMENT_SCOPE_MISMATCH");
    }
    const existing = await this.checkpointStore.read();
    if (existing?.lastOutcome === "WAITING_FOR_MATERIAL") {
      const existingRequirement = existing.materialRequirement;
      if (!existingRequirement || existingRequirement.status !== "WAITING") throw new Error("MATERIAL_GATE_CHECKPOINT_INCONSISTENT");
      if (!sameRequirementIdentity(existingRequirement, requirement)) throw new Error("MATERIAL_GATE_REQUIREMENT_CHANGED");
      const notification = existingRequirement.notificationState === "PENDING" ? "EMIT" : "SUPPRESS";
      let checkpoint = existing;
      let persistedRequirement = existingRequirement;
      if (notification === "EMIT") {
        persistedRequirement = markWaitNotification(existingRequirement, now);
        checkpoint = { ...existing, materialRequirement: persistedRequirement, updatedAt: now.toISOString() };
        await this.checkpointStore.write(checkpoint);
      }
      return {
        state: "WAITING_FOR_MATERIAL",
        result: syntheticWaitingResult(input, checkpoint, notification, now),
        checkpoint,
        requirement: persistedRequirement,
      };
    }
    const result = await this.coordinator.runUntilStop(
      { ...input, materialRequirement: null },
      runner,
      now,
    );
    if (result.after.outcome !== "HUMAN_MATERIAL_GATE") return { state: "RESUMED", result };
    if (!result.checkpoint) throw new Error("MATERIAL_GATE_CHECKPOINT_UNAVAILABLE");
    const checkpoint = await this.suspend(result.checkpoint, requirement, now);
    const waitingResult: ContinuationRunResult = {
      ...result,
      after: {
        ...result.after,
        outcome: "WAITING_FOR_MATERIAL",
        reason: "Required material is unavailable; the same execution is durably waiting.",
      },
      checkpoint,
      materialWaitNotification: "EMIT",
    };
    return { state: "WAITING_FOR_MATERIAL", result: waitingResult, checkpoint, requirement: checkpoint.materialRequirement ?? requirement };
  }

  async suspend(
    checkpoint: ContinuationCheckpoint,
    requirement: MaterialGateRequirement,
    now = this.now(),
  ): Promise<ContinuationCheckpoint> {
    if (!requirementIdentityMatches(checkpoint, requirement)) throw new Error("MATERIAL_GATE_REQUIREMENT_REBIND_MISMATCH");
    if (requirement.status !== "WAITING" || requirement.satisfiedAt !== null) throw new Error("MATERIAL_GATE_REQUIREMENT_NOT_WAITING");
    const persistedRequirement = markWaitNotification(requirement, now);
    const waiting: ContinuationCheckpoint = {
      ...checkpoint,
      lastOutcome: "WAITING_FOR_MATERIAL",
      updatedAt: now.toISOString(),
      materialRequirement: persistedRequirement,
    };
    await this.checkpointStore.write(waiting);
    if (requirement.notificationState === "PENDING") await this.hooks.releaseForWait?.({ checkpoint: waiting, requirement: persistedRequirement });
    return waiting;
  }

  async resumeFromMaterialReady(input: ResumeMaterialGateInput): Promise<MaterialGateResumeResult> {
    const checkpoint = await this.checkpointStore.read();
    if (!checkpoint) return { state: "NO_WAITING_CHECKPOINT" };
    if (checkpoint.lastOutcome !== "WAITING_FOR_MATERIAL" || !checkpoint.materialRequirement) {
      if (checkpoint.materialRequirement?.status === "WAITING") return { state: "FAIL_CLOSED", reason: "MATERIAL_GATE_CHECKPOINT_INCONSISTENT" };
      return checkpoint.materialRequirement?.status === "SATISFIED" ? { state: "ALREADY_RESUMED" } : { state: "NO_WAITING_CHECKPOINT" };
    }
    const requirement = checkpoint.materialRequirement;
    if (requirement.status !== "WAITING") return { state: "FAIL_CLOSED", reason: "MATERIAL_GATE_REQUIREMENT_NOT_WAITING" };
    if (input.executionAction !== requirement.action) return { state: "FAIL_CLOSED", reason: "MATERIAL_GATE_ACTION_MISMATCH" };
    if (input.request.goalId !== requirement.goalId || input.request.repositoryId !== requirement.repositoryId) {
      return { state: "FAIL_CLOSED", reason: "MATERIAL_GATE_REQUEST_REBIND_MISMATCH" };
    }
    if (!input.authority || input.authority.recordId !== checkpoint.authorityRecordId || input.authority.goalId !== requirement.goalId || input.authority.repositoryId !== requirement.repositoryId) {
      return { state: "FAIL_CLOSED", reason: "MATERIAL_GATE_AUTHORITY_REBIND_MISMATCH" };
    }
    if (input.request.authorityRevision !== requirement.authorityRevision || input.authority?.authorityRevision !== requirement.authorityRevision) {
      return { state: "FAIL_CLOSED", reason: "MATERIAL_GATE_AUTHORITY_REVISION_MISMATCH" };
    }
    if (input.request.scopeDigest !== requirement.scopeDigest || (input.request.targetDigest ?? null) !== requirement.targetDigest || (input.request.planDigest ?? null) !== requirement.planDigest) {
      return { state: "FAIL_CLOSED", reason: "MATERIAL_GATE_SCOPE_REBIND_MISMATCH" };
    }
    const eventValidation = validateMaterialReadyEvent(input.event, requirement);
    if (!eventValidation.valid) return { state: "WAITING_FOR_MATERIAL", reason: eventValidation.reason, requirement };
    let readiness: { valid: boolean; reason?: string };
    try {
      readiness = await input.readinessVerifier({ requirement, event: input.event });
    } catch {
      return { state: "WAITING_FOR_MATERIAL", reason: "MATERIAL_READY_PROVENANCE_UNAVAILABLE", requirement };
    }
    if (!readiness.valid) return { state: "WAITING_FOR_MATERIAL", reason: readiness.reason ?? "MATERIAL_READY_NOT_VERIFIED", requirement };

    try {
      // The waiting requirement is consumed by this exact event.  Clearing it
      // for the coordinator turn prevents the same event from causing a
      // second wait/resume loop; the satisfied record is written below.
      const result = await this.coordinator.resumeFromCheckpoint(
        { ...checkpoint, materialRequirement: null },
        input.authority,
        input.request,
        input.runner,
        input.now ?? this.now(),
      );
      if (result.after.outcome === "HUMAN_MATERIAL_GATE") {
        if (!result.checkpoint) return { state: "FAIL_CLOSED", reason: "MATERIAL_GATE_CHECKPOINT_UNAVAILABLE" };
        await this.suspend(result.checkpoint, requirement, input.now ?? this.now());
        return { state: "WAITING_FOR_MATERIAL", reason: "MATERIAL_GATE_REMAINS", requirement };
      }
      if (result.after.outcome === "FAIL_CLOSED") {
        return { state: "FAIL_CLOSED", reason: "MATERIAL_GATE_RESUME_FAIL_CLOSED" };
      }
      if (!result.checkpoint) return { state: "FAIL_CLOSED", reason: "MATERIAL_GATE_RESUME_CHECKPOINT_UNAVAILABLE" };
      const satisfied = markMaterialGateRequirementSatisfied(requirement, (input.now ?? this.now()).toISOString());
      await this.checkpointStore.write({
        ...result.checkpoint,
        lastOutcome: result.after.outcome,
        materialRequirement: satisfied,
        updatedAt: (input.now ?? this.now()).toISOString(),
      });
      return { state: "RESUMED", result: { ...result, checkpoint: { ...result.checkpoint, lastOutcome: result.after.outcome, materialRequirement: satisfied, updatedAt: (input.now ?? this.now()).toISOString() } } };
    } catch {
      return { state: "FAIL_CLOSED", reason: "MATERIAL_GATE_RESUME_REBIND_FAILED" };
    }
  }
}
