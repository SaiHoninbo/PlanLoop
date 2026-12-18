import {
  bindThread,
  bindTurn,
  clearTurn,
  createExecutionBinding,
  assertBindingIntegrity,
  type AuthorityLeaseSnapshot,
  type CodexExecutionBinding,
  type CodexExecutionBindingInput,
  type RepositoryReadback,
} from "./executionBinding.js";
import {
  type CodexExecutionAdmission,
  type InterruptAdmissionRequest,
  type ReplacementAdmissionRequest,
  type TerminalReleaseEvidence,
  type TurnAdmissionRequest,
} from "./admission.js";
import { CodexAppServerExitError, type CodexAppServerTransport, type JsonRpcMessage } from "./codexAppServerProcess.js";
import { validateExecutorProcessIdentityV1, type ExecutorEvidencePolicyV1, type ExecutorProcessIdentityV1 } from "./orphanDispositionEvidence.js";
import type {
  ExecutionRunRecoveryPendingTerminalProofV1,
  ExecutionRunRecoveryRecordV1,
  FileExecutionRunRecoveryStoreV1,
} from "./executionRunRecoveryStore.js";
import { computeWriterLeaseDigest, type ExecutionCommandObservationBatchV1, type WriterLease } from "@planloop/shared-contracts";
import { CommandCompletionObservationV1 } from "./commandCompletionObservationV1.js";
import { hasExactLocalExecutorProcessIdentityV1 } from "./localProcessRecoverySafety.js";

export type CompanionHostState = "IDLE" | "RUNNING" | "FENCED" | "TERMINAL" | "NOT_PROVEN";
export type TurnTerminalStatus = "completed" | "interrupted" | "failed" | "cancelled";

export interface CodexExecutionHostOptions {
  binding: CodexExecutionBindingInput;
  /** Exact persisted Thread ID, supplied only after owner/Run/Lease/workspace recovery readback. */
  resumeThreadId?: string;
  executionRecovery?: {
    readonly store: FileExecutionRunRecoveryStoreV1;
    readonly record: ExecutionRunRecoveryRecordV1;
  };
  repository: RepositoryReadback;
  lease: AuthorityLeaseSnapshot;
  transport: CodexAppServerTransport;
  admission: CodexExecutionAdmission;
  repositoryPath: string;
  /** Production-managed runs must provide an isolated workspace proof. */
  isolatedWorkspace?: { path: string; baselineHead: string; canonicalPath?: string };
  requireIsolatedWorkspace?: boolean;
  /** Explicit compatibility mode. UNAVAILABLE permits legacy execution but never orphan eligibility. */
  executorEvidencePolicy?: ExecutorEvidencePolicyV1;
  /** Optional local receipt clock. Errors only discard observation metadata. */
  commandObservationNow?: () => number;
}

export interface TurnTerminalProof {
  threadId: string;
  turnId: string;
  status: TurnTerminalStatus;
  /** Bounded counts from completed commandExecution items only; no output is retained. */
  testSummary?: string;
  buildSummary?: string;
  /** Exact command receipts only. They cannot qualify TEST evidence. */
  commandObservations?: ExecutionCommandObservationBatchV1;
  /** Present only after the managed lifecycle's post-run WriterLease check. */
  terminalEvidence?: TerminalReleaseEvidence;
  /** Binds a locally persisted candidate snapshot to the terminal release. */
  candidateContentDigest?: string;
}

function recoveryTerminalProof(proof: TurnTerminalProof): ExecutionRunRecoveryPendingTerminalProofV1 {
  const evidence = proof.terminalEvidence;
  if (!evidence) throw new Error("EXECUTION_RUN_RECOVERY_TERMINAL_EVIDENCE_REQUIRED");
  return {
    threadId: proof.threadId,
    turnId: proof.turnId,
    status: proof.status,
    testSummary: proof.testSummary ?? null,
    buildSummary: proof.buildSummary ?? null,
    candidateContentDigest: proof.candidateContentDigest ?? null,
    terminalEvidence: {
      canonicalHead: evidence.canonicalHead,
      changedPaths: [...evidence.changedPaths].sort(),
      workspaceObservation: {
        branchRef: evidence.workspaceObservation.branchRef,
        worktreeStatusDigest: evidence.workspaceObservation.worktreeStatusDigest,
        worktreeState: evidence.workspaceObservation.worktreeState,
        indexState: evidence.workspaceObservation.indexState,
        currentHead: evidence.workspaceObservation.currentHead,
        workspaceIdentity: evidence.workspaceObservation.workspaceIdentity
          ? { ...evidence.workspaceObservation.workspaceIdentity }
          : null,
      },
      ...(evidence.companionInventory ? { companionInventory: evidence.companionInventory } : {}),
      ...(evidence.companionInventoryStatus ? { companionInventoryStatus: evidence.companionInventoryStatus } : {}),
    },
  };
}

interface CommandSummaryCounts {
  total: number;
  succeeded: number;
  failed: number;
  unknown: number;
  truncated: boolean;
}

interface TurnVerificationSummaryCounts {
  test: CommandSummaryCounts;
  build: CommandSummaryCounts;
}

const MAX_VERIFICATION_COMMANDS_PER_TURN = 64;

function emptyCommandSummaryCounts(): CommandSummaryCounts {
  return { total: 0, succeeded: 0, failed: 0, unknown: 0, truncated: false };
}

