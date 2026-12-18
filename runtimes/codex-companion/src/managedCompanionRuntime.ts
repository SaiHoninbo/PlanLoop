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
  type ContinuationAccelerationShadowInputV1,
  type ContinuationNoNewEvidenceInputV1,
  type ContinuationImpactScopedVerificationInputV1,
  type ContinuationRunResult,
  type FileContinuationCheckpointStore,
  type FileMaterialAuthorizationStore,
  type LaneRunResult,
  type ContinuationLane,
} from "./continuationEngine.js";
import { isAbsolute, join } from "node:path";
import { resolveVerifiedBundledCodexRuntime, type BundledCodexRuntimeErrorCode } from "./bundledCodexRuntime.js";
import { CodexAppServerProcess, type CodexAppServerProcessOptions, type CodexAppServerTransport } from "./codexAppServerProcess.js";
import { GitIsolatedWorkspaceProvider, type GitCommandRunner } from "./isolatedWorkspace.js";
import type { ManagedExecutionWorkspaceContext } from "./managedExecutionWorkspace.js";
import { FileExecutionRunRecoveryStoreV1 } from "./executionRunRecoveryStore.js";

/**
 * Owner-supplied continuation wiring for the real Companion execution path.
 * The owner remains responsible for authoritative Goal/authority readback and
 * for the lane runner; Companion only drives the existing coordinator until a
 * terminal outcome or a genuine material boundary is reached.
 */
