import { createHash } from "node:crypto";
import { createInterface } from "node:readline";
import type { Readable, Writable } from "node:stream";
import {
  assertLeaseUsable,
  computePayloadDigest,
  negotiateCapabilities,
  parseCapabilityHello,
  parseDirectiveRequest,
  parseThreadBinding,
  parseThreadResumeRequest,
  parseWriterLease,
  type CapabilityHello,
  type DirectiveRequestEnvelope,
  type ExecutionEventEnvelope,
  type SafeError,
  type ThreadBinding,
  type WriterLease,
} from "@planloop/shared-contracts";
import type { ContinuationOutcome, ContinuationRunResult } from "./continuationEngine.js";

/**
 * Minimal owner-bound runtime contract required by this transport. The full
 * managed runtime composition is intentionally not adopted with the bridge;
 * this surface only needs proof of an ingress object and the optional
 * already-bound continuation callback.
 */
export interface ManagedCompanionRuntime {
  readonly ingress: object;
  readonly continueUntilStop?: () => Promise<ContinuationRunResult>;
}

/**
 * The transport-side identity is a readback supplied by the Desktop/Cloud
 * owner.  The Companion never derives these values from a local socket,
 * environment variable, branch name, or process argument.
 */
export interface CompanionBridgeAuthorityIdentity {
  readonly goalVersionId: string;
  /** This is the canonical GoalRepoBinding id carried by the bridge contract. */
  readonly repositoryBindingId: string;
  readonly executionRunId: string;
  readonly expectedHead: string;
  readonly authorityRevision: number;
  readonly leaseId: string;
  readonly epoch: number;
  readonly fencingToken: number;
}

export interface CompanionDirectiveExecutionContext {
  readonly runtime: ManagedCompanionRuntime;
  readonly request: DirectiveRequestEnvelope;
  readonly lease: WriterLease;
  readonly authority: CompanionBridgeAuthorityIdentity;
}

export interface CompanionDirectiveExecutionOutcome {
  readonly eventType: ExecutionEventEnvelope["eventType"];
  readonly status: ExecutionEventEnvelope["status"];
  readonly summary: string;
  readonly evidenceRefs?: readonly string[];
  readonly safeError?: SafeError | null;
}

export type CompanionDirectiveExecutor = (
  context: CompanionDirectiveExecutionContext,
) => Promise<CompanionDirectiveExecutionOutcome>;

export interface CompanionStdioSessionOptions {
  /** Existing managed Companion construction result; never created from wire data. */
  readonly runtime: ManagedCompanionRuntime;
  /** Exact Cloud-backed identity readback supplied by the lifecycle owner. */
  readonly authority: CompanionBridgeAuthorityIdentity;
  /** The Desktop-owned output stream. Only validated envelopes are written here. */
  readonly output: Writable;
  /** Optional owner callback. Without it, directives fail closed and do not execute. */
  readonly executeDirective?: CompanionDirectiveExecutor;
  /** Existing owner-bound continuation coordinator; no PM round trip is used for READY work. */
  readonly continueUntilStop?: () => Promise<ContinuationRunResult>;
  readonly localCapabilities?: CapabilityHello;
  readonly now?: () => number;
  readonly onProtocolError?: (error: Error) => void;
}

export interface CompanionStdioSession {
  readonly handleLine: (line: string) => Promise<void>;
  readonly consume: (input: Readable) => Promise<void>;
  readonly peerCapabilities: () => CapabilityHello | null;
  readonly writerLease: () => WriterLease | null;
  readonly threadBinding: () => ThreadBinding | null;
}

const SAFE_SUMMARY = /^[^\u0000-\u001f\u007f]{1,512}$/u;
const IDENTIFIER = /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/u;
const MAX_LINE_BYTES = 1_048_576;

function requireString(value: unknown, field: string): string {
  if (typeof value !== "string" || value.trim() === "" || value.length > 512 || /[\u0000-\u001f\u007f]/u.test(value)) {
    throw new Error(`COMPANION_BRIDGE_INVALID_AUTHORITY: ${field} is invalid`);
  }
  return value;
}

function requireRevision(value: unknown, field: string): number {
  if (!Number.isSafeInteger(value) || (value as number) < 1) {
    throw new Error(`COMPANION_BRIDGE_INVALID_AUTHORITY: ${field} is invalid`);
  }
  return value as number;
}