function verificationCategories(itemValue: unknown): Array<"test" | "build"> {
  if (!itemValue || typeof itemValue !== "object" || Array.isArray(itemValue)) return [];
  const item = itemValue as Record<string, unknown>;
  if (item.type !== "commandExecution") return [];
  const command = Array.isArray(item.command)
    ? item.command.filter((part): part is string => typeof part === "string").join(" ")
    : typeof item.command === "string" ? item.command : "";
  if (!command || command.length > 8_192) return [];
  const normalized = command.toLowerCase();
  const categories: Array<"test" | "build"> = [];
  if (/(?:^|[\s;&|])(?:swift\s+test|cargo\s+test|go\s+test|pytest|vitest|jest|mocha|playwright\s+test|xcodebuild\b[^\n]*\btest\b|(?:npm|pnpm|yarn|bun)\s+(?:run\s+)?test(?::[\w-]+)?|make\s+(?:[^\n]*\s)?test)(?:\s|$|[;&|])/u.test(normalized)) categories.push("test");
  if (/(?:^|[\s;&|])(?:swift\s+build|cargo\s+build|go\s+build|tsc|vite\s+build|next\s+build|cmake\s+--build|xcodebuild\b[^\n]*\bbuild\b|(?:npm|pnpm|yarn|bun)\s+(?:run\s+)?build|make\s+(?:[^\n]*\s)?build)(?:\s|$|[;&|])/u.test(normalized)) categories.push("build");
  return categories;
}

function formatCommandSummary(kind: "test" | "build", counts: CommandSummaryCounts): string | undefined {
  if (counts.total === 0) return undefined;
  const observed = counts.truncated ? `at least ${counts.total}` : `${counts.total}`;
  return `Observed ${observed} ${kind} command completion(s): ${counts.succeeded} exit 0, ${counts.failed} non-zero or failed, ${counts.unknown} without an exit code.`;
}

export interface ReplacementProofInput {
  previousTerminal: boolean;
  freshRepository: RepositoryReadback;
  previousFencingToken: number;
  replacement: CodexExecutionBindingInput;
  replacementLease: AuthorityLeaseSnapshot;
}

function nestedTurnId(result: JsonRpcMessage): string {
  const turn = result.turn;
  const turnId = turn && typeof turn === "object" ? (turn as Record<string, unknown>).id : result.turnId;
  if (typeof turnId !== "string" || !turnId) throw new Error("Codex app-server returned no turn id.");
  return turnId;
}

function nestedThreadId(result: JsonRpcMessage): string {
  const thread = result.thread;
  const threadId = thread && typeof thread === "object" ? (thread as Record<string, unknown>).id : result.threadId;
  if (typeof threadId !== "string" || !threadId) throw new Error("Codex app-server returned no thread id.");
  return threadId;
}

function terminalFrom(message: JsonRpcMessage, expectedThreadId: string, expectedTurnId: string): TurnTerminalProof | undefined {
  if (message.method !== "turn/completed") return undefined;
  const params = message.params;
  if (!params || typeof params !== "object") return undefined;
  const p = params as Record<string, unknown>;
  if (p.threadId !== expectedThreadId) return undefined;
  const turn = p.turn;
  const turnRecord = turn && typeof turn === "object" ? turn as Record<string, unknown> : p;
  if (turnRecord.id !== expectedTurnId) return undefined;
  const status = turnRecord.status;
  if (status !== "completed" && status !== "interrupted" && status !== "failed" && status !== "cancelled") return undefined;
  return { threadId: expectedThreadId, turnId: expectedTurnId, status };
}

export class CodexExecutionHost {
  private binding: CodexExecutionBinding;
  private recoveryRecord?: ExecutionRunRecoveryRecordV1;
  private recoveredTerminalProof?: TurnTerminalProof;
  private state: CompanionHostState = "IDLE";
  private executorEvidenceStatus: "NOT_PROVEN" | "STARTING" | "IDENTITY_RECORDED" = "NOT_PROVEN";
  private readonly executorEvidenceReasonCode: string;
  private activeTurnTerminal?: Promise<TurnTerminalProof>;
  private resolveTerminal?: (proof: TurnTerminalProof) => void;
  private rejectTerminal?: (error: Error) => void;
  private terminalBinding?: CodexExecutionBinding;
  private interruptIssued = false;
  private readonly earlyTerminalProofs = new Map<string, TurnTerminalProof>();
  private readonly verificationByTurnId = new Map<string, TurnVerificationSummaryCounts>();
  private readonly commandObservationsByTurnId = new Map<string, CommandCompletionObservationV1>();
  private startingTurn = false;
  private readonly removeNotification: () => void;
  private readonly removeExit: () => void;
  private leaseExpiryTimer?: ReturnType<typeof setTimeout>;
  private leaseExpiryAtMilliseconds?: number;

