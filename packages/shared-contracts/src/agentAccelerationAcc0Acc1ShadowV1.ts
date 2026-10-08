import { createHash } from "node:crypto";

/** ACC-0/ACC-1 are projections and observations only. They never issue authority. */
export const AGENT_ACCELERATION_CONTRACT_VERSION_V1 = 1 as const;

export const ACCELERATION_TRACE_EVENT_CLASSES_V1 = [
  "USEFUL_EXECUTION",
  "TOOL_WAIT",
  "DUPLICATE_CONTEXT",
  "DUPLICATE_SEARCH",
  "DUPLICATE_REASONING",
  "DUPLICATE_GOVERNANCE",
  "EVIDENCE_REUSED",
  "EVIDENCE_INVALIDATED",
  "NO_NEW_EVIDENCE",
  "VERIFICATION_EXECUTION",
  "VERIFICATION_SKIPPED_REUSABLE",
  "ENVIRONMENT_BOOTSTRAP",
  "RUNTIME_REUSED",
  "REPAIR_EXECUTION",
] as const;
export type AccelerationTraceEventClassV1 = typeof ACCELERATION_TRACE_EVENT_CLASSES_V1[number];

export const ACCELERATION_TRACE_LATENCY_DISPOSITIONS_V1 = ["AVOIDABLE", "NOT_AVOIDABLE", "UNKNOWN"] as const;
export type AccelerationTraceLatencyDispositionV1 = typeof ACCELERATION_TRACE_LATENCY_DISPOSITIONS_V1[number];
export type AccelerationTraceProvenanceV1 = "OBSERVED" | "DERIVED" | "UNKNOWN";

/** Bounded codes only: free-form model explanations are not a latency authority. */
export const ACCELERATION_TRACE_CLASSIFICATION_REASONS_V1 = [
  "NORMAL_GOVERNED_LANE_COMPLETED",
  "NORMAL_GOVERNED_LANE_FAILED",
  "OBSERVED_TOOL_WAIT",
  "EXPLICIT_DUPLICATE_CONTEXT",
  "EXPLICIT_DUPLICATE_SEARCH",
  "EXPLICIT_DUPLICATE_REASONING",
  "EXPLICIT_DUPLICATE_GOVERNANCE",
  "EXACT_EVIDENCE_REUSED",
  "EVIDENCE_INVALIDATED_BY_SOURCE_REVISION",
  "NO_NEW_EVIDENCE_OBSERVED",
  "REQUIRED_VERIFICATION_EXECUTED",
  "VERIFICATION_SKIPPED_FOR_REUSABLE_EVIDENCE",
  "ENVIRONMENT_BOOTSTRAP_OBSERVED",
  "RUNTIME_REUSED_BY_EXACT_IDENTITY",
  "REPAIR_EXECUTED",
] as const;
export type AccelerationTraceClassificationReasonV1 = typeof ACCELERATION_TRACE_CLASSIFICATION_REASONS_V1[number];

export interface AccelerationTraceEventV1 {
  readonly goalId: string;
  readonly executionRunId: string;
  readonly laneId: string;
  readonly strategyId: string;
  readonly eventClass: AccelerationTraceEventClassV1;
  readonly startedAt: string;
  readonly completedAt: string;
  readonly durationMs: number;
  readonly classificationReason: AccelerationTraceClassificationReasonV1 | null;
  readonly provenance: AccelerationTraceProvenanceV1;
  readonly sourceRefs: readonly string[];
  /** Required to keep avoidable latency explicit rather than inferred. */
  readonly latencyDisposition: AccelerationTraceLatencyDispositionV1;
}

export type AccelerationTraceObserverV1 = (event: AccelerationTraceEventV1) => void | Promise<void>;

export interface AccelerationTraceEventClassBreakdownV1 {
  readonly eventCount: number;
  /** Sum of measured event durations; parallel intervals are not wall time. */
  readonly summedEventDurationMs: number;
}

export interface AccelerationTraceLatencyBreakdownV1 {
  readonly contractVersion: typeof AGENT_ACCELERATION_CONTRACT_VERSION_V1;
  readonly byEventClass: Readonly<Record<AccelerationTraceEventClassV1, AccelerationTraceEventClassBreakdownV1>>;
  readonly summedObservedEventDurationMs: number;
  /** Null means no qualifying observation established an avoidable duration. */
  readonly avoidableLatencyMs: number | null;
  readonly unknownLatencyMs: number;
  readonly invalidEventCount: number;
}

const IDENTIFIER = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/u;
const SHA256 = /^[a-f0-9]{64}$/iu;
const MAX_EVENT_DURATION_MS = 31_536_000_000;
const MAX_TRACE_EVENTS = 100_000;

const TRACE_REASON_BY_EVENT_CLASS: Readonly<Record<AccelerationTraceEventClassV1, readonly AccelerationTraceClassificationReasonV1[]>> = {
  USEFUL_EXECUTION: ["NORMAL_GOVERNED_LANE_COMPLETED", "NORMAL_GOVERNED_LANE_FAILED"],
  TOOL_WAIT: ["OBSERVED_TOOL_WAIT"],
  DUPLICATE_CONTEXT: ["EXPLICIT_DUPLICATE_CONTEXT"],
  DUPLICATE_SEARCH: ["EXPLICIT_DUPLICATE_SEARCH"],
  DUPLICATE_REASONING: ["EXPLICIT_DUPLICATE_REASONING"],
  DUPLICATE_GOVERNANCE: ["EXPLICIT_DUPLICATE_GOVERNANCE"],
  EVIDENCE_REUSED: ["EXACT_EVIDENCE_REUSED"],
  EVIDENCE_INVALIDATED: ["EVIDENCE_INVALIDATED_BY_SOURCE_REVISION"],
  NO_NEW_EVIDENCE: ["NO_NEW_EVIDENCE_OBSERVED"],
  VERIFICATION_EXECUTION: ["REQUIRED_VERIFICATION_EXECUTED"],
  VERIFICATION_SKIPPED_REUSABLE: ["VERIFICATION_SKIPPED_FOR_REUSABLE_EVIDENCE"],
  ENVIRONMENT_BOOTSTRAP: ["ENVIRONMENT_BOOTSTRAP_OBSERVED"],
  RUNTIME_REUSED: ["RUNTIME_REUSED_BY_EXACT_IDENTITY"],
  REPAIR_EXECUTION: ["REPAIR_EXECUTED"],
};

