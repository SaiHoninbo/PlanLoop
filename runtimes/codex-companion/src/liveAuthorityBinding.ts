import { resolve } from "node:path";
import {
  AuthoritativeWorkContextAdmission,
  projectAuthoritativeWorkContext,
  type AuthoritativeWorkContextReader,
} from "./authoritativeWorkContext.js";
import type { CodexExecutionAdmission } from "./admission.js";
import type { CodexAppServerTransport } from "./codexAppServerProcess.js";
import type { ExecutorEvidenceCapturePort } from "./orphanDispositionEvidence.js";
import { assertBindingIntegrity, type AuthorityLeaseSnapshot, type CodexExecutionBinding } from "./executionBinding.js";
import type { IsolatedWorkspace, IsolatedWorkspaceProvider } from "./isolatedWorkspace.js";
import {
  type ManagedExecutionAuthorityPort,
  type ManagedExecutionAuthorityReadback,
  type ManagedExecutionRecoverySafetyVerifier,
  ManagedExecutionWorkspaceLifecycle,
  type ManagedExecutionWorkspaceContext,
} from "./managedExecutionWorkspace.js";
import type { FileExecutionRunRecoveryStoreV1 } from "./executionRunRecoveryStore.js";
import { ManagedCodexExecutionIngress } from "./managedExecutionIngress.js";
import {
  createAuthenticatedCloudTrustedOperatorRuntimeComposition,
  type AuthenticatedCloudTrustedOperatorRuntimeCompositionOwnerInput,
  type AuthenticatedTrustedOperatorRuntimeComposition,
} from "./authenticatedTrustedOperatorRuntimeComposition.js";
import {
  createAuthenticatedCloudRuntimeChannels,
  type AuthenticatedCloudRuntimeChannelTransportInput,
} from "./authenticatedCloudRuntimeChannels.js";

export interface LiveAuthorityBindingOptions {
  /** The existing Cloud-backed reader. Authentication remains outside Companion. */
  reader: AuthoritativeWorkContextReader;
  /** Existing execution admission delegate (normally the Cloud lease adapter). */
  delegate: CodexExecutionAdmission;
  /** Injectable clock for deterministic expiry tests. */
  now?: () => number;
}

export interface LiveAuthorityBinding {
  /** Fresh authoritative Goal/repository/worktree/custody readback for lifecycle admission. */
  authority: ManagedExecutionAuthorityPort;
  /** The same reader, reused for every host operation after lifecycle admission. */
  admission: AuthoritativeWorkContextAdmission;
}

export interface LiveManagedCodexExecutionIngressOptions {
  provider: IsolatedWorkspaceProvider;
  reader: AuthoritativeWorkContextReader;
  delegate: CodexExecutionAdmission;
  /** Optional per-request preflight for a selected executor; never runs at construction. */
  assertExecutorAvailable?: () => void | Promise<void>;
  createTransport: (context: ManagedExecutionWorkspaceContext) => CodexAppServerTransport | Promise<CodexAppServerTransport>;
  /** Optional authenticated Cloud trusted-operator channels owned by the same live runtime. */
  trustedOperatorRuntime?: AuthenticatedCloudTrustedOperatorRuntimeCompositionOwnerInput;
  /** Callback-only channel transports from the authenticated runtime owner. */
  authenticatedCloudRuntimeChannels?: AuthenticatedCloudRuntimeChannelTransportInput & Pick<AuthenticatedCloudTrustedOperatorRuntimeCompositionOwnerInput, "materialAuthorizationContext" | "executionJournalPath" | "now">;
  /** Explicitly fail closed when trusted execution is enabled without all channels. */
  trustedOperatorRuntimeEnabled?: boolean;
  /** Optional per-run evidence capture using the existing checkpoint. */
  createExecutorEvidenceCapture?: (context: ManagedExecutionWorkspaceContext) => ExecutorEvidenceCapturePort;
  /** Local-only durable Run/Thread/Worktree locator; never grants execution authority. */
  recoveryStore?: FileExecutionRunRecoveryStoreV1;
  /** Trusted OS/Supervisor verifier; absent keeps in-flight resume fail-closed. */
  recoverySafetyVerifier?: ManagedExecutionRecoverySafetyVerifier;
  now?: () => number;
}

export interface LiveManagedCodexExecutionIngress {
  ingress: ManagedCodexExecutionIngress;
  lifecycle: ManagedExecutionWorkspaceLifecycle;
  authority: ManagedExecutionAuthorityPort;
  admission: AuthoritativeWorkContextAdmission;
  /** Product-facing bounded ingress; provider/backend/journal stay private. */
  trustedOperatorRuntime?: AuthenticatedTrustedOperatorRuntimeComposition;
}

function deny(message: string): never {
  throw new Error(`LIVE_AUTHORITY_NOT_PROVEN: ${message}`);
}