  constructor(private readonly options: CodexExecutionHostOptions) {
    if (options.requireIsolatedWorkspace && !options.isolatedWorkspace) throw new Error("ISOLATED_WORKSPACE_REQUIRED: a managed run must provide an isolated workspace proof.");
    if (options.isolatedWorkspace) {
      if (options.repositoryPath !== options.isolatedWorkspace.path) throw new Error("ISOLATED_WORKSPACE_REQUIRED: app-server cwd does not match the admitted workspace.");
      if (options.isolatedWorkspace.canonicalPath && options.repositoryPath === options.isolatedWorkspace.canonicalPath) throw new Error("ISOLATED_WORKSPACE_REQUIRED: canonical repository cannot be an execution cwd.");
      if (options.isolatedWorkspace.baselineHead !== options.binding.expectedHead) throw new Error("ISOLATED_WORKSPACE_REQUIRED: workspace baseline HEAD does not match the execution binding.");
    }
    const evidencePolicy = options.executorEvidencePolicy ?? { mode: "UNAVAILABLE" as const, reasonCode: "LEGACY_CALLER" as const };
    if (evidencePolicy.mode !== "CAPTURE_REQUIRED" && evidencePolicy.mode !== "UNAVAILABLE") {
      throw new Error("EXECUTOR_EVIDENCE_POLICY_INVALID");
    }
    this.executorEvidenceReasonCode = evidencePolicy.mode === "UNAVAILABLE" ? evidencePolicy.reasonCode : "";
    if (options.lease.expiresAt !== undefined) {
      const expiry = Date.parse(options.lease.expiresAt);
      if (!Number.isFinite(expiry)) throw new Error("WRITER_LEASE_EXPIRY_INVALID");
      this.leaseExpiryAtMilliseconds = expiry;
    }
    if (options.executionRecovery) {
      this.recoveryRecord = options.executionRecovery.record;
      if (this.recoveryRecord.identity.executionRunId !== options.binding.executionRunId
        || this.recoveryRecord.identity.leaseId !== options.binding.leaseId
        || this.recoveryRecord.identity.repositoryBindingId !== options.binding.repositoryBindingId
        || this.recoveryRecord.identity.expectedHead !== options.binding.expectedHead
        || (options.resumeThreadId ?? null) !== this.recoveryRecord.threadId) {
        throw new Error("EXECUTION_RUN_RECOVERY_HOST_BINDING_MISMATCH");
      }
    }
    this.binding = createExecutionBinding(options.binding);
    this.removeNotification = options.transport.onNotification(message => this.onNotification(message));
    this.removeExit = options.transport.onExit((code, signal) => this.onExit(code, signal));
  }

  get currentBinding(): CodexExecutionBinding { return this.binding; }
  get currentState(): CompanionHostState { return this.state; }
  get currentRecoveredTerminalProof(): TurnTerminalProof | undefined { return this.recoveredTerminalProof; }
  get currentExecutorEvidenceStatus(): "NOT_PROVEN" | "STARTING" | "IDENTITY_RECORDED" { return this.executorEvidenceStatus; }
  get currentExecutorEvidenceReasonCode(): string { return this.executorEvidenceReasonCode; }
  /** Exposes the injected admission port for bounded orchestration only. */
  get admission(): CodexExecutionAdmission { return this.options.admission; }

  /** Applies a Cloud-confirmed monotonic renewal to this live Run only. */
  updateWriterLease(lease: WriterLease): boolean {
    if (this.state === "FENCED" || this.state === "TERMINAL" || this.state === "NOT_PROVEN") {
      throw new Error("WRITER_LEASE_RENEWAL_HOST_NOT_ACTIVE");
    }
    if (lease.leaseId !== this.binding.leaseId || lease.executionRunId !== this.binding.executionRunId
      || lease.repositoryBindingId !== this.binding.repositoryBindingId || lease.expectedHead !== this.binding.expectedHead
      || lease.epoch !== this.binding.epoch || lease.fencingToken !== this.binding.fencingToken) {
      throw new Error("WRITER_LEASE_RENEWAL_BINDING_MISMATCH");
    }
    const now = Date.now();
    const previousExpiry = this.leaseExpiryMilliseconds();
    const nextExpiry = Date.parse(lease.expiresAt);
    const nextRenewBy = Date.parse(lease.renewBy);
    if (previousExpiry === undefined || previousExpiry <= now || !Number.isFinite(nextExpiry) || !Number.isFinite(nextRenewBy)
      || nextExpiry <= previousExpiry || nextExpiry <= now || nextRenewBy <= now || nextRenewBy > nextExpiry) {
      throw new Error("WRITER_LEASE_RENEWAL_NOT_MONOTONIC");
    }
    this.leaseExpiryAtMilliseconds = nextExpiry;
    this.options.lease = {
      ...this.options.lease,
      status: "ACTIVE",
      expiresAt: lease.expiresAt,
      leaseDigest: computeWriterLeaseDigest(lease),
    };
    this.scheduleLeaseExpiryInterrupt();
    return true;
  }

