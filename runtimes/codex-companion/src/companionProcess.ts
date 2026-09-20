import type { Readable, Writable } from "node:stream";
import type { CompanionBridgeAuthorityIdentity, CompanionDirectiveExecutor } from "./stdioCompanionTransport.js";
import { createCompanionStdioSession } from "./stdioCompanionTransport.js";
import type { ManagedCompanionRuntime } from "./managedCompanionRuntime.js";
import type { CapabilityHello } from "@planloop/shared-contracts";

/**
 * Desktop-owned Companion process entrypoint.  The owner supplies the
 * already-authenticated runtime factory and exact Cloud readback; this module
 * never discovers credentials or manufactures authority from argv/env.
 */
export interface CompanionProcessOwnerInput {
  readonly createRuntime: () => ManagedCompanionRuntime | Promise<ManagedCompanionRuntime>;
  readonly authority: CompanionBridgeAuthorityIdentity;
  readonly input: Readable;
  readonly output: Writable;
  readonly localCapabilities?: CapabilityHello;
  readonly executeDirective?: CompanionDirectiveExecutor;
  readonly now?: () => number;
  readonly onProtocolError?: (error: Error) => void;
}

export async function runCompanionProcess(input: CompanionProcessOwnerInput): Promise<void> {
  if (!input || typeof input.createRuntime !== "function") {
    throw new Error("COMPANION_PROCESS_OWNER_REQUIRED: Desktop must provide the authenticated runtime factory");
  }
  // Construction is the only startup action.  Provisioning, grant consume,
  // execution, and retirement are all deferred to an owner callback.
  const runtime = await input.createRuntime();
  const session = createCompanionStdioSession({
    runtime,
    authority: input.authority,
    output: input.output,
    localCapabilities: input.localCapabilities,
    executeDirective: input.executeDirective,
    now: input.now,
    onProtocolError: input.onProtocolError,
  });
  await session.consume(input.input);
}
