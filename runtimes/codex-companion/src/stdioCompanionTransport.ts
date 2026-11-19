import { createHash } from "node:crypto";
import { createInterface } from "node:readline";
import type { Readable, Writable } from "node:stream";
import {
  assertLeaseUsable,
  computePayloadDigest,
  isRelativePathWithinAllowedPath,
  negotiateCapabilities,
  parseCapabilityHello,
  parseDirectiveRequest,
  parseDirectiveRequestV2,
  type ExecutionAdmissionBinding,
  parseThreadBinding,
  parseThreadResumeRequest,
  parseWriterLease,
  type CapabilityHello,
  type DirectiveRequestEnvelope,
  type DirectiveRequestEnvelopeV2,
  type ExecutionEventEnvelope,
  type SafeError,
  type ThreadBinding,
  type WriterLease,
} from "@planloop/shared-contracts";
import type { ManagedCompanionRuntime, ManagedSourceMutationRuntime } from "./managedCompanionRuntime.js";
import type { ContinuationOutcome, ContinuationRunResult } from "./continuationEngine.js";
import {
  executeTrustedDirectiveV2,
  type TrustedDirectiveExecutionV2OwnerContext,
} from "./trustedDirectiveExecutionV2.js";
import {
  executeTrustedDirectiveContinuationAttemptV1,
  executeTrustedGoalDagContinuationV1,
} from "./trustedDirectiveContinuationRunnerV1.js";
import type { TurnTerminalProof } from "./codexExecutionHost.js";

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
  /** Material/legacy runtime; never created from wire data. */
  readonly runtime?: ManagedCompanionRuntime;
  /** Lazy Material/legacy runtime factory for V1 flows. */
  readonly createRuntime?: () => ManagedCompanionRuntime | Promise<ManagedCompanionRuntime>;
  /** Narrow local source-mutation runtime; it has no material-operation channels. */
  readonly sourceMutationRuntime?: ManagedSourceMutationRuntime;
  /** Lazy source-mutation factory, invoked only after V2 owner context and request pass preflight. */
  readonly createSourceMutationRuntime?: (ownerContext?: TrustedDirectiveExecutionV2OwnerContext) => ManagedSourceMutationRuntime | Promise<ManagedSourceMutationRuntime>;
  /** Exact Cloud-backed identity readback supplied by the lifecycle owner. */
  readonly authority: CompanionBridgeAuthorityIdentity;
  /** Cloud admission result paired to the authenticated owner binding before the session starts. */
  readonly initialWriterLease?: ExecutionAdmissionBinding["writerLease"];
  /** The Desktop-owned output stream. Only validated envelopes are written here. */
  readonly output: Writable;
  /** Optional owner callback. Without it, directives fail closed and do not execute. */
  readonly executeDirective?: CompanionDirectiveExecutor;
  /** Fresh owner-held intent/admission/capability context; never reconstructed from V2 wire fields. */
  readonly trustedDirectiveV2OwnerContext?: (request: DirectiveRequestEnvelopeV2) => Promise<TrustedDirectiveExecutionV2OwnerContext>;
  /** Existing owner-bound continuation coordinator; no PM round trip is used for READY work. */
  readonly continueUntilStop?: () => Promise<ContinuationRunResult>;
  readonly localCapabilities?: CapabilityHello;
  /** A bootstrap frame already consumed by the sole process stdin reader. */
  readonly initialPeerCapabilities?: CapabilityHello;
  readonly now?: () => number;
  readonly onProtocolError?: (error: Error) => void;
}

export interface CompanionStdioSession {
  readonly handleLine: (line: string) => Promise<void>;
  readonly consume: (input: Readable) => Promise<void>;
  /** Continues an existing line iterator without installing a second stdin reader. */
  readonly consumeLines: (lines: AsyncIterable<string>) => Promise<void>;
  readonly peerCapabilities: () => CapabilityHello | null;
  readonly writerLease: () => WriterLease | null;
  readonly threadBinding: () => ThreadBinding | null;
}

const SAFE_SUMMARY = /^[^\u0000-\u001f\u007f]{1,512}$/u;
const IDENTIFIER = /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/u;
const MAX_LINE_BYTES = 1_048_576;
const MAX_V2_IDEMPOTENCY_RESULTS = 1_024;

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
  if (request.allowedRelativePaths.some(path => !lease.allowedRelativePaths.some(allowed => isRelativePathWithinAllowedPath(path, allowed)))) {
    throw new Error("COMPANION_BRIDGE_UNAUTHORIZED_SCOPE: directive exceeds the authoritative writer lease");
  }
}

