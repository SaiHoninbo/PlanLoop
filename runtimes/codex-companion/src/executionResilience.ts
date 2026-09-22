import {
  type ContinuationCheckpoint,
  type ExecutionResilienceReason,
  type ExecutionResilienceState,
  type FileContinuationCheckpointStore,
  type ExecutionResilienceStatus,
  validateExecutionResilienceState,
} from "./continuationEngine.js";
import type { SafeError } from "@planloop/shared-contracts";

/**
 * Existing continuation machinery's local supervision lane. This module
 * classifies executor conditions and persists a same-Goal wait/recovery state;
 * it never creates a Goal, widens authority, or selects an arbitrary runner.
 */

export type ResilienceAction = "CONTINUE" | "RETRY" | "WAIT" | "REBIND" | "HUMAN_GATE" | "FAIL_CLOSED";

export interface ResilienceDecision {
  readonly action: ResilienceAction;
  readonly status: ExecutionResilienceStatus;
  readonly reason: ExecutionResilienceReason;
  readonly retryAfterMs: number | null;
  readonly resetAt: string | null;
}

export type ResilienceObservation =
  | { readonly kind: "MEANINGFUL_PROGRESS"; readonly at?: string }
  | { readonly kind: "HEARTBEAT"; readonly at?: string }
  | { readonly kind: "SAFE_ERROR"; readonly error: SafeError }
  | { readonly kind: "CAPACITY_AVAILABLE"; readonly at?: string }
  | { readonly kind: "THREAD_DEAD"; readonly at?: string }
  | { readonly kind: "LEASE_LOST"; readonly at?: string }
  | { readonly kind: "MATERIAL_GATE"; readonly at?: string }
  | { readonly kind: "UNKNOWN_STATE"; readonly at?: string }
  | { readonly kind: "COMPLETED"; readonly at?: string };

export interface ResilienceRebindReadback {
  readonly goalId: string;
  readonly repositoryId: string;
  readonly executionRunId: string;
  readonly executorId: string;
  readonly authorityRevision: number;
  readonly threadId: string;
  readonly leaseId: string;
}

export interface ExecutionResilienceActions {
  /** Park/release the current execution lease before an external-capacity wait. */
  readonly parkExecution?: (input: { readonly state: ExecutionResilienceState; readonly reason: ExecutionResilienceReason }) => Promise<void>;
  /** Existing lease/thread recovery. The callback owns Cloud custody checks. */
  readonly rebindSameExecutor?: (input: { readonly state: ExecutionResilienceState; readonly reason: ExecutionResilienceReason }) => Promise<ResilienceRebindReadback>;
  /** Optional alternate executor rebind. The supervisor checks the approved allow-list first. */
  readonly rebindAlternateExecutor?: (input: { readonly state: ExecutionResilienceState; readonly executorId: string }) => Promise<ResilienceRebindReadback>;
}

export interface ExecutionResilienceSupervisorOptions {
  readonly goalId: string;
  readonly repositoryId: string;
  readonly executionRunId: string;
  readonly executorId: string;
  readonly authorityRevision: number;
  readonly heartbeatTimeoutMs?: number;
  readonly maxRecoveryAttempts?: number;
  readonly allowedAlternateExecutorIds?: readonly string[];
  readonly initialState?: ExecutionResilienceState | null;
  readonly persist?: (state: ExecutionResilienceState) => Promise<void>;
  readonly now?: () => Date;
  readonly actions?: ExecutionResilienceActions;
}

const MAX_RETRY_AFTER_MS = 86_400_000;
const IDENTIFIER = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,255}$/u;

function fail(message: string): never {
  throw new Error(`EXECUTION_RESILIENCE_FAIL_CLOSED: ${message}`);
}

function id(value: string, field: string): string {
  if (typeof value !== "string" || !IDENTIFIER.test(value)) fail(`${field} is invalid`);
  return value;
}