function isIdentifier(value: unknown): value is string {
  return typeof value === "string" && IDENTIFIER.test(value);
}

function compareIdentifiers(left: string, right: string): number {
  return left < right ? -1 : left > right ? 1 : 0;
}

function isTimestamp(value: unknown): value is string {
  return typeof value === "string" && Number.isFinite(Date.parse(value));
}

export function isAccelerationTraceEventV1(value: unknown): value is AccelerationTraceEventV1 {
  if (!value || typeof value !== "object" || Array.isArray(value)) return false;
  const event = value as Partial<AccelerationTraceEventV1>;
  if (!isIdentifier(event.goalId) || !isIdentifier(event.executionRunId) || !isIdentifier(event.laneId) || !isIdentifier(event.strategyId)) return false;
  if (!(ACCELERATION_TRACE_EVENT_CLASSES_V1 as readonly unknown[]).includes(event.eventClass)) return false;
  if (!isTimestamp(event.startedAt) || !isTimestamp(event.completedAt) || Date.parse(event.completedAt) < Date.parse(event.startedAt)) return false;
  if (!Number.isSafeInteger(event.durationMs) || (event.durationMs ?? -1) < 0 || (event.durationMs ?? Infinity) > MAX_EVENT_DURATION_MS) return false;
  if (event.classificationReason !== null) {
    const matchingReasons = TRACE_REASON_BY_EVENT_CLASS[event.eventClass as AccelerationTraceEventClassV1];
    if (!matchingReasons || !(matchingReasons as readonly unknown[]).includes(event.classificationReason)) return false;
  }
  if (event.classificationReason === null && event.latencyDisposition !== "UNKNOWN") return false;
  if (event.provenance !== "OBSERVED" && event.provenance !== "DERIVED" && event.provenance !== "UNKNOWN") return false;
  if (!(ACCELERATION_TRACE_LATENCY_DISPOSITIONS_V1 as readonly unknown[]).includes(event.latencyDisposition)) return false;
  if (!Array.isArray(event.sourceRefs) || event.sourceRefs.length < 1 || event.sourceRefs.length > 64 || event.sourceRefs.some(ref => !isIdentifier(ref))) return false;
  return new Set(event.sourceRefs).size === event.sourceRefs.length;
}

export function deriveAccelerationTraceLatencyBreakdownV1(
  events: readonly unknown[],
): AccelerationTraceLatencyBreakdownV1 {
  const mutable = Object.fromEntries(ACCELERATION_TRACE_EVENT_CLASSES_V1.map(eventClass => [eventClass, { eventCount: 0, summedEventDurationMs: 0 }])) as Record<AccelerationTraceEventClassV1, { eventCount: number; summedEventDurationMs: number }>;
  let summedObservedEventDurationMs = 0;
  let avoidableLatencyMs = 0;
  let hasQualifyingAvoidable = false;
  let unknownLatencyMs = 0;
  let invalidEventCount = 0;

  for (const candidate of events.slice(0, MAX_TRACE_EVENTS)) {
    if (!isAccelerationTraceEventV1(candidate)) {
      invalidEventCount += 1;
      continue;
    }
    mutable[candidate.eventClass].eventCount += 1;
    mutable[candidate.eventClass].summedEventDurationMs += candidate.durationMs;
    summedObservedEventDurationMs += candidate.durationMs;
    if (candidate.latencyDisposition === "AVOIDABLE"
      && candidate.classificationReason !== null
      && candidate.provenance === "OBSERVED"
      && candidate.sourceRefs.length > 0) {
      avoidableLatencyMs += candidate.durationMs;
      hasQualifyingAvoidable = true;
    } else if (candidate.latencyDisposition === "UNKNOWN"
      || candidate.latencyDisposition === "AVOIDABLE") {
      unknownLatencyMs += candidate.durationMs;
    }
  }
  if (events.length > MAX_TRACE_EVENTS) invalidEventCount += events.length - MAX_TRACE_EVENTS;

  const byEventClass = Object.fromEntries(ACCELERATION_TRACE_EVENT_CLASSES_V1.map(eventClass => [
    eventClass,
    Object.freeze(mutable[eventClass]),
  ])) as Record<AccelerationTraceEventClassV1, AccelerationTraceEventClassBreakdownV1>;
  return Object.freeze({
    contractVersion: AGENT_ACCELERATION_CONTRACT_VERSION_V1,
    byEventClass: Object.freeze(byEventClass),
    summedObservedEventDurationMs,
    avoidableLatencyMs: hasQualifyingAvoidable ? avoidableLatencyMs : null,
    unknownLatencyMs,
    invalidEventCount,
  });
}

export const ACCELERATION_CAPSULE_SOURCE_KEYS_V1 = [
  "AUTHORITATIVE_WORK_CONTEXT",
  "GOAL_VERSION",
  "REPOSITORY_BINDING",
  "EXECUTION_SCOPE_APPROVAL",
  "WRITER_LEASE",
  "EVIDENCE_APPLICABILITY",
  "CONTINUATION_DAG",
  "VERIFICATION_OBLIGATIONS",
  "MATERIAL_OPERATIONS",
  "RUNTIME_KNOWLEDGE",
] as const;
export type AccelerationCapsuleSourceKeyV1 = typeof ACCELERATION_CAPSULE_SOURCE_KEYS_V1[number];

