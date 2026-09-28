import { pathToFileURL } from "node:url";
import { createInterface } from "node:readline";
import type { Readable, Writable } from "node:stream";
import {
  BRIDGE_FEATURES,
  parseCompanionOwnerBinding,
  parseCapabilityHello,
  type CapabilityHello,
  type CompanionOwnerBinding,
} from "@planloop/shared-contracts";
import type { CompanionBridgeAuthorityIdentity, CompanionDirectiveExecutor } from "./stdioCompanionTransport.js";
import { createCompanionStdioSession } from "./stdioCompanionTransport.js";
import type { ManagedCompanionRuntime } from "./managedCompanionRuntime.js";
import {
  OwnerCapabilitySocketClient,
  OWNER_CAPABILITY_SOCKET_DEFAULT_TIMEOUT_MS,
} from "./ownerCapabilitySocketClient.js";
import type { AuthenticatedCloudMaterialAuthorizationTransport } from "./authenticatedCloudRuntimeChannels.js";

export interface CompanionProcessRuntimeOwnerInput {
  /** Desktop callback channel; no bearer or Cloud credential crosses this seam. */
  readonly materialAuthorization: AuthenticatedCloudMaterialAuthorizationTransport;
}

/**
 * Desktop-owned Companion process entrypoint.  The owner supplies the
 * already-authenticated runtime factory and exact Cloud readback; this module
 * never discovers credentials or manufactures authority from argv/env.
 */
export interface CompanionProcessOwnerInput {
  readonly createRuntime: (owner: CompanionProcessRuntimeOwnerInput) => ManagedCompanionRuntime | Promise<ManagedCompanionRuntime>;
  /** Exact Cloud-backed owner binding; no credentials or callback bodies cross the child boundary. */
  readonly ownerBinding: CompanionOwnerBinding;
  readonly authority: CompanionBridgeAuthorityIdentity;
  /** Local endpoint location only; the Desktop service remains the authority owner. */
  readonly ownerCapabilitySocketPath?: string;
  readonly ownerCapabilityRequestTimeoutMs?: number;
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
  const ownerBinding = parseCompanionOwnerBinding(input.ownerBinding, input.now?.() ?? Date.now());
  if (ownerBinding.goalVersionId !== input.authority.goalVersionId
    || ownerBinding.goalRepoBindingId !== input.authority.repositoryBindingId
    || ownerBinding.expectedHead !== input.authority.expectedHead
    || ownerBinding.authorityRevision !== input.authority.authorityRevision
    || ownerBinding.writerLeaseId !== input.authority.leaseId
    || ownerBinding.writerEpoch !== input.authority.epoch
    || ownerBinding.writerFencingToken !== input.authority.fencingToken) {
    throw new Error("COMPANION_PROCESS_OWNER_BINDING_MISMATCH: owner binding does not match Cloud authority");
  }
  // Construction is the only startup action. The callback client is lazy and
  // opens no socket until material authorization is requested. Provisioning,
  // grant consume, execution, and retirement remain deferred to owner calls.
  const ownerCapabilityClient = new OwnerCapabilitySocketClient({
    ownerBinding,
    authority: input.authority,
    socketPath: input.ownerCapabilitySocketPath,
    requestTimeoutMs: input.ownerCapabilityRequestTimeoutMs ?? OWNER_CAPABILITY_SOCKET_DEFAULT_TIMEOUT_MS,
    now: input.now,
  });
  const runtime = await input.createRuntime({ materialAuthorization: ownerCapabilityClient.asTransport() });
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
      if (value && typeof value === "object" && !Array.isArray(value) && (value as Record<string, unknown>).messageType === "capability.hello") {
        const parsed = parseCapabilityHello(value);
        if (parsed.role !== "PLANLOOP_CONTROL_PLANE") {
          throw new Error("COMPANION_BOOTSTRAP_PEER_ROLE_MISMATCH");
        }
        // Capability negotiation is intentionally the only startup action.
        // Runtime construction waits for a future owner-bound composition.
      } else if (value && typeof value === "object" && !Array.isArray(value) && (value as Record<string, unknown>).messageType === "owner.binding") {
        const binding = parseCompanionOwnerBinding(value);
        // The bundled child acknowledges only the validated identity envelope.
        // A real owner still constructs the runtime through runCompanionProcess;
        // no lease, grant, runtime, or execution is created here.
        process.stdout.write(`${JSON.stringify({
          contractVersion: 1,
          messageType: "owner.binding.accepted",
          bindingId: binding.bindingId,
          authorityRevision: binding.authorityRevision,
          expiresAt: binding.expiresAt,
        })}\n`);
      } else {
        throw new Error("COMPANION_BOOTSTRAP_MESSAGE_REJECTED");
      }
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