function at(value: string | undefined, fallback: Date): string {
  const result = value ?? fallback.toISOString();
  if (!Number.isFinite(Date.parse(result))) fail("event timestamp is invalid");
  return new Date(result).toISOString();
}

function boundedRetryAfter(value: number | null | undefined): number | null {
  if (value === undefined || value === null) return null;
  if (!Number.isSafeInteger(value) || value < 0 || value > MAX_RETRY_AFTER_MS) fail("retryAfterMs is outside the bounded range");
  return value;
}

function resetAt(value: string | null | undefined): string | null {
  if (value === undefined || value === null) return null;
  if (!Number.isFinite(Date.parse(value))) fail("resetAt is invalid");
  return new Date(value).toISOString();
}

function reasonForSafeError(error: SafeError): ExecutionResilienceReason | null {
  switch (error.code) {
    case "USAGE_LIMIT_EXHAUSTED": return "USAGE_LIMIT_EXHAUSTED";
    case "QUOTA_EXHAUSTED": return "QUOTA_EXHAUSTED";
    case "RATE_LIMITED": return "RATE_LIMITED";
    case "CAPACITY_EXHAUSTED": return "CAPACITY_EXHAUSTED";
    case "EXTERNAL_DEPENDENCY": return "EXTERNAL_DEPENDENCY";
    case "STALL_DETECTED": return "HEARTBEAT_TIMEOUT";
    case "EXECUTOR_DEAD": return "EXECUTOR_DEAD";
    case "LEASE_LOST": return "LEASE_LOST";
    case "MATERIAL_GATE_REQUIRED": return "MATERIAL_GATE_REQUIRED";
    case "TIMEOUT": return error.retryable ? "TRANSIENT_RETRY" : "UNKNOWN_EXECUTOR_STATE";
    case "INTERNAL_RETRYABLE": return error.retryable ? "TRANSIENT_RETRY" : "UNKNOWN_EXECUTOR_STATE";
    default: return null;
  }
}

function isCapacityReason(reason: ExecutionResilienceReason): boolean {
  return ["USAGE_LIMIT_EXHAUSTED", "QUOTA_EXHAUSTED", "RATE_LIMITED", "CAPACITY_EXHAUSTED"].includes(reason);
}

function decision(state: ExecutionResilienceState, action: ResilienceAction): ResilienceDecision {
  return { action, status: state.status, reason: state.reason, retryAfterMs: state.retryAfterMs, resetAt: state.resetAt };
}

function heldDecision(state: ExecutionResilienceState): ResilienceDecision {
  if (state.status === "FAIL_CLOSED") return decision(state, "FAIL_CLOSED");
  if (state.status === "PAUSED" && state.reason === "MATERIAL_GATE_REQUIRED") return decision(state, "HUMAN_GATE");
  return decision(state, "WAIT");
}

function validateRebind(readback: ResilienceRebindReadback, state: ExecutionResilienceState, expectedExecutorId: string): void {
  if (!readback || readback.goalId !== state.goalId || readback.repositoryId !== state.repositoryId || readback.executionRunId !== state.executionRunId || readback.executorId !== expectedExecutorId || readback.authorityRevision !== state.authorityRevision) {
    fail("rebind readback does not match the same Goal/execution authority");
  }
  id(readback.threadId, "rebind.threadId");
  id(readback.leaseId, "rebind.leaseId");
}