  async start(): Promise<CodexExecutionBinding> {
    assertBindingIntegrity(this.binding);
    if (this.options.resumeThreadId !== undefined
      && (typeof this.options.resumeThreadId !== "string" || this.options.resumeThreadId.trim() === "")) {
      throw new Error("EXECUTION_THREAD_RESUME_ID_INVALID");
    }
    if (this.options.resumeThreadId !== undefined && this.binding.threadId !== undefined
      && this.options.resumeThreadId !== this.binding.threadId) {
      throw new Error("EXECUTION_THREAD_RESUME_BINDING_MISMATCH");
    }
    const admission: TurnAdmissionRequest = { binding: this.binding, repository: this.options.repository, lease: this.options.lease };
    await this.options.admission.admitTurnStart(admission);
    const evidencePolicy = this.options.executorEvidencePolicy ?? { mode: "UNAVAILABLE" as const, reasonCode: "LEGACY_CALLER" as const };
    try {
      if (this.options.executionRecovery && this.recoveryRecord) {
        this.recoveryRecord = await this.options.executionRecovery.store.write({
          ...this.recoveryRecord,
          revision: this.recoveryRecord.revision + 1,
          phase: "PROCESS_STARTING",
          updatedAt: new Date().toISOString(),
        });
      }
      // Persist the STARTING marker before creating the child process. If the
      // companion crashes after spawn but before a process identity is saved,
      // PROCESS_STARTING remains explicit and recovery must fail closed.
      if (evidencePolicy.mode === "CAPTURE_REQUIRED") {
        this.executorEvidenceStatus = "STARTING";
        await evidencePolicy.capture.recordStarting();
      } else {
        this.executorEvidenceStatus = "NOT_PROVEN";
      }
      let processIdentity: ExecutorProcessIdentityV1 | null = null;
      let localProcess: Awaited<ReturnType<NonNullable<CodexAppServerTransport["readLocalExecutorProcessIdentity"]>>> = null;
      let processCheckpointed = false;
      const checkpointSpawnedProcess = async (): Promise<void> => {
        if (processCheckpointed) return;
        processIdentity = await this.options.transport.readExecutorProcessIdentity?.() ?? null;
        localProcess = await this.options.transport.readLocalExecutorProcessIdentity?.() ?? null;
        if (this.options.executionRecovery && !hasExactLocalExecutorProcessIdentityV1(localProcess)) {
          throw new Error("EXECUTION_RUN_RECOVERY_LOCAL_PROCESS_IDENTITY_NOT_PROVEN");
        }
        if (this.options.executionRecovery && this.recoveryRecord) {
          this.recoveryRecord = await this.options.executionRecovery.store.write({
            ...this.recoveryRecord,
            revision: this.recoveryRecord.revision + 1,
            phase: "PROCESS_STARTING",
            process: processIdentity,
            localProcess,
            updatedAt: new Date().toISOString(),
          });
        }
        if (evidencePolicy.mode === "CAPTURE_REQUIRED") {
          if (!processIdentity) throw new Error("EXECUTOR_PROCESS_IDENTITY_NOT_PROVEN");
          validateExecutorProcessIdentityV1(processIdentity);
          await evidencePolicy.capture.recordProcessIdentity(processIdentity);
          this.executorEvidenceStatus = "IDENTITY_RECORDED";
        }
        processCheckpointed = true;
      };
      await this.options.transport.start?.(checkpointSpawnedProcess);
      // Legacy/test transports may not expose a spawn hook. Keep their path
      // fail-closed, while the production transport checkpoints before init.
      if (!processCheckpointed) await checkpointSpawnedProcess();
      const threadId = this.options.resumeThreadId ?? this.binding.threadId;
      let result: JsonRpcMessage;
      if (threadId) {
        this.binding = bindThread(this.binding, threadId);
        this.startingTurn = true;
        try {
          result = await this.options.transport.request("thread/resume", { threadId, cwd: this.options.repositoryPath, excludeTurns: false });
        } finally {
          this.startingTurn = false;
        }
      } else {
        result = await this.options.transport.request("thread/start", { cwd: this.options.repositoryPath, ephemeral: false });
      }
      const returnedThreadId = nestedThreadId(result);
      if (threadId && returnedThreadId !== threadId) throw new Error("EXECUTION_THREAD_RESUME_RESULT_MISMATCH");
      this.binding = bindThread(this.binding, returnedThreadId);
      if (threadId && this.recoveryRecord) await this.reconcileResumedThread(result, returnedThreadId);
      if (this.options.executionRecovery && this.recoveryRecord) {
        const phase = threadId ? this.recoveryRecord.phase : "THREAD_STARTING" as const;
        this.recoveryRecord = await this.options.executionRecovery.store.write({
          ...this.recoveryRecord,
          revision: this.recoveryRecord.revision + 1,
          phase: this.recoveredTerminalProof ? "TURN_FINISHED_AWAITING_CLOUD" : phase,
          threadId: returnedThreadId,
          ...(this.recoveredTerminalProof ? { turnId: this.recoveredTerminalProof.turnId } : {}),
          process: processIdentity,
          localProcess,
          updatedAt: new Date().toISOString(),
        });
      }
      return this.binding;
    } catch (error) {
      if (this.executorEvidenceStatus === "STARTING") this.executorEvidenceStatus = "NOT_PROVEN";
      try {
        if (this.options.transport.shutdown) await this.options.transport.shutdown();
        else this.options.transport.close();
      } catch (shutdownError) {
        throw new AggregateError([error, shutdownError], `EXECUTION_START_FAILED_AND_PROCESS_TERMINATION_NOT_PROVEN: ${error instanceof Error ? error.message : String(error)}`);
      }
      throw error;
    }
  }

