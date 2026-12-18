import { execFile as nodeExecFile } from "node:child_process";
import { promisify } from "node:util";
import { resolve } from "node:path";
import {
  computePayloadDigest,
  isRelativePathWithinAllowedPath,
  type GoalGitCustodyObservationV2CompanionInventory,
} from "@planloop/shared-contracts";
import {
  assertCandidateBytesSnapshotV1Integrity,
  captureCandidateBytesSnapshotV1,
  clearCandidateBytesSnapshotV1,
  type CandidateBytesSnapshotV1,
} from "./candidateBytesSnapshotV1.js";
import { createExecutionBinding, type AuthorityLeaseSnapshot, type CodexExecutionBinding, type CodexExecutionBindingInput, type RepositoryReadback } from "./executionBinding.js";
import { managedRunWorktreeBranch, type ChangedPathSnapshot, type IsolatedWorkspace, type IsolatedWorkspaceProvider } from "./isolatedWorkspace.js";
import {
  executionRunRecoveryIdentityMatchesV1,
  type ExecutionRunRecoveryIdentityV1,
  type ExecutionRunRecoveryRecordV1,
  type FileExecutionRunRecoveryStoreV1,
} from "./executionRunRecoveryStore.js";
import { verifyLocalWriterProcessGroupStoppedV1 } from "./localProcessRecoverySafety.js";
import {
  RepositoryWorktreeCustodyInventory,
  WORKTREE_INVENTORY_MAX_OUTPUT_BYTES,
  type WorktreeCustodyBinding,
  type WorktreeCustodyInventoryV2,
  type WorktreeInventoryCommandRunner,
} from "./worktreeCustodyInventory.js";

const execFile = promisify(nodeExecFile);
const COMPANION_INVENTORY_BUDGET_MS = 15_000;
const COMPANION_INVENTORY_COMMAND_TIMEOUT_MS = 2_000;

/**
 * Owner-held lease scope passed only after the trusted directive executor has
 * cross-checked it against the current Cloud admission binding. It is never
 * reconstructed from a directive request.
 */
export interface ManagedExecutionWriterLeaseScope {
  executionRunId: string;
  leaseId: string;
  repositoryBindingId: string;
  expectedHead: string;
  scopeDigest: string;
  allowedRelativePaths: readonly string[];
}

/** The immutable Goal/repository identity admitted for one managed run. */
export interface ManagedExecutionRunBinding {
  /** Cloud-admitted Goal identity used only to classify the current writer item. */
  goalId?: string;
  /** Present only when the exact Cloud admission is bound to an EngineeringExecutionJob. */
  engineeringExecutionJobId?: string;
  goalVersionId: string;
  repositoryBindingId: string;
  expectedBranch: string;
  /** Required by write-capable ingress; names the Goal-owned branch. */
  branchRef?: string;
  execution: CodexExecutionBindingInput;
  /** Cloud-derived immutable identity for local-only recovery metadata. */
  recoveryIdentity?: ExecutionRunRecoveryIdentityV1;
  /** Recovery-only admission binds this call to the journal observed before dispatch. */
  expectedRecoveryRecordDigest?: string;
  /** Internal post-run scope check input, populated by the trusted V2 executor. */
  writerLeaseScope?: ManagedExecutionWriterLeaseScope;
}

export interface ManagedExecutionBindingReadback {
  goalVersionId: string;
  repositoryBindingId: string;
  canonicalPath: string;
  worktreePath: string;
  branch: string;
  head: string;
  worktreeIdentity: "PROVEN" | "NOT_PROVEN";
}

export interface ManagedExecutionCustodyReadback {
  writerAuthority: "ACTIVE" | "RELEASED" | "UNPROVEN";
  lease: AuthorityLeaseSnapshot | null;
}

export interface ManagedExecutionAuthorityReadback {
  binding: ManagedExecutionBindingReadback;
  repository: RepositoryReadback;
  custody: ManagedExecutionCustodyReadback;
}

/**
 * Adapter for the existing authoritative Goal/binding/custody path.
 *
 * The lifecycle never manufactures this evidence. A Cloud-backed adapter can
 * implement this port, while tests may provide a deterministic readback stub.
 */
export interface ManagedExecutionAuthorityPort {
  read(binding: CodexExecutionBinding, workspace: IsolatedWorkspace, expectedBranch: string, expectedWorktreeBranch?: string): Promise<ManagedExecutionAuthorityReadback>;
}

/**
 * The only workspace context exposed to a managed execution callback.
 * `requireIsolatedWorkspace` is a literal true so a managed callback cannot
 * accidentally fall back to the canonical repository cwd.
 */
export interface ManagedExecutionWorkspaceContext extends IsolatedWorkspace {
  readonly repositoryPath: string;
  readonly requireIsolatedWorkspace: true;
  readonly binding: CodexExecutionBinding;
  readonly branch: string;
  readonly repository: RepositoryReadback;
  readonly lease: AuthorityLeaseSnapshot;
  readonly authorityReadback: ManagedExecutionAuthorityReadback;
  readonly recoveryStore?: FileExecutionRunRecoveryStoreV1;
  readonly recoveryRecord?: ExecutionRunRecoveryRecordV1;
  readonly resumedFromRecovery: boolean;
}

export type ManagedExecutionRecoverySafetyVerifier = (
  record: ExecutionRunRecoveryRecordV1,
) => Promise<"SAFE_TO_RESUME" | "WRITER_STILL_ACTIVE" | "NOT_PROVEN">;