export interface AccelerationCapsuleSourceVersionV1 {
  readonly sourceKey: AccelerationCapsuleSourceKeyV1;
  readonly revision: string | number;
  readonly digest: string;
}

export type AccelerationEvidenceApplicabilityV1 = "REUSABLE" | "STALE" | "INAPPLICABLE" | "NOT_PROVEN";
export type AccelerationAuthorityDispositionV1 = "AUTHORIZED" | "BLOCKED" | "UNKNOWN";
export type AccelerationWriterStatusV1 = "ACTIVE" | "RELEASED" | "EXPIRED" | "NONE" | "UNKNOWN";
export type AccelerationRuntimeStatusV1 = "READY" | "NOT_READY" | "UNKNOWN";
export type AccelerationMaterialDispositionV1 = "NON_MATERIAL" | "MATERIAL_GATE_REQUIRED" | "AUTHORIZED" | "UNKNOWN";

export interface MinimumSufficientExecutionCapsuleV1Input {
  readonly identity: {
    readonly goalId: string;
    readonly goalVersionId: string;
    readonly repositoryId: string;
    readonly repositoryBindingId: string;
  };
  readonly repository: {
    readonly branch: string;
    readonly head: string;
    readonly worktreeState: "CLEAN" | "DIRTY" | "CONFLICTED" | "UNKNOWN";
  };
  readonly authority: {
    readonly disposition: AccelerationAuthorityDispositionV1;
    readonly dispositionReasonCode: string;
    readonly authorityRevision: number;
    readonly scopeApprovalId: string;
    readonly writerLeaseId: string | null;
    readonly writerEpoch: number | null;
    readonly writerFencingToken: number | null;
    readonly writerStatus: AccelerationWriterStatusV1;
  };
  readonly evidence: {
    readonly reusable: readonly string[];
    readonly stale: readonly string[];
    readonly inapplicable: readonly string[];
    readonly notProven: readonly string[];
  };
  readonly continuation: {
    readonly readyLaneSet: readonly string[];
    readonly blockedLaneSet: readonly string[];
  };
  readonly verification: {
    readonly requiredObligations: readonly string[];
  };
  readonly materialOperations: {
    readonly dispositions: readonly { readonly operation: string; readonly disposition: AccelerationMaterialDispositionV1 }[];
  };
  readonly runtimeKnowledge: {
    readonly status: AccelerationRuntimeStatusV1;
    readonly runtimeId: string | null;
  };
  readonly sourceVersions: readonly AccelerationCapsuleSourceVersionV1[];
}

export interface MinimumSufficientExecutionCapsuleV1 extends Omit<MinimumSufficientExecutionCapsuleV1Input, "sourceVersions"> {
  readonly contractVersion: typeof AGENT_ACCELERATION_CONTRACT_VERSION_V1;
  readonly sourceVersions: readonly AccelerationCapsuleSourceVersionV1[];
  readonly capsuleDigest: string;
}

export type MinimumSufficientExecutionCapsuleCompilationV1 =
  | { readonly state: "COMPILED"; readonly capsule: MinimumSufficientExecutionCapsuleV1; readonly reasonCodes: readonly [] }
  | { readonly state: "NOT_PROVEN"; readonly capsule: null; readonly reasonCodes: readonly string[] };

function deepFreeze<T>(value: T): T {
  if (value && typeof value === "object" && !Object.isFrozen(value)) {
    for (const child of Object.values(value as Record<string, unknown>)) deepFreeze(child);
    Object.freeze(value);
  }
  return value;
}

function sortedIdentifiers(values: readonly string[] | null | undefined, reason: string, reasons: Set<string>): readonly string[] {
  if (!Array.isArray(values) || values.length > 100_000 || values.some(value => !isIdentifier(value)) || new Set(values).size !== values.length) {
    reasons.add(reason);
    return [];
  }
  return [...values].sort();
}

function normalizedSourceVersions(value: readonly AccelerationCapsuleSourceVersionV1[] | null | undefined): readonly AccelerationCapsuleSourceVersionV1[] | null {
  if (!Array.isArray(value) || value.length !== ACCELERATION_CAPSULE_SOURCE_KEYS_V1.length) return null;
  const expected = new Set<string>(ACCELERATION_CAPSULE_SOURCE_KEYS_V1);
  const seen = new Set<string>();
  const result: AccelerationCapsuleSourceVersionV1[] = [];
  for (const row of value) {
    if (!row || typeof row !== "object" || !expected.has(row.sourceKey) || seen.has(row.sourceKey) || !SHA256.test(row.digest)) return null;
    if (!(typeof row.revision === "string" && isIdentifier(row.revision))
      && !(typeof row.revision === "number" && Number.isSafeInteger(row.revision) && row.revision >= 0)) return null;
    seen.add(row.sourceKey);
    result.push({ sourceKey: row.sourceKey, revision: row.revision, digest: row.digest.toLowerCase() });
  }
  return seen.size === expected.size ? result.sort((a, b) => compareIdentifiers(a.sourceKey, b.sourceKey)) : null;
}

function validDigest(value: unknown): value is string {
  return typeof value === "string" && SHA256.test(value);
}