function required(value: unknown, name: string): string {
  if (typeof value !== "string" || value.trim().length === 0) deny(`${name} is missing.`);
  return value;
}

function changedPaths(raw: unknown): readonly string[] {
  if (!Array.isArray(raw)) return [];
  if (raw.some(path => typeof path !== "string" || path.trim().length === 0)) deny("authoritative repository changed paths are invalid.");
  return [...new Set(raw as string[])].sort();
}

function activeLease(
  projection: ReturnType<typeof projectAuthoritativeWorkContext>,
  binding: CodexExecutionBinding,
  now: () => number,
): AuthorityLeaseSnapshot {
  const writer = projection.writer;
  if (!writer || writer.status !== "ACTIVE" || writer.writerAuthority !== "ACTIVE") deny("active writer custody is unavailable.");
  if (!writer.leaseId || writer.epoch === null || writer.fencingToken === null) deny("authoritative lease identity is incomplete.");
  if (writer.leaseId !== binding.leaseId || writer.epoch !== binding.epoch || writer.fencingToken !== binding.fencingToken) {
    deny("authoritative lease identity does not match the execution binding.");
  }
  if (!writer.expiresAt) deny("authoritative lease expiry is missing.");
  const expiresAt = Date.parse(writer.expiresAt);
  if (!Number.isFinite(expiresAt) || expiresAt <= now()) deny("authoritative writer lease is stale or expired.");
  return {
    status: "ACTIVE",
    leaseId: writer.leaseId,
    epoch: writer.epoch,
    fencingToken: writer.fencingToken,
    expiresAt: writer.expiresAt,
  };
}

/**
 * Bridges the existing authoritative Cloud work-context readback into the
 * managed workspace lifecycle. It is deliberately a read-only adapter: it
 * never creates a Goal, acquires a lease, or grants execution authority.
 */
export class LiveManagedExecutionAuthorityPort implements ManagedExecutionAuthorityPort {
  constructor(
    private readonly reader: AuthoritativeWorkContextReader,
    private readonly now: () => number = () => Date.now(),
  ) {}

  async read(binding: CodexExecutionBinding, workspace: IsolatedWorkspace, expectedBranch: string, expectedWorktreeBranch = expectedBranch): Promise<ManagedExecutionAuthorityReadback> {
    assertBindingIntegrity(binding);
    required(expectedBranch, "expectedBranch");
    if (!workspace || typeof workspace !== "object") deny("isolated workspace evidence is missing.");
    required(workspace.path, "workspace.path");
    required(workspace.canonicalPath, "workspace.canonicalPath");
    if (resolve(workspace.path) === resolve(workspace.canonicalPath)) deny("canonical repository cannot be an execution workspace.");
    if (workspace.branchRef !== expectedWorktreeBranch) deny("named Goal branch does not match the admitted branch.");

    let raw: unknown;
    try {
      raw = await this.reader.read(binding);
    } catch (error) {
      deny(`authoritative work-context readback failed: ${error instanceof Error ? error.message : String(error)}`);
    }
    const projection = projectAuthoritativeWorkContext(raw, binding, "TURN_START");
    if (projection.status !== "PROVEN") deny(projection.reason);

    const identity = projection.identity;
    if (!identity || !required(identity.organizationId, "authoritative organizationId") || !required(identity.workspaceId, "authoritative workspaceId") || !required(identity.sessionId, "authoritative sessionId") || !required(identity.deviceId, "authoritative deviceId") || identity.authorityRevision === null || identity.authorityRevision < 1) {
      deny("authoritative session identity is incomplete.");
    }
    const goal = projection.goal;
    if (!goal) deny("authoritative Goal identity is missing.");
    required(goal.goalId, "authoritative goalId");
    const goalVersionId = required(goal.goalVersionId, "authoritative goalVersionId");
    required(goal.intentId, "authoritative intentId");
    if (goalVersionId !== binding.goalVersionId) deny("authoritative Goal identity does not match the execution binding.");

    const repository = projection.repository;
    if (!repository) deny("authoritative repository identity is missing.");
    const repositoryId = required(repository.repositoryId, "authoritative repositoryId");
    const repositoryBindingId = required(repository.repositoryBindingId, "authoritative repositoryBindingId");
    const cloudBranch = required(repository.branch, "authoritative branch");
    const currentBranch = required(repository.currentBranch, "authoritative currentBranch");
    const currentHead = required(repository.currentHead, "authoritative currentHead");
    if (repositoryBindingId !== binding.repositoryBindingId || cloudBranch !== expectedBranch || currentBranch !== expectedBranch || currentHead.toLowerCase() !== binding.expectedHead.toLowerCase()) {
      deny("authoritative Goal/repository/branch/HEAD binding does not match the execution context.");
    }

    const lease = activeLease(projection, binding, this.now);
    const rawRoot = raw && typeof raw === "object" && !Array.isArray(raw) ? raw as Record<string, unknown> : null;
    return {
      binding: {
        goalVersionId,
        repositoryBindingId,
        canonicalPath: resolve(workspace.canonicalPath),
        worktreePath: resolve(workspace.path),
        branch: expectedBranch,
        head: currentHead,
        worktreeIdentity: "PROVEN",
      },
      repository: {
        head: currentHead,
        changedPaths: changedPaths(rawRoot?.repository && typeof rawRoot.repository === "object" ? (rawRoot.repository as Record<string, unknown>).changedPaths : undefined),
      },
      custody: { writerAuthority: "ACTIVE", lease },
    };
  }
}