export interface VerifiedWriterLeaseTerminalEvidence {
  readonly canonicalHead: string;
  readonly changedPaths: readonly string[];
  readonly companionInventory?: GoalGitCustodyObservationV2CompanionInventory;
  readonly companionInventoryStatus?: "PASS" | "PARTIAL" | "FAIL_CLOSED";
  readonly workspaceObservation: {
    readonly branchRef: string | null;
    readonly worktreeStatusDigest: string | null;
    readonly worktreeState: "CLEAN" | "DIRTY";
    readonly indexState: "EMPTY" | "CONTAMINATED" | "UNKNOWN";
    readonly currentHead: string;
    readonly workspaceIdentity: { readonly pathDigest: string; readonly device: string; readonly inode: string } | null;
  };
}

export interface ManagedExecutionWorkspaceLifecycleOptions {
  provider: IsolatedWorkspaceProvider;
  authority: ManagedExecutionAuthorityPort;
  /** Tests may provide a bounded deterministic inventory runner. */
  worktreeInventory?: (repositoryPath: string) => RepositoryWorktreeCustodyInventory;
  recoveryStore?: FileExecutionRunRecoveryStoreV1;
  /** Trusted OS/Supervisor check. Missing adapter keeps in-flight recovery fail-closed. */
  recoverySafetyVerifier?: ManagedExecutionRecoverySafetyVerifier;
}

function nonEmpty(value: string, name: string): void {
  if (typeof value !== "string" || value.trim() === "") throw new Error(`${name} must be non-empty.`);
}

function companionInventoryRunner(): WorktreeInventoryCommandRunner {
  const deadline = Date.now() + COMPANION_INVENTORY_BUDGET_MS;
  return async (args, cwd, maxOutputBytes = WORKTREE_INVENTORY_MAX_OUTPUT_BYTES) => {
    const remainingMs = deadline - Date.now();
    if (remainingMs <= 0) return { stdout: "", stdoutBytes: Buffer.alloc(0), stderr: "", exitCode: null, truncated: false };

    const env = Object.fromEntries(Object.entries(process.env).filter(([key]) => !key.startsWith("GIT_")));
    try {
      // inspectV2 prefixes status reads with the exact fixed readonly flags
      // used by MCP. Do not prepend a second set here: stdoutBytes must hash
      // the same single command output that Desktop asks MCP to observe.
      const result = await execFile("git", [...args], {
        cwd,
        env,
        encoding: "buffer",
        maxBuffer: maxOutputBytes,
        timeout: Math.min(COMPANION_INVENTORY_COMMAND_TIMEOUT_MS, remainingMs),
      });
      const stdoutBytes = Buffer.from(result.stdout);
      return {
        stdout: stdoutBytes.toString("utf8"),
        stdoutBytes,
        stderr: Buffer.from(result.stderr).toString("utf8"),
        exitCode: 0,
        truncated: false,
      };
    } catch (error) {
      const value = error as NodeJS.ErrnoException & { stdout?: string | Buffer; stderr?: string | Buffer; code?: string | number };
      const stdoutBytes = value.stdout === undefined
        ? undefined
        : Buffer.isBuffer(value.stdout) ? Buffer.from(value.stdout) : Buffer.from(value.stdout, "utf8");
      const stderr = value.stderr === undefined
        ? ""
        : Buffer.isBuffer(value.stderr) ? value.stderr.toString("utf8") : String(value.stderr);
      return {
        stdout: stdoutBytes?.toString("utf8") ?? "",
        ...(stdoutBytes === undefined ? {} : { stdoutBytes }),
        stderr,
        exitCode: typeof value.code === "number" ? value.code : null,
        truncated: value.code === "ERR_CHILD_PROCESS_STDIO_MAXBUFFER"
          || (stdoutBytes?.length ?? 0) >= maxOutputBytes,
      };
    }
  };
}

function safeInventoryRelativePath(value: string): boolean {
  return value.length > 0 && value.length <= 512 && !value.startsWith("/") && !value.includes("\\")
    && value.split("/").every(part => part.length > 0 && part !== "." && part !== "..");
}

function projectCompanionInventoryV2(
  inventory: WorktreeCustodyInventoryV2,
): GoalGitCustodyObservationV2CompanionInventory | null {
  if (!inventory.repositoryPathDigest || inventory.worktrees.length === 0) return null;
  const worktrees: GoalGitCustodyObservationV2CompanionInventory["worktrees"][number][] = [];
  for (const item of inventory.worktrees) {
    const paths = [...item.stagedPaths, ...item.unstagedPaths, ...item.untrackedPaths, ...item.changedPaths];
    if (item.identityStatus !== "PROVEN" || !item.canonicalPathDigest || !item.device || !item.inode
      || paths.some(path => !safeInventoryRelativePath(path))) return null;
    worktrees.push({
      head: item.head?.toLowerCase() ?? null,
      branchRef: item.branchRef,
      detached: item.detached,
      bare: item.bare,
      locked: item.locked,
      prunable: item.prunable,
      statusCompleteness: item.statusCompleteness,
      cleanliness: item.cleanliness,
      stagedPaths: [...item.stagedPaths],
      unstagedPaths: [...item.unstagedPaths],
      untrackedPaths: [...item.untrackedPaths],
      changedPaths: [...item.changedPaths],
      changedPathDigest: item.changedPathDigest,
      owner: item.owner,
      bindingStatus: item.bindingStatus,
      goalId: item.goalId,
      goalState: item.goalState,
      writerCustody: item.writerCustody,
      overlap: item.overlap,
      retirement: item.retirement,
      canonicalPathDigest: item.canonicalPathDigest,
      device: item.device,
      inode: item.inode,
      rawStatusDigest: item.rawStatusDigest,
      identityStatus: item.identityStatus,
      ...(item.binding ? { binding: item.binding } : {}),
    });
  }
  worktrees.sort((left, right) => left.canonicalPathDigest.localeCompare(right.canonicalPathDigest));
  return {
    contractVersion: 2,
    repositoryPathDigest: inventory.repositoryPathDigest,
    observedAt: inventory.observedAt,
    status: inventory.status,
    completeness: inventory.completeness,
    worktrees,
  };
}