function validateAuthority(value: CompanionBridgeAuthorityIdentity): CompanionBridgeAuthorityIdentity {
  if (!value || typeof value !== "object") throw new Error("COMPANION_BRIDGE_AUTHORITY_REQUIRED: exact Cloud identity is required");
  return {
    goalVersionId: requireString(value.goalVersionId, "goalVersionId"),
    repositoryBindingId: requireString(value.repositoryBindingId, "repositoryBindingId"),
    executionRunId: requireString(value.executionRunId, "executionRunId"),
    expectedHead: requireString(value.expectedHead, "expectedHead"),
    authorityRevision: requireRevision(value.authorityRevision, "authorityRevision"),
    leaseId: requireString(value.leaseId, "leaseId"),
    epoch: requireRevision(value.epoch, "epoch"),
    fencingToken: requireRevision(value.fencingToken, "fencingToken"),
  };
}

function safeError(code: SafeError["code"], message: string, retryable = false): SafeError {
  if (!SAFE_SUMMARY.test(message) || /(token|bearer|secret|password|private.?key|credential)/iu.test(message)) {
    throw new Error("COMPANION_BRIDGE_UNSAFE_ERROR: error summary is not transport-safe");
  }
  return { code, retryable, retryAfterMs: null, message };
}

function assertLeaseIdentity(lease: WriterLease, authority: CompanionBridgeAuthorityIdentity): void {
  if (lease.repositoryBindingId !== authority.repositoryBindingId
    || lease.executionRunId !== authority.executionRunId
    || lease.expectedHead !== authority.expectedHead
    || lease.leaseId !== authority.leaseId
    || lease.epoch !== authority.epoch
    || lease.fencingToken !== authority.fencingToken) {
    throw new Error("COMPANION_BRIDGE_IDENTITY_MISMATCH: writer lease does not match Cloud readback");
  }
}

function assertDirectiveIdentity(request: DirectiveRequestEnvelope, lease: WriterLease, authority: CompanionBridgeAuthorityIdentity): void {
  if (request.identity.goalVersionId !== authority.goalVersionId
    || request.identity.repositoryBindingId !== authority.repositoryBindingId
    || request.identity.executionRunId !== authority.executionRunId
    || request.identity.authorityRevision !== authority.authorityRevision
    || request.expectedHead !== authority.expectedHead) {
    throw new Error("COMPANION_BRIDGE_IDENTITY_MISMATCH: directive does not match Cloud readback");
  }
  assertLeaseIdentity(lease, authority);
  if (request.allowedRelativePaths.some(path => !lease.allowedRelativePaths.some(allowed => path === allowed || path.startsWith(`${allowed}/`)))) {
    throw new Error("COMPANION_BRIDGE_UNAUTHORIZED_SCOPE: directive exceeds the authoritative writer lease");
  }
}

function parseLine(line: string): Record<string, unknown> {
  const bytes = Buffer.byteLength(line, "utf8");
  if (bytes > MAX_LINE_BYTES) throw new Error("COMPANION_BRIDGE_FRAME_TOO_LARGE: input frame exceeds the bounded limit");
  const value: unknown = JSON.parse(line);
  if (!value || typeof value !== "object" || Array.isArray(value)) throw new Error("COMPANION_BRIDGE_INVALID_FRAME: expected a JSON object");
  return value as Record<string, unknown>;
}

function eventFor(
  request: DirectiveRequestEnvelope,
  lease: WriterLease,
  outcome: CompanionDirectiveExecutionOutcome,
  sequence: number,
  now: number,
): ExecutionEventEnvelope {
  const issuedAt = new Date(now).toISOString();
  const eventId = `companion-event-${sequence}-${request.messageId}`;
  const summary = outcome.summary;
  if (!SAFE_SUMMARY.test(summary) || /(token|bearer|secret|password|private.?key|credential)/iu.test(summary)) {
    throw new Error("COMPANION_BRIDGE_UNSAFE_EVENT: event summary is not transport-safe");
  }
  return {
    contractVersion: 1,
    messageType: "execution.event",
    eventId,
    parentRequestId: request.messageId,
    correlationId: request.correlationId,
    idempotencyKey: `companion-event-key-${sequence}-${request.idempotencyKey}`,
    issuedAt,
    expiresAt: request.expiresAt,
    executionRunId: request.identity.executionRunId,
    sequence,
    eventType: outcome.eventType,
    status: outcome.status,
    leaseId: lease.leaseId,
    fencingToken: lease.fencingToken,
    payloadDigest: computePayloadDigest({ request: request.messageId, summary, sequence }),
    summary,
    evidenceRefs: [...(outcome.evidenceRefs ?? [])],
    safeError: outcome.safeError ?? null,
  };
}