export function compileMinimumSufficientExecutionCapsuleV1(
  input: MinimumSufficientExecutionCapsuleV1Input,
): MinimumSufficientExecutionCapsuleCompilationV1 {
  const reasons = new Set<string>();
  try {
    if (!input || typeof input !== "object") return { state: "NOT_PROVEN", capsule: null, reasonCodes: ["CAPSULE_INPUT_NOT_OBJECT"] };
    const { identity, repository, authority, evidence, continuation, verification, materialOperations, runtimeKnowledge } = input;
    if (!identity || ![identity.goalId, identity.goalVersionId, identity.repositoryId, identity.repositoryBindingId].every(isIdentifier)) reasons.add("IDENTITY_NOT_PROVEN");
    if (!repository || typeof repository.branch !== "string" || repository.branch.trim() !== repository.branch || repository.branch.length < 1 || repository.branch.length > 256
      || !/^(?:[a-f0-9]{40}|[a-f0-9]{64})$/iu.test(repository.head)
      || !["CLEAN", "DIRTY", "CONFLICTED"].includes(repository.worktreeState)) reasons.add("REPOSITORY_STATE_NOT_PROVEN");
    if (!authority || !["AUTHORIZED", "BLOCKED"].includes(authority.disposition)
      || !isIdentifier(authority.dispositionReasonCode)
      || !Number.isSafeInteger(authority.authorityRevision) || authority.authorityRevision < 0
      || !isIdentifier(authority.scopeApprovalId)
      || !["ACTIVE", "RELEASED", "EXPIRED", "NONE"].includes(authority.writerStatus)) reasons.add("AUTHORITY_NOT_PROVEN");
    if (authority && authority.disposition === "AUTHORIZED" && authority.dispositionReasonCode !== "AUTHORITY_VALID") reasons.add("AUTHORITY_REASON_CONFLICT");
    if (authority && authority.writerStatus === "ACTIVE" && (!isIdentifier(authority.writerLeaseId) || !Number.isSafeInteger(authority.writerEpoch) || (authority.writerEpoch ?? -1) < 0 || !Number.isSafeInteger(authority.writerFencingToken) || (authority.writerFencingToken ?? -1) < 0)) reasons.add("ACTIVE_WRITER_IDENTITY_NOT_PROVEN");
    if (authority && authority.writerStatus === "NONE" && (authority.writerLeaseId !== null || authority.writerEpoch !== null || authority.writerFencingToken !== null)) reasons.add("NO_WRITER_IDENTITY_CONFLICT");
    if (authority && authority.writerStatus !== "ACTIVE" && authority.writerStatus !== "NONE" && (!isIdentifier(authority.writerLeaseId) || !Number.isSafeInteger(authority.writerEpoch) || !Number.isSafeInteger(authority.writerFencingToken))) reasons.add("WRITER_IDENTITY_NOT_PROVEN");
    if (!evidence || !continuation || !verification || !materialOperations || !runtimeKnowledge) reasons.add("PROJECTION_INPUT_MISSING");
    const reusable = sortedIdentifiers(evidence?.reusable, "EVIDENCE_REUSABLE_INVALID", reasons);
    const stale = sortedIdentifiers(evidence?.stale, "EVIDENCE_STALE_INVALID", reasons);
    const inapplicable = sortedIdentifiers(evidence?.inapplicable, "EVIDENCE_INAPPLICABLE_INVALID", reasons);
    const notProven = sortedIdentifiers(evidence?.notProven, "EVIDENCE_NOT_PROVEN_INVALID", reasons);
    const evidenceIds = [...reusable, ...stale, ...inapplicable, ...notProven];
    if (new Set(evidenceIds).size !== evidenceIds.length) reasons.add("EVIDENCE_DISPOSITION_CONFLICT");
    const readyLaneSet = sortedIdentifiers(continuation?.readyLaneSet, "READY_LANES_INVALID", reasons);
    const blockedLaneSet = sortedIdentifiers(continuation?.blockedLaneSet, "BLOCKED_LANES_INVALID", reasons);
    if (readyLaneSet.some(id => blockedLaneSet.includes(id))) reasons.add("LANE_DISPOSITION_CONFLICT");
    const requiredObligations = sortedIdentifiers(verification?.requiredObligations, "VERIFICATION_OBLIGATIONS_INVALID", reasons);
    const materialRows = materialOperations?.dispositions;
    if (!Array.isArray(materialRows) || materialRows.length > 4096) reasons.add("MATERIAL_OPERATIONS_INVALID");
    const normalizedMaterialOperations = Array.isArray(materialRows) ? materialRows.map(row => {
      if (!row || !isIdentifier(row.operation) || !["NON_MATERIAL", "MATERIAL_GATE_REQUIRED", "AUTHORIZED", "UNKNOWN"].includes(row.disposition)) {
        reasons.add("MATERIAL_OPERATIONS_INVALID");
        return null;
      }
      if (row.disposition === "AUTHORIZED" && row.operation === "UNKNOWN") reasons.add("MATERIAL_AUTHORITY_INVALID");
      return { operation: row.operation, disposition: row.disposition };
    }).filter((row): row is { operation: string; disposition: AccelerationMaterialDispositionV1 } => row !== null).sort((a, b) => compareIdentifiers(a.operation, b.operation)) : [];
    if (new Set(normalizedMaterialOperations.map(row => row.operation)).size !== normalizedMaterialOperations.length) reasons.add("MATERIAL_OPERATION_DUPLICATE");
    if (!runtimeKnowledge || !["READY", "NOT_READY"].includes(runtimeKnowledge.status)
      || (runtimeKnowledge.status === "READY" ? !isIdentifier(runtimeKnowledge.runtimeId) : runtimeKnowledge.runtimeId !== null)) reasons.add("RUNTIME_KNOWLEDGE_NOT_PROVEN");
    const sourceVersions = normalizedSourceVersions(input.sourceVersions);
    if (!sourceVersions) reasons.add("SOURCE_VERSIONS_NOT_PROVEN");

    if (reasons.size > 0 || !sourceVersions || !identity || !repository || !authority || !runtimeKnowledge) {
      return { state: "NOT_PROVEN", capsule: null, reasonCodes: [...reasons].sort() };
    }

    const body = {
      contractVersion: AGENT_ACCELERATION_CONTRACT_VERSION_V1,
      identity: {
        goalId: identity.goalId,
        goalVersionId: identity.goalVersionId,
        repositoryId: identity.repositoryId,
        repositoryBindingId: identity.repositoryBindingId,
      },
      repository: {
        branch: repository.branch,
        head: repository.head.toLowerCase(),
        worktreeState: repository.worktreeState,
      },
      authority: {
        disposition: authority.disposition,
        dispositionReasonCode: authority.dispositionReasonCode,
        authorityRevision: authority.authorityRevision,
        scopeApprovalId: authority.scopeApprovalId,
        writerLeaseId: authority.writerLeaseId,
        writerEpoch: authority.writerEpoch,
        writerFencingToken: authority.writerFencingToken,
        writerStatus: authority.writerStatus,
      },
      evidence: { reusable, stale, inapplicable, notProven },
      continuation: { readyLaneSet, blockedLaneSet },
      verification: { requiredObligations },
      materialOperations: { dispositions: normalizedMaterialOperations },
      runtimeKnowledge: { status: runtimeKnowledge.status, runtimeId: runtimeKnowledge.runtimeId },
      sourceVersions,
    };
    const capsuleDigest = createHash("sha256").update(JSON.stringify(body), "utf8").digest("hex");
    const capsule = deepFreeze({ ...body, capsuleDigest }) as MinimumSufficientExecutionCapsuleV1;
    return { state: "COMPILED", capsule, reasonCodes: [] };
  } catch {
    return { state: "NOT_PROVEN", capsule: null, reasonCodes: ["CAPSULE_INPUT_NOT_PROVEN"] };
  }
}