function assertRunBinding(input: ManagedExecutionRunBinding): void {
  if (!input || typeof input !== "object") throw new Error("MANAGED_BINDING_REQUIRED: an exact Goal/repository/worktree binding is required.");
  nonEmpty(input.goalVersionId, "goalVersionId");
  nonEmpty(input.repositoryBindingId, "repositoryBindingId");
  nonEmpty(input.expectedBranch, "expectedBranch");
  if (input.engineeringExecutionJobId !== undefined) nonEmpty(input.engineeringExecutionJobId, "engineeringExecutionJobId");
  if (input.branchRef !== undefined) nonEmpty(input.branchRef, "branchRef");
  if (input.branchRef !== undefined && input.branchRef !== input.expectedBranch
    && input.branchRef !== managedRunWorktreeBranch(input.execution.executionRunId)) {
    throw new Error("MANAGED_BINDING_MISMATCH: Goal branchRef must match the admitted worktree branch.");
  }
  if (!input.execution || typeof input.execution !== "object") throw new Error("MANAGED_BINDING_REQUIRED: execution binding is missing.");
  if (input.execution.goalVersionId !== input.goalVersionId) throw new Error("MANAGED_BINDING_MISMATCH: Goal identity does not match the execution binding.");
  if (input.execution.repositoryBindingId !== input.repositoryBindingId) throw new Error("MANAGED_BINDING_MISMATCH: repository identity does not match the execution binding.");
  if (input.writerLeaseScope !== undefined) {
    const scope = input.writerLeaseScope;
    if (!scope || typeof scope !== "object"
      || scope.executionRunId !== input.execution.executionRunId
      || scope.leaseId !== input.execution.leaseId
      || scope.repositoryBindingId !== input.repositoryBindingId
      || scope.expectedHead !== input.execution.expectedHead
      || typeof scope.scopeDigest !== "string" || scope.scopeDigest.length === 0
      || !Array.isArray(scope.allowedRelativePaths) || scope.allowedRelativePaths.length === 0 || scope.allowedRelativePaths.length > 2_048
      || scope.allowedRelativePaths.some(path => typeof path !== "string" || path.length === 0)
      || new Set(scope.allowedRelativePaths).size !== scope.allowedRelativePaths.length) {
      throw new Error("MANAGED_WRITER_SCOPE_INVALID: owner-held WriterLease scope does not match the execution binding.");
    }
  }
}

function assertWorkspaceIdentity(workspace: IsolatedWorkspace, expectedHead: string): void {
  if (!workspace || typeof workspace !== "object") throw new Error("ISOLATED_WORKSPACE_REQUIRED: workspace provider returned no workspace.");
  nonEmpty(workspace.path, "workspace.path");
  nonEmpty(workspace.canonicalPath, "workspace.canonicalPath");
  nonEmpty(workspace.baselineHead, "workspace.baselineHead");
  if (workspace.baselineHead !== expectedHead) throw new Error("ISOLATED_WORKSPACE_BASELINE_STALE: admitted workspace baseline HEAD does not match the execution baseline.");
  if (resolve(workspace.path) === resolve(workspace.canonicalPath)) throw new Error("ISOLATED_WORKSPACE_REQUIRED: canonical repository cannot be an execution workspace.");
}

function assertNamedWorkspace(workspace: IsolatedWorkspace, branchRef: string): asserts workspace is IsolatedWorkspace & { branchRef: string } {
  if (workspace.branchRef !== branchRef) throw new Error("GOAL_BRANCH_BINDING_MISMATCH: named workspace branchRef does not match the admitted Goal branch.");
}

