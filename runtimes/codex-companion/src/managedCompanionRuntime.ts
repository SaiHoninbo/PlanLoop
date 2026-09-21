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
  type MaterialGateRequirement,
  type MaterialReadyEvent,
} from "./continuationEngine.js";
import {
  MaterialGateContinuationRuntime,
  type MaterialGateReadinessVerifier,
  type MaterialGateResumeResult,
} from "./materialGateContinuation.js";
import { isAbsolute } from "node:path";
import { CodexAppServerProcess, type CodexAppServerTransport } from "./codexAppServerProcess.js";
import { GitIsolatedWorkspaceProvider, type GitCommandRunner } from "./isolatedWorkspace.js";
import type { ManagedExecutionWorkspaceContext } from "./managedExecutionWorkspace.js";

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
  /** Optional durable material-boundary adapter owned by the authenticated lifecycle. */
  readonly materialGate?: {
    readonly runtime: MaterialGateContinuationRuntime;
    readonly requirement: MaterialGateRequirement;
    readonly readinessVerifier: MaterialGateReadinessVerifier;
  };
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

/**
 * Desktop-owned construction input for the real Companion product surface.
 * The authenticated reader, admission delegate, and Cloud runtime/material
 * channels remain owner-supplied callbacks; only the local execution
 * providers are materialized here. Construction does not touch Git, spawn
 * Codex, provision a trusted runtime, consume a grant, or execute a turn.
 */
export interface ProductionManagedCompanionRuntimeInput extends Omit<ManagedCompanionRuntimeInput, "provider" | "createTransport"> {
  /** Canonical repository whose exact HEAD is checked only when a run is admitted. */
  readonly canonicalRepositoryPath: string;
  /** Disposable worktree parent. It must be absolute and is never persisted as authority. */
  readonly isolatedWorkspaceRoot: string;
  /** Bundled Codex executable; the app-server process is created lazily per admitted workspace. */
  readonly codexBinaryPath: string;
  readonly codexAppServerTimeoutMs?: number;
  /** Injectable only for deterministic tests; production uses the existing Git runner. */
  readonly gitCommandRunner?: GitCommandRunner;
}

export class ProductionManagedCompanionRuntimeConstructionError extends Error {
  constructor(readonly code: "CANONICAL_REPOSITORY_PATH_REQUIRED" | "WORKSPACE_ROOT_REQUIRED" | "CODEX_BINARY_PATH_REQUIRED", message: string) {
    super(message);
    this.name = "ProductionManagedCompanionRuntimeConstructionError";
  }
}

function requireAbsolutePath(value: unknown, field: ProductionManagedCompanionRuntimeConstructionError["code"]): string {
  if (typeof value !== "string" || value.trim() !== value || value.length === 0 || !isAbsolute(value) || value.includes("\u0000")) {
    throw new ProductionManagedCompanionRuntimeConstructionError(field, `${field} requires an absolute path`);
  }
  return value;
}

/**
 * Compose the Desktop-owned production Companion runtime from the existing
 * providers. This is a construction-only seam: the Git provider performs no
 * command until an admitted ingress run, and the Codex app-server transport
 * is created only after workspace/authority admission.
 */
export function createProductionManagedCompanionRuntime(
  input: ProductionManagedCompanionRuntimeInput,
): ManagedCompanionRuntime {
  const canonicalRepositoryPath = requireAbsolutePath(input?.canonicalRepositoryPath, "CANONICAL_REPOSITORY_PATH_REQUIRED");
  const isolatedWorkspaceRoot = requireAbsolutePath(input?.isolatedWorkspaceRoot, "WORKSPACE_ROOT_REQUIRED");
  const codexBinaryPath = requireAbsolutePath(input?.codexBinaryPath, "CODEX_BINARY_PATH_REQUIRED");
  const provider = new GitIsolatedWorkspaceProvider(canonicalRepositoryPath, isolatedWorkspaceRoot, input.gitCommandRunner);
  const createTransport = (context: ManagedExecutionWorkspaceContext): CodexAppServerTransport => new CodexAppServerProcess({
    binaryPath: codexBinaryPath,
    cwd: context.path,
    ...(input.codexAppServerTimeoutMs === undefined ? {} : { timeoutMs: input.codexAppServerTimeoutMs }),
  });
  return createManagedCompanionRuntime({
    ...input,
    provider,
    createTransport,
  });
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
  /** Reconciles one owner-verified material-ready event into the same execution. */
  readonly resumeMaterialGate?: (event: MaterialReadyEvent) => Promise<MaterialGateResumeResult>;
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
    ? async (): Promise<ContinuationRunResult> => {
      const current = input.continuation!;
      if (current.materialGate) {
        const result = await current.materialGate.runtime.runUntilMaterialBoundary(
          current.input,
          current.runner,
          current.materialGate.requirement,
          current.now?.() ?? new Date(),
        );
        return result.result;
      }
      return continuation.runUntilStop(
        current.input,
        current.runner,
        current.now?.() ?? new Date(),
        current.maxTurns ?? 32,
      );
    }
    : undefined;
  const resumeMaterialGate = input.continuation?.materialGate
    ? async (event: MaterialReadyEvent): Promise<MaterialGateResumeResult> => {
      const current = input.continuation!;
      const materialGate = current.materialGate!;
      return materialGate.runtime.resumeFromMaterialReady({
        event,
        authority: current.input.authority,
        request: current.input.request,
        runner: current.runner,
        executionAction: materialGate.requirement.action,
        readinessVerifier: materialGate.readinessVerifier,
        now: current.now?.() ?? new Date(),
      });
    }
    : undefined;

  return Object.freeze({
    ingress: live.ingress,
    execute: trustedOperatorRuntime.execute,
    recoverPending: trustedOperatorRuntime.recoverPending,
    ...(continueUntilStop ? { continueUntilStop } : {}),
    ...(resumeMaterialGate ? { resumeMaterialGate } : {}),
  });
}