export function minimumSufficientExecutionCapsuleV1MatchesCurrentInput(
  capsule: MinimumSufficientExecutionCapsuleV1,
  currentInput: MinimumSufficientExecutionCapsuleV1Input,
): boolean {
  try {
    if (!capsule || typeof capsule !== "object"
      || capsule.contractVersion !== AGENT_ACCELERATION_CONTRACT_VERSION_V1
      || !validDigest(capsule.capsuleDigest)) return false;
    const recomputed = compileMinimumSufficientExecutionCapsuleV1({
      identity: capsule.identity,
      repository: capsule.repository,
      authority: capsule.authority,
      evidence: capsule.evidence,
      continuation: capsule.continuation,
      verification: capsule.verification,
      materialOperations: capsule.materialOperations,
      runtimeKnowledge: capsule.runtimeKnowledge,
      sourceVersions: capsule.sourceVersions,
    });
    if (recomputed.state !== "COMPILED" || recomputed.capsule.capsuleDigest !== capsule.capsuleDigest) return false;
    const current = compileMinimumSufficientExecutionCapsuleV1(currentInput);
    return current.state === "COMPILED" && current.capsule.capsuleDigest === capsule.capsuleDigest;
  } catch {
    return false;
  }
}

export type FastExecutionModeV1 = "DISABLED" | "SHADOW";
export type FastExecutionEligibilityDispositionV1 = "DISABLED" | "SHADOW_ELIGIBLE" | "NORMAL_GOVERNED_PATH";

export interface FastExecutionEligibilityV1 {
  readonly contractVersion: typeof AGENT_ACCELERATION_CONTRACT_VERSION_V1;
  readonly mode: FastExecutionModeV1;
  readonly disposition: FastExecutionEligibilityDispositionV1;
  readonly executionControl: "NONE";
  readonly reasonCodes: readonly string[];
}

export function evaluateFastExecutionEligibilityV1(
  mode: FastExecutionModeV1,
  compilation: MinimumSufficientExecutionCapsuleCompilationV1,
): FastExecutionEligibilityV1 {
  if (mode === "DISABLED") return Object.freeze({ contractVersion: AGENT_ACCELERATION_CONTRACT_VERSION_V1, mode, disposition: "DISABLED", executionControl: "NONE", reasonCodes: Object.freeze(["ACCELERATION_DISABLED"]) });
  if (mode !== "SHADOW" || compilation.state !== "COMPILED") return Object.freeze({
    contractVersion: AGENT_ACCELERATION_CONTRACT_VERSION_V1,
    mode: "SHADOW",
    disposition: "NORMAL_GOVERNED_PATH",
    executionControl: "NONE",
    reasonCodes: Object.freeze(compilation.state === "NOT_PROVEN" ? [...compilation.reasonCodes] : ["SHADOW_INPUT_INVALID"]),
  });
  const capsule = compilation.capsule;
  if (capsule.evidence.notProven.length > 0
    || capsule.materialOperations.dispositions.some(row => row.disposition === "UNKNOWN")
    || capsule.runtimeKnowledge.status !== "READY") return Object.freeze({
    contractVersion: AGENT_ACCELERATION_CONTRACT_VERSION_V1,
    mode: "SHADOW",
    disposition: "NORMAL_GOVERNED_PATH",
    executionControl: "NONE",
    reasonCodes: Object.freeze(["REQUIRED_INPUT_NOT_PROVEN"]),
  });
  return Object.freeze({
    contractVersion: AGENT_ACCELERATION_CONTRACT_VERSION_V1,
    mode: "SHADOW",
    disposition: "SHADOW_ELIGIBLE",
    executionControl: "NONE",
    reasonCodes: Object.freeze(compilation.capsule.runtimeKnowledge.status === "READY" ? [] : ["RUNTIME_NOT_READY"]),
  });
}

