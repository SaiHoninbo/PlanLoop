import { createHash, randomUUID } from "node:crypto";
import { createInterface } from "node:readline";
import type { Readable, Writable } from "node:stream";
import {
  assertLeaseUsable,
  computePayloadDigest,
  isInformationGainAttemptV1,
  isInformationGainObservationV1,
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
  type InformationGainAttemptV1,
  type InformationGainObservationV1,
  type SafeError,
  type ThreadBinding,
  type WriterLease,
} from "@planloop/shared-contracts";
import type {
  CompanionSemanticProgressAttemptReportRequestV1,
  CompanionSemanticProgressReadRequestV1,
  CompanionSemanticProgressReadResponseV1,
} from "./companionProcess.js";
import type { ManagedCompanionRuntime, ManagedSourceMutationRuntime } from "./managedCompanionRuntime.js";
import type { ContinuationOutcome, ContinuationRunResult } from "./continuationEngine.js";
import { CONTINUATION_PROGRESS_READ_TIMEOUT_MS_V1 } from "./continuationNoNewEvidenceShadowV1.js";
import {
  executeTrustedDirectiveV2,
  type TrustedDirectiveExecutionV2OwnerContext,
} from "./trustedDirectiveExecutionV2.js";
import {
  executeTrustedDirectiveContinuationAttemptV1,
  executeTrustedGoalDagContinuationV1,
} from "./trustedDirectiveContinuationRunnerV1.js";
import type { TurnTerminalProof } from "./codexExecutionHost.js";
import { OwnerCapabilitySocketClientError } from "./ownerCapabilitySocketClient.js";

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
  /** Updates the owner-held Cloud authority projection after a Host accepted a validated renewal. */
  readonly onWriterLeaseUpdated?: (lease: WriterLease) => void;
  /** The Desktop-owned output stream. Only validated envelopes are written here. */
  readonly output: Writable;
  /** Optional owner callback. Without it, directives fail closed and do not execute. */
  readonly executeDirective?: CompanionDirectiveExecutor;
  /** Fresh owner-held intent/admission/capability context; never reconstructed from V2 wire fields. */
  readonly trustedDirectiveV2OwnerContext?: (request: DirectiveRequestEnvelopeV2) => Promise<TrustedDirectiveExecutionV2OwnerContext>;
  /** Packaged Desktop entrypoint requires durable same-Run closeout checkpoints before V2 mutation. */
  readonly requireDurableV2ContinuationCheckpoint?: boolean;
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
const MAX_PENDING_SEMANTIC_PROGRESS_READS = 32;
// Shared with the observer so timeout resolution cannot leak pending slots.
const SEMANTIC_PROGRESS_READ_TIMEOUT_MS = CONTINUATION_PROGRESS_READ_TIMEOUT_MS_V1;
const SEMANTIC_PROGRESS_RESPONSE_KEYS = [
  "contractVersion", "messageType", "requestId", "scope", "attempt", "observedThrough", "gains",
] as const;
const SEMANTIC_PROGRESS_SCOPE_KEYS = [
  "organizationId", "workspaceId", "sessionId", "deviceId", "goalId", "goalVersionId", "goalVersionDigest",
  "repositoryId", "repositoryBindingId", "jobId", "executionRunId", "authorityRevision",
] as const;
const INFORMATION_GAIN_ATTEMPT_KEYS = [
  "goalId", "repositoryId", "executionRunId", "authorityRevision", "laneId", "strategyId",
  "turn", "attemptOrdinal", "completionOrdinal", "startedAt", "completedAt",
] as const;

interface PendingSemanticProgressReadV1 {
  readonly scope: CompanionSemanticProgressReadRequestV1["scope"];
  readonly baselineSemanticRevision: number;
  readonly attempt: InformationGainAttemptV1;
  readonly resolve: (observation: unknown | null) => void;
  timeout: ReturnType<typeof setTimeout>;
}

function isWriterLeaseFrame(line: string): boolean {
  try { return parseLine(line).messageType === "writer.lease"; }
  catch { return false; }
}

function hasExactKeys(value: Record<string, unknown>, keys: readonly string[]): boolean {
  const actual = Object.keys(value).sort();
  const expected = [...keys].sort();
  return actual.length === expected.length && actual.every((key, index) => key === expected[index]);
}