export function createExecutionResilienceState(options: Pick<ExecutionResilienceSupervisorOptions, "goalId" | "repositoryId" | "executionRunId" | "executorId" | "authorityRevision" | "heartbeatTimeoutMs" | "maxRecoveryAttempts" | "now">, atTime = options.now?.() ?? new Date()): ExecutionResilienceState {
  const state: ExecutionResilienceState = {
    contractVersion: 1,
    goalId: id(options.goalId, "goalId"),
    repositoryId: id(options.repositoryId, "repositoryId"),
    executionRunId: id(options.executionRunId, "executionRunId"),
    executorId: id(options.executorId, "executorId"),
    authorityRevision: options.authorityRevision,
    status: "RUNNING",
    reason: "NONE",
    retryAfterMs: null,
    resetAt: null,
    lastMeaningfulProgressAt: atTime.toISOString(),
    lastEventAt: atTime.toISOString(),
    heartbeatTimeoutMs: options.heartbeatTimeoutMs ?? 60_000,
    recoveryAttempts: 0,
    maxRecoveryAttempts: options.maxRecoveryAttempts ?? 3,
    updatedAt: atTime.toISOString(),
  };
  validateExecutionResilienceState(state);
  return state;
}

export class ExecutionResilienceSupervisor {
  private state: ExecutionResilienceState;
  private readonly now: () => Date;
  private readonly persist?: (state: ExecutionResilienceState) => Promise<void>;
  private readonly actions: ExecutionResilienceActions;
  private readonly allowedAlternateExecutorIds: ReadonlySet<string>;

  constructor(private readonly options: ExecutionResilienceSupervisorOptions) {
    this.now = options.now ?? (() => new Date());
    this.persist = options.persist;
    this.actions = options.actions ?? {};
    this.allowedAlternateExecutorIds = new Set(options.allowedAlternateExecutorIds ?? []);
    for (const alternateExecutorId of this.allowedAlternateExecutorIds) id(alternateExecutorId, "allowedAlternateExecutorId");
    this.state = options.initialState ?? createExecutionResilienceState(options);
    validateExecutionResilienceState(this.state);
    if (this.state.goalId !== options.goalId || this.state.repositoryId !== options.repositoryId || this.state.executionRunId !== options.executionRunId || this.state.executorId !== options.executorId || this.state.authorityRevision !== options.authorityRevision) {
      fail("initial state does not match the same Goal/execution authority");
    }
  }

  snapshot(): ExecutionResilienceState { return this.state; }

  async observe(observation: ResilienceObservation): Promise<ResilienceDecision> {
    if (this.state.status === "FAIL_CLOSED" || this.state.status === "COMPLETED") return heldDecision(this.state);
    if (this.state.status === "PAUSED" && this.state.reason === "MATERIAL_GATE_REQUIRED") return heldDecision(this.state);
    if (this.state.status === "WAITING_EXTERNAL_CAPACITY" && observation.kind !== "CAPACITY_AVAILABLE") return heldDecision(this.state);
    if (this.state.status === "WAITING_EXTERNAL_DEPENDENCY" && observation.kind !== "SAFE_ERROR") return heldDecision(this.state);
    switch (observation.kind) {
      case "MEANINGFUL_PROGRESS":
        return this.markProgress(observation.at);
      case "HEARTBEAT":
        return this.heartbeat(observation.at);
      case "SAFE_ERROR": {
        const reason = reasonForSafeError(observation.error);
        if (!reason) return this.failClosed("unknown safe error classification");
        return this.handleFailure(reason, observation.error.retryAfterMs, observation.error.resetAt);
      }
      case "CAPACITY_AVAILABLE":
        if (this.state.status !== "WAITING_EXTERNAL_CAPACITY") {
          const state = await this.transition({ lastEventAt: at(observation.at, this.now()) });
          return decision(state, "CONTINUE");
        }
        return this.recover("CAPACITY_EXHAUSTED", observation.at);
      case "THREAD_DEAD":
        return this.recover("EXECUTOR_DEAD", observation.at);
      case "LEASE_LOST":
        return this.recover("LEASE_LOST", observation.at);
      case "MATERIAL_GATE":
        return this.pause("MATERIAL_GATE_REQUIRED", null, null, observation.at, "HUMAN_GATE");
      case "UNKNOWN_STATE":
        return this.failClosed("executor state is unknown", observation.at);
      case "COMPLETED":
        return this.complete(observation.at);
    }
  }

