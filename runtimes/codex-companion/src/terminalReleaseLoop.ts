import type { AuthoritativeWorkContextAdmission, AuthoritativeWorkContextProjection } from "./authoritativeWorkContext.js";
import type { CodexExecutionHost, TurnTerminalProof } from "./codexExecutionHost.js";

/** Structural slice of the existing GoalGitCustodyDecision consumed here. */
export interface SourceCustodyAdmissionDecision {
  readonly state: string;
  readonly commitEligible?: boolean;
  readonly pushEligible?: boolean;
  readonly sourceCustodyClosed: boolean;
  readonly retirementEligible?: boolean;
  readonly successorAdmission: "ALLOWED" | "BLOCKED";
  readonly reasons?: readonly string[];
}

const SUCCESSOR_ADMISSION_CUSTODY_STATES = new Set<string>([
  "SOURCE_CUSTODY_CLOSED",
  "RETIREMENT_ELIGIBLE",
  "RETIRED",
]);

export interface TerminalReleaseLoopInput {
  host: CodexExecutionHost;
  input: Array<Record<string, unknown>>;
  timeoutMs?: number;
  /** Must be the same admission instance injected into `host`. */
  authoritativeContext?: AuthoritativeWorkContextAdmission;
  /**
   * Readonly custody evaluation supplied by the existing shared-contract
   * evaluator. It is consumed only after terminal proof and writer release.
   */
  custodyDecision?: SourceCustodyAdmissionDecision;
}

export interface TerminalReleaseLoopResult {
  turnId: string;
  terminalProof: TurnTerminalProof;
  released: true;
  releaseContext: AuthoritativeWorkContextProjection;
  /** Terminal release never grants successor execution authority. */
  successorExecutionAuthorized: false;
  successorAdmission: "SUCCESSOR_ADMISSION_ELIGIBLE" | "BLOCKED_UNTIL_SOURCE_CUSTODY_CLOSED";
  custodyDecision: SourceCustodyAdmissionDecision | null;
}

function contextFor(options: TerminalReleaseLoopInput): AuthoritativeWorkContextAdmission {
  const context = options.authoritativeContext;
  if (!context) throw new Error("TERMINAL_RELEASE_CONTEXT_REQUIRED: authoritative Work Context admission is required.");
  if (options.host.admission !== context) throw new Error("TERMINAL_RELEASE_CONTEXT_MISMATCH: loop context must be the host admission instance.");
  return context;
}

function requireCoherentProjection(projection: AuthoritativeWorkContextProjection, operation: "TURN_START" | "RELEASE"): void {
  if (projection.status !== "PROVEN" || projection.operation !== operation) {
    throw new Error(`TERMINAL_RELEASE_CONTEXT_NOT_PROVEN: ${projection.reason}`);
  }
  if (projection.executionAuthorized !== false || projection.automaticContinuation !== false) {
    throw new Error("TERMINAL_RELEASE_CONTEXT_UNSAFE: authoritative readback cannot authorize execution or continuation.");
  }
  const worktree = projection.worktree;
  if (!worktree || worktree.identityStatus !== "PROVEN" || worktree.goalBinding !== "PROVEN" || worktree.coherence !== "COHERENT") {
    throw new Error("TERMINAL_RELEASE_WORKTREE_NOT_PROVEN: Goal/worktree coherence is not authoritative.");
  }
  const writer = projection.writer;
  const writerStatusValid = operation === "RELEASE"
    ? writer?.status === "ACTIVE" || writer?.status === "FENCED" || writer?.status === "RELEASED"
    : writer?.status === "ACTIVE";
  if (!writer || !writerStatusValid || writer.writerAuthority !== "ACTIVE") {
    throw new Error("TERMINAL_RELEASE_WRITER_NOT_PROVEN: active writer custody is required before release.");
  }
}

function successorAdmissionFor(decision: SourceCustodyAdmissionDecision | undefined): "SUCCESSOR_ADMISSION_ELIGIBLE" | "BLOCKED_UNTIL_SOURCE_CUSTODY_CLOSED" {
  if (!decision || decision.successorAdmission !== "ALLOWED" || !decision.sourceCustodyClosed || !SUCCESSOR_ADMISSION_CUSTODY_STATES.has(decision.state)) {
    return "BLOCKED_UNTIL_SOURCE_CUSTODY_CLOSED";
  }
  return "SUCCESSOR_ADMISSION_ELIGIBLE";
}

/** Run one authoritative-context-admitted turn through terminal proof and writer release. */
export async function runTerminalReleaseLoop(options: TerminalReleaseLoopInput): Promise<TerminalReleaseLoopResult> {
  const context = contextFor(options);
  const preflight = await context.read(options.host.currentBinding, "TURN_START");
  requireCoherentProjection(preflight, "TURN_START");
  await options.host.start();
  const turnId = await options.host.startTurn(options.input);
  const terminalProof = await options.host.waitForTerminal(options.timeoutMs);
  await options.host.releaseAfterTerminal(terminalProof);
  const releaseContext = context.currentProjection;
  if (!releaseContext) throw new Error("TERMINAL_RELEASE_CONTEXT_NOT_PROVEN: release admission produced no projection.");
  requireCoherentProjection(releaseContext, "RELEASE");
  const successorAdmission = successorAdmissionFor(options.custodyDecision);
  return {
    turnId,
    terminalProof,
    released: true,
    releaseContext,
    successorExecutionAuthorized: false,
    successorAdmission,
    custodyDecision: options.custodyDecision ?? null,
  };
}