  private async reconcileResumedThread(result: JsonRpcMessage, expectedThreadId: string): Promise<void> {
    const thread = result.thread && typeof result.thread === "object" && !Array.isArray(result.thread)
      ? result.thread as Record<string, unknown>
      : null;
    if (!thread || thread.id !== expectedThreadId || !Array.isArray(thread.turns)) {
      throw new Error("EXECUTION_THREAD_RESUME_READBACK_NOT_PROVEN");
    }
    const statusValue = thread.status;
    const threadStatus = typeof statusValue === "string"
      ? statusValue
      : statusValue && typeof statusValue === "object" && !Array.isArray(statusValue)
        ? (statusValue as Record<string, unknown>).type
        : null;
    const turns = thread.turns.filter((value): value is Record<string, unknown> => Boolean(value) && typeof value === "object" && !Array.isArray(value));
    const lastTurn = turns.at(-1);
    const originPhase = this.recoveryRecord?.recoveryOriginPhase ?? this.recoveryRecord?.phase;
    const priorTurnId = this.recoveryRecord?.turnId ?? null;
    if (priorTurnId && lastTurn?.id !== priorTurnId) throw new Error("EXECUTION_THREAD_RESUME_TURN_MISMATCH");
    const pendingTerminalProof = this.recoveryRecord?.pendingTerminalProof ?? null;
    if (pendingTerminalProof && (!lastTurn || lastTurn.id !== pendingTerminalProof.turnId
        || lastTurn.status !== pendingTerminalProof.status
        || pendingTerminalProof.threadId !== expectedThreadId)) {
      throw new Error("EXECUTION_THREAD_RESUME_PENDING_TERMINAL_PROOF_MISMATCH");
    }

    if (threadStatus === "active") {
      if (!lastTurn || lastTurn.status !== "inProgress" || typeof lastTurn.id !== "string") {
        throw new Error("EXECUTION_THREAD_RESUME_ACTIVE_TURN_NOT_PROVEN");
      }
      this.binding = bindTurn(this.binding, lastTurn.id);
      this.state = "RUNNING";
      this.activeTurnTerminal = new Promise<TurnTerminalProof>((resolve, reject) => {
        this.resolveTerminal = resolve;
        this.rejectTerminal = reject;
      });
      this.interruptIssued = false;
      const earlyProof = this.earlyTerminalProofs.get(lastTurn.id);
      if (earlyProof) {
        this.earlyTerminalProofs.delete(lastTurn.id);
        queueMicrotask(() => this.completeTurn(earlyProof));
      }
      if (this.options.executionRecovery && this.recoveryRecord) {
        this.recoveryRecord = await this.options.executionRecovery.store.write({
          ...this.recoveryRecord,
          revision: this.recoveryRecord.revision + 1,
          phase: "TURN_ACTIVE",
          threadId: expectedThreadId,
          turnId: lastTurn.id,
          updatedAt: new Date().toISOString(),
        });
      }
      return;
    }
    if (threadStatus !== "idle") throw new Error("EXECUTION_THREAD_RESUME_THREAD_STATE_NOT_READY");

    if (!lastTurn) {
      if (originPhase === "THREAD_BOUND" || originPhase === "TURN_STARTING") return;
      throw new Error("EXECUTION_THREAD_RESUME_TURN_HISTORY_MISSING");
    }
    if (lastTurn.status === "inProgress") throw new Error("EXECUTION_THREAD_RESUME_TURN_STATE_AMBIGUOUS");
    if (["completed", "interrupted", "failed", "cancelled"].includes(String(lastTurn.status))
      && typeof lastTurn.id === "string") {
      this.earlyTerminalProofs.delete(lastTurn.id);
      if (lastTurn.status === "completed" || this.recoveryRecord?.phase === "TURN_FINISHED_AWAITING_CLOUD"
        || originPhase === "TURN_FINISHED_AWAITING_CLOUD") {
        this.recoveredTerminalProof = pendingTerminalProof
          ? {
            threadId: pendingTerminalProof.threadId,
            turnId: pendingTerminalProof.turnId,
            status: pendingTerminalProof.status,
            ...(pendingTerminalProof.testSummary ? { testSummary: pendingTerminalProof.testSummary } : {}),
            ...(pendingTerminalProof.buildSummary ? { buildSummary: pendingTerminalProof.buildSummary } : {}),
            terminalEvidence: pendingTerminalProof.terminalEvidence,
            ...(pendingTerminalProof.candidateContentDigest ? { candidateContentDigest: pendingTerminalProof.candidateContentDigest } : {}),
          }
          : {
            threadId: expectedThreadId,
            turnId: lastTurn.id,
            status: lastTurn.status as TurnTerminalStatus,
          };
        this.binding = bindTurn(this.binding, lastTurn.id);
        this.state = "TERMINAL";
        this.terminalBinding = this.binding;
        if (this.options.executionRecovery && this.recoveryRecord) {
          this.recoveryRecord = await this.options.executionRecovery.store.write({
            ...this.recoveryRecord,
            revision: this.recoveryRecord.revision + 1,
            phase: "TURN_FINISHED_AWAITING_CLOUD",
            threadId: expectedThreadId,
            turnId: lastTurn.id,
            updatedAt: new Date().toISOString(),
          });
        }
      } else if (lastTurn.status === "interrupted" || lastTurn.status === "failed" || lastTurn.status === "cancelled") {
        if (this.options.executionRecovery && this.recoveryRecord) {
          this.recoveryRecord = await this.options.executionRecovery.store.write({
            ...this.recoveryRecord,
            revision: this.recoveryRecord.revision + 1,
            phase: "TURN_INTERRUPTED",
            threadId: expectedThreadId,
            turnId: lastTurn.id,
            updatedAt: new Date().toISOString(),
          });
        }
      }
      return;
    }
    throw new Error("EXECUTION_THREAD_RESUME_TURN_STATUS_NOT_PROVEN");
  }