/**
 * Compose one authoritative reader for both lifecycle admission and host
 * operations. The returned pair prevents a local fixture from being used for
 * lifecycle admission while a different authority is used for the host.
 */
export function createLiveAuthorityBinding(options: LiveAuthorityBindingOptions): LiveAuthorityBinding {
  if (!options || typeof options !== "object" || !options.reader || typeof options.reader.read !== "function") {
    throw new Error("LIVE_AUTHORITY_READER_REQUIRED: an authoritative work-context reader is required.");
  }
  if (!options.delegate || typeof options.delegate.admitTurnStart !== "function") {
    throw new Error("LIVE_AUTHORITY_DELEGATE_REQUIRED: an execution admission delegate is required.");
  }
  return {
    authority: new LiveManagedExecutionAuthorityPort(options.reader, options.now),
    admission: new AuthoritativeWorkContextAdmission(options.reader, options.delegate),
  };
}

/**
 * Build the production-shaped ingress with one reader shared by lifecycle and
 * host admission. Callers still supply the authenticated Cloud delegate; the
 * optional trusted-operator composition is only constructed from explicit
 * authenticated channels and exposes no credentials or internal authority.
 */
export function createLiveManagedCodexExecutionIngress(options: LiveManagedCodexExecutionIngressOptions): LiveManagedCodexExecutionIngress {
  if (options.trustedOperatorRuntime && options.authenticatedCloudRuntimeChannels) {
    throw new Error("TRUSTED_OPERATOR_RUNTIME_CONFIGURATION_INVALID: provide channels or a prebuilt owner seam, not both.");
  }
  if (options.trustedOperatorRuntimeEnabled && !options.trustedOperatorRuntime && !options.authenticatedCloudRuntimeChannels) {
    throw new Error("TRUSTED_OPERATOR_RUNTIME_UNAVAILABLE: authenticated runtime/material channels are required.");
  }
  const live = createLiveAuthorityBinding({ reader: options.reader, delegate: options.delegate, now: options.now });
  const lifecycle = new ManagedExecutionWorkspaceLifecycle({
    provider: options.provider,
    authority: live.authority,
    ...(options.recoveryStore ? { recoveryStore: options.recoveryStore } : {}),
    ...(options.recoverySafetyVerifier ? { recoverySafetyVerifier: options.recoverySafetyVerifier } : {}),
  });
  const ingress = new ManagedCodexExecutionIngress({
    lifecycle,
      ...(options.assertExecutorAvailable ? { assertExecutorAvailable: options.assertExecutorAvailable } : {}),
    createTransport: options.createTransport,
    createAdmission: () => live.admission,
    ...(options.createExecutorEvidenceCapture ? { createExecutorEvidenceCapture: options.createExecutorEvidenceCapture } : {}),
  });
  const channelOwnerInput = options.authenticatedCloudRuntimeChannels
    ? (() => {
      const channels = createAuthenticatedCloudRuntimeChannels(options.authenticatedCloudRuntimeChannels);
      return {
        runtimeChannel: channels.runtimeChannel,
        materialAuthorizationChannel: channels.materialAuthorizationChannel,
        materialAuthorizationContext: options.authenticatedCloudRuntimeChannels.materialAuthorizationContext,
        executionJournalPath: options.authenticatedCloudRuntimeChannels.executionJournalPath,
        now: options.authenticatedCloudRuntimeChannels.now,
      } satisfies AuthenticatedCloudTrustedOperatorRuntimeCompositionOwnerInput;
    })()
    : options.trustedOperatorRuntime;
  const trustedOperatorRuntime = channelOwnerInput
    ? createAuthenticatedCloudTrustedOperatorRuntimeComposition(channelOwnerInput)
    : undefined;
  return { ingress, lifecycle, authority: live.authority, admission: live.admission, ...(trustedOperatorRuntime ? { trustedOperatorRuntime } : {}) };
}

/** Stable alias for callers that name the adapter after its Cloud source. */
export const createCloudLiveAuthorityBinding = createLiveAuthorityBinding;
