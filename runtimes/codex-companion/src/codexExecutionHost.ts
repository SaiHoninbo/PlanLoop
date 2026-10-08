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
  type TurnAdmissionRequest,
} from "./admission.js";
import { CodexAppServerExitError, type CodexAppServerTransport, type JsonRpcMessage } from "./codexAppServerProcess.js";
import type { ExecutionCommandObservationBatchV1 } from "@planloop/shared-contracts";
import { CommandCompletionObservationV1 } from "./commandCompletionObservationV1.js";

export type CompanionHostState = "IDLE" | "RUNNING" | "FENCED" | "TERMINAL" | "NOT_PROVEN";
export type TurnTerminalStatus = "completed" | "interrupted" | "failed" | "cancelled";

export interface CodexExecutionHostOptions {
  binding: CodexExecutionBindingInput;
  repository: RepositoryReadback;
  lease: AuthorityLeaseSnapshot;
  transport: CodexAppServerTransport;
  admission: CodexExecutionAdmission;
  repositoryPath: string;
  /** Production-managed runs must provide an isolated workspace proof. */
  isolatedWorkspace?: { path: string; baselineHead: string; canonicalPath?: string };
  requireIsolatedWorkspace?: boolean;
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
  terminalEvidence?: {
    canonicalHead: string;
    changedPaths: readonly string[];
    workspaceObservation: {
      branchRef: string | null;
      worktreeStatusDigest: string | null;
      worktreeState: "CLEAN" | "DIRTY";
      indexState: "EMPTY" | "CONTAMINATED" | "UNKNOWN";
      currentHead: string;
      workspaceIdentity: { pathDigest: string; device: string; inode: string } | null;
    };
  };
  /** Binds a locally persisted candidate snapshot to the terminal release. */
  candidateContentDigest?: string;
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
  private state: CompanionHostState = "IDLE";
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

  constructor(private readonly options: CodexExecutionHostOptions) {
    if (options.requireIsolatedWorkspace && !options.isolatedWorkspace) throw new Error("ISOLATED_WORKSPACE_REQUIRED: a managed run must provide an isolated workspace proof.");
    if (options.isolatedWorkspace) {
      if (options.repositoryPath !== options.isolatedWorkspace.path) throw new Error("ISOLATED_WORKSPACE_REQUIRED: app-server cwd does not match the admitted workspace.");
      if (options.isolatedWorkspace.canonicalPath && options.repositoryPath === options.isolatedWorkspace.canonicalPath) throw new Error("ISOLATED_WORKSPACE_REQUIRED: canonical repository cannot be an execution cwd.");
      if (options.isolatedWorkspace.baselineHead !== options.binding.expectedHead) throw new Error("ISOLATED_WORKSPACE_REQUIRED: workspace baseline HEAD does not match the execution binding.");
    }
    this.binding = createExecutionBinding(options.binding);
    this.removeNotification = options.transport.onNotification(message => this.onNotification(message));
    this.removeExit = options.transport.onExit((code, signal) => this.onExit(code, signal));
  }

  get currentBinding(): CodexExecutionBinding { return this.binding; }
  get currentState(): CompanionHostState { return this.state; }
  /** Exposes the injected admission port for bounded orchestration only. */
  get admission(): CodexExecutionAdmission { return this.options.admission; }

  async start(): Promise<CodexExecutionBinding> {
    assertBindingIntegrity(this.binding);
    const admission: TurnAdmissionRequest = { binding: this.binding, repository: this.options.repository, lease: this.options.lease };
    await this.options.admission.admitTurnStart(admission);
    try {
      await this.options.transport.start?.();
      const result = await this.options.transport.request("thread/start", { cwd: this.options.repositoryPath, ephemeral: true });
      this.binding = bindThread(this.binding, nestedThreadId(result));
      return this.binding;
    } catch (error) {
      this.options.transport.close();
      throw error;
    }
  }

  async startTurn(input: Array<Record<string, unknown>>): Promise<string> {
    if (this.state !== "IDLE") throw new Error(`TURN_START_DENIED: host state is ${this.state}.`);
    if (!this.binding.threadId) throw new Error("TURN_START_DENIED: thread has not been admitted.");
    const admission: TurnAdmissionRequest = { binding: this.binding, repository: this.options.repository, lease: this.options.lease };
    await this.options.admission.admitTurnStart(admission);
    this.verificationByTurnId.clear();
    this.commandObservationsByTurnId.clear();
    this.startingTurn = true;
    let result: JsonRpcMessage;
    try {
      result = await this.options.transport.request("turn/start", { threadId: this.binding.threadId, input });
    } finally {
      this.startingTurn = false;
    }
    this.binding = bindTurn(this.binding, nestedTurnId(result));
    this.state = "RUNNING";
    this.interruptIssued = false;
    this.activeTurnTerminal = new Promise<TurnTerminalProof>((resolve, reject) => { this.resolveTerminal = resolve; this.rejectTerminal = reject; });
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
    return Promise.race([
      this.activeTurnTerminal,
      new Promise<TurnTerminalProof>((_, reject) => setTimeout(() => reject(new Error("TURN_TERMINAL_TIMEOUT")), timeoutMs)),
    ]);
  }

  async recordTerminalAfterTurn(proof?: TurnTerminalProof): Promise<void> {
    if (this.state !== "TERMINAL" || !this.terminalBinding) throw new Error("WRITER_TERMINAL_RECORD_BLOCKED: terminal proof is not established.");
    const terminalProof = proof;
    if (!terminalProof || terminalProof.threadId !== this.terminalBinding.threadId || terminalProof.turnId !== this.terminalBinding.activeTurnId || !["completed", "interrupted", "failed", "cancelled"].includes(terminalProof.status)) {
      throw new Error("WRITER_TERMINAL_RECORD_BLOCKED: terminal proof does not exactly match the bound terminal turn.");
    }
    if (!this.options.admission.recordTerminalAfterTurn) {
      if (this.options.requireIsolatedWorkspace) throw new Error("WRITER_TERMINAL_RECORD_BLOCKED: authoritative terminal recording adapter is unavailable.");
      return;
    }
    await this.options.admission.recordTerminalAfterTurn(this.terminalBinding, terminalProof);
  }

  async close(): Promise<void> {
    this.commandObservationsByTurnId.clear();
    this.removeNotification();
    this.removeExit();
    this.options.transport.close();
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