export interface AccelerationEvidenceSemanticV1 {
  readonly evidenceId: string;
  readonly applicability: AccelerationEvidenceApplicabilityV1;
}

export interface AccelerationAuthoritySemanticV1 {
  readonly disposition: "AUTHORIZED" | "BLOCKED";
  readonly reasonCode: string;
  readonly authorityRevision: number;
  readonly scopeApprovalId: string;
}

export interface AccelerationWriterEligibilitySemanticV1 {
  readonly disposition: "ELIGIBLE" | "INELIGIBLE" | "UNKNOWN";
  readonly writerLeaseId: string | null;
  readonly writerEpoch: number | null;
  readonly writerFencingToken: number | null;
}

export interface AccelerationMaterialOperationSemanticV1 {
  readonly operation: string;
  readonly disposition: AccelerationMaterialDispositionV1;
}

/** Exactly the six frozen semantic outputs. No raw planner object is compared. */
export interface AgentAccelerationSemanticOutputsV1 {
  readonly AUTHORITY_DISPOSITION: AccelerationAuthoritySemanticV1;
  readonly EVIDENCE_APPLICABILITY: readonly AccelerationEvidenceSemanticV1[];
  readonly READY_LANE_SET: readonly string[];
  readonly WRITER_ELIGIBILITY: AccelerationWriterEligibilitySemanticV1;
  readonly REQUIRED_VERIFICATION_OBLIGATIONS: readonly string[];
  readonly MATERIAL_OPERATION_DISPOSITION: readonly AccelerationMaterialOperationSemanticV1[];
}

export function deriveFastExecutionSemanticOutputsV1(
  capsule: MinimumSufficientExecutionCapsuleV1,
): AgentAccelerationSemanticOutputsV1 {
  const authority = capsule.authority;
  let writerDisposition: AccelerationWriterEligibilitySemanticV1["disposition"] = "INELIGIBLE";
  if (authority.disposition === "UNKNOWN" || authority.writerStatus === "UNKNOWN") writerDisposition = "UNKNOWN";
  else if (authority.disposition === "AUTHORIZED" && authority.scopeApprovalId !== "NONE"
    && authority.writerStatus === "ACTIVE" && authority.writerLeaseId !== null
    && authority.writerEpoch !== null && authority.writerFencingToken !== null) writerDisposition = "ELIGIBLE";

  const evidence = [
    ...capsule.evidence.reusable.map(evidenceId => ({ evidenceId, applicability: "REUSABLE" as const })),
    ...capsule.evidence.stale.map(evidenceId => ({ evidenceId, applicability: "STALE" as const })),
    ...capsule.evidence.inapplicable.map(evidenceId => ({ evidenceId, applicability: "INAPPLICABLE" as const })),
    ...capsule.evidence.notProven.map(evidenceId => ({ evidenceId, applicability: "NOT_PROVEN" as const })),
  ].sort((a, b) => compareIdentifiers(a.evidenceId, b.evidenceId));
  return deepFreeze({
    AUTHORITY_DISPOSITION: {
      disposition: authority.disposition,
      reasonCode: authority.dispositionReasonCode,
      authorityRevision: authority.authorityRevision,
      scopeApprovalId: authority.scopeApprovalId,
    },
    EVIDENCE_APPLICABILITY: evidence,
    READY_LANE_SET: [...capsule.continuation.readyLaneSet],
    WRITER_ELIGIBILITY: {
      disposition: writerDisposition,
      writerLeaseId: authority.writerLeaseId,
      writerEpoch: authority.writerEpoch,
      writerFencingToken: authority.writerFencingToken,
    },
    REQUIRED_VERIFICATION_OBLIGATIONS: [...capsule.verification.requiredObligations],
    MATERIAL_OPERATION_DISPOSITION: capsule.materialOperations.dispositions.map(row => ({ ...row })),
  }) as AgentAccelerationSemanticOutputsV1;
}

export type AgentAccelerationShadowComparisonStateV1 = "EQUIVALENT" | "DIVERGED" | "NOT_COMPARABLE";
export type AgentAccelerationSemanticOutputNameV1 = keyof AgentAccelerationSemanticOutputsV1;

export interface AgentAccelerationShadowComparisonV1 {
  readonly contractVersion: typeof AGENT_ACCELERATION_CONTRACT_VERSION_V1;
  readonly state: AgentAccelerationShadowComparisonStateV1;
  readonly divergedOutputs: readonly AgentAccelerationSemanticOutputNameV1[];
  readonly reasonCodes: readonly string[];
}

const SEMANTIC_OUTPUT_NAMES: readonly AgentAccelerationSemanticOutputNameV1[] = [
  "AUTHORITY_DISPOSITION",
  "EVIDENCE_APPLICABILITY",
  "READY_LANE_SET",
  "WRITER_ELIGIBILITY",
  "REQUIRED_VERIFICATION_OBLIGATIONS",
  "MATERIAL_OPERATION_DISPOSITION",
];

