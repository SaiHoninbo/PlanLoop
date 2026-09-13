import type { CodexExecutionHost, TurnTerminalProof } from "./codexExecutionHost.js";

export interface TerminalReleaseLoopInput {
  host: CodexExecutionHost;
  input: Array<Record<string, unknown>>;
  timeoutMs?: number;
}

export interface TerminalReleaseLoopResult {
  turnId: string;
  terminalProof: TurnTerminalProof;
  released: true;
}

/** Run one admitted turn through terminal proof and writer release. */
export async function runTerminalReleaseLoop(options: TerminalReleaseLoopInput): Promise<TerminalReleaseLoopResult> {
  await options.host.start();
  const turnId = await options.host.startTurn(options.input);
  const terminalProof = await options.host.waitForTerminal(options.timeoutMs);
  await options.host.releaseAfterTerminal(terminalProof);
  return { turnId, terminalProof, released: true };
}
