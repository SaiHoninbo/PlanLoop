import { pathToFileURL } from "node:url";
import { createInterface } from "node:readline";
import type { Readable, Writable } from "node:stream";
import {
  BRIDGE_FEATURES,
  parseCapabilityHello,
  type CapabilityHello,
} from "@planloop/shared-contracts";
import type { CompanionBridgeAuthorityIdentity, CompanionDirectiveExecutor } from "./stdioCompanionTransport.js";
import { createCompanionStdioSession } from "./stdioCompanionTransport.js";
import type { ManagedCompanionRuntime } from "./managedCompanionRuntime.js";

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
    continueUntilStop: runtime.continueUntilStop,
    now: input.now,
    onProtocolError: input.onProtocolError,
  });
  await session.consume(input.input);
}

/**
 * The bundled Desktop artifact is also a construction-only child entrypoint.
 * It deliberately does not manufacture a runtime or an authority from
 * argv/environment.  Until Desktop sends an owner-bound runtime composition,
 * the process only advertises its strict bridge capabilities and remains
 * idle.  This gives the Desktop lifecycle a real, non-material child seam
 * without turning startup into execution.
 */
export function companionProcessCapabilityHello(now = Date.now()): CapabilityHello {
  const issuedAt = new Date(now).toISOString();
  return {
    contractVersion: 1,
    messageType: "capability.hello",
    nodeId: "planloop-companion",
    role: "EXECUTION_COMPANION",
    supportedVersions: [1],
    features: [...BRIDGE_FEATURES],
    requiredFeatures: [],
    issuedAt,
    expiresAt: new Date(now + 300_000).toISOString(),
  };
}

function isDirectEntrypoint(): boolean {
  return process.argv[1] !== undefined && pathToFileURL(process.argv[1]).href === import.meta.url;
}

async function runConstructionOnlyEntrypoint(): Promise<void> {
  process.stdout.write(`${JSON.stringify(companionProcessCapabilityHello())}\n`);
  const input = createInterface({ input: process.stdin, crlfDelay: Infinity });
  for await (const line of input) {
    if (!line.trim()) continue;
    try {
      const value: unknown = JSON.parse(line);
      const parsed = parseCapabilityHello(value);
      if (parsed.role !== "PLANLOOP_CONTROL_PLANE") {
        throw new Error("COMPANION_BOOTSTRAP_PEER_ROLE_MISMATCH");
      }
      // Capability negotiation is intentionally the only startup action.
      // Runtime construction waits for a future owner-bound composition.
    } catch (error) {
      // Keep diagnostics bounded and secret-free; never turn malformed input
      // into a runtime, lease, grant, or execution attempt.
      const message = error instanceof Error ? error.message : "invalid companion bootstrap frame";
      process.stderr.write(`${message.slice(0, 512)}\n`);
    }
  }
}

if (isDirectEntrypoint()) {
  runConstructionOnlyEntrypoint().catch(error => {
    const message = error instanceof Error ? error.message : "companion bootstrap failed";
    process.stderr.write(`${message.slice(0, 512)}\n`);
    process.exitCode = 1;
  });
}