function semanticProjection(value: unknown): Record<AgentAccelerationSemanticOutputNameV1, unknown> | null {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  const source = value as Partial<AgentAccelerationSemanticOutputsV1>;
  const authority = source.AUTHORITY_DISPOSITION;
  const writer = source.WRITER_ELIGIBILITY;
  if (!authority || !["AUTHORIZED", "BLOCKED"].includes(authority.disposition)
    || !isIdentifier(authority.reasonCode) || !Number.isSafeInteger(authority.authorityRevision) || authority.authorityRevision < 0 || !isIdentifier(authority.scopeApprovalId)) return null;
  if (!writer || !["ELIGIBLE", "INELIGIBLE", "UNKNOWN"].includes(writer.disposition)
    || (writer.writerLeaseId !== null && !isIdentifier(writer.writerLeaseId))
    || (writer.writerEpoch !== null && (!Number.isSafeInteger(writer.writerEpoch) || writer.writerEpoch < 0))
    || (writer.writerFencingToken !== null && (!Number.isSafeInteger(writer.writerFencingToken) || writer.writerFencingToken < 0))) return null;
  if (!Array.isArray(source.EVIDENCE_APPLICABILITY) || !Array.isArray(source.READY_LANE_SET)
    || !Array.isArray(source.REQUIRED_VERIFICATION_OBLIGATIONS) || !Array.isArray(source.MATERIAL_OPERATION_DISPOSITION)) return null;

  const evidence: AccelerationEvidenceSemanticV1[] = [];
  for (const row of source.EVIDENCE_APPLICABILITY) {
    if (!row || !isIdentifier(row.evidenceId) || !["REUSABLE", "STALE", "INAPPLICABLE", "NOT_PROVEN"].includes(row.applicability)) return null;
    evidence.push({ evidenceId: row.evidenceId, applicability: row.applicability });
  }
  if (new Set(evidence.map(row => row.evidenceId)).size !== evidence.length) return null;
  const readyLanes = source.READY_LANE_SET;
  const obligations = source.REQUIRED_VERIFICATION_OBLIGATIONS;
  if (readyLanes.some(id => !isIdentifier(id)) || new Set(readyLanes).size !== readyLanes.length
    || obligations.some(id => !isIdentifier(id)) || new Set(obligations).size !== obligations.length) return null;
  const operations: AccelerationMaterialOperationSemanticV1[] = [];
  for (const row of source.MATERIAL_OPERATION_DISPOSITION) {
    if (!row || !isIdentifier(row.operation) || !["NON_MATERIAL", "MATERIAL_GATE_REQUIRED", "AUTHORIZED", "UNKNOWN"].includes(row.disposition)) return null;
    operations.push({ operation: row.operation, disposition: row.disposition });
  }
  if (new Set(operations.map(row => row.operation)).size !== operations.length) return null;

  return {
    AUTHORITY_DISPOSITION: {
      disposition: authority.disposition,
      reasonCode: authority.reasonCode,
      authorityRevision: authority.authorityRevision,
      scopeApprovalId: authority.scopeApprovalId,
    },
    EVIDENCE_APPLICABILITY: evidence.sort((a, b) => compareIdentifiers(a.evidenceId, b.evidenceId)),
    READY_LANE_SET: [...readyLanes].sort(),
    WRITER_ELIGIBILITY: {
      disposition: writer.disposition,
      writerLeaseId: writer.writerLeaseId,
      writerEpoch: writer.writerEpoch,
      writerFencingToken: writer.writerFencingToken,
    },
    REQUIRED_VERIFICATION_OBLIGATIONS: [...obligations].sort(),
    MATERIAL_OPERATION_DISPOSITION: operations.sort((a, b) => compareIdentifiers(a.operation, b.operation)),
  };
}

export function compareAgentAccelerationSemanticOutputsV1(
  normal: unknown,
  shadow: unknown,
): AgentAccelerationShadowComparisonV1 {
  const normalProjection = semanticProjection(normal);
  const shadowProjection = semanticProjection(shadow);
  if (!normalProjection || !shadowProjection) return Object.freeze({
    contractVersion: AGENT_ACCELERATION_CONTRACT_VERSION_V1,
    state: "NOT_COMPARABLE",
    divergedOutputs: Object.freeze([]),
    reasonCodes: Object.freeze(["SEMANTIC_OUTPUT_NOT_PROVEN"]),
  });
  const divergedOutputs = SEMANTIC_OUTPUT_NAMES.filter(name => JSON.stringify(normalProjection[name]) !== JSON.stringify(shadowProjection[name]));
  return Object.freeze({
    contractVersion: AGENT_ACCELERATION_CONTRACT_VERSION_V1,
    state: divergedOutputs.length > 0 ? "DIVERGED" : "EQUIVALENT",
    divergedOutputs: Object.freeze(divergedOutputs),
    reasonCodes: Object.freeze(divergedOutputs.length > 0 ? ["SEMANTIC_OUTPUT_DIVERGENCE"] : []),
  });
}

export interface AgentAccelerationShadowEvaluationInputV1 {
  readonly mode: FastExecutionModeV1;
  readonly normalSemanticOutputs: unknown;
  /** Normal Path semantic projection and capsule must cite the same fresh source revisions. */
  readonly normalSourceVersions: readonly AccelerationCapsuleSourceVersionV1[];
  /** Previously compiled immutable projection compared with a fresh current input. */
  readonly capsule: MinimumSufficientExecutionCapsuleV1;
  readonly currentCapsuleInput: MinimumSufficientExecutionCapsuleV1Input;
}

export interface AgentAccelerationShadowEvaluationV1 {
  readonly contractVersion: typeof AGENT_ACCELERATION_CONTRACT_VERSION_V1;
  readonly eligibility: FastExecutionEligibilityV1;
  readonly comparison: AgentAccelerationShadowComparisonV1 | null;
  readonly capsuleDigest: string | null;
  readonly normalPathDisposition: "CONTINUE_NORMAL_GOVERNED_PATH";
  readonly executionControl: "NONE";
}