  async rebindTo(executorId: string): Promise<ResilienceDecision> {
    id(executorId, "executorId");
    if (this.state.status === "FAIL_CLOSED" || this.state.status === "COMPLETED" || (this.state.status === "PAUSED" && this.state.reason === "MATERIAL_GATE_REQUIRED")) return heldDecision(this.state);
    if (executorId === this.state.executorId) return this.recover("EXECUTOR_DEAD", undefined);
    if (!this.allowedAlternateExecutorIds.has(executorId)) {
      return this.pause("CAPACITY_EXHAUSTED", null, null, undefined, "WAIT");
    }
    if (!this.actions.rebindAlternateExecutor) return this.failClosed("alternate executor rebind adapter is unavailable");
    const recovering = await this.transition({ status: "RECOVERING", reason: "CAPACITY_EXHAUSTED", retryAfterMs: null, resetAt: null, lastEventAt: this.now().toISOString() });
    let readback: ResilienceRebindReadback;
    try {
      readback = await this.actions.rebindAlternateExecutor({ state: recovering, executorId });
      validateRebind(readback, recovering, executorId);
    } catch {
      return this.failClosed("alternate executor rebind failed");
    }
    const resumedAt = this.now().toISOString();
    return this.transition({ status: "RUNNING", reason: "NONE", executorId, recoveryAttempts: 0, retryAfterMs: null, resetAt: null, lastMeaningfulProgressAt: resumedAt, lastEventAt: resumedAt }).then(state => decision(state, "REBIND"));
  }

  private async markProgress(eventAt?: string): Promise<ResilienceDecision> {
    const timestamp = at(eventAt, this.now());
    const state = await this.transition({ status: "RUNNING", reason: "NONE", retryAfterMs: null, resetAt: null, lastMeaningfulProgressAt: timestamp, lastEventAt: timestamp, recoveryAttempts: 0 });
    return decision(state, "CONTINUE");
  }

  private async heartbeat(eventAt?: string): Promise<ResilienceDecision> {
    const timestamp = at(eventAt, this.now());
    if (Date.parse(timestamp) - Date.parse(this.state.lastMeaningfulProgressAt) <= this.state.heartbeatTimeoutMs) {
      const state = await this.transition({ lastEventAt: timestamp });
      return decision(state, "CONTINUE");
    }
    return this.recover("HEARTBEAT_TIMEOUT", timestamp);
  }

  private async handleFailure(reason: ExecutionResilienceReason, retryAfter: number | null, reset: string | null | undefined, eventAt?: string): Promise<ResilienceDecision> {
    if (isCapacityReason(reason)) return this.pause(reason, retryAfter, reset, eventAt, "WAIT");
    if (reason === "EXTERNAL_DEPENDENCY") return this.pause(reason, retryAfter, reset, eventAt, "WAIT");
    if (reason === "MATERIAL_GATE_REQUIRED") return this.pause(reason, retryAfter, reset, eventAt, "HUMAN_GATE");
    if (["EXECUTOR_DEAD", "LEASE_LOST", "HEARTBEAT_TIMEOUT"].includes(reason)) return this.recover(reason, eventAt);
    if (reason === "TRANSIENT_RETRY") {
      if (this.state.recoveryAttempts >= this.state.maxRecoveryAttempts) return this.pause("RETRY_EXHAUSTED", retryAfter, reset, eventAt, "WAIT");
      const state = await this.transition({ status: "RECOVERING", reason, recoveryAttempts: this.state.recoveryAttempts + 1, retryAfterMs: boundedRetryAfter(retryAfter), resetAt: resetAt(reset), lastEventAt: at(eventAt, this.now()) });
      return decision(state, "RETRY");
    }
    return this.failClosed("failure classification is not safely recoverable", eventAt);
  }

