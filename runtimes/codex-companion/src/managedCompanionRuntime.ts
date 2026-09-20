import {
  createLiveManagedCodexExecutionIngress,
  type LiveManagedCodexExecutionIngressOptions,
  type LiveManagedCodexExecutionIngress,
} from "./liveAuthorityBinding.js";
import type { ManagedCodexExecutionIngress } from "./managedExecutionIngress.js";
import type {
  AuthenticatedTrustedOperatorRuntimeComposition,
} from "./authenticatedTrustedOperatorRuntimeComposition.js";
import {
  ContinuationCoordinator,
  type ContinuationCoordinatorInput,
  type ContinuationRunResult,
  type FileContinuationCheckpointStore,
  type FileMaterialAuthorizationStore,
  type LaneRunResult,
  type ContinuationLane,
} from "./continuationEngine.js";

/**
 * Owner-supplied continuation wiring for the real Companion execution path.
 * The owner remains responsible for authoritative Goal/authority readback and
 * for the lane runner; Companion only drives the existing coordinator until a
 * terminal outcome or a genuine material boundary is reached.
 */
export interface ManagedCompanionContinuationInput {
  readonly input: ContinuationCoordinatorInput;
  readonly runner: (lane: ContinuationLane) => Promise<LaneRunResult>;
  readonly checkpointStore?: FileContinuationCheckpointStore;
  readonly materialAuthorizationStore?: FileMaterialAuthorizationStore;
  readonly now?: () => Date;
  readonly maxTurns?: number;
}

/**
 * Owner-supplied construction input for the Desktop-managed Companion.
 *
 * This is deliberately the existing live-ingress seam rather than a second
 * authority or transport protocol.  The Desktop lifecycle owns the supplied
 * reader, admission delegate, isolated-workspace provider, app-server
 * transport, authenticated Cloud callbacks, and journal path.  Companion
 * only validates the seam and returns bounded product operations.
 */
export interface ManagedCompanionRuntimeInput extends LiveManagedCodexExecutionIngressOptions {
  /** Trusted execution must be explicitly enabled by the lifecycle owner. */
  readonly trustedOperatorRuntimeEnabled: true;
  /** Optional owner-bound continuation path; omitted means no closeout execution is exposed. */
  readonly continuation?: ManagedCompanionContinuationInput;
}

export interface ManagedCompanionRuntime {
  /** Existing managed Codex ingress; lifecycle and authority internals stay private. */
  readonly ingress: ManagedCodexExecutionIngress;
  /** Existing PlanLoop trusted-runtime capability, including provision/readiness/retire. */
  readonly execute: AuthenticatedTrustedOperatorRuntimeComposition["execute"];
  /** Existing crash-recovery path; no redispatch occurs before journal reconciliation. */
  readonly recoverPending: AuthenticatedTrustedOperatorRuntimeComposition["recoverPending"];
  /** Existing continuation engine driven through the product execution owner. */
  readonly continueUntilStop?: () => Promise<ContinuationRunResult>;
}

export class ManagedCompanionRuntimeEntrypointError extends Error {
  constructor(readonly code: "TRUSTED_RUNTIME_REQUIRED" | "OWNER_CHANNELS_REQUIRED", message: string) {
    super(message);
    this.name = "ManagedCompanionRuntimeEntrypointError";
  }
}

/**
 * Construct the one bounded Companion product surface.
 *
 * Construction is intentionally side-effect free: it does not provision a
 * runtime, consume a material grant, start Codex, execute a turn, or retire a
 * lease.  A Desktop lifecycle may expose the returned methods through its own
 * authenticated child-process transport later; this function is not a daemon,
 * does not invent IPC, and does not make Companion an authority owner.
 */
export function createManagedCompanionRuntime(
  input: ManagedCompanionRuntimeInput,
): ManagedCompanionRuntime {
  if (!input || typeof input !== "object" || input.trustedOperatorRuntimeEnabled !== true) {
    throw new ManagedCompanionRuntimeEntrypointError(
      "TRUSTED_RUNTIME_REQUIRED",
      "the Desktop owner must explicitly enable the trusted operator runtime",
    );
  }
  if (!input.trustedOperatorRuntime && !input.authenticatedCloudRuntimeChannels) {
    throw new ManagedCompanionRuntimeEntrypointError(
      "OWNER_CHANNELS_REQUIRED",
      "authenticated Cloud runtime/material-authorization channels are required",
    );
  }

  const live: LiveManagedCodexExecutionIngress = createLiveManagedCodexExecutionIngress(input);
  const trustedOperatorRuntime = live.trustedOperatorRuntime;
  if (!trustedOperatorRuntime) {
    throw new ManagedCompanionRuntimeEntrypointError(
      "OWNER_CHANNELS_REQUIRED",
      "trusted operator runtime composition was not constructed",
    );
  }

  const continuation = input.continuation
    ? new ContinuationCoordinator(input.continuation.checkpointStore, input.continuation.materialAuthorizationStore)
    : null;
  const continueUntilStop = input.continuation && continuation
    ? async (): Promise<ContinuationRunResult> => continuation.runUntilStop(
      input.continuation!.input,
      input.continuation!.runner,
      input.continuation!.now?.() ?? new Date(),
      input.continuation!.maxTurns ?? 32,
    )
    : undefined;

  return Object.freeze({
    ingress: live.ingress,
    execute: trustedOperatorRuntime.execute,
    recoverPending: trustedOperatorRuntime.recoverPending,
    ...(continueUntilStop ? { continueUntilStop } : {}),
  });
}