export function evaluateAgentAccelerationShadowV1(
  input: AgentAccelerationShadowEvaluationInputV1,
): AgentAccelerationShadowEvaluationV1 {
  try {
    if (input.mode === "DISABLED") return Object.freeze({
      contractVersion: AGENT_ACCELERATION_CONTRACT_VERSION_V1,
      eligibility: evaluateFastExecutionEligibilityV1("DISABLED", { state: "NOT_PROVEN", capsule: null, reasonCodes: ["ACCELERATION_DISABLED"] }),
      comparison: null,
      capsuleDigest: null,
      normalPathDisposition: "CONTINUE_NORMAL_GOVERNED_PATH",
      executionControl: "NONE",
    });
    if (input.mode !== "SHADOW") return Object.freeze({
      contractVersion: AGENT_ACCELERATION_CONTRACT_VERSION_V1,
      eligibility: Object.freeze({ contractVersion: AGENT_ACCELERATION_CONTRACT_VERSION_V1, mode: "SHADOW", disposition: "NORMAL_GOVERNED_PATH", executionControl: "NONE", reasonCodes: Object.freeze(["SHADOW_MODE_INVALID"]) }),
      comparison: Object.freeze({ contractVersion: AGENT_ACCELERATION_CONTRACT_VERSION_V1, state: "NOT_COMPARABLE", divergedOutputs: Object.freeze([]), reasonCodes: Object.freeze(["SHADOW_MODE_INVALID"]) }),
      capsuleDigest: null,
      normalPathDisposition: "CONTINUE_NORMAL_GOVERNED_PATH",
      executionControl: "NONE",
    });
    if (!minimumSufficientExecutionCapsuleV1MatchesCurrentInput(input.capsule, input.currentCapsuleInput)) return Object.freeze({
      contractVersion: AGENT_ACCELERATION_CONTRACT_VERSION_V1,
      eligibility: Object.freeze({ contractVersion: AGENT_ACCELERATION_CONTRACT_VERSION_V1, mode: "SHADOW", disposition: "NORMAL_GOVERNED_PATH", executionControl: "NONE", reasonCodes: Object.freeze(["CAPSULE_STALE_OR_TAMPERED"]) }),
      comparison: Object.freeze({ contractVersion: AGENT_ACCELERATION_CONTRACT_VERSION_V1, state: "NOT_COMPARABLE", divergedOutputs: Object.freeze([]), reasonCodes: Object.freeze(["CAPSULE_STALE_OR_TAMPERED"]) }),
      capsuleDigest: null,
      normalPathDisposition: "CONTINUE_NORMAL_GOVERNED_PATH",
      executionControl: "NONE",
    });
    const capsuleSourceVersions = normalizedSourceVersions(input.capsule.sourceVersions);
    const normalSourceVersions = normalizedSourceVersions(input.normalSourceVersions);
    const currentSourceVersions = normalizedSourceVersions(input.currentCapsuleInput.sourceVersions);
    if (!capsuleSourceVersions || !normalSourceVersions || !currentSourceVersions
      || JSON.stringify(normalSourceVersions) !== JSON.stringify(currentSourceVersions)) return Object.freeze({
      contractVersion: AGENT_ACCELERATION_CONTRACT_VERSION_V1,
      eligibility: Object.freeze({ contractVersion: AGENT_ACCELERATION_CONTRACT_VERSION_V1, mode: "SHADOW", disposition: "NORMAL_GOVERNED_PATH", executionControl: "NONE", reasonCodes: Object.freeze(["NORMAL_SOURCE_VERSIONS_NOT_CURRENT"]) }),
      comparison: Object.freeze({ contractVersion: AGENT_ACCELERATION_CONTRACT_VERSION_V1, state: "NOT_COMPARABLE", divergedOutputs: Object.freeze([]), reasonCodes: Object.freeze(["NORMAL_SOURCE_VERSIONS_NOT_CURRENT"]) }),
      capsuleDigest: null,
      normalPathDisposition: "CONTINUE_NORMAL_GOVERNED_PATH",
      executionControl: "NONE",
    });
    const compilation: MinimumSufficientExecutionCapsuleCompilationV1 = { state: "COMPILED", capsule: input.capsule, reasonCodes: [] };
    const eligibility = evaluateFastExecutionEligibilityV1(input.mode, compilation);
    const comparison = compilation.state !== "COMPILED" || eligibility.disposition !== "SHADOW_ELIGIBLE"
      ? Object.freeze({ contractVersion: AGENT_ACCELERATION_CONTRACT_VERSION_V1, state: "NOT_COMPARABLE" as const, divergedOutputs: Object.freeze([]), reasonCodes: Object.freeze(["CAPSULE_NOT_ELIGIBLE_FOR_SHADOW"]) })
      : compareAgentAccelerationSemanticOutputsV1(input.normalSemanticOutputs, deriveFastExecutionSemanticOutputsV1(compilation.capsule));
    return Object.freeze({
      contractVersion: AGENT_ACCELERATION_CONTRACT_VERSION_V1,
      eligibility,
      comparison,
      capsuleDigest: compilation.state === "COMPILED" ? compilation.capsule.capsuleDigest : null,
      normalPathDisposition: "CONTINUE_NORMAL_GOVERNED_PATH",
      executionControl: "NONE",
    });
  } catch {
    return Object.freeze({
      contractVersion: AGENT_ACCELERATION_CONTRACT_VERSION_V1,
      eligibility: Object.freeze({ contractVersion: AGENT_ACCELERATION_CONTRACT_VERSION_V1, mode: "SHADOW", disposition: "NORMAL_GOVERNED_PATH", executionControl: "NONE", reasonCodes: Object.freeze(["SHADOW_COMPILER_ERROR"]) }),
      comparison: Object.freeze({ contractVersion: AGENT_ACCELERATION_CONTRACT_VERSION_V1, state: "NOT_COMPARABLE", divergedOutputs: Object.freeze([]), reasonCodes: Object.freeze(["SHADOW_COMPILER_ERROR"]) }),
      capsuleDigest: null,
      normalPathDisposition: "CONTINUE_NORMAL_GOVERNED_PATH",
      executionControl: "NONE",
    });
  }
}