  async startTurn(input: Array<Record<string, unknown>>): Promise<string> {
    if (this.state !== "IDLE") throw new Error(`TURN_START_DENIED: host state is ${this.state}.`);
    if (!this.binding.threadId) throw new Error("TURN_START_DENIED: thread has not been admitted.");
    const leaseExpiresAt = this.leaseExpiryMilliseconds();
    if (leaseExpiresAt !== undefined && leaseExpiresAt <= Date.now()) {
      this.fenceAdmission();
      this.state = "FENCED";
      throw new Error("WRITER_LEASE_EXPIRED_TURN_START_BLOCKED");
    }
    const admission: TurnAdmissionRequest = { binding: this.binding, repository: this.options.repository, lease: this.options.lease };
    await this.options.admission.admitTurnStart(admission);
    if (this.options.executionRecovery && this.recoveryRecord) {
      this.recoveryRecord = await this.options.executionRecovery.store.write({
        ...this.recoveryRecord,
        revision: this.recoveryRecord.revision + 1,
        phase: "TURN_STARTING",
        turnId: null,
        updatedAt: new Date().toISOString(),
      });
    }
    // Admission and checkpoint persistence can both await external work. The
    // lease that was valid before those awaits may have expired before we send
    // the actual turn/start request, so re-check the live (renewal-aware)
    // deadline at the dispatch boundary.
    const preDispatchLeaseExpiry = this.leaseExpiryMilliseconds();
    if (preDispatchLeaseExpiry !== undefined && preDispatchLeaseExpiry <= Date.now()) {
      this.fenceAdmission();
      this.state = "FENCED";
      throw new Error("WRITER_LEASE_EXPIRED_TURN_START_BLOCKED");
    }
    this.verificationByTurnId.clear();
    this.commandObservationsByTurnId.clear();
    this.startingTurn = true;
    this.scheduleLeaseExpiryInterrupt();
    const immediateLeaseExpiry = this.leaseExpiryMilliseconds();
    if (immediateLeaseExpiry !== undefined && immediateLeaseExpiry <= Date.now()) {
      this.clearLeaseExpiryTimer();
      this.startingTurn = false;
      this.fenceAdmission();
      this.state = "FENCED";
      throw new Error("WRITER_LEASE_EXPIRED_TURN_START_BLOCKED");
    }
    let result: JsonRpcMessage;
    try {
      result = await this.options.transport.request("turn/start", { threadId: this.binding.threadId, input });
    } catch (error) {
      this.clearLeaseExpiryTimer();
      // The request may have reached the app-server even when its response is
      // lost or timed out. Do not leave an untracked Host IDLE/retryable turn.
      this.fenceAdmission();
      this.state = "NOT_PROVEN";
      await this.shutdownExpiredChild();
      throw new Error("TURN_START_RESULT_NOT_PROVEN", { cause: error });
    } finally {
      this.startingTurn = false;
    }
    if (this.currentState === "NOT_PROVEN") throw new Error("WRITER_LEASE_EXPIRY_INTERRUPT_NOT_PROVEN");
    // A Cloud-confirmed renewal may have advanced this exact lease while the
    // app-server turn/start request was pending. Re-read the live timer rather
    // than fencing from the pre-request expiry snapshot.
    const currentLeaseExpiresAt = this.leaseExpiryMilliseconds();
    if (currentLeaseExpiresAt !== undefined && currentLeaseExpiresAt <= Date.now()) {
      this.clearLeaseExpiryTimer();
      this.fenceAdmission();
      this.state = "NOT_PROVEN";
      await this.shutdownExpiredChild();
      throw new Error("WRITER_LEASE_EXPIRED_TURN_START_BLOCKED");
    }
    try {
      this.binding = bindTurn(this.binding, nestedTurnId(result));
    } catch (error) {
      // A successful RPC envelope without a usable Turn ID is still
      // ambiguous: the app-server may already be executing that Turn. Do not
      // leave this Host IDLE/retryable or let an unbound child outlive lease
      // expiry.
      this.clearLeaseExpiryTimer();
      this.fenceAdmission();
      this.state = "NOT_PROVEN";
      await this.shutdownExpiredChild();
      throw new Error("TURN_START_RESULT_NOT_PROVEN", { cause: error });
    }
    this.state = "RUNNING";
    this.interruptIssued = false;
    this.activeTurnTerminal = new Promise<TurnTerminalProof>((resolve, reject) => { this.resolveTerminal = resolve; this.rejectTerminal = reject; });
    if (this.options.executionRecovery && this.recoveryRecord) {
      this.recoveryRecord = await this.options.executionRecovery.store.write({
        ...this.recoveryRecord,
        revision: this.recoveryRecord.revision + 1,
        phase: "TURN_ACTIVE",
        turnId: this.binding.activeTurnId!,
        updatedAt: new Date().toISOString(),
      });
    }
    const earlyProof = this.earlyTerminalProofs.get(this.binding.activeTurnId!);
    if (earlyProof) {
      this.earlyTerminalProofs.delete(this.binding.activeTurnId!);
      queueMicrotask(() => this.completeTurn(earlyProof));
    }
    return this.binding.activeTurnId!;
  }

  async fenceAndInterrupt(): Promise<TurnTerminalProof | undefined> {
    if (this.state === "TERMINAL" || this.state === "NOT_PROVEN") return undefined;
    if (this.state === "IDLE") { this.state = "FENCED"; this.fenceAdmission(); return undefined; }
    this.fenceAdmission();
    const threadId = this.binding.threadId;
    const turnId = this.binding.activeTurnId;
    if (!threadId || !turnId || this.interruptIssued) return this.activeTurnTerminal ? this.activeTurnTerminal : undefined;
    this.interruptIssued = true;
    const lease: AuthorityLeaseSnapshot = { ...this.options.lease, status: "FENCED" };
    const request: InterruptAdmissionRequest = { binding: this.binding, lease };
    await this.options.admission.admitInterrupt(request);
    await this.options.transport.request("turn/interrupt", { threadId, turnId });
    return this.activeTurnTerminal;
  }