function sameInformationGainAttemptV1(
  actual: unknown,
  expected: InformationGainAttemptV1,
): actual is InformationGainAttemptV1 {
  if (!isInformationGainAttemptV1(actual) || !hasExactKeys(actual as unknown as Record<string, unknown>, INFORMATION_GAIN_ATTEMPT_KEYS)) return false;
  return INFORMATION_GAIN_ATTEMPT_KEYS.every(key => actual[key] === expected[key]);
}

function isSemanticProgressScopeV1(value: unknown): value is CompanionSemanticProgressReadRequestV1["scope"] {
  if (!value || typeof value !== "object" || Array.isArray(value)) return false;
  const scope = value as Record<string, unknown>;
  if (!hasExactKeys(scope, SEMANTIC_PROGRESS_SCOPE_KEYS)) return false;
  const uuid = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/iu;
  return [
    scope.organizationId, scope.workspaceId, scope.sessionId, scope.deviceId,
    scope.goalId, scope.goalVersionId, scope.repositoryId, scope.repositoryBindingId,
    scope.jobId, scope.executionRunId,
  ].every(value => typeof value === "string" && uuid.test(value))
    && typeof scope.goalVersionDigest === "string" && /^[a-f0-9]{64}$/u.test(scope.goalVersionDigest)
    && Number.isSafeInteger(scope.authorityRevision) && (scope.authorityRevision as number) > 0;
}

function sameSemanticProgressScopeV1(
  actual: unknown,
  expected: CompanionSemanticProgressReadRequestV1["scope"],
): boolean {
  return isSemanticProgressScopeV1(actual)
    && SEMANTIC_PROGRESS_SCOPE_KEYS.every(key => actual[key] === expected[key]);
}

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
    // A result may arrive after the dispatch window. This expiry only
    // describes the notification, never a new directive or lease.
    expiresAt: now >= Date.parse(request.expiresAt)
      ? new Date(now + Math.min(30_000, request.timeoutMs)).toISOString()
      : request.expiresAt,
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

function terminalProofOutcome(proof: TurnTerminalProof, retryInterrupted = true): CompanionDirectiveExecutionOutcome {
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
        safeError: safeError("EXTERNAL_DEPENDENCY", "Codex turn ended before successful completion.", retryInterrupted),
      };
  }
}

