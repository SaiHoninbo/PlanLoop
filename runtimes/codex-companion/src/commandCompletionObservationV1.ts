import {
  EXECUTION_COMMAND_OBSERVATION_LIMIT_V1,
  canonicalJson,
  createExecutionCommandObservationBatchV1,
  observeCommandExecutionCompletionV1,
  type ExecutionCommandObservationBatchV1,
  type ExecutionCommandObservationV1,
} from "@planloop/shared-contracts";
import type { CodexExecutionBinding } from "./executionBinding.js";

/** Bounded, turn-local metadata. It has no persistence or execution effect. */
export class CommandCompletionObservationV1 {
  private readonly items = new Map<string, ExecutionCommandObservationV1 | null>();
  private discardedCount = 0;
  private truncated = false;

  observe(itemValue: unknown, now: () => number): void {
    if (!itemValue || typeof itemValue !== "object" || Array.isArray(itemValue)) return;
    const item = itemValue as Record<string, unknown>;
    if (item.type !== "commandExecution") return;
    const id = item.id;
    if (typeof id !== "string" || !id || id !== id.trim() || Buffer.byteLength(id, "utf8") > 512 || /[\u0000-\u001f\u007f]/u.test(id)) {
      this.discard();
      return;
    }
    if (!this.items.has(id) && this.items.size >= EXECUTION_COMMAND_OBSERVATION_LIMIT_V1) {
      this.truncated = true;
      this.discard();
      return;
    }
    // A conflicting/malformed item cannot be resurrected by later replay.
    if (this.items.has(id) && this.items.get(id) === null) return;
    try {
      const observation = observeCommandExecutionCompletionV1(item, new Date(now()).toISOString());
      const previous = this.items.get(id);
      if (previous) {
        const { observedAt: _previousTime, ...previousFacts } = previous;
        const { observedAt: _currentTime, ...currentFacts } = observation;
        if (canonicalJson(previousFacts) !== canonicalJson(currentFacts)) {
          this.items.set(id, null);
          this.discard();
        }
      } else {
        this.items.set(id, observation);
      }
    } catch {
      this.items.set(id, null);
      this.discard();
    }
  }

  finish(binding: CodexExecutionBinding, threadId: string, turnId: string): ExecutionCommandObservationBatchV1 | undefined {
    const observations = [...this.items.values()].filter((item): item is ExecutionCommandObservationV1 => item !== null);
    // No command notifications preserve the legacy terminal shape. A batch
    // containing only discarded/conflicting receipts records that uncertainty.
    if ((this.items.size === 0 && this.discardedCount === 0) || binding.threadId !== threadId || binding.activeTurnId !== turnId) return undefined;
    try {
      return createExecutionCommandObservationBatchV1({
        goalVersionId: binding.goalVersionId, repositoryBindingId: binding.repositoryBindingId, executionRunId: binding.executionRunId,
        writerLeaseId: binding.leaseId, writerEpoch: binding.epoch, writerFencingToken: binding.fencingToken,
        executionBindingDigest: binding.bindingDigest, threadId, turnId, observations,
        discardedCount: this.discardedCount, truncated: this.truncated,
      });
    } catch {
      return undefined;
    }
  }

  private discard(): void { this.discardedCount = Math.min(Number.MAX_SAFE_INTEGER, this.discardedCount + 1); }
}