  async waitForTerminal(timeoutMs = 20_000): Promise<TurnTerminalProof> {
    if (!this.activeTurnTerminal) throw new Error("No active turn is bound.");
    let timeout: ReturnType<typeof setTimeout> | undefined;
    let proof: TurnTerminalProof;
    try {
      proof = await Promise.race([
        this.activeTurnTerminal,
        new Promise<TurnTerminalProof>((_, reject) => {
          timeout = setTimeout(() => reject(new Error("TURN_TERMINAL_TIMEOUT")), timeoutMs);
        }),
      ]);
    } finally {
      if (timeout !== undefined) clearTimeout(timeout);
    }
    if (this.options.executionRecovery && this.recoveryRecord) {
      this.recoveryRecord = await this.options.executionRecovery.store.write({
        ...this.recoveryRecord,
        revision: this.recoveryRecord.revision + 1,
        phase: "TURN_FINISHED_AWAITING_CLOUD",
        turnId: proof.turnId,
        updatedAt: new Date().toISOString(),
      });
    }
    return proof;
  }

  async recordTerminalAfterTurn(proof?: TurnTerminalProof): Promise<void> {
    if (this.state !== "TERMINAL" || !this.terminalBinding) throw new Error("WRITER_TERMINAL_RECORD_BLOCKED: terminal proof is not established.");
    const leaseExpiresAt = this.leaseExpiryMilliseconds();
    if (leaseExpiresAt !== undefined && leaseExpiresAt <= Date.now()) {
      this.fenceAdmission();
      throw new Error("WRITER_LEASE_EXPIRED_TERMINAL_RECORD_BLOCKED");
    }
    const terminalProof = proof;
    if (!terminalProof || terminalProof.threadId !== this.terminalBinding.threadId || terminalProof.turnId !== this.terminalBinding.activeTurnId || !["completed", "interrupted", "failed", "cancelled"].includes(terminalProof.status)) {
      throw new Error("WRITER_TERMINAL_RECORD_BLOCKED: terminal proof does not exactly match the bound terminal turn.");
    }
    if (!this.options.admission.recordTerminalAfterTurn) {
      if (this.options.requireIsolatedWorkspace) throw new Error("WRITER_TERMINAL_RECORD_BLOCKED: authoritative terminal recording adapter is unavailable.");
      return;
    }
    if (this.options.executionRecovery && this.recoveryRecord) {
      const pendingTerminalProof = recoveryTerminalProof(terminalProof);
      this.recoveryRecord = await this.options.executionRecovery.store.write({
        ...this.recoveryRecord,
        revision: this.recoveryRecord.revision + 1,
        phase: "TURN_FINISHED_AWAITING_CLOUD",
        turnId: terminalProof.turnId,
        pendingTerminalProof,
        updatedAt: new Date().toISOString(),
      });
    }
    await this.options.admission.recordTerminalAfterTurn(this.terminalBinding, terminalProof);
    if (this.options.executionRecovery && this.recoveryRecord) {
      this.recoveryRecord = await this.options.executionRecovery.store.write({
        ...this.recoveryRecord,
        revision: this.recoveryRecord.revision + 1,
        phase: "TERMINAL",
        turnId: terminalProof.turnId,
        pendingTerminalProof: null,
        updatedAt: new Date().toISOString(),
      });
    }
  }

  async close(): Promise<void> {
    this.clearLeaseExpiryTimer();
    this.commandObservationsByTurnId.clear();
    this.removeNotification();
    this.removeExit();
    if (this.options.transport.shutdown) await this.options.transport.shutdown();
    else this.options.transport.close();
  }

  async assertReplacementAllowed(input: ReplacementProofInput): Promise<void> {
    const replacement = createExecutionBinding(input.replacement);
    const request: ReplacementAdmissionRequest = { previousTerminal: input.previousTerminal, freshRepository: input.freshRepository, previousFencingToken: input.previousFencingToken, replacement, replacementLease: input.replacementLease };
    await this.options.admission.admitReplacement(request);
  }

  private fenceAdmission(): void {
    const candidate = this.options.admission as unknown as { fence?: () => void };
    candidate.fence?.();
    if (this.state === "RUNNING") this.state = "FENCED";
  }

  private leaseExpiryMilliseconds(): number | undefined {
    if (this.leaseExpiryAtMilliseconds === undefined) return undefined;
    if (!Number.isFinite(this.leaseExpiryAtMilliseconds)) throw new Error("WRITER_LEASE_EXPIRY_INVALID");
    return this.leaseExpiryAtMilliseconds;
  }

  private clearLeaseExpiryTimer(): void {
    if (this.leaseExpiryTimer !== undefined) clearTimeout(this.leaseExpiryTimer);
    this.leaseExpiryTimer = undefined;
  }

  private scheduleLeaseExpiryInterrupt(): void {
    this.clearLeaseExpiryTimer();
    const expiresAt = this.leaseExpiryMilliseconds();
    if (expiresAt === undefined) return;
    const delay = Math.max(0, expiresAt - Date.now());
    this.leaseExpiryTimer = setTimeout(() => {
      this.leaseExpiryTimer = undefined;
      if (this.leaseExpiryMilliseconds() !== expiresAt || Date.now() < expiresAt) {
        this.scheduleLeaseExpiryInterrupt();
      } else {
        void this.interruptExpiredLease();
      }
    }, Math.min(delay, 2_147_483_647));
  }