function continuationOutcome(result: ContinuationRunResult): CompanionDirectiveExecutionOutcome {
  const outcome: ContinuationOutcome = result.after.outcome;
  const summary = `Continuation ${outcome} after ${result.turns} turn${result.turns === 1 ? "" : "s"}.`;
  switch (outcome) {
    case "CLOSE_GOAL":
      return { eventType: "COMPLETED", status: "SUCCEEDED", summary };
    case "HUMAN_MATERIAL_GATE":
      return {
        eventType: "FAILED",
        status: "PAUSED",
        summary,
        safeError: safeError("MATERIAL_GATE_REQUIRED", "A material approval is required to continue.", false),
      };
    case "BLOCKED_BY_AUTHORITY":
      return {
        eventType: "PROGRESS",
        status: "PAUSED",
        summary,
        safeError: safeError("MATERIAL_GATE_REQUIRED", "A lane is blocked by its active authority boundary.", false),
      };
    case "WAIT_FOR_DEPENDENCY":
    case "BLOCK_LANE_ONLY":
      return {
        eventType: "PROGRESS",
        status: "PAUSED",
        summary,
        safeError: safeError("EXTERNAL_DEPENDENCY", "Continuation is waiting for an external dependency.", true),
      };
    case "FAIL_CLOSED":
      return {
        eventType: "FAILED",
        status: "FAILED",
        summary,
        safeError: safeError("INTERNAL_RETRYABLE", "Continuation failed closed and requires reconciliation.", false),
      };
    case "CONTINUE_READY_LANES":
    case "AUTO_REPAIR":
    case "RUN_VERIFIER":
      return {
        eventType: "PROGRESS",
        status: "PAUSED",
        summary,
        safeError: safeError("INTERNAL_RETRYABLE", "Continuation reached its bounded turn limit.", true),
      };
    case "CLOSE_LANE":
    case "DISCOVER_SUCCESSOR":
    case "ADMIT_SUCCESSOR":
      return {
        eventType: "PROGRESS",
        status: "PAUSED",
        summary,
        safeError: safeError("EXTERNAL_DEPENDENCY", "Continuation requires the next owner-controlled phase.", true),
      };
  }
}

/**
 * Strict newline-delimited transport for the existing bridge envelopes.
 * There is intentionally no request/response protocol here: authority and
 * execution remain owned by the injected Cloud-backed adapters.  The default
 * directive path emits a bounded failure rather than executing anything.
 */