function assertAuthorityReadback(readback: ManagedExecutionAuthorityReadback, binding: CodexExecutionBinding, workspace: IsolatedWorkspace, expectedBranch: string): asserts readback is ManagedExecutionAuthorityReadback & { custody: { lease: AuthorityLeaseSnapshot } } {
  if (!readback || typeof readback !== "object") throw new Error("MANAGED_AUTHORITY_NOT_PROVEN: authoritative readback is missing.");
  const identity = readback.binding;
  if (!identity || typeof identity !== "object") throw new Error("GOAL_WORKTREE_BINDING_NOT_PROVEN: authoritative binding readback is missing.");
  if (identity.goalVersionId !== binding.goalVersionId || identity.repositoryBindingId !== binding.repositoryBindingId) throw new Error("GOAL_WORKTREE_BINDING_MISMATCH: Goal or repository identity does not match the admitted binding.");
  if (resolve(identity.canonicalPath) !== resolve(workspace.canonicalPath) || resolve(identity.worktreePath) !== resolve(workspace.path)) throw new Error("GOAL_WORKTREE_BINDING_MISMATCH: canonical/worktree paths do not match the admitted workspace.");
  if (identity.branch !== expectedBranch) throw new Error("GOAL_WORKTREE_BINDING_MISMATCH: branch does not match the admitted binding.");
  if (identity.head !== binding.expectedHead || readback.repository?.head !== binding.expectedHead) throw new Error("GOAL_WORKTREE_BINDING_MISMATCH: authoritative HEAD is stale or ambiguous.");
  if (identity.worktreeIdentity !== "PROVEN") throw new Error("GOAL_WORKTREE_BINDING_NOT_PROVEN: worktree identity is not proven.");
  const custody = readback.custody;
  const lease = custody?.lease;
  if (!custody || custody.writerAuthority !== "ACTIVE" || !lease || lease.status !== "ACTIVE") throw new Error("WRITER_CUSTODY_NOT_PROVEN: authoritative active writer custody is required before mutation.");
  if (lease.leaseId !== binding.leaseId || lease.epoch !== binding.epoch || lease.fencingToken !== binding.fencingToken) throw new Error("WRITER_CUSTODY_MISMATCH: custody lease does not match the admitted execution binding.");
}

function sameSnapshots(left: readonly ChangedPathSnapshot[], right: readonly ChangedPathSnapshot[]): boolean {
  if (left.length !== right.length) return false;
  const normalize = (snapshots: readonly ChangedPathSnapshot[]) => [...snapshots]
    .map(snapshot => `${snapshot.path}\0${snapshot.digest}`)
    .sort();
  const a = normalize(left);
  const b = normalize(right);
  return a.every((snapshot, index) => snapshot === b[index]);
}

function assertSnapshots(value: readonly ChangedPathSnapshot[] | undefined): asserts value is readonly ChangedPathSnapshot[] {
  if (!Array.isArray(value) || value.some(snapshot => !snapshot || typeof snapshot.path !== "string" || snapshot.path.length === 0 || typeof snapshot.digest !== "string" || snapshot.digest.length === 0)) {
    throw new Error("MANAGED_CANONICAL_READBACK_INVALID: canonical changed-path digest readback is invalid.");
  }
}

function aggregateFailures(runFailure: unknown, disposalFailure: unknown): Error {
  const runError = runFailure instanceof Error ? runFailure : new Error(String(runFailure));
  const disposeError = disposalFailure instanceof Error ? disposalFailure : new Error(String(disposalFailure));
  return new AggregateError([runError, disposeError], `MANAGED_WORKSPACE_LIFECYCLE_FAILED: ${runError.message}; disposal: ${disposeError.message}`);
}

// A process-wide guard prevents two lifecycle instances from concurrently
// presenting themselves as the single local writer for the same canonical repo.
const activeCanonicalWriters = new Set<string>();

/**
 * Enforces the managed workspace lifecycle around one callback.
 *
 * Mutation is admitted only after a fresh authoritative binding and active
 * writer-custody readback. The local overlap guard is an additional safety
 * fence; it is never treated as Cloud custody. Dirty/advanced workspaces are
 * deliberately preserved for explicit handoff instead of being cleaned.
 */
export class ManagedExecutionWorkspaceLifecycle {
  private busy = false;
  private workspace?: IsolatedWorkspace;

  constructor(private readonly options: ManagedExecutionWorkspaceLifecycleOptions) {}

  get activeWorkspace(): IsolatedWorkspace | undefined {
    return this.workspace;
  }