export interface ManagedCompanionContinuationInput {
  readonly input: ContinuationCoordinatorInput;
  /** Fresh owner-composed Goal/authority projection used before every resumed turn. */
  readonly readCurrentInput?: () => Promise<ContinuationCoordinatorInput | null>;
  /**
   * Owner-composed, read-only authoritative projection source for ACC-1.
   * The coordinator reads it after Normal completion and recompiles a fresh
   * Capsule; incomplete source versions remain NOT_COMPARABLE. Product wiring
   * must provide current authority readbacks, not fixture or saved projections.
   */
  readonly accelerationProjectionProvider?: {
    readonly mode: "DISABLED" | "SHADOW";
    readonly readCurrentProjection: ContinuationAccelerationShadowInputV1["readCurrentProjection"];
  };
  /** Optional read-only ACC-2 observations; no product progress producer is inferred. */
  readonly semanticProgressProvider?: ContinuationNoNewEvidenceInputV1;
  /** Optional ACC-3 projection; absent product mappings stay NOT_PROVEN. */
  readonly impactScopedVerificationProvider?: ContinuationImpactScopedVerificationInputV1;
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

/**
 * The local source-mutation product surface. It intentionally exposes only
 * the managed ingress: MaterialOperation callbacks and their authenticated
 * Cloud channels belong to a different runtime surface.
 */
export type ManagedSourceMutationRuntimeInput = Pick<
  LiveManagedCodexExecutionIngressOptions,
  "provider" | "reader" | "delegate" | "assertExecutorAvailable" | "createTransport" | "createExecutorEvidenceCapture" | "recoveryStore" | "recoverySafetyVerifier" | "now"
>;

export interface ManagedSourceMutationRuntime {
  readonly ingress: ManagedCodexExecutionIngress;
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
  /** Persistent Desktop-managed Codex home; never sourced from the user's personal home. */
  readonly codexHomePath: string;
  /** Bundle Runtime root. The Codex path is fixed and manifest/digest verified; no PATH override exists. */
  readonly runtimeDirectory: string;
  readonly codexAppServerTimeoutMs?: number;
  /** Trusted OS/Supervisor adapter; omitted means no executor identity evidence is produced. */
  readonly executorProcessIdentityReader?: NonNullable<CodexAppServerProcessOptions["executorProcessIdentityReader"]>;
  /** Injectable only for deterministic tests; production uses the existing Git runner. */
  readonly gitCommandRunner?: GitCommandRunner;
}

export interface ProductionManagedSourceMutationRuntimeInput extends Omit<
  ManagedSourceMutationRuntimeInput,
  "provider" | "createTransport"
> {
  /** Canonical repository whose exact HEAD is checked only when a run is admitted. */
  readonly canonicalRepositoryPath: string;
  /** Disposable worktree parent. It must be absolute and is never persisted as authority. */
  readonly isolatedWorkspaceRoot: string;
  /** Persistent Desktop-managed Codex home; never sourced from the user's personal home. */
  readonly codexHomePath: string;
  /** Bundle Runtime root. The Codex path is fixed and manifest/digest verified; no PATH override exists. */
  readonly runtimeDirectory: string;
  readonly codexAppServerTimeoutMs?: number;
  /** Trusted OS/Supervisor adapter; absent leaves this run explicitly NOT_PROVEN. */
  readonly executorProcessIdentityReader?: NonNullable<CodexAppServerProcessOptions["executorProcessIdentityReader"]>;
  /** Injectable only for deterministic tests; production uses the existing Git runner. */
  readonly gitCommandRunner?: GitCommandRunner;
}

export class ProductionManagedCompanionRuntimeConstructionError extends Error {
  constructor(readonly code: "CANONICAL_REPOSITORY_PATH_REQUIRED" | "WORKSPACE_ROOT_REQUIRED" | "CODEX_HOME_PATH_REQUIRED" | "CODEX_RUNTIME_DIRECTORY_REQUIRED" | "CODEX_BINARY_PROVENANCE_REQUIRED", message: string) {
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
 * A deliberately small environment for the managed Codex app-server.
 * Passing a fresh allowlist prevents Node's ambient process environment from
 * exposing Desktop credentials or falling back to a personal `~/.codex`.
 */
export function managedCodexAppServerEnvironment(codexHomePath: string): NodeJS.ProcessEnv {
  const codexHome = requireAbsolutePath(codexHomePath, "CODEX_HOME_PATH_REQUIRED");
  return {
    HOME: codexHome,
    CODEX_HOME: codexHome,
    LANG: "en_US.UTF-8",
    PATH: "/usr/bin:/bin:/usr/sbin:/sbin",
  };
}

function resolveManagedCodexBinary(runtimeDirectory: string): string {
  try {
    return resolveVerifiedBundledCodexRuntime(runtimeDirectory).binaryPath;
  } catch (error) {
    const code = error && typeof error === "object" && "code" in error
      ? String((error as { code: BundledCodexRuntimeErrorCode }).code)
      : "CODEX_RUNTIME_PROVENANCE_INVALID";
    throw new ProductionManagedCompanionRuntimeConstructionError(
      "CODEX_BINARY_PROVENANCE_REQUIRED",
      `PlanLoop-managed Codex runtime is not verified (${code}).`,
    );
  }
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
  const codexHomePath = requireAbsolutePath(input?.codexHomePath, "CODEX_HOME_PATH_REQUIRED");
  const runtimeDirectory = requireAbsolutePath(input?.runtimeDirectory, "CODEX_RUNTIME_DIRECTORY_REQUIRED");
  // Companion and PlanLoop service construction must not require the optional
  // executor payload. Resolve its fixed, digest-verified bundle path only when
  // an admitted engineering execution actually asks for a transport.
  let codexBinaryPath: string | undefined;
  const requireCodexBinaryPath = (): string => {
    codexBinaryPath ??= resolveManagedCodexBinary(runtimeDirectory);
    return codexBinaryPath;
  };
  const assertExecutorAvailable = (): void => { requireCodexBinaryPath(); };
  const provider = new GitIsolatedWorkspaceProvider(canonicalRepositoryPath, isolatedWorkspaceRoot, input.gitCommandRunner);
  const recoveryStore = input.recoveryStore ?? new FileExecutionRunRecoveryStoreV1(join(codexHomePath, "planloop-execution-recovery-v1"));
  const createTransport = (context: ManagedExecutionWorkspaceContext): CodexAppServerTransport => new CodexAppServerProcess({
    binaryPath: requireCodexBinaryPath(),
    cwd: context.path,
    env: managedCodexAppServerEnvironment(codexHomePath),
    ...(input.codexAppServerTimeoutMs === undefined ? {} : { timeoutMs: input.codexAppServerTimeoutMs }),
    ...(input.executorProcessIdentityReader ? { executorProcessIdentityReader: input.executorProcessIdentityReader } : {}),
  });
  return createManagedCompanionRuntime({
    ...input,
    provider,
    assertExecutorAvailable,
    createTransport,
    recoveryStore,
  });
}

/**
 * Compose the production source-mutation runtime without constructing or
 * requiring TrustedOperatorRuntime. The bundled Codex provenance, isolated
 * workspace, authoritative work-context reader, and turn-admission delegate
 * remain the same owner-supplied inputs as the existing ingress path.
 */
export function createProductionManagedSourceMutationRuntime(
  input: ProductionManagedSourceMutationRuntimeInput,
): ManagedSourceMutationRuntime {
  const canonicalRepositoryPath = requireAbsolutePath(input?.canonicalRepositoryPath, "CANONICAL_REPOSITORY_PATH_REQUIRED");
  const isolatedWorkspaceRoot = requireAbsolutePath(input?.isolatedWorkspaceRoot, "WORKSPACE_ROOT_REQUIRED");
  const codexHomePath = requireAbsolutePath(input?.codexHomePath, "CODEX_HOME_PATH_REQUIRED");
  const runtimeDirectory = requireAbsolutePath(input?.runtimeDirectory, "CODEX_RUNTIME_DIRECTORY_REQUIRED");
  let codexBinaryPath: string | undefined;
  const requireCodexBinaryPath = (): string => {
    codexBinaryPath ??= resolveManagedCodexBinary(runtimeDirectory);
    return codexBinaryPath;
  };
  const assertExecutorAvailable = (): void => { requireCodexBinaryPath(); };
  const provider = new GitIsolatedWorkspaceProvider(canonicalRepositoryPath, isolatedWorkspaceRoot, input.gitCommandRunner);
  const recoveryStore = input.recoveryStore ?? new FileExecutionRunRecoveryStoreV1(join(codexHomePath, "planloop-execution-recovery-v1"));
  const createTransport = (context: ManagedExecutionWorkspaceContext): CodexAppServerTransport => new CodexAppServerProcess({
    binaryPath: requireCodexBinaryPath(),
    cwd: context.path,
    env: managedCodexAppServerEnvironment(codexHomePath),
    ...(input.codexAppServerTimeoutMs === undefined ? {} : { timeoutMs: input.codexAppServerTimeoutMs }),
    ...(input.executorProcessIdentityReader ? { executorProcessIdentityReader: input.executorProcessIdentityReader } : {}),
  });
  return createManagedSourceMutationRuntime({
    provider,
    reader: input.reader,
    delegate: input.delegate,
    assertExecutorAvailable,
    createTransport,
    recoveryStore,
    ...(input.recoverySafetyVerifier ? { recoverySafetyVerifier: input.recoverySafetyVerifier } : {}),
    ...(input.createExecutorEvidenceCapture ? { createExecutorEvidenceCapture: input.createExecutorEvidenceCapture } : {}),
    ...(input.now ? { now: input.now } : {}),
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
}

/** Construct only the local source-mutation ingress; no material channels are created. */
export function createManagedSourceMutationRuntime(
  input: ManagedSourceMutationRuntimeInput,
): ManagedSourceMutationRuntime {
  if (!input || typeof input !== "object"
    || !input.provider || !input.reader || !input.delegate
    || typeof input.createTransport !== "function") {
    throw new Error("MANAGED_SOURCE_MUTATION_RUNTIME_INPUT_REQUIRED");
  }
  const live = createLiveManagedCodexExecutionIngress(input);
  return Object.freeze({ ingress: live.ingress });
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
  const continuationInput = input.continuation
    ? managedContinuationInputWithAccelerationProvider(input.continuation)
    : null;
  const continueUntilStop = input.continuation && continuation
    ? async (): Promise<ContinuationRunResult> => {
      const runAt = input.continuation!.now?.() ?? new Date();
      const checkpoint = await input.continuation!.checkpointStore?.read();
      if (checkpoint && !input.continuation!.readCurrentInput) {
        throw new Error("CONTINUATION_CHECKPOINT_FRESH_INPUT_REQUIRED");
      }
      const currentInput = input.continuation!.readCurrentInput
        ? await input.continuation!.readCurrentInput()
        : continuationInput;
      if (!currentInput) throw new Error("CONTINUATION_CURRENT_INPUT_UNAVAILABLE");
      if (checkpoint) {
        const authority = currentInput.authority;
        const request = currentInput.request;
        const checkpointResilience = checkpoint.executionResilience;
        const checkpointExecutorEvidence = checkpoint.executorEvidence;
        const checkpointRunIds = [
          ...(checkpointResilience ? [checkpointResilience.executionRunId] : []),
          ...(checkpointExecutorEvidence ? [checkpointExecutorEvidence.executionRunId] : []),
          ...(checkpoint.executionRunBindingV1 ? [checkpoint.executionRunBindingV1.executionRunId] : []),
        ];
        const currentResilience = currentInput.executionResilience;
        const currentExecutorEvidence = currentInput.executorEvidence;
        const currentRunIds = [
          ...(currentResilience ? [currentResilience.executionRunId] : []),
          ...(currentExecutorEvidence ? [currentExecutorEvidence.executionRunId] : []),
          ...(currentInput.executionRunBindingV1 ? [currentInput.executionRunBindingV1.executionRunId] : []),
        ];
        // A local cursor is not execution authority. The owner must supply a
        // fresh Goal/authority projection for the same Run; its newly compiled
        // lanes replace saved lane statuses so an external dependency release
        // is re-evaluated instead of replaying a stale WAITING/BLOCKED result.
        if (!authority || checkpointRunIds.length === 0 || currentRunIds.length === 0
          || checkpointRunIds.some(runId => runId !== authority.executionContextId)
          || currentRunIds.some(runId => runId !== authority.executionContextId)
          || (checkpointResilience && (checkpointResilience.goalId !== request.goalId
            || checkpointResilience.repositoryId !== request.repositoryId
            || checkpointResilience.authorityRevision !== request.authorityRevision))
          || (checkpointExecutorEvidence && (checkpointExecutorEvidence.goalId !== request.goalId
            || checkpointExecutorEvidence.repositoryId !== request.repositoryId
            || checkpointExecutorEvidence.authorityRevision !== request.authorityRevision))
          || (currentResilience && (currentResilience.goalId !== request.goalId
            || currentResilience.repositoryId !== request.repositoryId
            || currentResilience.authorityRevision !== request.authorityRevision))
          || (currentExecutorEvidence && (currentExecutorEvidence.goalId !== request.goalId
            || currentExecutorEvidence.repositoryId !== request.repositoryId
            || currentExecutorEvidence.authorityRevision !== request.authorityRevision))
          || (checkpoint.executionRunBindingV1 && (checkpoint.executionRunBindingV1.goalId !== request.goalId
            || checkpoint.executionRunBindingV1.repositoryId !== request.repositoryId))
          || (currentInput.executionRunBindingV1 && (currentInput.executionRunBindingV1.goalId !== request.goalId
            || currentInput.executionRunBindingV1.repositoryId !== request.repositoryId))) {
          throw new Error("CONTINUATION_CHECKPOINT_RUN_BINDING_MISMATCH");
        }
        if (!currentInput.criteria) throw new Error("CONTINUATION_CHECKPOINT_FRESH_CRITERIA_REQUIRED");
        const resumableCheckpoint = {
          ...checkpoint,
          checkpointVersion: currentExecutorEvidence ? 2 as const : checkpoint.checkpointVersion,
          lanes: currentInput.lanes,
          criteria: currentInput.criteria,
          materialAuthorization: currentInput.materialAuthorization ?? null,
          executionResilience: currentResilience ?? null,
          executorEvidence: currentExecutorEvidence ?? null,
        };
        return continuation.resumeFromCheckpoint(
          resumableCheckpoint,
          authority,
          currentInput.request,
          input.continuation!.runner,
          runAt,
          () => input.continuation!.semanticProgressProvider,
          currentInput.executionRunBindingV1,
          currentInput.progressExecutionRunIdV1,
        );
      }
      return continuation.runUntilStop(
        currentInput,
        input.continuation!.runner,
        runAt,
        input.continuation!.maxTurns ?? 32,
      );
    }
    : undefined;

  return Object.freeze({
    ingress: live.ingress,
    execute: trustedOperatorRuntime.execute,
    recoverPending: trustedOperatorRuntime.recoverPending,
    ...(continueUntilStop ? { continueUntilStop } : {}),
  });
}

function managedContinuationInputWithAccelerationProvider(
  continuation: ManagedCompanionContinuationInput,
): ContinuationCoordinatorInput {
  let traceObserver: NonNullable<ContinuationCoordinatorInput["accelerationV1"]>["onTraceEvent"];
  try {
    traceObserver = continuation.input.accelerationV1?.onTraceEvent;
  } catch {
    // Optional observation configuration is isolated from the governed path.
  }
  let provider: ManagedCompanionContinuationInput["accelerationProjectionProvider"];
  let providerReadFailed = false;
  try {
    provider = continuation.accelerationProjectionProvider;
  } catch {
    providerReadFailed = true;
  }
  let providerMode: "DISABLED" | "SHADOW" | undefined;
  let readCurrentProjection: ContinuationAccelerationShadowInputV1["readCurrentProjection"] | undefined;
  if (!providerReadFailed && provider) {
    try {
      providerMode = provider.mode;
      if (providerMode === "SHADOW") readCurrentProjection = provider.readCurrentProjection;
    } catch {
      providerReadFailed = true;
    }
  }
  if (providerReadFailed && providerMode === undefined) providerMode = "SHADOW";
  const accelerationV1 = {
    ...(traceObserver ? { onTraceEvent: traceObserver } : {}),
    ...(providerMode === "SHADOW" ? {
      shadow: {
        mode: "SHADOW" as const,
        compileFreshCapsule: true as const,
        readCurrentProjection: providerReadFailed || typeof readCurrentProjection !== "function"
          ? async () => { throw new Error("SHADOW_PROJECTION_PROVIDER_UNAVAILABLE"); }
          : readCurrentProjection,
      },
    } : {}),
  };
  const input = continuation.input;
  const governedInput: ContinuationCoordinatorInput = {
    authority: input.authority,
    request: input.request,
    materialAuthorization: input.materialAuthorization,
    lanes: input.lanes,
    ...(input.criteria === undefined ? {} : { criteria: input.criteria }),
    ...(input.operation === undefined ? {} : { operation: input.operation }),
    ...(input.successor === undefined ? {} : { successor: input.successor }),
    ...(input.executionRunBindingV1 === undefined ? {} : { executionRunBindingV1: input.executionRunBindingV1 }),
    ...(input.executionResilience === undefined ? {} : { executionResilience: input.executionResilience }),
    ...(Object.keys(accelerationV1).length > 0 ? { accelerationV1 } : {}),
  };
  // Defer optional provider access until all Normal turns and checkpoint writes finish.
  Object.defineProperty(governedInput, "accelerationNoNewEvidenceV1", {
    get: () => continuation.semanticProgressProvider,
  });
  Object.defineProperty(governedInput, "accelerationDeltaVerificationV1", {
    get: () => continuation.impactScopedVerificationProvider,
  });
  return governedInput;
}