export function createCompanionStdioSession(options: CompanionStdioSessionOptions): CompanionStdioSession {
  if (!options?.runtime || typeof options.runtime !== "object" || !options.runtime.ingress) {
    throw new Error("COMPANION_BRIDGE_RUNTIME_REQUIRED: managed Companion runtime is required");
  }
  const authority = validateAuthority(options.authority);
  const now = options.now ?? (() => Date.now());
  const continueUntilStop = options.continueUntilStop ?? options.runtime.continueUntilStop;
  const peerFeatures = { value: null as CapabilityHello | null };
  const leaseState = { value: null as WriterLease | null };
  const bindingState = { value: null as ThreadBinding | null };
  const localCapabilities = options.localCapabilities ? parseCapabilityHello(options.localCapabilities) : null;
  let negotiation: ReturnType<typeof negotiateCapabilities> | null = null;
  let sequence = 0;
  let queue = Promise.resolve();

  const write = (value: unknown): void => {
    const encoded = `${JSON.stringify(value)}\n`;
    if (Buffer.byteLength(encoded, "utf8") > MAX_LINE_BYTES) throw new Error("COMPANION_BRIDGE_FRAME_TOO_LARGE: output frame exceeds the bounded limit");
    options.output.write(encoded);
  };
  const report = (error: unknown): void => {
    const normalized = error instanceof Error ? error : new Error(String(error));
    options.onProtocolError?.(normalized);
  };
  const emitFailure = (request: DirectiveRequestEnvelope, lease: WriterLease, error: SafeError): void => {
    write(eventFor(request, lease, {
      eventType: "FAILED",
      status: "FAILED",
      summary: error.message,
      safeError: error,
    }, sequence++, now()));
  };

  const handle = async (line: string): Promise<void> => {
    let raw: Record<string, unknown>;
    try {
      raw = parseLine(line);
      const type = raw.messageType;
      if (type === "capability.hello") {
        const hello = parseCapabilityHello(raw);
        if (hello.role !== "PLANLOOP_CONTROL_PLANE") throw new Error("COMPANION_BRIDGE_PEER_ROLE_MISMATCH: expected PlanLoop control plane");
        peerFeatures.value = hello;
        if (localCapabilities) negotiation = negotiateCapabilities(localCapabilities, hello, now());
        return;
      }
      if (type === "writer.lease") {
        const lease = parseWriterLease(raw);
        assertLeaseIdentity(lease, authority);
        assertLeaseUsable(lease, now(), authority.fencingToken);
        leaseState.value = lease;
        return;
      }
      if (type === "thread.binding") {
        const binding = parseThreadBinding(raw);
        if (binding.repositoryBindingId !== authority.repositoryBindingId || binding.executionRunId !== authority.executionRunId || binding.expectedHead !== authority.expectedHead || binding.authorityRevision !== authority.authorityRevision) {
          throw new Error("COMPANION_BRIDGE_IDENTITY_MISMATCH: thread binding does not match Cloud readback");
        }
        bindingState.value = binding;
        return;
      }
      if (type === "thread.resume") {
        const request = parseThreadResumeRequest(raw);
        const binding = bindingState.value;
        if (!binding) throw new Error("COMPANION_BRIDGE_THREAD_BINDING_REQUIRED: resume requires an existing binding");
        if (request.repositoryBindingId !== authority.repositoryBindingId || request.executionRunId !== authority.executionRunId || request.expectedHead !== authority.expectedHead || request.authorityRevision !== authority.authorityRevision) {
          throw new Error("COMPANION_BRIDGE_IDENTITY_MISMATCH: thread resume does not match Cloud readback");
        }
        return;
      }
      if (type !== "directive.request") throw new Error("COMPANION_BRIDGE_MESSAGE_REJECTED: unsupported message type");
      const request = parseDirectiveRequest(raw);
      const lease = leaseState.value;
      if (!lease) throw new Error("COMPANION_BRIDGE_WRITER_LEASE_REQUIRED: directive arrived before lease readback");
      assertLeaseUsable(lease, now(), authority.fencingToken);
      assertDirectiveIdentity(request, lease, authority);
      if (!peerFeatures.value || !negotiation) throw new Error("COMPANION_BRIDGE_CAPABILITY_NEGOTIATION_REQUIRED: capability hello must precede execution");
      const missing = request.requiredCapabilities.filter(feature => !negotiation?.acceptedFeatures.includes(feature));
      if (missing.length > 0) throw new Error(`COMPANION_BRIDGE_CAPABILITY_UNSUPPORTED: ${missing.join(",")}`);
      if (request.directive === "CONTINUE_CLOSEOUT") {
        if (!continueUntilStop) {
          emitFailure(request, lease, safeError("INTERNAL_RETRYABLE", "Continuation owner is not bound.", true));
          return;
        }
        const result = await continueUntilStop();
        write(eventFor(request, lease, continuationOutcome(result), sequence++, now()));
        return;
      }
      const executor = options.executeDirective;
      if (!executor) {
        emitFailure(request, lease, safeError("UNAUTHORIZED_SCOPE", "Companion execution handler is not authorized", false));
        return;
      }
      const outcome = await executor({ runtime: options.runtime, request, lease, authority });
      write(eventFor(request, lease, outcome, sequence++, now()));
    } catch (error) {
      report(error);
    }
  };

  const handleLine = (line: string): Promise<void> => {
    queue = queue.then(() => handle(line));
    return queue;
  };

  return {
    handleLine,
    consume: async (input: Readable): Promise<void> => {
      const reader = createInterface({ input, crlfDelay: Infinity });
      for await (const line of reader) await handleLine(line);
    },
    peerCapabilities: () => peerFeatures.value,
    writerLease: () => leaseState.value,
    threadBinding: () => bindingState.value,
  };
}

/** Stable digest helper for Desktop packaging/provenance tests. */
export function companionTransportSourceDigest(source: string): string {
  return createHash("sha256").update(source, "utf8").digest("hex");
}