  private async recover(reason: ExecutionResilienceReason, eventAt?: string): Promise<ResilienceDecision> {
    const timestamp = at(eventAt, this.now());
    if (this.state.recoveryAttempts >= this.state.maxRecoveryAttempts) return this.pause("RETRY_EXHAUSTED", null, null, timestamp, "WAIT");
    if (!this.actions.rebindSameExecutor) return this.failClosed("same-executor recovery adapter is unavailable", timestamp);
    const recovering = await this.transition({ status: "RECOVERING", reason, recoveryAttempts: this.state.recoveryAttempts + 1, retryAfterMs: null, resetAt: null, lastEventAt: timestamp });
    try {
      const readback = await this.actions.rebindSameExecutor({ state: recovering, reason });
      validateRebind(readback, recovering, recovering.executorId);
    } catch {
      return this.failClosed("same-executor recovery failed", timestamp);
    }
    const resumed = await this.transition({
      status: "RUNNING",
      reason: "NONE",
      recoveryAttempts: 0,
      retryAfterMs: null,
      resetAt: null,
      ...(reason === "CAPACITY_EXHAUSTED" ? { lastMeaningfulProgressAt: timestamp } : {}),
      lastEventAt: timestamp,
    });
    return decision(resumed, "REBIND");
  }

  private async pause(reason: ExecutionResilienceReason, retryAfter: number | null | undefined, reset: string | null | undefined, eventAt: string | undefined, action: ResilienceAction): Promise<ResilienceDecision> {
    const status: ExecutionResilienceStatus = reason === "MATERIAL_GATE_REQUIRED"
      ? "PAUSED"
      : isCapacityReason(reason)
        ? "WAITING_EXTERNAL_CAPACITY"
        : "WAITING_EXTERNAL_DEPENDENCY";
    const state = await this.transition({ status, reason, retryAfterMs: boundedRetryAfter(retryAfter), resetAt: resetAt(reset), lastEventAt: at(eventAt, this.now()) });
    if (isCapacityReason(reason) && this.actions.parkExecution) {
      try {
        await this.actions.parkExecution({ state, reason });
      } catch {
        return this.failClosed("execution park failed", eventAt);
      }
    }
    return decision(state, action);
  }

  private async complete(eventAt?: string): Promise<ResilienceDecision> {
    const timestamp = at(eventAt, this.now());
    const state = await this.transition({ status: "COMPLETED", reason: "COMPLETED", retryAfterMs: null, resetAt: null, lastMeaningfulProgressAt: timestamp, lastEventAt: timestamp });
    return decision(state, "CONTINUE");
  }

  private async failClosed(message: string, eventAt?: string): Promise<ResilienceDecision> {
    const state = await this.transition({ status: "FAIL_CLOSED", reason: "UNKNOWN_EXECUTOR_STATE", retryAfterMs: null, resetAt: null, lastEventAt: at(eventAt, this.now()) });
    if (message.length === 0) fail("unknown failure");
    return decision(state, "FAIL_CLOSED");
  }

  private async transition(patch: Partial<ExecutionResilienceState>): Promise<ExecutionResilienceState> {
    const next = { ...this.state, ...patch, updatedAt: this.now().toISOString() } as ExecutionResilienceState;
    validateExecutionResilienceState(next);
    if (this.persist) await this.persist(next);
    this.state = next;
    return next;
  }
}

/** Persist resilience state through the existing same-Goal continuation
 * checkpoint; no second checkpoint/authority store is introduced. */
export function createContinuationResiliencePersistence(
  store: FileContinuationCheckpointStore,
  checkpoint: ContinuationCheckpoint,
): (state: ExecutionResilienceState) => Promise<void> {
  return async (state) => {
    validateExecutionResilienceState(state);
    const current = await store.read();
    const base = current ?? checkpoint;
    if (base.goalId !== state.goalId || base.repositoryId !== state.repositoryId) throw new Error("EXECUTION_RESILIENCE_CHECKPOINT_IDENTITY_MISMATCH");
    await store.write({ ...base, executionResilience: state, updatedAt: state.updatedAt });
  };
}