  async run<T>(
    bindingInput: ManagedExecutionRunBinding,
    callback: (workspace: ManagedExecutionWorkspaceContext) => Promise<T>,
    onWriterLeaseScopeVerified?: (evidence: VerifiedWriterLeaseTerminalEvidence) => void | Promise<void>,
    onCandidateBytesSnapshot?: (snapshot: CandidateBytesSnapshotV1) => unknown | Promise<unknown>,
  ): Promise<T> {
    assertRunBinding(bindingInput);
    if (typeof callback !== "function") throw new Error("MANAGED_WORKSPACE_CALLBACK_REQUIRED: an execution callback is required.");
    if (onCandidateBytesSnapshot !== undefined && typeof onCandidateBytesSnapshot !== "function") {
      throw new Error("CANDIDATE_BYTES_SNAPSHOT_CALLBACK_INVALID");
    }
    if (this.busy) throw new Error("MANAGED_WORKSPACE_OVERLAP: another managed execution workspace is active.");

    let workspace: IsolatedWorkspace | undefined;
    let canonicalKey: string | undefined;
    let safeToDispose = false;
    let canonicalBefore: readonly ChangedPathSnapshot[] | undefined;
    let result!: T;
    let runFailure: unknown;
    let disposalFailure: unknown;
    let releaseWriterLock: (() => Promise<void>) | undefined;
    let callbackStarted = false;
    let verifiedTerminalEvidence: VerifiedWriterLeaseTerminalEvidence | undefined;
    let terminalHead: string | undefined;
    let initialAuthorityReadback: ManagedExecutionAuthorityReadback | undefined;
    const configuredRecoveryStore = this.options.recoveryStore;
    const recoveryIdentity = bindingInput.recoveryIdentity;
    const expectedRecoveryRecordDigest = bindingInput.expectedRecoveryRecordDigest;
    if (recoveryIdentity && !configuredRecoveryStore) {
      throw new Error("MANAGED_RECOVERY_STORE_BINDING_REQUIRED: recovery identity has no local store.");
    }
    if (expectedRecoveryRecordDigest !== undefined && (!recoveryIdentity
      || !/^[a-f0-9]{64}$/u.test(expectedRecoveryRecordDigest) || !configuredRecoveryStore)) {
      throw new Error("MANAGED_RECOVERY_STORE_BINDING_REQUIRED: recovery-only admission has no valid journal identity.");
    }
    const recoveryStore = recoveryIdentity ? configuredRecoveryStore : undefined;
    let recoveryRecord: ExecutionRunRecoveryRecordV1 | undefined;
    let resumedFromRecovery = false;
    this.busy = true;
    try {
      const expectedHead = bindingInput.execution.expectedHead;
      if (recoveryIdentity && (recoveryIdentity.goalVersionId !== bindingInput.goalVersionId
          || recoveryIdentity.repositoryBindingId !== bindingInput.repositoryBindingId
          || recoveryIdentity.executionRunId !== bindingInput.execution.executionRunId
          || recoveryIdentity.leaseId !== bindingInput.execution.leaseId
          || recoveryIdentity.leaseEpoch !== bindingInput.execution.epoch
          || recoveryIdentity.fencingToken !== bindingInput.execution.fencingToken
          || recoveryIdentity.expectedHead !== bindingInput.execution.expectedHead
          || (bindingInput.engineeringExecutionJobId !== undefined && recoveryIdentity.jobId !== bindingInput.engineeringExecutionJobId)
          || (bindingInput.writerLeaseScope !== undefined && recoveryIdentity.scopeDigest !== bindingInput.writerLeaseScope.scopeDigest)
          || (bindingInput.writerLeaseScope !== undefined
            && recoveryIdentity.allowedPathsDigest !== computePayloadDigest([...bindingInput.writerLeaseScope.allowedRelativePaths].sort())))) {
        throw new Error("MANAGED_RECOVERY_BINDING_NOT_EXACT: persisted identity inputs do not match the admitted Run/Lease/scope.");
      }
      if (recoveryStore && recoveryIdentity) {
        releaseWriterLock = await recoveryStore.acquireWriterLock(recoveryIdentity.executionRunId);
      }
      const previousRecovery = recoveryStore && recoveryIdentity
        ? await recoveryStore.read(recoveryIdentity.executionRunId)
        : null;
      if (expectedRecoveryRecordDigest !== undefined
        && previousRecovery?.recordDigest !== expectedRecoveryRecordDigest) {
        throw new Error("MANAGED_RECOVERY_RECORD_CHANGED_OR_MISSING: the exact pre-dispatch journal is unavailable.");
      }
      if (previousRecovery) {
        let approvedRecovery = previousRecovery;
        if (!executionRunRecoveryIdentityMatchesV1(previousRecovery.identity, recoveryIdentity!)) {
          throw new Error("MANAGED_RECOVERY_AUTHORITY_MISMATCH: persisted Run identity does not match current Cloud admission.");
        }
        if (previousRecovery.phase === "TERMINAL") {
          throw new Error("MANAGED_RECOVERY_RUN_ALREADY_TERMINAL: an immutable terminal Run cannot be resumed.");
        }
        if (previousRecovery.phase === "PROCESS_STARTING" && previousRecovery.localProcess === null) {
          throw new Error("MANAGED_RECOVERY_PROCESS_IDENTITY_NOT_PROVEN: startup was interrupted before the process group identity was durably recorded.");
        }
        if (previousRecovery.threadId !== null || previousRecovery.process !== null || previousRecovery.localProcess !== null
          || previousRecovery.phase === "PROCESS_STARTING") {
          if (previousRecovery.threadId !== null && !previousRecovery.localProcess) {
            throw new Error("MANAGED_RECOVERY_PROCESS_IDENTITY_NOT_PROVEN: saved Thread has no exact local process-group identity.");
          }
          const verifySafety = this.options.recoverySafetyVerifier ?? verifyLocalWriterProcessGroupStoppedV1;
          const processState = await verifySafety(previousRecovery);
          if (processState !== "SAFE_TO_RESUME") {
            throw new Error(processState === "WRITER_STILL_ACTIVE"
              ? "MANAGED_RECOVERY_WRITER_STILL_ACTIVE: the previous Writer process tree is still alive."
              : "MANAGED_RECOVERY_PROCESS_TREE_NOT_PROVEN: previous Writer process termination is unknown.");
          }
          approvedRecovery = await recoveryStore!.write({
            ...previousRecovery,
            revision: previousRecovery.revision + 1,
            phase: "RECOVERY_APPROVED",
            recoveryOriginPhase: previousRecovery.recoveryOriginPhase ?? previousRecovery.phase,
            ...(previousRecovery.phase === "THREAD_STARTING" ? { threadId: null, turnId: null } : {}),
            updatedAt: new Date().toISOString(),
          });
        }
        if (!bindingInput.branchRef || !this.options.provider.resumeNamed) {
          throw new Error("MANAGED_RECOVERY_WORKTREE_RESUME_NOT_CONNECTED: existing named worktree cannot be reattached.");
        }
        workspace = await this.options.provider.resumeNamed(
          approvedRecovery.workspace.workspacePath,
          expectedHead,
          bindingInput.branchRef,
        );
        resumedFromRecovery = true;
        recoveryRecord = approvedRecovery;
      } else {
        if (bindingInput.branchRef !== undefined) {
          if (typeof this.options.provider.createNamed !== "function") throw new Error("GOAL_BRANCH_REQUIRED: managed write ingress requires a named Goal branch provider.");
          workspace = await this.options.provider.createNamed(expectedHead, bindingInput.branchRef);
        } else {
          workspace = await this.options.provider.create(expectedHead);
        }
      }
      this.workspace = workspace;
      assertWorkspaceIdentity(workspace, expectedHead);
      if (bindingInput.branchRef !== undefined) assertNamedWorkspace(workspace, bindingInput.branchRef);
      // The provider has returned a validated non-canonical workspace. It is
      // safe to dispose this fresh fixture on a pre-callback admission error;
      // later execution/custody failures explicitly revoke this flag.
      safeToDispose = !resumedFromRecovery && recoveryStore === undefined;
      canonicalKey = resolve(workspace.canonicalPath);
      if (activeCanonicalWriters.has(canonicalKey)) throw new Error("MANAGED_WORKSPACE_OVERLAP: another managed execution writer is active for this canonical repository.");
      activeCanonicalWriters.add(canonicalKey);

      if (typeof this.options.provider.readChangedPathSnapshots !== "function") {
        throw new Error("MANAGED_CANONICAL_DIGEST_READBACK_REQUIRED: canonical byte-level drift evidence is required before managed mutation.");
      }
      canonicalBefore = await this.options.provider.readChangedPathSnapshots(workspace.canonicalPath);
      assertSnapshots(canonicalBefore);
      const observedHead = await this.options.provider.readHead(workspace.path);
      if (observedHead !== expectedHead) throw new Error("ISOLATED_WORKSPACE_BASELINE_STALE: workspace HEAD changed before managed execution started.");
      const inheritedChanges = await this.options.provider.readChangedPaths(workspace.path);
      if (!resumedFromRecovery && inheritedChanges.length > 0) throw new Error("ISOLATED_WORKSPACE_NOT_CLEAN: managed execution workspace contains inherited changes.");
      if (resumedFromRecovery) {
        const leaseScope = bindingInput.writerLeaseScope;
        if (!leaseScope || inheritedChanges.some(changedPath => !leaseScope.allowedRelativePaths.some(allowed => isRelativePathWithinAllowedPath(changedPath, allowed)))) {
          throw new Error("MANAGED_RECOVERY_WORKTREE_SCOPE_MISMATCH: retained changes exceed the current Cloud WriterLease scope.");
        }
        if (!recoveryRecord || !this.options.provider.readWorkspaceIdentity) {
          throw new Error("MANAGED_RECOVERY_WORKTREE_IDENTITY_NOT_PROVEN: current path identity cannot be revalidated.");
        }
        const currentIdentity = await this.options.provider.readWorkspaceIdentity(workspace.path);
        if (currentIdentity.pathDigest !== recoveryRecord.workspace.workspacePathDigest
          || currentIdentity.device !== recoveryRecord.workspace.filesystemDeviceId
          || currentIdentity.inode !== recoveryRecord.workspace.filesystemInode) {
          throw new Error("MANAGED_RECOVERY_WORKTREE_IDENTITY_MISMATCH: saved worktree path or inode changed.");
        }
      }

      const binding = createExecutionBinding(bindingInput.execution);
      const authorityReadback = await this.options.authority.read(binding, workspace, bindingInput.expectedBranch, bindingInput.branchRef);
      initialAuthorityReadback = authorityReadback;
      assertAuthorityReadback(authorityReadback, binding, workspace, bindingInput.expectedBranch);

      if (recoveryStore && recoveryIdentity) {
        if (!this.options.provider.readWorkspaceIdentity || !this.options.provider.readWorktreeStatusDigest) {
          throw new Error("MANAGED_RECOVERY_WORKTREE_READBACK_REQUIRED: path identity and status digest are required.");
        }
        const workspaceIdentity = await this.options.provider.readWorkspaceIdentity(workspace.path);
        const currentStatusDigest = await this.options.provider.readWorktreeStatusDigest(workspace.path);
        const recoveryWorkspace = {
          canonicalRepositoryPath: workspace.canonicalPath,
          workspacePath: workspace.path,
          branchRef: bindingInput.branchRef ?? bindingInput.expectedBranch,
          baselineHead: expectedHead,
          currentHead: observedHead,
          workspacePathDigest: workspaceIdentity.pathDigest,
          filesystemDeviceId: workspaceIdentity.device,
          filesystemInode: workspaceIdentity.inode,
          baselineStatusDigest: recoveryRecord?.workspace.baselineStatusDigest ?? currentStatusDigest,
          currentStatusDigest,
        };
        recoveryRecord = await recoveryStore.write({
          revision: (recoveryRecord?.revision ?? 0) + 1,
          phase: recoveryRecord?.phase ?? "WORKSPACE_READY",
          recoveryOriginPhase: recoveryRecord?.recoveryOriginPhase ?? null,
          identity: recoveryIdentity,
          workspace: recoveryWorkspace,
          threadId: recoveryRecord?.threadId ?? null,
          turnId: recoveryRecord?.turnId ?? null,
          process: recoveryRecord?.process ?? null,
          localProcess: recoveryRecord?.localProcess ?? null,
          pendingTerminalProof: recoveryRecord?.pendingTerminalProof ?? null,
          updatedAt: new Date().toISOString(),
        });
        // Once a Run has a durable recovery locator, preserve its worktree on
        // every exit. A separate verified retirement action owns disposal.
        safeToDispose = false;
      }

      callbackStarted = true;
      result = await callback({
        ...workspace,
        repositoryPath: workspace.path,
        requireIsolatedWorkspace: true,
        binding,
        branch: bindingInput.expectedBranch,
        repository: authorityReadback.repository,
        lease: authorityReadback.custody.lease,
        authorityReadback,
        ...(recoveryStore ? { recoveryStore } : {}),
        ...(recoveryRecord ? { recoveryRecord } : {}),
        resumedFromRecovery,
      });

      const finalHead = await this.options.provider.readHead(workspace.path);
      terminalHead = finalHead;
      if (finalHead !== expectedHead) {
        safeToDispose = false;
        runFailure = new Error("MANAGED_WORKSPACE_HEAD_ADVANCED: managed execution changed the workspace HEAD; custody handoff is required before disposal.");
      }

      const canonicalAfter = await this.options.provider.readChangedPathSnapshots(workspace.canonicalPath);
      assertSnapshots(canonicalAfter);
      if (!sameSnapshots(canonicalBefore ?? [], canonicalAfter)) {
        safeToDispose = false;
        runFailure = new Error("MANAGED_CANONICAL_OVERLAP: canonical repository paths or bytes changed during managed execution; writer overlap requires reconciliation.");
      }
    } catch (error) {
      runFailure = runFailure ?? error;
    }

    // The trusted V2 source-mutation path carries a Cloud-verified, owner-held
    // WriterLease ceiling. Inspect the isolated worktree after the Codex turn
    // and before allowing terminal custody release or workspace disposal.
    // This detects and rejects out-of-scope resulting changes; it is not an
    // OS sandbox and cannot prevent a transient write that is later reverted.
    const leaseScope = bindingInput.writerLeaseScope;
    if (workspace && callbackStarted && leaseScope) {
      try {
        const changedPaths = await this.options.provider.readChangedPaths(workspace.path);
        if (!Array.isArray(changedPaths) || changedPaths.some(path => typeof path !== "string" || path.length === 0)) {
          throw new Error("MANAGED_WRITER_SCOPE_READBACK_INVALID: isolated worktree change readback is invalid.");
        }
        const outOfScope = changedPaths.filter(path => !leaseScope.allowedRelativePaths.some(allowed => isRelativePathWithinAllowedPath(path, allowed)));
        if (outOfScope.length > 0) {
          safeToDispose = false;
          const violation = new Error(`MANAGED_WRITER_SCOPE_VIOLATION: ${outOfScope.length} observed changed path(s) are outside the verified WriterLease scope; worktree retained for reconciliation.`);
          runFailure = runFailure ? aggregateFailures(runFailure, violation) : violation;
        } else if (changedPaths.length > 0) {
          // A dirty admitted Goal worktree is evidence for the existing
          // custody/integration path and must not be discarded as a fixture.
          safeToDispose = false;
        }
        if (runFailure === undefined && terminalHead) {
          const branchRef = this.options.provider.readBranch
            ? await this.options.provider.readBranch(workspace.path)
            : null;
          if (bindingInput.branchRef !== undefined && branchRef !== null && branchRef !== bindingInput.branchRef) {
            throw new Error("MANAGED_WORKSPACE_TERMINAL_BRANCH_MISMATCH");
          }
          const worktreeStatusDigest = this.options.provider.readWorktreeStatusDigest
            ? await this.options.provider.readWorktreeStatusDigest(workspace.path)
            : null;
          const indexState = this.options.provider.readIndexState
            ? await this.options.provider.readIndexState(workspace.path)
            : "UNKNOWN";
          const workspaceIdentity = this.options.provider.readWorkspaceIdentity
            ? await this.options.provider.readWorkspaceIdentity(workspace.path)
            : null;
          let companionInventoryStatus: "PASS" | "PARTIAL" | "FAIL_CLOSED" | undefined;
          let companionInventory: GoalGitCustodyObservationV2CompanionInventory | undefined;
          if (bindingInput.writerLeaseScope && bindingInput.goalId) {
            const scope = bindingInput.writerLeaseScope;
            const authorityReadback = initialAuthorityReadback;
            const admittedLease = authorityReadback?.custody.lease;
            const leaseMatches = authorityReadback !== undefined
              && authorityReadback.custody.writerAuthority === "ACTIVE"
              && admittedLease?.status === "ACTIVE"
              && admittedLease.leaseId === scope.leaseId
              && admittedLease.leaseId === bindingInput.execution.leaseId
              && admittedLease.epoch === bindingInput.execution.epoch
              && admittedLease.fencingToken === bindingInput.execution.fencingToken
              && scope.executionRunId === bindingInput.execution.executionRunId
              && scope.repositoryBindingId === bindingInput.repositoryBindingId
              && scope.expectedHead.toLowerCase() === bindingInput.execution.expectedHead.toLowerCase()
              && scope.expectedHead.toLowerCase() === terminalHead.toLowerCase();
            if (!leaseMatches) {
              companionInventoryStatus = "FAIL_CLOSED";
            } else {
              try {
                const inventoryRunner = this.options.worktreeInventory
                  ?? (() => new RepositoryWorktreeCustodyInventory(companionInventoryRunner()));
                const inventory = await inventoryRunner(workspace.canonicalPath).inspectV2({
                  repositoryPath: workspace.canonicalPath,
                  bindings: [{
                    worktreePath: workspace.path,
                    owner: "CURRENT_GOAL",
                    goalId: bindingInput.goalId,
                    goalState: "ACTIVE",
                    writerCustody: "ACTIVE",
                    expectedBranchRef: branchRef === null ? null
                      : branchRef.startsWith("refs/") ? branchRef : `refs/heads/${branchRef}`,
                    expectedHead: terminalHead,
                  } satisfies WorktreeCustodyBinding],
                });
                companionInventoryStatus = inventory.status;
                const projected = projectCompanionInventoryV2(inventory);
                if (projected) companionInventory = projected;
                else companionInventoryStatus = inventory.status === "FAIL_CLOSED" ? "FAIL_CLOSED" : "PARTIAL";
              } catch {
                companionInventoryStatus = "PARTIAL";
              }
            }
          }
          verifiedTerminalEvidence = {
            canonicalHead: terminalHead,
            changedPaths: [...changedPaths].sort(),
            ...(companionInventory ? { companionInventory } : {}),
            ...(companionInventoryStatus ? { companionInventoryStatus } : {}),
            workspaceObservation: {
              branchRef,
              worktreeStatusDigest,
              worktreeState: changedPaths.length > 0 ? "DIRTY" : "CLEAN",
              indexState,
              currentHead: terminalHead,
              workspaceIdentity,
            },
          };
        }
      } catch (error) {
        safeToDispose = false;
        runFailure = runFailure ? aggregateFailures(runFailure, error) : error;
      }
    }

    // Capture candidate bytes only after the exact terminal changed-path set
    // has passed HEAD, canonical overlap, and WriterLease scope validation.
    // This callback runs before terminal release or workspace disposal. Raw
    // bytes are never added to terminal evidence or a persisted terminal record.
    if (verifiedTerminalEvidence && verifiedTerminalEvidence.changedPaths.length > 0
      && onCandidateBytesSnapshot && runFailure === undefined) {
      let snapshot: CandidateBytesSnapshotV1 | undefined;
      try {
        if (!workspace || !bindingInput.writerLeaseScope) throw new Error("CANDIDATE_BYTES_SNAPSHOT_VERIFIED_SCOPE_REQUIRED");
        snapshot = await captureCandidateBytesSnapshotV1({
          repositoryPath: workspace.path,
          canonicalRepositoryPath: workspace.canonicalPath,
          binding: bindingInput as ManagedExecutionRunBinding & { writerLeaseScope: ManagedExecutionWriterLeaseScope },
          changedPaths: verifiedTerminalEvidence.changedPaths,
        });
        await onCandidateBytesSnapshot(snapshot);
        assertCandidateBytesSnapshotV1Integrity(snapshot);
        if (snapshot.jobId !== bindingInput.engineeringExecutionJobId
          || snapshot.executionRunId !== bindingInput.execution.executionRunId
          || snapshot.writerLeaseId !== bindingInput.execution.leaseId
          || snapshot.writerEpoch !== bindingInput.execution.epoch
          || snapshot.writerFencingToken !== bindingInput.execution.fencingToken
          || snapshot.baselineCommit !== bindingInput.execution.expectedHead
          || snapshot.changedPaths.length !== verifiedTerminalEvidence.changedPaths.length
          || snapshot.changedPaths.some((path, index) => path !== verifiedTerminalEvidence!.changedPaths[index])) {
          throw new Error("CANDIDATE_BYTES_SNAPSHOT_BINDING_MISMATCH");
        }
      } catch (error) {
        safeToDispose = false;
        runFailure = runFailure ? aggregateFailures(runFailure, error) : error;
      } finally {
        if (snapshot) clearCandidateBytesSnapshotV1(snapshot);
      }
    }

    // Consumers such as terminal WriterLease release receive evidence only
    // after HEAD stability, canonical-repository non-overlap, and exact
    // post-run lease-scope checks have all succeeded.
    if (verifiedTerminalEvidence && onWriterLeaseScopeVerified && runFailure === undefined) {
      try {
        await onWriterLeaseScopeVerified(verifiedTerminalEvidence);
        if (recoveryStore && recoveryRecord && recoveryRecord.phase === "TURN_FINISHED_AWAITING_CLOUD") {
          recoveryRecord = await recoveryStore.write({
            ...recoveryRecord,
            revision: recoveryRecord.revision + 1,
            phase: "TERMINAL",
            updatedAt: new Date().toISOString(),
          });
        }
      } catch (error) {
        safeToDispose = false;
        runFailure = error;
      }
    }

    if (workspace && safeToDispose) {
      try {
        await this.options.provider.dispose(workspace);
      } catch (error) {
        disposalFailure = error;
      }
    }
    if (canonicalKey) activeCanonicalWriters.delete(canonicalKey);
    this.workspace = undefined;
    this.busy = false;
    if (releaseWriterLock) {
      try { await releaseWriterLock(); } catch (error) {
        disposalFailure = disposalFailure ? aggregateFailures(disposalFailure, error) : error;
      }
    }

    if (runFailure && disposalFailure) throw aggregateFailures(runFailure, disposalFailure);
    if (runFailure) throw runFailure;
    if (disposalFailure) throw disposalFailure;
    return result;
  }
}
