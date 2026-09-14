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
}

export interface TurnTerminalProof {
  threadId: string;
  turnId: string;
  status: TurnTerminalStatus;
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
    const result = await this.options.transport.request("turn/start", { threadId: this.binding.threadId, input });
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

  async releaseAfterTerminal(proof?: TurnTerminalProof): Promise<void> {
    if (this.state !== "TERMINAL" || !this.terminalBinding) throw new Error("WRITER_RELEASE_BLOCKED: terminal proof is not established.");
    const terminalProof = proof;
    if (!terminalProof || terminalProof.threadId !== this.terminalBinding.threadId || terminalProof.turnId !== this.terminalBinding.activeTurnId || !["completed", "interrupted", "failed", "cancelled"].includes(terminalProof.status)) {
      throw new Error("WRITER_RELEASE_BLOCKED: terminal proof does not exactly match the bound terminal turn.");
    }
    if (!this.options.admission.releaseAfterTerminal) {
      if (this.options.requireIsolatedWorkspace) throw new Error("WRITER_RELEASE_BLOCKED: authoritative release adapter is unavailable.");
      return;
    }
    await this.options.admission.releaseAfterTerminal(this.terminalBinding, terminalProof);
  }

  async close(): Promise<void> {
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
    const turn = p.turn;
    const turnRecord = turn && typeof turn === "object" ? turn as Record<string, unknown> : undefined;
    const turnId = typeof turnRecord?.id === "string" ? turnRecord.id : undefined;
    if (!threadId || !turnId) return;
    const expectedThreadId = this.binding.threadId;
    if (!expectedThreadId || threadId !== expectedThreadId) return;
    const activeTurnId = this.binding.activeTurnId;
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
    this.terminalBinding = this.binding;
    this.state = "TERMINAL";
    this.binding = clearTurn(this.binding);
    this.resolveTerminal?.(proof);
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