  private async interruptExpiredLease(): Promise<void> {
    if (this.state === "TERMINAL" || this.state === "NOT_PROVEN") return;
    if (this.state === "IDLE" && !this.startingTurn) {
      this.fenceAdmission();
      this.state = "FENCED";
      return;
    }
    if (this.state === "FENCED" && !this.startingTurn && !this.binding.activeTurnId) return;
    this.fenceAdmission();
    let timeout: ReturnType<typeof setTimeout> | undefined;
    try {
      if (this.startingTurn) throw new Error("WRITER_LEASE_EXPIRED_DURING_TURN_START");
      await Promise.race([
        this.fenceAndInterrupt(),
        new Promise<never>((_, reject) => {
          timeout = setTimeout(() => reject(new Error("WRITER_LEASE_EXPIRY_INTERRUPT_TIMEOUT")), 5_000);
        }),
      ]);
    } catch {
      // Interrupt is a local, authority-reducing operation. If current
      // authority refuses it or no terminal arrives, stop the managed child
      // and keep custody NOT_PROVEN; never accept the stale terminal result.
      this.state = "NOT_PROVEN";
      this.activeTurnTerminal?.catch(() => undefined);
      this.rejectTerminal?.(new Error("WRITER_LEASE_EXPIRY_INTERRUPT_NOT_PROVEN"));
      this.resolveTerminal = undefined;
      this.rejectTerminal = undefined;
      await this.shutdownExpiredChild();
    } finally {
      if (timeout !== undefined) clearTimeout(timeout);
    }
  }

  private async shutdownExpiredChild(): Promise<void> {
    this.clearLeaseExpiryTimer();
    try {
      if (this.options.transport.shutdown) await this.options.transport.shutdown();
      else this.options.transport.close();
    } catch {
      // A failed local shutdown leaves terminal custody NOT_PROVEN.
    }
  }

  private onNotification(message: JsonRpcMessage): void {
    const params = message.params;
    if (!params || typeof params !== "object") return;
    const p = params as Record<string, unknown>;
    const threadId = typeof p.threadId === "string" ? p.threadId : undefined;
    if (!threadId) return;
    const expectedThreadId = this.binding.threadId;
    if (!expectedThreadId || threadId !== expectedThreadId) return;
    const activeTurnId = this.binding.activeTurnId;
    if (message.method === "item/completed") {
      const turnId = typeof p.turnId === "string" ? p.turnId : undefined;
      if (!turnId || (activeTurnId ? turnId !== activeTurnId : !this.startingTurn)) return;
      // This sidecar does not change admission, counts, turn state or terminal
      // recording. Incomplete observations must never become TEST authority.
      try {
        let observations = this.commandObservationsByTurnId.get(turnId);
        if (!observations && this.commandObservationsByTurnId.size < 1) {
          observations = new CommandCompletionObservationV1();
          this.commandObservationsByTurnId.set(turnId, observations);
        }
        observations?.observe(p.item, this.options.commandObservationNow ?? Date.now);
      } catch { /* Observation failures leave normal execution unchanged. */ }
      const categories = verificationCategories(p.item);
      if (categories.length === 0) return;
      let counts = this.verificationByTurnId.get(turnId);
      if (!counts) {
        if (this.verificationByTurnId.size >= 1) return;
        counts = { test: emptyCommandSummaryCounts(), build: emptyCommandSummaryCounts() };
        this.verificationByTurnId.set(turnId, counts);
      }
      const item = p.item as Record<string, unknown>;
      for (const category of categories) {
        const target = counts[category];
        if (target.total >= MAX_VERIFICATION_COMMANDS_PER_TURN) {
          target.truncated = true;
          continue;
        }
        target.total += 1;
        if (typeof item.exitCode === "number") {
          if (item.exitCode === 0) target.succeeded += 1;
          else target.failed += 1;
        } else if (item.status === "failed" || item.status === "declined") {
          target.failed += 1;
        } else {
          target.unknown += 1;
        }
      }
      return;
    }
    const turn = p.turn;
    const turnRecord = turn && typeof turn === "object" ? turn as Record<string, unknown> : undefined;
    const turnId = typeof turnRecord?.id === "string" ? turnRecord.id : undefined;
    if (!turnId) return;
    const proof = terminalFrom(message, threadId, activeTurnId ?? turnId);
    if (!proof) return;
    if (!activeTurnId) {
      if (this.state === "IDLE" && this.earlyTerminalProofs.size < 32) this.earlyTerminalProofs.set(turnId, proof);
      return;
    }
    if (turnId !== activeTurnId) return;
    this.completeTurn(proof);
  }

  private completeTurn(proof: TurnTerminalProof): void {
    this.clearLeaseExpiryTimer();
    const summaries = this.verificationByTurnId.get(proof.turnId);
    const commandObservations = this.commandObservationsByTurnId.get(proof.turnId)?.finish(this.binding, proof.threadId, proof.turnId);
    const terminalProof: TurnTerminalProof = summaries ? {
      ...proof,
      ...(formatCommandSummary("test", summaries.test) ? { testSummary: formatCommandSummary("test", summaries.test) } : {}),
      ...(formatCommandSummary("build", summaries.build) ? { buildSummary: formatCommandSummary("build", summaries.build) } : {}),
    } : proof;
    if (commandObservations) terminalProof.commandObservations = commandObservations;
    this.commandObservationsByTurnId.clear();
    this.verificationByTurnId.delete(proof.turnId);
    this.terminalBinding = this.binding;
    this.state = "TERMINAL";
    this.binding = clearTurn(this.binding);
    this.resolveTerminal?.(terminalProof);
    this.resolveTerminal = undefined;
    this.rejectTerminal = undefined;
  }

  private onExit(code: number | null, signal: NodeJS.Signals | null): void {
    if (this.state === "RUNNING" || this.state === "FENCED") {
      this.state = "NOT_PROVEN";
      this.rejectTerminal?.(new CodexAppServerExitError(code, signal));
      this.resolveTerminal = undefined;
      this.rejectTerminal = undefined;
    }
  }
}