function v2ExecutionFailureOutcome(error: unknown): CompanionDirectiveExecutionOutcome {
  const code = error && typeof error === "object" && "code" in error && typeof error.code === "string"
    ? error.code
    : error instanceof Error ? error.message : "";
  if (code === "TRUSTED_CONTINUATION_PRIOR_TERMINAL_READBACK_IDENTITY_MISMATCH"
    || code === "TRUSTED_CONTINUATION_PRIOR_TERMINAL_CANDIDATE_MISMATCH") {
    const message = "The exact terminal Job/Run readback is incomplete; Writer and Repair remain stopped.";
    return { eventType: "PROGRESS", status: "PAUSED", summary: message, safeError: safeError("EXTERNAL_DEPENDENCY", message, false) };
  }
  if (code.includes("TRUSTED_CONTINUATION_DAG") || code.includes("TRUSTED_CONTINUATION_READONLY")) {
    const diagnostic = /^[A-Z0-9:_-]{1,160}$/u.test(code) ? code : "TRUSTED_CONTINUATION_READBACK_NOT_PROVEN";
    const message = `The authenticated Goal readback or a required read-only lane could not be verified (${diagnostic}); closeout is paused without executing a Writer.`;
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

/** Bounded event text only; it does not feed authority, evidence, or scheduling. */
export function formatAcc2ShadowObservationSummaryV1(
  shadow: ContinuationRunResult["accelerationNoNewEvidenceV1"],
): string | null {
  if (!shadow || shadow.mode !== "SHADOW"
    || shadow.normalPathDisposition !== "CONTINUE_NORMAL_GOVERNED_PATH"
    || shadow.executionControl !== "NONE" || shadow.enforcement !== "DISABLED"
    || shadow.observations.length > 1_024 || shadow.wouldBlockStrategyIds.length > shadow.observations.length) return null;
  let present = 0;
  let none = 0;
  let notProven = 0;
  let historyMore = false;
  const reportedAttemptDigests = new Set<string>();
  const reportedStrategyIds = new Set<string>();
  const observedWouldBlockStrategies = new Set<string>();
  for (const observation of shadow.observations) {
    if (observation.informationGain === "PRESENT") present += 1;
    else if (observation.informationGain === "NONE") none += 1;
    else if (observation.informationGain === "NOT_PROVEN") notProven += 1;
    else return null;
    if (observation.disposition === "WOULD_BLOCK_STRATEGY") observedWouldBlockStrategies.add(observation.attempt.strategyId);
    const history = observation.observation?.sharedGoalProgressV1?.reportedAttemptHistoryV1;
    if (history) {
      if (history.source !== "CLOUD_DEVICE_SIGNED_SHADOW_REPORTS" || history.attemptAttribution !== "NOT_PROVEN"
        || history.reports.length > 64) return null;
      historyMore = historyMore || history.hasMore;
      for (const report of history.reports) {
        if (!/^[a-f0-9]{64}$/u.test(report.reportDigest)
          || !/^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/u.test(report.attempt.strategyId)) return null;
        if (reportedAttemptDigests.size < 1_024) reportedAttemptDigests.add(report.reportDigest);
        else if (!reportedAttemptDigests.has(report.reportDigest)) historyMore = true;
        if (reportedStrategyIds.size < 1_024) reportedStrategyIds.add(report.attempt.strategyId);
        else if (!reportedStrategyIds.has(report.attempt.strategyId)) historyMore = true;
      }
    }
  }
  const declaredWouldBlockStrategies = shadow.wouldBlockStrategyIds;
  // The Shadow evaluator marks a strategy only after two consecutive NONE
  // observations; reject an internally inconsistent summary before emitting it.
  if (new Set(declaredWouldBlockStrategies).size !== declaredWouldBlockStrategies.length
    || declaredWouldBlockStrategies.some(strategyId => !/^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/u.test(strategyId))
    || JSON.stringify([...observedWouldBlockStrategies].sort()) !== JSON.stringify([...declaredWouldBlockStrategies].sort())
    || declaredWouldBlockStrategies.length * 2 > none) return null;
  const summary = `ACC2_SHADOW_V1 attempts=${shadow.observations.length} present=${present} none=${none} not_proven=${notProven} would_block_strategies=${declaredWouldBlockStrategies.length} reported_attempts=${reportedAttemptDigests.size} reported_strategies=${reportedStrategyIds.size} history_more=${historyMore ? 1 : 0} history_attribution=NOT_PROVEN control=NONE enforcement=DISABLED`;
  return SAFE_SUMMARY.test(summary) ? summary : null;
}

function withAcc2ShadowSummaryV1(
  summary: string,
  shadow: ContinuationRunResult["accelerationNoNewEvidenceV1"],
): string {
  const shadowSummary = formatAcc2ShadowObservationSummaryV1(shadow);
  if (!shadowSummary) return summary;
  const combined = `${summary} ${shadowSummary}`;
  return SAFE_SUMMARY.test(combined) ? combined : summary;
}

function continuationOutcome(result: ContinuationRunResult): CompanionDirectiveExecutionOutcome {
  const outcome: ContinuationOutcome = result.after.outcome;
  const summary = withAcc2ShadowSummaryV1(
    `Continuation ${outcome} after ${result.turns} turn${result.turns === 1 ? "" : "s"}.`,
    result.accelerationNoNewEvidenceV1,
  );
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
 * Strict newline-delimited transport for existing bridge envelopes.
 * ACC-2 semantic progress is a bounded read-only sidecar; its responses are
 * correlated out-of-band so a directive awaiting a readback cannot block its
 * own response line behind itself. Execution authority stays owner-controlled.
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
  let lastAcceptedRenewal: WriterLease | null = null;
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
  const v2IdempotencyResults = new Map<string, {
    requestDigest: string;
    event: ExecutionEventEnvelope;
    /** True only for a pre-mutation pause or an exact terminal-readback pause whose retry must take the read-only terminal branch. */
    safeToReevaluate: boolean;
    terminalOnly: boolean;
  }>();
  // Ephemeral request/response correlation only. ACC-2 attempts and source
  // projections are never written into a checkpoint or recovery record.
  const pendingSemanticProgressReads = new Map<string, PendingSemanticProgressReadV1>();

  const write = (value: unknown): void => {
    const encoded = `${JSON.stringify(value)}\n`;
    if (Buffer.byteLength(encoded, "utf8") > MAX_LINE_BYTES) throw new Error("COMPANION_BRIDGE_FRAME_TOO_LARGE: output frame exceeds the bounded limit");
    options.output.write(encoded);
  };
  const requestSemanticProgressAttemptReportV1 = (
    scope: CompanionSemanticProgressReadRequestV1["scope"],
    baselineSemanticRevision: number,
    attempt: InformationGainAttemptV1,
  ): void => {
    if (!localCapabilities?.features.includes("semantic.progress.attempt.report")
      || !peerFeatures.value?.features.includes("semantic.progress.attempt.report")
      || !isSemanticProgressScopeV1(scope) || !Number.isSafeInteger(baselineSemanticRevision)
      || baselineSemanticRevision < 0 || !isInformationGainAttemptV1(attempt)
      || !/^acc2-v1-[a-f0-9]{64}$/u.test(attempt.strategyId)
      || attempt.goalId !== scope.goalId
      || attempt.repositoryId !== scope.repositoryId
      || attempt.executionRunId !== scope.executionRunId
      || attempt.authorityRevision !== scope.authorityRevision) return;
    try {
      const issuedAt = new Date(now()).toISOString();
      const report: CompanionSemanticProgressAttemptReportRequestV1 = {
        contractVersion: 1,
        messageType: "semantic.progress.attempt.report.request",
        requestId: randomUUID(),
        nonce: randomUUID(),
        issuedAt,
        scope,
        baselineSemanticRevision,
        attempt,
      };
      write(report);
    } catch {
      // Attempt-history telemetry is best-effort and never changes execution.
    }
  };
  const requestSemanticProgressReadV1 = (
    scope: CompanionSemanticProgressReadRequestV1["scope"],
    baselineSemanticRevision: number,
    attempt: InformationGainAttemptV1,
  ): Promise<unknown | null> => {
    if (!localCapabilities?.features.includes("semantic.progress.read")
      || !peerFeatures.value?.features.includes("semantic.progress.read")
      || !isSemanticProgressScopeV1(scope) || !Number.isSafeInteger(baselineSemanticRevision)
      || baselineSemanticRevision < 0 || !isInformationGainAttemptV1(attempt)
      || attempt.goalId !== scope.goalId
      || attempt.repositoryId !== scope.repositoryId
      || attempt.executionRunId !== scope.executionRunId
      || attempt.authorityRevision !== scope.authorityRevision
      || pendingSemanticProgressReads.size >= MAX_PENDING_SEMANTIC_PROGRESS_READS) {
      return Promise.resolve(null);
    }
    const requestId = randomUUID();
    const request: CompanionSemanticProgressReadRequestV1 = {
      contractVersion: 1,
      messageType: "semantic.progress.read.request",
      requestId,
      scope,
      baselineSemanticRevision,
      attempt,
    };
    return new Promise(resolve => {
      let pending!: PendingSemanticProgressReadV1;
      const finish = (observation: unknown | null): void => {
        if (pendingSemanticProgressReads.get(requestId) !== pending) return;
        clearTimeout(pending.timeout);
        pendingSemanticProgressReads.delete(requestId);
        resolve(observation);
      };
      pending = {
        scope: Object.freeze({ ...scope }),
        baselineSemanticRevision,
        attempt,
        resolve: finish,
        timeout: setTimeout(() => finish(null), SEMANTIC_PROGRESS_READ_TIMEOUT_MS),
      };
      pendingSemanticProgressReads.set(requestId, pending);
      try {
        write(request);
        requestSemanticProgressAttemptReportV1(scope, baselineSemanticRevision, attempt);
      } catch {
        finish(null);
      }
    });
  };
  const handleSemanticProgressReadResponseV1 = (line: string): boolean => {
    let raw: Record<string, unknown>;
    try {
      raw = parseLine(line);
    } catch {
      return false;
    }
    if (raw.messageType !== "semantic.progress.read.response") return false;
    const requestId = typeof raw.requestId === "string" ? raw.requestId : "";
    const pending = requestId ? pendingSemanticProgressReads.get(requestId) : undefined;
    if (!pending) return true;
    const readback = raw as unknown as CompanionSemanticProgressReadResponseV1;
    const responseKeysMatch = hasExactKeys(raw, SEMANTIC_PROGRESS_RESPONSE_KEYS)
      || hasExactKeys(raw, [...SEMANTIC_PROGRESS_RESPONSE_KEYS, "sharedGoalProgressV1"]);
    let observation: InformationGainObservationV1 | null = null;
    if (responseKeysMatch
      && raw.contractVersion === 1
      && raw.requestId === requestId
      && sameSemanticProgressScopeV1(raw.scope, pending.scope)
      && sameInformationGainAttemptV1(raw.attempt, pending.attempt)
      && typeof raw.observedThrough === "string"
      && Number.isFinite(Date.parse(raw.observedThrough))
      && new Date(raw.observedThrough).toISOString() === raw.observedThrough
      && isInformationGainObservationV1({
        contractVersion: readback.contractVersion,
        attempt: readback.attempt,
        gains: readback.gains,
        ...(readback.sharedGoalProgressV1 === undefined ? {} : { sharedGoalProgressV1: readback.sharedGoalProgressV1 }),
      })) {
      const attemptCompletedAt = Date.parse(pending.attempt.completedAt);
      const observedThrough = Date.parse(readback.observedThrough);
      const gains = readback.gains;
      const timestampsAreBounded = Number.isFinite(attemptCompletedAt)
        && observedThrough >= attemptCompletedAt
        && Object.values(gains).every(gain => {
          const observedAt = Date.parse(gain.observedAt);
          return Number.isFinite(observedAt) && observedAt >= attemptCompletedAt && observedAt <= observedThrough;
        });
      // Desktop reads the current binding's page. It may include other
      // Jobs/Runs, but the revision and the requested baseline must match.
      const progress = readback.sharedGoalProgressV1;
      const sharedProgressMatches = progress === undefined
        || (progress.baselineSemanticRevision === pending.baselineSemanticRevision
          && Date.parse(progress.observedAt) >= attemptCompletedAt
          && Date.parse(progress.observedAt) <= observedThrough
          && (progress.reportedAttemptHistoryV1?.reports.every(report =>
            report.attempt.authorityRevision === pending.scope.authorityRevision) ?? true));
      if (timestampsAreBounded && sharedProgressMatches) {
        observation = {
          contractVersion: 1,
          attempt: pending.attempt,
          gains,
          ...(readback.sharedGoalProgressV1 === undefined ? {} : { sharedGoalProgressV1: readback.sharedGoalProgressV1 }),
        };
      }
    }
    pending.resolve(observation);
    return true;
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
  const emitV2Idempotently = (
    request: DirectiveRequestEnvelopeV2,
    lease: WriterLease,
    outcome: CompanionDirectiveExecutionOutcome,
    safeToReevaluate = false,
    terminalOnly = false,
  ): void => {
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
    const emittedAt = now();
    const eligible = safeToReevaluate && outcome.safeError?.retryable === true
      && emittedAt < Date.parse(request.expiresAt);
    const event = eventForV2(request, lease, outcome.safeError?.retryable && !eligible
      ? { ...outcome, safeError: { ...outcome.safeError, retryable: false } }
      : outcome, sequence++, emittedAt);
    // Cache before writing to the pipe: an ambiguous output failure must not
    // permit the same live-session idempotency key to execute a second Writer.
    v2IdempotencyResults.set(request.idempotencyKey, { requestDigest, event, safeToReevaluate: eligible, terminalOnly });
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
        const currentTime = now();
        assertLeaseUsable(lease, currentTime, authority.fencingToken);
        const previous = leaseState.value;
        let hostUpdated = false;
        let renewalAccepted = false;
        if (previous) {
          const sameImmutableIdentity = lease.leaseId === previous.leaseId
            && lease.ownerId === previous.ownerId
            && lease.repositoryBindingId === previous.repositoryBindingId
            && lease.executionRunId === previous.executionRunId
            && lease.scopeDigest === previous.scopeDigest
            && lease.expectedHead === previous.expectedHead
            && JSON.stringify(lease.allowedRelativePaths) === JSON.stringify(previous.allowedRelativePaths)
            && lease.issuedAt === previous.issuedAt
            && lease.epoch === previous.epoch
            && lease.fencingToken === previous.fencingToken;
          if (!sameImmutableIdentity) throw new Error("COMPANION_BRIDGE_LEASE_RENEWAL_IDENTITY_MISMATCH: renewal changed the admitted Run, scope or fencing identity");
          if (Date.parse(previous.expiresAt) <= currentTime) throw new Error("COMPANION_BRIDGE_LEASE_RENEWAL_LATE: an expired lease cannot be revived");
          const duplicate = lease.expiresAt === previous.expiresAt && lease.renewBy === previous.renewBy;
          if (!duplicate && (Date.parse(lease.expiresAt) <= Date.parse(previous.expiresAt)
            || Date.parse(lease.renewBy) <= Date.parse(previous.renewBy))) {
            throw new Error("COMPANION_BRIDGE_LEASE_RENEWAL_NOT_MONOTONIC: lease expiry and renewBy must both advance");
          }
          if (!duplicate && runtimePromise) hostUpdated = (await runtimePromise).ingress.updateWriterLease(lease);
          if (!duplicate && !hostUpdated && sourceMutationRuntimePromise) {
            hostUpdated = (await sourceMutationRuntimePromise).ingress.updateWriterLease(lease);
          }
          if (!duplicate && !hostUpdated) throw new Error("COMPANION_BRIDGE_LEASE_RENEWAL_HOST_UNAVAILABLE: no active Host accepted this lease update");
          renewalAccepted = duplicate
            && lastAcceptedRenewal !== null
            && lastAcceptedRenewal.leaseId === lease.leaseId
            && lastAcceptedRenewal.executionRunId === lease.executionRunId
            && lastAcceptedRenewal.epoch === lease.epoch
            && lastAcceptedRenewal.fencingToken === lease.fencingToken
            && lastAcceptedRenewal.expiresAt === lease.expiresAt
            && lastAcceptedRenewal.renewBy === lease.renewBy;
        }
        if (hostUpdated) {
          options.onWriterLeaseUpdated?.(lease);
          lastAcceptedRenewal = lease;
          renewalAccepted = true;
        }
        leaseState.value = lease;
        if (renewalAccepted) write({
          contractVersion: 1,
          messageType: "writer.lease.renewal.accepted",
          leaseId: lease.leaseId,
          executionRunId: lease.executionRunId,
          epoch: lease.epoch,
          fencingToken: lease.fencingToken,
          expiresAt: lease.expiresAt,
        });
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
        parseThreadResumeRequest(raw);
        throw new Error("COMPANION_BRIDGE_THREAD_RESUME_UNAVAILABLE: this bridge has no thread.resume adapter; use the existing owner-admitted execution recovery path");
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
        if (request.directive === "CONTINUE_CLOSEOUT"
          && options.requireDurableV2ContinuationCheckpoint === true
          && !process.env.PLANLOOP_CONTINUATION_CHECKPOINT_ROOT) {
          const dependency = safeError("EXTERNAL_DEPENDENCY", "Desktop has not supplied its private durable continuation checkpoint store; V2 closeout is paused before executing Writer or Repair.", false);
          emitV2Idempotently(request, lease, {
            eventType: "PROGRESS",
            status: "PAUSED",
            summary: dependency.message,
            safeError: dependency,
          }, true);
          return;
        }
        const priorV2Result = v2IdempotencyResults.get(request.idempotencyKey);
        if (priorV2Result) {
          if (priorV2Result.requestDigest !== computePayloadDigest(request)) {
            emitV2Idempotently(request, lease, {
              eventType: "FAILED",
              status: "FAILED",
              summary: "The V2 idempotency key is already bound to different execution content.",
              safeError: safeError("UNAUTHORIZED_SCOPE", "The V2 idempotency key is already bound to different execution content.", false),
            });
            return;
          }
          if (!priorV2Result.safeToReevaluate || now() >= Date.parse(request.expiresAt)) {
            write(priorV2Result.event);
            return;
          }
          // A flagged retry is safe either because the earlier pause preceded
          // mutation, or because an exact Cloud terminal readback proved the
          // completed Job/Run and the next evaluation is read-only. Fresh
          // context and the durable checkpoint still gate every lane.
          v2IdempotencyResults.delete(request.idempotencyKey);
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
        const terminalOnly = priorV2Result?.terminalOnly === true;
        let readingOwner = true;
        try {
          const ownerContext = await ownerContextProvider(request);
          readingOwner = false;
          const runtimeSource = options.sourceMutationRuntime
            ? { runtime: options.sourceMutationRuntime }
            : { createRuntime: () => {
              if (!options.createSourceMutationRuntime) return getSourceMutationRuntime();
              // Expose this exact live ingress to the priority renewal
              // handler only for the lifetime of the admitted directive.
              sourceMutationRuntimePromise = Promise.resolve(options.createSourceMutationRuntime(ownerContext));
              return sourceMutationRuntimePromise;
            } };
          if (request.directive === "CONTINUE_CLOSEOUT") {
            if (!ownerContext.intent.continuationAuthority?.goalDagCompilerInput) {
              const dependency = safeError("EXTERNAL_DEPENDENCY", "A complete Cloud Goal DAG readback is not available for this closeout.", true);
              emitV2Idempotently(request, lease, {
                eventType: "PROGRESS",
                status: "PAUSED",
                summary: dependency.message,
                safeError: dependency,
              }, true, terminalOnly);
              return;
            }
            const dagResult = await executeTrustedGoalDagContinuationV1({
              ...runtimeSource,
              terminalOnly,
              ownerContext,
              request,
              readSemanticProgressObservationV1: ({ scope, baselineSemanticRevision, attempt }) =>
                requestSemanticProgressReadV1(scope, baselineSemanticRevision, attempt),
              reportSemanticProgressAttemptV1: ({ scope, baselineSemanticRevision, attempt }) =>
                requestSemanticProgressAttemptReportV1(scope, baselineSemanticRevision, attempt),
              readNow: now,
            });
            if (dagResult.resumeDispositionV1 === "PRIOR_TERMINAL_READONLY") {
              const pmAcceptance = dagResult.pmAcceptanceReadback?.state === "RECORDED"
                ? ` PM acceptance ${dagResult.pmAcceptanceReadback.acceptanceId} is recorded as ${dagResult.pmAcceptanceReadback.decision}; it does not close the Goal.`
                : dagResult.pmAcceptanceReadback?.state === "ABSENT"
                  ? " No PM acceptance record exists for this exact Job/Run."
                  : dagResult.pmAcceptanceReadback?.state === "UNAVAILABLE"
                    ? " PM acceptance readback is unavailable."
                    : " PM acceptance was not read back.";
              const summary = withAcc2ShadowSummaryV1(
                `The exact Job/Run already has a Cloud terminal readback. No Writer or Repair was re-run; ${dagResult.blockers.length} closeout blockers remain. Goal acceptance is still pending.${pmAcceptance}`,
                dagResult.continuation?.accelerationNoNewEvidenceV1,
              );
              // The exact prior-terminal branch is read-only and safe to
              // re-evaluate after fresh evidence; surface that property to
              // Desktop so it can wait for a changed Cloud snapshot instead
              // of permanently suppressing this Run after one PAUSED event.
              const pending = safeError("EXTERNAL_DEPENDENCY", summary, true);
              emitV2Idempotently(request, lease, {
                eventType: "PROGRESS",
                status: "PAUSED",
                summary: pending.message,
                evidenceRefs: dagResult.evidenceRefs,
                safeError: pending,
              }, true, true);
              return;
            }
            if (dagResult.proof && dagResult.proof.status !== "completed") {
              // A recorded terminal outcome has already settled this turn.
              // Reconciliation must not replay the Writer under the same key.
              emitV2Idempotently(request, lease, {
                ...terminalProofOutcome(dagResult.proof, false),
                evidenceRefs: dagResult.evidenceRefs,
              });
              return;
            }
            if (dagResult.state === "BLOCKED" || !dagResult.proof) {
              const blockerCodes = dagResult.blockers
                .filter(blocker => /^[A-Z0-9:_-]{1,160}$/u.test(blocker))
                .slice(0, 8)
                .join(",");
              const detail = blockerCodes ? ` (${blockerCodes})` : "";
              const dependency = safeError(
                "EXTERNAL_DEPENDENCY",
                withAcc2ShadowSummaryV1(
                  `The Goal DAG remains paused because at least one required prerequisite lane is not proven${detail}.`,
                  dagResult.continuation?.accelerationNoNewEvidenceV1,
                ),
                !dagResult.proof,
              );
              emitV2Idempotently(request, lease, {
                eventType: "PROGRESS",
                status: "PAUSED",
                summary: dependency.message,
                evidenceRefs: dagResult.evidenceRefs,
                safeError: dependency,
              }, !dagResult.proof, terminalOnly);
              return;
            }
            const mutationLaneLabel = dagResult.laneId === "repair:goal" ? "Repair" : "Writer";
            const pmAcceptance = dagResult.pmAcceptanceReadback?.state === "RECORDED"
              ? `PM acceptance ${dagResult.pmAcceptanceReadback.acceptanceId} is recorded as ${dagResult.pmAcceptanceReadback.decision} through ${dagResult.pmAcceptanceReadback.acceptedClaimCeiling ?? "no claim ceiling"} (decision ${dagResult.pmAcceptanceReadback.decisionDigest}); it does not close the Goal.`
              : dagResult.pmAcceptanceReadback?.state === "ABSENT"
                ? "No PM acceptance record exists for this exact Job/Run."
                : dagResult.pmAcceptanceReadback?.state === "UNAVAILABLE"
                  ? "PM acceptance readback is unavailable."
                  : "PM acceptance was not read back.";
            const pendingMessage = withAcc2ShadowSummaryV1(dagResult.blockers.length > 0
              ? `The authorized ${mutationLaneLabel} lane finished, but a required post-write lane remains blocked; Goal acceptance is still pending. ${pmAcceptance}`
              : `The authorized ${mutationLaneLabel} lane finished. No Goal-closure authority was exercised, so Goal acceptance remains pending. ${pmAcceptance}`,
            dagResult.continuation?.accelerationNoNewEvidenceV1);
            const terminalReadbackAllowsReevaluation = dagResult.terminalReadbackConfirmedV1 === true;
            const pending = safeError("EXTERNAL_DEPENDENCY", pendingMessage, terminalReadbackAllowsReevaluation);
            emitV2Idempotently(request, lease, {
              eventType: "PROGRESS",
              status: "PAUSED",
              summary: pending.message,
              evidenceRefs: dagResult.evidenceRefs,
              safeError: pending,
            }, terminalReadbackAllowsReevaluation, true);
            return;
          }
          const continuation = ownerContext.intent.continuationAuthority
            ? await executeTrustedDirectiveContinuationAttemptV1({
              ...runtimeSource,
              ownerContext,
              request,
              readNow: now,
            })
            : null;
          const proof = continuation?.proof ?? await executeTrustedDirectiveV2({
            ...runtimeSource,
            ...ownerContext,
            request,
            readNow: now,
          });
          emitV2Idempotently(request, lease, {
            ...terminalProofOutcome(proof),
            ...(continuation ? { evidenceRefs: continuation.evidenceRefs } : {}),
          });
        } catch (error) {
          const diagnosticCode = v2DiagnosticCode(error);
          report(new Error(diagnosticCode));
          if (readingOwner && request.directive === "CONTINUE_CLOSEOUT"
            && error instanceof OwnerCapabilitySocketClientError
            && (error.code === "OWNER_NOT_READY" || error.code === "REQUEST_TIMEOUT")) {
            const summary = "The owner read timed out or was unavailable before execution.";
            emitV2Idempotently(request, lease, {
              eventType: "PROGRESS", status: "PAUSED", summary,
              safeError: { ...safeError("INTERNAL_RETRYABLE", summary, true), retryAfterMs: 1_000 },
            }, true, terminalOnly);
          } else {
            emitV2Idempotently(request, lease, v2ExecutionFailureOutcome(error));
          }
        } finally {
          if (options.createSourceMutationRuntime) sourceMutationRuntimePromise = null;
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
    // A closeout handler can await this parent readback. Handle its response
    // outside the directive FIFO so a read can never queue behind its waiter.
    if (handleSemanticProgressReadResponseV1(line)) return Promise.resolve();
    // WriterLease renewal must not wait behind the long-running directive whose
    // lease it renews. All other execution/control requests retain FIFO order.
    if (isWriterLeaseFrame(line)) return handle(line);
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
    const pendingControlUpdates = new Set<Promise<void>>();
    for await (const line of lines) {
      const priorityLeaseUpdate = isWriterLeaseFrame(line);
      const work = handleLine(line);
      if (priorityLeaseUpdate) {
        pendingControlUpdates.add(work);
        void work.then(() => pendingControlUpdates.delete(work), () => pendingControlUpdates.delete(work));
      } else {
        // Do not stop reading stdin while a directive awaits Codex. This keeps
        // the authenticated lease-renewal control frame live during the turn.
        void work.catch(report);
      }
    }
    await queue;
    if (pendingControlUpdates.size > 0) await Promise.allSettled([...pendingControlUpdates]);
  }
}

/** Stable digest helper for Desktop packaging/provenance tests. */
export function companionTransportSourceDigest(source: string): string {
  return createHash("sha256").update(source, "utf8").digest("hex");
}