function assertDirectiveIdentityV2(request: DirectiveRequestEnvelopeV2, lease: WriterLease, authority: CompanionBridgeAuthorityIdentity): void {
  if (request.identity.goalVersionId !== authority.goalVersionId
    || request.identity.repositoryBindingId !== authority.repositoryBindingId
    || request.identity.executionRunId !== authority.executionRunId
    || request.identity.authorityRevision !== authority.authorityRevision
    || request.expectedHead !== authority.expectedHead) {
    throw new Error("COMPANION_BRIDGE_IDENTITY_MISMATCH: V2 directive does not match Cloud readback");
  }
  assertLeaseIdentity(lease, authority);
  if (request.allowedRelativePaths.some(path => !lease.allowedRelativePaths.some(allowed => isRelativePathWithinAllowedPath(path, allowed)))) {
    throw new Error("COMPANION_BRIDGE_UNAUTHORIZED_SCOPE: V2 directive exceeds the authoritative writer lease");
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

function eventForV2(
  request: DirectiveRequestEnvelopeV2,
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

function terminalProofOutcome(proof: TurnTerminalProof): CompanionDirectiveExecutionOutcome {
  switch (proof.status) {
    case "completed":
      return { eventType: "COMPLETED", status: "SUCCEEDED", summary: "Codex turn reached a completed terminal state." };
    case "failed":
      return {
        eventType: "FAILED",
        status: "FAILED",
        summary: "Codex turn failed and requires reconciliation.",
        safeError: safeError("INTERNAL_RETRYABLE", "Codex turn failed and requires reconciliation.", false),
      };
    case "interrupted":
    case "cancelled":
      return {
        eventType: "FAILED",
        status: "PAUSED",
        summary: "Codex turn ended without a successful terminal result.",
        safeError: safeError("EXTERNAL_DEPENDENCY", "Codex turn ended before successful completion.", true),
      };
  }
}

function v2ExecutionFailureOutcome(error: unknown): CompanionDirectiveExecutionOutcome {
  const code = error && typeof error === "object" && "code" in error && typeof error.code === "string"
    ? error.code
    : error instanceof Error ? error.message : "";
  if (code.includes("TRUSTED_CONTINUATION_DAG") || code.includes("TRUSTED_CONTINUATION_READONLY")) {
    const message = "The authenticated Goal readback or a required read-only lane could not be verified; closeout is paused without executing a Writer.";
    return { eventType: "PROGRESS", status: "PAUSED", summary: message, safeError: safeError("EXTERNAL_DEPENDENCY", message, false) };
  }
  if (code.includes("TRUSTED_SUCCESSOR")) {
    const message = "The successor plan does not match the current Cloud authorization and execution scope.";
    return { eventType: "FAILED", status: "FAILED", summary: message, safeError: safeError("UNAUTHORIZED_SCOPE", message, false) };
  }
  if (code === "CODEX_RUNTIME_NOT_INCLUDED" || code === "CODEX_BINARY_PROVENANCE_REQUIRED") {
    const message = "The managed Codex runtime is not included in this build.";
    return { eventType: "FAILED", status: "FAILED", summary: message, safeError: safeError("EXTERNAL_DEPENDENCY", message) };
  }
  if (code === "COMPANION_OWNER_RUNTIME_LOCATOR_NOT_READY"
    || code === "CANONICAL_REPOSITORY_PATH_REQUIRED"
    || code === "WORKSPACE_ROOT_REQUIRED"
    || code === "CODEX_HOME_PATH_REQUIRED"
    || code === "CODEX_RUNTIME_DIRECTORY_REQUIRED") {
    const message = "The managed execution runtime configuration is not ready.";
    return { eventType: "FAILED", status: "FAILED", summary: message, safeError: safeError("EXTERNAL_DEPENDENCY", message) };
  }
  if (code.includes("CAPABILITY") || code.includes("UNAUTHORIZED_SCOPE") || code.includes("INTENT_READBACK")) {
    const message = "The requested source change was rejected by the local authority policy.";
    return { eventType: "FAILED", status: "FAILED", summary: message, safeError: safeError("UNAUTHORIZED_SCOPE", message) };
  }
  if (code.includes("LEASE") || code.includes("AUTHORITY_STALE") || code.includes("BINDING_MISMATCH")) {
    const message = "The execution authority is no longer current.";
    return { eventType: "FAILED", status: "FAILED", summary: message, safeError: safeError("STALE_LEASE", message) };
  }
  if (code.includes("EXPIRED") || code.includes("REQUEST_WINDOW")) {
    const message = "The trusted source change request has expired.";
    return { eventType: "FAILED", status: "FAILED", summary: message, safeError: safeError("EXPIRED", message) };
  }
  const message = "The managed execution request failed closed.";
  return { eventType: "FAILED", status: "FAILED", summary: message, safeError: safeError("INTERNAL_RETRYABLE", message) };
}

function v2DiagnosticCode(error: unknown): string {
  const candidate = error && typeof error === "object" && "code" in error && typeof error.code === "string"
    ? error.code
    : error instanceof Error ? error.message.split(":", 1)[0] ?? "" : "";
  return /^(?:CODEX|COMPANION|EXECUTION_OWNER_V2|TRUSTED_DIRECTIVE|TRUSTED_CONTINUATION|SOURCE_MUTATION|OWNER|CAPABILITY|LEASE|MANAGED|AUTHORITY|INVALID|REQUEST|INTERNAL|UNAUTHORIZED|BINDING)_[A-Z0-9_]{1,96}$/u.test(candidate)
    ? candidate
    : "V2_EXECUTION_FAILED";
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
  if (!options || (options.runtime === undefined && typeof options.createRuntime !== "function"
      && options.sourceMutationRuntime === undefined && typeof options.createSourceMutationRuntime !== "function")
    || (options.runtime !== undefined && typeof options.runtime !== "object")
    || (options.runtime !== undefined && !options.runtime.ingress)
    || (options.sourceMutationRuntime !== undefined && typeof options.sourceMutationRuntime.ingress?.run !== "function")
    || (options.sourceMutationRuntime !== undefined && typeof options.createSourceMutationRuntime === "function")) {
    throw new Error("COMPANION_BRIDGE_RUNTIME_REQUIRED: managed source-mutation ingress or owner runtime factory is required");
  }
  const authority = validateAuthority(options.authority);
  const now = options.now ?? (() => Date.now());
  let runtimePromise: Promise<ManagedCompanionRuntime> | null = options.runtime ? Promise.resolve(options.runtime) : null;
  const getRuntime = (): Promise<ManagedCompanionRuntime> => {
    if (!runtimePromise) {
      if (!options.createRuntime) throw new Error("COMPANION_MATERIAL_RUNTIME_UNAVAILABLE");
      runtimePromise = Promise.resolve().then(() => options.createRuntime!());
    }
    return runtimePromise;
  };
  let sourceMutationRuntimePromise: Promise<ManagedSourceMutationRuntime> | null = options.sourceMutationRuntime
    ? Promise.resolve(options.sourceMutationRuntime)
    : null;
  const getSourceMutationRuntime = (): Promise<ManagedSourceMutationRuntime> => {
    if (!sourceMutationRuntimePromise) {
      sourceMutationRuntimePromise = Promise.resolve().then(async () => {
        if (options.createSourceMutationRuntime) return options.createSourceMutationRuntime();
        if (options.runtime) return { ingress: options.runtime.ingress };
        if (options.createRuntime) return { ingress: (await getRuntime()).ingress };
        throw new Error("COMPANION_SOURCE_MUTATION_RUNTIME_UNAVAILABLE");
      });
    }
    return sourceMutationRuntimePromise;
  };
  const peerFeatures = { value: null as CapabilityHello | null };
  const leaseState: { value: WriterLease | null } = { value: options.initialWriterLease ?? null };
  if (leaseState.value) {
    assertLeaseIdentity(leaseState.value, options.authority);
    assertLeaseUsable(leaseState.value, now(), options.authority.fencingToken);
  }
  const bindingState = { value: null as ThreadBinding | null };
  const localCapabilities = options.localCapabilities ? parseCapabilityHello(options.localCapabilities) : null;
  const initialPeerCapabilities = options.initialPeerCapabilities
    ? parseCapabilityHello(options.initialPeerCapabilities)
    : null;
  if (initialPeerCapabilities && initialPeerCapabilities.role !== "PLANLOOP_CONTROL_PLANE") {
    throw new Error("COMPANION_BRIDGE_PEER_ROLE_MISMATCH: expected PlanLoop control plane");
  }
  peerFeatures.value = initialPeerCapabilities;
  let negotiation: ReturnType<typeof negotiateCapabilities> | null = localCapabilities && initialPeerCapabilities
    ? negotiateCapabilities(localCapabilities, initialPeerCapabilities, now())
    : null;
  let sequence = 0;
  let queue = Promise.resolve();
  const v2IdempotencyResults = new Map<string, { requestDigest: string; event: ExecutionEventEnvelope }>();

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
  const emitV2Idempotently = (request: DirectiveRequestEnvelopeV2, lease: WriterLease, outcome: CompanionDirectiveExecutionOutcome): void => {
    const requestDigest = computePayloadDigest(request);
    const existing = v2IdempotencyResults.get(request.idempotencyKey);
    if (existing) {
      if (existing.requestDigest === requestDigest) {
        write(existing.event);
        return;
      }
      write(eventForV2(request, lease, {
        eventType: "FAILED",
        status: "FAILED",
        summary: "The V2 idempotency key is already bound to different execution content.",
        safeError: safeError("UNAUTHORIZED_SCOPE", "The V2 idempotency key is already bound to different execution content.", false),
      }, sequence++, now()));
      return;
    }
    if (v2IdempotencyResults.size >= MAX_V2_IDEMPOTENCY_RESULTS) {
      write(eventForV2(request, lease, {
        eventType: "PROGRESS",
        status: "PAUSED",
        summary: "The Companion V2 idempotency result window is full; reconcile before a new request.",
        safeError: safeError("EXTERNAL_DEPENDENCY", "The Companion V2 idempotency result window is full; reconcile before a new request.", false),
      }, sequence++, now()));
      return;
    }
    const event = eventForV2(request, lease, outcome, sequence++, now());
    // Cache before writing to the pipe: an ambiguous output failure must not
    // permit the same live-session idempotency key to execute a second Writer.
    v2IdempotencyResults.set(request.idempotencyKey, { requestDigest, event });
    write(event);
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
      if (type === "directive.request" && raw.contractVersion === 2) {
        const request = parseDirectiveRequestV2(raw);
        if (!localCapabilities?.supportedVersions.includes(2) || !peerFeatures.value?.supportedVersions.includes(2)) {
          throw new Error("COMPANION_BRIDGE_V2_NOT_NEGOTIATED: both peers must advertise directive contract V2");
        }
        const lease = leaseState.value;
        if (!lease) throw new Error("COMPANION_BRIDGE_WRITER_LEASE_REQUIRED: V2 directive arrived before lease readback");
        assertLeaseUsable(lease, now(), authority.fencingToken);
        assertDirectiveIdentityV2(request, lease, authority);
        if (!peerFeatures.value || !negotiation) throw new Error("COMPANION_BRIDGE_CAPABILITY_NEGOTIATION_REQUIRED: capability hello must precede execution");
        const missing = request.requiredCapabilities.filter(feature => !negotiation?.acceptedFeatures.includes(feature));
        if (missing.length > 0) throw new Error(`COMPANION_BRIDGE_CAPABILITY_UNSUPPORTED: ${missing.join(",")}`);
        const priorV2Result = v2IdempotencyResults.get(request.idempotencyKey);
        if (priorV2Result) {
          if (priorV2Result.requestDigest === computePayloadDigest(request)) write(priorV2Result.event);
          else emitV2Idempotently(request, lease, {
            eventType: "FAILED",
            status: "FAILED",
            summary: "The V2 idempotency key is already bound to different execution content.",
            safeError: safeError("UNAUTHORIZED_SCOPE", "The V2 idempotency key is already bound to different execution content.", false),
          });
          return;
        }
        if (v2IdempotencyResults.size >= MAX_V2_IDEMPOTENCY_RESULTS) {
          emitV2Idempotently(request, lease, {
            eventType: "PROGRESS",
            status: "PAUSED",
            summary: "The Companion V2 idempotency result window is full; reconcile before a new request.",
            safeError: safeError("EXTERNAL_DEPENDENCY", "The Companion V2 idempotency result window is full; reconcile before a new request.", false),
          });
          return;
        }

        const ownerContextProvider = options.trustedDirectiveV2OwnerContext;
        if (!ownerContextProvider) {
          emitV2Idempotently(request, lease, {
            eventType: "FAILED",
            status: "FAILED",
            summary: "Trusted execution owner context is not bound.",
            safeError: safeError("UNAUTHORIZED_SCOPE", "Trusted execution owner context is not bound.", false),
          });
          return;
        }
        try {
          const ownerContext = await ownerContextProvider(request);
          const runtimeSource = options.sourceMutationRuntime
            ? { runtime: options.sourceMutationRuntime }
            : { createRuntime: () => options.createSourceMutationRuntime
              ? options.createSourceMutationRuntime(ownerContext)
              : getSourceMutationRuntime() };
          if (request.directive === "CONTINUE_CLOSEOUT") {
            if (!ownerContext.intent.continuationAuthority?.goalDagCompilerInput) {
              const dependency = safeError("EXTERNAL_DEPENDENCY", "A complete Cloud Goal DAG readback is not available for this closeout.", false);
              emitV2Idempotently(request, lease, {
                eventType: "PROGRESS",
                status: "PAUSED",
                summary: dependency.message,
                safeError: dependency,
              });
              return;
            }
            const dagResult = await executeTrustedGoalDagContinuationV1({
              ...runtimeSource,
              ownerContext,
              request,
              now: now(),
            });
            if (dagResult.state === "BLOCKED" || !dagResult.proof) {
              const dependency = safeError("EXTERNAL_DEPENDENCY", "The Goal DAG remains paused because at least one required prerequisite lane is not proven.", false);
              emitV2Idempotently(request, lease, {
                eventType: "PROGRESS",
                status: "PAUSED",
                summary: dependency.message,
                evidenceRefs: dagResult.evidenceRefs,
                safeError: dependency,
              });
              return;
            }
            const pendingMessage = dagResult.blockers.length > 0
              ? "The authorized Writer lane finished, but a required post-write lane remains blocked; Goal acceptance is still pending."
              : "The authorized Writer lane finished; Goal acceptance remains pending on its independent evidence readback.";
            const pending = safeError("EXTERNAL_DEPENDENCY", pendingMessage, false);
            emitV2Idempotently(request, lease, {
              eventType: "PROGRESS",
              status: "PAUSED",
              summary: pending.message,
              evidenceRefs: dagResult.evidenceRefs,
              safeError: pending,
            });
            return;
          }
          const continuation = ownerContext.intent.continuationAuthority
            ? await executeTrustedDirectiveContinuationAttemptV1({
              ...runtimeSource,
              ownerContext,
              request,
              now: now(),
            })
            : null;
          const proof = continuation?.proof ?? await executeTrustedDirectiveV2({
            ...runtimeSource,
            ...ownerContext,
            request,
            now: now(),
          });
          emitV2Idempotently(request, lease, {
            ...terminalProofOutcome(proof),
            ...(continuation ? { evidenceRefs: continuation.evidenceRefs } : {}),
          });
        } catch (error) {
          const outcome = v2ExecutionFailureOutcome(error);
          report(new Error(v2DiagnosticCode(error)));
          emitV2Idempotently(request, lease, outcome);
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
        // A bundled source-mutation runtime is not a continuation coordinator.
        // Resolve only an owner-composed continuation, and fail with an event
        // when the product composition did not provide one. The outer protocol
        // catch is diagnostic-only and otherwise leaves the closeout request
        // without a terminal response.
        const runtime = options.runtime ?? (options.createRuntime ? await getRuntime() : null);
        const continueUntilStop = options.continueUntilStop ?? runtime?.continueUntilStop;
        if (!continueUntilStop) {
          const dependency = safeError("EXTERNAL_DEPENDENCY", "The managed continuation runner is not wired in this Companion build.", false);
          write(eventFor(request, lease, {
            eventType: "PROGRESS",
            status: "PAUSED",
            summary: dependency.message,
            safeError: dependency,
          }, sequence++, now()));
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
      const runtime = await getRuntime();
      const outcome = await executor({ runtime, request, lease, authority });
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
      await consumeLines(reader);
    },
    consumeLines: async (lines: AsyncIterable<string>): Promise<void> => consumeLines(lines),
    peerCapabilities: () => peerFeatures.value,
    writerLease: () => leaseState.value,
    threadBinding: () => bindingState.value,
  };

  async function consumeLines(lines: AsyncIterable<string>): Promise<void> {
    for await (const line of lines) await handleLine(line);
  }
}

/** Stable digest helper for Desktop packaging/provenance tests. */
export function companionTransportSourceDigest(source: string): string {
  return createHash("sha256").update(source, "utf8").digest("hex");
}
