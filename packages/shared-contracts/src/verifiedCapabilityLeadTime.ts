import { createHash } from "node:crypto";
import type { EvidenceEnvelope, ExecutionEventEnvelope } from "./executionCompanionBridge.js";

/**
 * VCLT is a projection over facts that already exist in PlanLoop.  It is not
 * an execution scheduler and it never creates a lifecycle fact.  In
 * particular, a missing boundary remains UNAVAILABLE instead of being
 * inferred from wall-clock time or from the order in which rows were read.
 * The VCLT terminal boundary is PM Acceptance. Closeout is retained as a
 * separately observable post-acceptance stage and never moves that boundary.
 */
export const VERIFIED_CAPABILITY_LEAD_TIME_CONTRACT_VERSION = "VCLT_V1" as const;

export const VCLT_STAGES = [
  "ADMISSION_CONTEXT",
  "EXECUTION",
  "TEST_BUILD",
  "REPAIR",
  "INDEPENDENT_VERIFICATION",
  "PM_ACCEPTANCE",
  "CLOSEOUT_TRANSITION",
] as const;
export type VcltStage = typeof VCLT_STAGES[number];

/** Stages that must be covered before a full bottleneck claim is safe. */
export const VCLT_BOTTLENECK_STAGES = VCLT_STAGES.filter(stage => stage !== "CLOSEOUT_TRANSITION") as readonly Exclude<VcltStage, "CLOSEOUT_TRANSITION">[];
export const VCLT_TERMINAL_STAGE = "PM_ACCEPTANCE" as const;

export const VCLT_PHASES = ["START", "END"] as const;
export type VcltPhase = typeof VCLT_PHASES[number];

export const VCLT_CLASSIFICATIONS = ["PROVEN", "DERIVED", "UNAVAILABLE"] as const;
export type VcltClassification = typeof VCLT_CLASSIFICATIONS[number];

export type VcltFactSource =
  | "GOAL"
  | "GOAL_REPO_BINDING"
  | "EXECUTION_EVENT"
  | "EVIDENCE"
  | "GOAL_GIT_CUSTODY"
  | "CLOUD_AUDIT_EVENT"
  | "LIFECYCLE";

export interface VcltObservation {
  observationId: string;
  idempotencyKey?: string | null;
  stage: VcltStage;
  phase: VcltPhase;
  at: string;
  source: VcltFactSource;
  /** PROVEN means the source itself is authoritative; DERIVED means a
   * transport/evidence projection supplied the timestamp. */
  provenance: Exclude<VcltClassification, "UNAVAILABLE">;
  /** Independent-verifier END facts must carry an explicit PASS outcome. */
  outcome?: "PASS" | "FAIL";
  sequence?: number;
}

export interface VcltEvidenceFact {
  evidenceId: string;
  producedAt?: string | null;
  capturedAt?: string | null;
  receivedAt?: string | null;
  verifiedAt?: string | null;
  verificationStatus?: "UNVERIFIED" | "VERIFIED" | "REJECTED";
  verifierIds?: readonly string[];
  /** Optional Cloud freshness deadline. */
  expiresAt?: string | null;
  /** An explicitly recorded stale observation wins over a local age check. */
  stale?: boolean;
  provenance?: Exclude<VcltClassification, "UNAVAILABLE">;
  kind?: string;
}

export interface VcltAuditFact {
  eventId: string;
  action: string;
  createdAt: string;
  metadata?: unknown;
  idempotencyKey?: string | null;
}

export interface VcltDerivationInput {
  /** The persisted Goal.createdAt is the authoritative start boundary. */
  goalStartedAt?: string | null;
  observations?: readonly VcltObservation[];
  executionEvents?: readonly Pick<ExecutionEventEnvelope, "eventId" | "idempotencyKey" | "issuedAt" | "eventType" | "sequence">[];
  evidence?: readonly (VcltEvidenceFact | Pick<EvidenceEnvelope, "evidenceId" | "capturedAt" | "verificationStatus" | "verifierIds" | "g2Reference">)[];
  auditEvents?: readonly VcltAuditFact[];
  /** Required for an age-based freshness decision. */
  now?: string | number;
  evidenceMaxAgeMs?: number;
}

export interface VcltInterval {
  startedAt: string;
  completedAt: string;
  durationMs: number;
  observationIds: readonly string[];
}

export interface VcltStageLatency {
  stage: VcltStage;
  startedAt: string | null;
  completedAt: string | null;
  durationMs: number | null;
  classification: VcltClassification;
  /** Provenance of the facts used to derive this stage. */
  provenance: VcltClassification;
  sourceRefs: readonly string[];
  intervals: readonly VcltInterval[];
  reason: string | null;
}

export interface VcltBottleneck {
  stage: VcltStage;
  durationMs: number;
  sharePercent: number;
  classification: "DERIVED";
  provenance: VcltClassification;
}

export interface VcltFreshness {
  status: "FRESH" | "STALE" | "UNKNOWN";
  observedAt: string | null;
  expiresAt: string | null;
  classification: VcltClassification;
}

export interface VerifiedCapabilityLeadTime {
  contractVersion: typeof VERIFIED_CAPABILITY_LEAD_TIME_CONTRACT_VERSION;
  goalStartedAt: string | null;
  verifiedCapabilityAt: string | null;
  totalMs: number | null;
  totalClassification: VcltClassification;
  totalProvenance: VcltClassification;
  stages: readonly VcltStageLatency[];
  unavailableStages: readonly VcltStage[];
  largestBottleneck: VcltBottleneck | null;
  avoidableLatencyMs: number | null;
  avoidableLatencyClassification: VcltClassification;
  evidenceFreshness: VcltFreshness;
  contradiction: boolean;
  contradictionReason: string | null;
  readbackDigest: string;
}

const STAGE_BY_ACTION: Readonly<Record<string, { stage: VcltStage; phase: VcltPhase }>> = {
  GOAL_CREATED: { stage: "ADMISSION_CONTEXT", phase: "START" },
  GOAL_ADMITTED: { stage: "ADMISSION_CONTEXT", phase: "END" },
  GOAL_REPO_BOUND: { stage: "ADMISSION_CONTEXT", phase: "END" },
  GENESIS_ADMITTED: { stage: "ADMISSION_CONTEXT", phase: "END" },
  EXECUTION_STARTED: { stage: "EXECUTION", phase: "START" },
  EXECUTION_COMPLETED: { stage: "EXECUTION", phase: "END" },
  EXECUTION_FAILED: { stage: "EXECUTION", phase: "END" },
  EXECUTION_CANCELLED: { stage: "EXECUTION", phase: "END" },
  TEST_STARTED: { stage: "TEST_BUILD", phase: "START" },
  TEST_BUILD_STARTED: { stage: "TEST_BUILD", phase: "START" },
  TEST_RESULT: { stage: "TEST_BUILD", phase: "END" },
  TEST_BUILD_COMPLETED: { stage: "TEST_BUILD", phase: "END" },
  BUILD_COMPLETED: { stage: "TEST_BUILD", phase: "END" },
  REPAIR_STARTED: { stage: "REPAIR", phase: "START" },
  AUTO_REPAIR_STARTED: { stage: "REPAIR", phase: "START" },
  REPAIR_COMPLETED: { stage: "REPAIR", phase: "END" },
  AUTO_REPAIR_COMPLETED: { stage: "REPAIR", phase: "END" },
  VERIFIER_STARTED: { stage: "INDEPENDENT_VERIFICATION", phase: "START" },
  VERIFICATION_STARTED: { stage: "INDEPENDENT_VERIFICATION", phase: "START" },
  VERIFIER_PASSED: { stage: "INDEPENDENT_VERIFICATION", phase: "END" },
  VERIFICATION_PASSED: { stage: "INDEPENDENT_VERIFICATION", phase: "END" },
  PM_ACCEPTANCE_STARTED: { stage: "PM_ACCEPTANCE", phase: "START" },
  PM_ACCEPTED: { stage: "PM_ACCEPTANCE", phase: "END" },
  PM_ACCEPTANCE_RECORDED: { stage: "PM_ACCEPTANCE", phase: "END" },
  CLOSEOUT_STARTED: { stage: "CLOSEOUT_TRANSITION", phase: "START" },
  GOAL_CLOSEOUT_STARTED: { stage: "CLOSEOUT_TRANSITION", phase: "START" },
  CLOSEOUT_COMPLETED: { stage: "CLOSEOUT_TRANSITION", phase: "END" },
  GOAL_LIFECYCLE_CLOSEOUT_RECORDED: { stage: "CLOSEOUT_TRANSITION", phase: "END" },
};

const OPAQUE_IDENTIFIER = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/;

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}

function validTimestamp(value: unknown): value is string {
  return typeof value === "string" && Number.isFinite(Date.parse(value));
}

function iso(value: string): string {
  return new Date(Date.parse(value)).toISOString();
}

function sourceProvenance(observations: readonly VcltObservation[]): VcltClassification {
  return observations.length > 0 && observations.every(item => item.provenance === "PROVEN") ? "PROVEN" : "DERIVED";
}

function preferredObservation(left: VcltObservation, right: VcltObservation): VcltObservation {
  if (left.provenance !== right.provenance) return left.provenance === "PROVEN" ? left : right;
  if (left.outcome !== right.outcome) return left.outcome === "PASS" ? left : right;
  const bySource = left.source.localeCompare(right.source);
  if (bySource !== 0) return bySource <= 0 ? left : right;
  return left.observationId.localeCompare(right.observationId) <= 0 ? left : right;
}

function stageFrom(value: unknown): VcltStage | null {
  return typeof value === "string" && (VCLT_STAGES as readonly string[]).includes(value) ? value as VcltStage : null;
}

function phaseFrom(value: unknown): VcltPhase | null {
  return typeof value === "string" && (VCLT_PHASES as readonly string[]).includes(value) ? value as VcltPhase : null;
}

function validOpaqueIdentifier(value: unknown): value is string {
  return typeof value === "string" && OPAQUE_IDENTIFIER.test(value);
}

function validFactSource(value: unknown): value is VcltFactSource {
  return typeof value === "string" && ["GOAL", "GOAL_REPO_BINDING", "EXECUTION_EVENT", "EVIDENCE", "GOAL_GIT_CUSTODY", "CLOUD_AUDIT_EVENT", "LIFECYCLE"].includes(value);
}

/** Convert the existing bridge event contract into timestamp observations. */
export function observationsFromExecutionEvents(
  events: readonly Pick<ExecutionEventEnvelope, "eventId" | "idempotencyKey" | "issuedAt" | "eventType" | "sequence">[],
): VcltObservation[] {
  const result: VcltObservation[] = [];
  for (const event of events) {
    const mapped = event.eventType === "RECEIVED"
      ? { stage: "ADMISSION_CONTEXT" as const, phase: "END" as const }
      : event.eventType === "STARTED"
        ? { stage: "EXECUTION" as const, phase: "START" as const }
        : event.eventType === "TEST_RESULT"
          ? { stage: "TEST_BUILD" as const, phase: "END" as const }
          : event.eventType === "COMPLETED" || event.eventType === "FAILED" || event.eventType === "CANCELLED"
          ? { stage: "EXECUTION" as const, phase: "END" as const }
          : null;
    if (!mapped || !validTimestamp(event.issuedAt) || !validOpaqueIdentifier(event.eventId) || !validOpaqueIdentifier(event.idempotencyKey)) continue;
    result.push({
      observationId: event.eventId,
      idempotencyKey: event.idempotencyKey,
      stage: mapped.stage,
      phase: mapped.phase,
      at: iso(event.issuedAt),
      source: "EXECUTION_EVENT",
      provenance: "DERIVED",
      sequence: event.sequence,
    });
  }
  return result;
}

/** Convert evidence timestamps without trusting an evidence envelope to
 * self-authorize verification. A verifiedAt fact is required for the
 * independent-verification END boundary. */
export function observationsFromEvidence(
  evidence: readonly (VcltEvidenceFact | Pick<EvidenceEnvelope, "evidenceId" | "capturedAt" | "verificationStatus" | "verifierIds" | "g2Reference">)[],
): VcltObservation[] {
  const result: VcltObservation[] = [];
  for (const item of evidence) {
    const evidenceId = item.evidenceId;
    if (!validOpaqueIdentifier(evidenceId)) continue;
    const kind = "kind" in item && typeof item.kind === "string" ? item.kind.toLowerCase() : "";
    const producedAt = "producedAt" in item ? item.producedAt : "g2Reference" in item ? item.g2Reference.producedAt : null;
    const capturedAt = item.capturedAt;
    if ((kind.includes("test") || kind.includes("build") || kind.includes("check")) && validTimestamp(capturedAt) && validTimestamp(producedAt)) {
      result.push({ observationId: `${evidenceId}:captured`, idempotencyKey: `${evidenceId}:captured`, stage: "TEST_BUILD", phase: "START", at: iso(capturedAt), source: "EVIDENCE", provenance: "DERIVED" });
      result.push({ observationId: `${evidenceId}:produced`, idempotencyKey: `${evidenceId}:produced`, stage: "TEST_BUILD", phase: "END", at: iso(producedAt), source: "EVIDENCE", provenance: "DERIVED" });
    }
    const verifiedAt = "verifiedAt" in item ? item.verifiedAt : null;
    const verifierIds = item.verifierIds ?? [];
    if (item.verificationStatus === "VERIFIED" && verifierIds.length > 0 && validTimestamp(verifiedAt)) {
      const provenance = "provenance" in item && item.provenance === "PROVEN" ? "PROVEN" : "DERIVED";
      result.push({ observationId: `${evidenceId}:verified`, idempotencyKey: `${evidenceId}:verified`, stage: "INDEPENDENT_VERIFICATION", phase: "END", at: iso(verifiedAt), source: "EVIDENCE", provenance, outcome: "PASS" });
    }
  }
  return result;
}

/** Convert Cloud AuditEvent rows. A row may carry an explicit `{vclt}`
 * projection; otherwise only the small, known action map above is accepted. */
export function observationsFromAuditEvents(events: readonly VcltAuditFact[]): VcltObservation[] {
  const result: VcltObservation[] = [];
  for (const event of events) {
    if (!validTimestamp(event.createdAt) || !validOpaqueIdentifier(event.eventId)) continue;
    const metadata = isRecord(event.metadata) ? event.metadata : {};
    const explicit = isRecord(metadata.vclt) ? metadata.vclt : null;
    const explicitStage = explicit ? stageFrom(explicit.stage) : null;
    const explicitPhase = explicit ? phaseFrom(explicit.phase) : null;
    const actionMapping = STAGE_BY_ACTION[event.action];
    const mappedStage = explicit ? explicitStage : actionMapping?.stage ?? null;
    const mappedPhase = explicit ? explicitPhase : actionMapping?.phase ?? null;
    if (!mappedStage || !mappedPhase) continue;
    const explicitAt = explicit?.at;
    const at = explicit && validTimestamp(explicitAt) ? explicitAt : event.createdAt;
    if (!validTimestamp(at)) continue;
    const provenance = explicit?.provenance === "DERIVED" ? "DERIVED" : "PROVEN";
    const outcome = mappedStage === "INDEPENDENT_VERIFICATION" && mappedPhase === "END" && (event.action === "VERIFIER_PASSED" || event.action === "VERIFICATION_PASSED") ? "PASS" as const : undefined;
    const idempotencyKey = explicit && validOpaqueIdentifier(explicit.idempotencyKey) ? explicit.idempotencyKey : validOpaqueIdentifier(event.idempotencyKey) ? event.idempotencyKey : null;
    result.push({ observationId: event.eventId, idempotencyKey, stage: mappedStage, phase: mappedPhase, at: iso(at), source: "CLOUD_AUDIT_EVENT", provenance, ...(outcome ? { outcome } : {}) });
  }
  return result;
}

function canonical(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonical).join(",")}]`;
  if (isRecord(value)) return `{${Object.keys(value).sort().map(key => `${JSON.stringify(key)}:${canonical(value[key])}`).join(",")}}`;
  return JSON.stringify(value);
}

function digest(value: unknown): string {
  return createHash("sha256").update(canonical(value), "utf8").digest("hex");
}

function emptyStage(stage: VcltStage, reason: string): VcltStageLatency {
  return { stage, startedAt: null, completedAt: null, durationMs: null, classification: "UNAVAILABLE", provenance: "UNAVAILABLE", sourceRefs: [], intervals: [], reason };
}

function deriveStage(stage: VcltStage, input: readonly VcltObservation[], conflict: boolean): VcltStageLatency {
  if (conflict) return emptyStage(stage, "CONTRADICTORY_OR_REPLAY_CONFLICT");
  if (input.length === 0) return emptyStage(stage, "MISSING_TIMESTAMP");
  const observations = [...input].sort((left, right) => {
    const byTime = Date.parse(left.at) - Date.parse(right.at);
    if (byTime !== 0) return byTime;
    if (left.phase !== right.phase) return left.phase === "START" ? -1 : 1;
    return left.observationId.localeCompare(right.observationId);
  });
  const intervals: VcltInterval[] = [];
  let open: VcltObservation | null = null;
  for (const observation of observations) {
    if (observation.phase === "START") {
      if (open) return emptyStage(stage, "OVERLAPPING_INTERVALS");
      open = observation;
    } else {
      if (!open) return emptyStage(stage, "END_PRECEDES_START");
      const durationMs = Date.parse(observation.at) - Date.parse(open.at);
      if (durationMs < 0) return emptyStage(stage, "END_PRECEDES_START");
      intervals.push({ startedAt: open.at, completedAt: observation.at, durationMs, observationIds: [open.observationId, observation.observationId] });
      open = null;
    }
  }
  if (open) return emptyStage(stage, "MISSING_END_TIMESTAMP");
  if (intervals.length === 0) return emptyStage(stage, "MISSING_INTERVAL");
  return {
    stage,
    startedAt: intervals[0].startedAt,
    completedAt: intervals[intervals.length - 1].completedAt,
    durationMs: intervals.reduce((total, interval) => total + interval.durationMs, 0),
    classification: "DERIVED",
    provenance: sourceProvenance(input),
    sourceRefs: [...new Set(input.map(item => item.source))].sort(),
    intervals,
    reason: null,
  };
}

function parseNow(value: string | number | undefined): number | null {
  if (typeof value === "number") return Number.isFinite(value) ? value : null;
  if (typeof value === "string" && validTimestamp(value)) return Date.parse(value);
  return null;
}

export function deriveVerifiedCapabilityLeadTime(input: VcltDerivationInput): VerifiedCapabilityLeadTime {
  const observations: VcltObservation[] = [...(input.observations ?? [])];
  if (input.goalStartedAt !== null && input.goalStartedAt !== undefined && validTimestamp(input.goalStartedAt)) {
    observations.push({ observationId: "goal:startedAt", idempotencyKey: "goal:startedAt", stage: "ADMISSION_CONTEXT", phase: "START", at: iso(input.goalStartedAt), source: "GOAL", provenance: "PROVEN" });
  }
  observations.push(...observationsFromExecutionEvents(input.executionEvents ?? []));
  observations.push(...observationsFromEvidence(input.evidence ?? []));
  observations.push(...observationsFromAuditEvents(input.auditEvents ?? []));

  const conflicts = new Set<VcltStage>();
  const deduped: VcltObservation[] = [];
  const byIdentity = new Map<string, VcltObservation>();
  const bySemanticFact = new Map<string, VcltObservation>();
  for (const observation of observations) {
    if (!validTimestamp(observation.at) || !stageFrom(observation.stage) || !phaseFrom(observation.phase) || !validFactSource(observation.source) || !validOpaqueIdentifier(observation.observationId) || (observation.idempotencyKey !== undefined && observation.idempotencyKey !== null && !validOpaqueIdentifier(observation.idempotencyKey)) || (observation.outcome !== undefined && observation.outcome !== "PASS" && observation.outcome !== "FAIL")) {
      conflicts.add(observation.stage);
      continue;
    }
    const normalizedAt = iso(observation.at);
    const identity = observation.idempotencyKey ? `idempotency:${observation.idempotencyKey}` : `observation:${observation.observationId}`;
    const prior = byIdentity.get(identity);
    if (prior) {
      const equivalent = prior.stage === observation.stage && prior.phase === observation.phase && prior.at === normalizedAt && prior.outcome === observation.outcome;
      if (!equivalent) conflicts.add(observation.stage);
      continue;
    }
    // A single authoritative fact can be surfaced by more than one adapter
    // (for example Goal.createdAt and a GOAL_CREATED audit row). Treat those
    // exact semantic copies as one boundary even when their transport IDs
    // differ; a same-key timestamp conflict above remains contradictory.
    const semanticKey = `${observation.stage}:${observation.phase}:${normalizedAt}`;
    const semanticPrior = bySemanticFact.get(semanticKey);
    if (semanticPrior) {
      const normalizedObservation = { ...observation, at: normalizedAt };
      if (semanticPrior.outcome && normalizedObservation.outcome && semanticPrior.outcome !== normalizedObservation.outcome) {
        conflicts.add(observation.stage);
        continue;
      }
      const preferred = preferredObservation(semanticPrior, normalizedObservation);
      if (preferred !== semanticPrior) {
        const index = deduped.findIndex(item => item === semanticPrior);
        if (index >= 0) deduped[index] = preferred;
        bySemanticFact.set(semanticKey, deduped[index] ?? preferred);
      }
      byIdentity.set(identity, preferred);
      continue;
    }
    const normalized = { ...observation, at: normalizedAt };
    byIdentity.set(identity, normalized);
    bySemanticFact.set(semanticKey, normalized);
    deduped.push(normalized);
  }

  const verificationEvidence = (input.evidence ?? []).filter(item => item.verificationStatus === "VERIFIED");
  const now = parseNow(input.now);
  const maxAge = input.evidenceMaxAgeMs;
  let evidenceFreshness: VcltFreshness = { status: "UNKNOWN", observedAt: null, expiresAt: null, classification: "UNAVAILABLE" };
  let staleVerification = false;
  const evidenceTimes = verificationEvidence.flatMap(item => {
    const verifiedAt = "verifiedAt" in item ? item.verifiedAt : null;
    const capturedAt = item.capturedAt;
    return [verifiedAt, capturedAt].filter(validTimestamp);
  }).map(value => Date.parse(value));
  if (verificationEvidence.length > 0 && evidenceTimes.length > 0) {
    const latest = Math.max(...evidenceTimes);
    const expiresAt = verificationEvidence.map(item => "expiresAt" in item ? item.expiresAt : null).find(validTimestamp);
    const explicitStale = verificationEvidence.some(item => "stale" in item && item.stale === true);
    const ageStale = now !== null && maxAge !== undefined && Number.isFinite(maxAge) && maxAge >= 0 && now - latest > maxAge;
    const expiryStale = now !== null && expiresAt !== undefined && validTimestamp(expiresAt) && Date.parse(expiresAt) <= now;
    staleVerification = explicitStale || ageStale || expiryStale;
    const freshnessPolicyPresent = maxAge !== undefined || Boolean(expiresAt);
    evidenceFreshness = {
      status: staleVerification ? "STALE" : freshnessPolicyPresent ? "FRESH" : "UNKNOWN",
      observedAt: new Date(latest).toISOString(),
      expiresAt: expiresAt && validTimestamp(expiresAt) ? iso(expiresAt) : null,
      classification: "DERIVED",
    };
  }

  const stages: VcltStageLatency[] = VCLT_STAGES.map(stage => deriveStage(stage, deduped.filter(item => item.stage === stage), conflicts.has(stage)));
  const verificationIndex = VCLT_STAGES.indexOf("INDEPENDENT_VERIFICATION");
  if (staleVerification && stages[verificationIndex].durationMs !== null) stages[verificationIndex] = emptyStage("INDEPENDENT_VERIFICATION", "STALE_EVIDENCE");

  const pmAcceptanceIndex = VCLT_STAGES.indexOf(VCLT_TERMINAL_STAGE);
  const vcltStages = stages.slice(0, pmAcceptanceIndex + 1);
  // Post-acceptance closeout is observable, but it cannot invalidate or
  // rewrite the already-measured VCLT boundary.
  let contradiction = [...conflicts].some(stage => stage !== "CLOSEOUT_TRANSITION");
  let contradictionReason: string | null = contradiction ? "REPLAY_OR_INVALID_TIMESTAMP" : null;
  if (vcltStages.some(stage => stage.reason === "END_PRECEDES_START" || stage.reason === "OVERLAPPING_INTERVALS")) {
    contradiction = true;
    contradictionReason = contradictionReason ?? "NON_MONOTONIC_LIFECYCLE";
  }
  let previousCompleted: { stage: VcltStage; at: number } | null = null;
  for (const stage of vcltStages) {
    if (stage.durationMs === null || !stage.startedAt || !stage.completedAt) continue;
    if (previousCompleted && Date.parse(stage.startedAt) < previousCompleted.at) {
      const index = VCLT_STAGES.indexOf(stage.stage);
      const unavailable = emptyStage(stage.stage, "NON_MONOTONIC_LIFECYCLE");
      stages[index] = unavailable;
      vcltStages[index] = unavailable;
      contradiction = true;
      contradictionReason = "NON_MONOTONIC_LIFECYCLE";
      continue;
    }
    previousCompleted = { stage: stage.stage, at: Date.parse(stage.completedAt) };
  }

  const verification = stages[verificationIndex];
  const pmAcceptance = stages[pmAcceptanceIndex];
  const closeoutIndex = VCLT_STAGES.indexOf("CLOSEOUT_TRANSITION");
  const closeout = stages[closeoutIndex];
  if (closeout.startedAt && pmAcceptance.completedAt && Date.parse(closeout.startedAt) < Date.parse(pmAcceptance.completedAt)) {
    stages[closeoutIndex] = emptyStage("CLOSEOUT_TRANSITION", "NON_MONOTONIC_POST_ACCEPTANCE_LATENCY");
  }
  const verificationPass = deduped.some(item => item.stage === "INDEPENDENT_VERIFICATION" && item.phase === "END" && item.outcome === "PASS");
  const requiredVerified = verification.durationMs !== null && verification.completedAt !== null && verificationPass;
  const requiredPmAcceptance = pmAcceptance.durationMs !== null && pmAcceptance.completedAt !== null;
  // Goal.createdAt is the authoritative boundary. An audit row that merely
  // resembles GOAL_CREATED cannot substitute for the persisted Goal fact.
  const explicitGoalStart = input.goalStartedAt && validTimestamp(input.goalStartedAt) ? iso(input.goalStartedAt) : null;
  const start = explicitGoalStart;
  const completedVcltStages = vcltStages.filter(stage => stage.durationMs !== null && stage.completedAt !== null);
  // VCLT ends at PM Acceptance. A later closeout stage is intentionally not
  // consulted here, so closeout cannot rewrite a previously measured VCLT.
  const terminalCandidate = requiredVerified && requiredPmAcceptance ? pmAcceptance.completedAt : null;
  const candidateTotalMs = start && terminalCandidate ? Date.parse(terminalCandidate) - Date.parse(start) : null;
  const totalValid = candidateTotalMs !== null && candidateTotalMs >= 0 && !contradiction;
  const verifiedCapabilityAt = totalValid ? terminalCandidate : null;
  const totalMs = totalValid ? candidateTotalMs : null;
  const totalClassification: VcltClassification = totalValid ? "DERIVED" : "UNAVAILABLE";
  const totalProvenance: VcltClassification = totalValid && completedVcltStages.every(stage => stage.provenance === "PROVEN") ? "PROVEN" : totalValid ? "DERIVED" : "UNAVAILABLE";
  if (start && terminalCandidate && !totalValid) {
    contradiction = true;
    contradictionReason = contradictionReason ?? "TOTAL_TIMESTAMP_INVALID";
  }

  const bottleneckCoverageComplete = vcltStages
    .filter(stage => (VCLT_BOTTLENECK_STAGES as readonly VcltStage[]).includes(stage.stage))
    .every(stage => stage.durationMs !== null && stage.completedAt !== null && stage.startedAt !== null);
  // A largest bottleneck is a full-lifecycle claim, not merely the largest
  // duration among whatever rows happened to be available. Closeout is
  // post-acceptance and intentionally excluded from this coverage.
  const largest = totalValid && bottleneckCoverageComplete
    ? vcltStages.reduce<VcltStageLatency | null>((candidate, stage) => !candidate || (stage.durationMs ?? -1) > (candidate.durationMs ?? -1) ? stage : candidate, null)
    : null;
  const largestBottleneck = largest && totalMs && totalMs > 0 ? { stage: largest.stage, durationMs: largest.durationMs!, sharePercent: Math.round((largest.durationMs! / totalMs) * 10000) / 100, classification: "DERIVED" as const, provenance: largest.provenance } : null;
  // VCLT_V1 has no causal evidence shape for avoidability. Keep the
  // compatibility field, but fail closed instead of calling every positive
  // gap "avoidable". A future causal-evidence contract can populate it.
  const avoidableLatencyMs: number | null = null;

  const unavailableStages = stages.filter(stage => stage.durationMs === null).map(stage => stage.stage);
  const withoutDigest = { contractVersion: VERIFIED_CAPABILITY_LEAD_TIME_CONTRACT_VERSION, goalStartedAt: start, verifiedCapabilityAt, totalMs: totalValid ? totalMs : null, totalClassification, totalProvenance, stages, unavailableStages, largestBottleneck, avoidableLatencyMs, avoidableLatencyClassification: "UNAVAILABLE" as const, evidenceFreshness, contradiction, contradictionReason };
  return { ...withoutDigest, readbackDigest: digest(withoutDigest) };
}

/** A deliberately small structural guard for transports that receive a VCLT
 * readback from Cloud. It does not confer acceptance authority. */
export function parseVerifiedCapabilityLeadTime(input: unknown): VerifiedCapabilityLeadTime {
  const value = isRecord(input) ? input : null;
  const keys = ["contractVersion", "goalStartedAt", "verifiedCapabilityAt", "totalMs", "totalClassification", "totalProvenance", "stages", "unavailableStages", "largestBottleneck", "avoidableLatencyMs", "avoidableLatencyClassification", "evidenceFreshness", "contradiction", "contradictionReason", "readbackDigest"];
  if (!value || Object.keys(value).some(key => !keys.includes(key)) || value.contractVersion !== VERIFIED_CAPABILITY_LEAD_TIME_CONTRACT_VERSION || !Array.isArray(value.stages) || !Array.isArray(value.unavailableStages)) {
    throw new Error("Invalid VCLT readback");
  }
  if (typeof value.readbackDigest !== "string" || !/^[a-f0-9]{64}$/.test(value.readbackDigest)) throw new Error("Invalid VCLT readback digest");
  const nullableTimestamp = (candidate: unknown): candidate is string | null => candidate === null || (typeof candidate === "string" && validTimestamp(candidate));
  const duration = (candidate: unknown): candidate is number | null => candidate === null || (typeof candidate === "number" && Number.isSafeInteger(candidate) && candidate >= 0);
  if (!nullableTimestamp(value.goalStartedAt) || !nullableTimestamp(value.verifiedCapabilityAt) || !duration(value.totalMs) || !duration(value.avoidableLatencyMs)) throw new Error("Invalid VCLT boundary or duration");
  if (typeof value.contradiction !== "boolean" || (value.contradictionReason !== null && typeof value.contradictionReason !== "string")) throw new Error("Invalid VCLT contradiction state");
  if (value.stages.length !== VCLT_STAGES.length || value.stages.some((stage, index) => {
    const item = isRecord(stage) ? stage : null;
    if (!item || Object.keys(item).some(key => !["stage", "startedAt", "completedAt", "durationMs", "classification", "provenance", "sourceRefs", "intervals", "reason"].includes(key))) return true;
    if (item.stage !== VCLT_STAGES[index] || !VCLT_CLASSIFICATIONS.includes(item.classification as VcltClassification) || !VCLT_CLASSIFICATIONS.includes(item.provenance as VcltClassification)) return true;
    if (!nullableTimestamp(item.startedAt) || !nullableTimestamp(item.completedAt) || !duration(item.durationMs) || !Array.isArray(item.sourceRefs) || !item.sourceRefs.every(source => validFactSource(source)) || !Array.isArray(item.intervals) || (item.reason !== null && typeof item.reason !== "string")) return true;
    if (item.intervals.some(interval => {
      const candidate = isRecord(interval) ? interval : null;
      if (!candidate || Object.keys(candidate).some(key => !["startedAt", "completedAt", "durationMs", "observationIds"].includes(key)) || !validTimestamp(candidate.startedAt) || !validTimestamp(candidate.completedAt) || !duration(candidate.durationMs) || candidate.durationMs === null || !Array.isArray(candidate.observationIds) || !candidate.observationIds.every(id => validOpaqueIdentifier(id))) return true;
      const durationMs = Date.parse(candidate.completedAt as string) - Date.parse(candidate.startedAt as string);
      return durationMs < 0 || candidate.durationMs !== durationMs;
    })) return true;
    if (item.durationMs === null && (item.classification !== "UNAVAILABLE" || item.provenance !== "UNAVAILABLE" || item.intervals.length > 0)) return true;
    if (item.durationMs !== null && (item.classification === "UNAVAILABLE" || item.provenance === "UNAVAILABLE" || item.intervals.length === 0 || item.startedAt === null || item.completedAt === null || (item.intervals as unknown[]).some((interval, index, all) => {
      const candidate = interval as Record<string, unknown>;
      const previous = index > 0 ? all[index - 1] as Record<string, unknown> : null;
      const next = index + 1 < all.length ? all[index + 1] as Record<string, unknown> : null;
      if (previous && Date.parse(candidate.startedAt as string) < Date.parse(previous.completedAt as string)) return true;
      if (candidate.startedAt === undefined || candidate.completedAt === undefined || candidate.durationMs === undefined) return true;
      if (index === 0 && candidate.startedAt !== item.startedAt) return true;
      if (index === all.length - 1 && candidate.completedAt !== item.completedAt) return true;
      if (next && Date.parse(next.startedAt as string) < Date.parse(candidate.completedAt as string)) return true;
      return false;
    }) || (item.intervals as unknown[]).reduce<number>((sum, interval) => sum + Number((interval as Record<string, unknown>).durationMs), 0) !== item.durationMs)) return true;
    if (item.durationMs === null && (item.startedAt !== null || item.completedAt !== null)) return true;
    return false;
  })) throw new Error("Invalid VCLT stage readback");
  const stageValues = value.stages as unknown[];
  const expectedUnavailableStages = VCLT_STAGES.filter((_, index) => (stageValues[index] as Record<string, unknown>).durationMs === null);
  if (!value.unavailableStages.every(stage => VCLT_STAGES.includes(stage as VcltStage)) || JSON.stringify(value.unavailableStages) !== JSON.stringify(expectedUnavailableStages)) throw new Error("Invalid VCLT unavailable stage set");
  if (value.totalMs === null && (value.totalClassification !== "UNAVAILABLE" || value.totalProvenance !== "UNAVAILABLE" || value.verifiedCapabilityAt !== null)) throw new Error("Invalid unavailable VCLT total");
  if (value.totalMs !== null && value.totalClassification !== "DERIVED") throw new Error("Invalid derived VCLT total");
  const verificationStage = stageValues[VCLT_STAGES.indexOf("INDEPENDENT_VERIFICATION")] as Record<string, unknown>;
  const pmAcceptanceStage = stageValues[VCLT_STAGES.indexOf(VCLT_TERMINAL_STAGE)] as Record<string, unknown>;
  const bottleneckCoverageComplete = VCLT_BOTTLENECK_STAGES.every(stage => {
    const item = stageValues[VCLT_STAGES.indexOf(stage)] as Record<string, unknown>;
    return item.durationMs !== null && item.startedAt !== null && item.completedAt !== null;
  });
  if (value.totalMs !== null && (value.goalStartedAt === null || value.verifiedCapabilityAt !== pmAcceptanceStage.completedAt || verificationStage.durationMs === null || verificationStage.completedAt === null || pmAcceptanceStage.durationMs === null || pmAcceptanceStage.completedAt === null || Date.parse(pmAcceptanceStage.completedAt as string) - Date.parse(value.goalStartedAt as string) !== value.totalMs)) throw new Error("Invalid VCLT PM terminal boundary");
  if (!VCLT_CLASSIFICATIONS.includes(value.totalClassification as VcltClassification) || !VCLT_CLASSIFICATIONS.includes(value.totalProvenance as VcltClassification) || !VCLT_CLASSIFICATIONS.includes(value.avoidableLatencyClassification as VcltClassification)) throw new Error("Invalid VCLT classification");
  // VCLT_V1 has no causal evidence shape for avoidability. Reject any
  // non-null value rather than accepting an unsupported claim from a caller.
  if (value.avoidableLatencyMs !== null || value.avoidableLatencyClassification !== "UNAVAILABLE") throw new Error("Invalid unsupported VCLT avoidable latency claim");
  const freshness = isRecord(value.evidenceFreshness) ? value.evidenceFreshness : null;
  if (!freshness || Object.keys(freshness).some(key => !["status", "observedAt", "expiresAt", "classification"].includes(key)) || !["FRESH", "STALE", "UNKNOWN"].includes(freshness.status as string) || !nullableTimestamp(freshness.observedAt) || !nullableTimestamp(freshness.expiresAt) || !VCLT_CLASSIFICATIONS.includes(freshness.classification as VcltClassification)) throw new Error("Invalid VCLT evidence freshness");
  const bottleneck = value.largestBottleneck === null ? null : isRecord(value.largestBottleneck) ? value.largestBottleneck : null;
  if (value.largestBottleneck !== null && (value.totalMs === null || !bottleneckCoverageComplete || !bottleneck || Object.keys(bottleneck).some(key => !["stage", "durationMs", "sharePercent", "classification", "provenance"].includes(key)) || !(VCLT_BOTTLENECK_STAGES as readonly VcltStage[]).includes(bottleneck.stage as Exclude<VcltStage, "CLOSEOUT_TRANSITION">) || !duration(bottleneck.durationMs) || bottleneck.durationMs === null || typeof bottleneck.sharePercent !== "number" || !Number.isFinite(bottleneck.sharePercent) || bottleneck.sharePercent < 0 || bottleneck.sharePercent > 100 || bottleneck.classification !== "DERIVED" || !VCLT_CLASSIFICATIONS.includes(bottleneck.provenance as VcltClassification))) throw new Error("Invalid VCLT bottleneck");
  if (value.largestBottleneck !== null && bottleneck && value.totalMs !== null) {
    const bottleneckStage = stageValues[VCLT_STAGES.indexOf(bottleneck.stage as VcltStage)] as Record<string, unknown>;
    const expectedShare = Math.round((Number(bottleneckStage.durationMs) / value.totalMs) * 10000) / 100;
    if (bottleneck.durationMs !== bottleneckStage.durationMs || bottleneck.sharePercent !== expectedShare) throw new Error("Invalid VCLT bottleneck arithmetic");
  }
  const withoutDigest = { ...value };
  delete withoutDigest.readbackDigest;
  if (digest(withoutDigest) !== value.readbackDigest) throw new Error("VCLT readback digest mismatch");
  return value as unknown as VerifiedCapabilityLeadTime;
}

/** Short aliases used by PM/readback callers. */
export const deriveVclt = deriveVerifiedCapabilityLeadTime;
export const parseVcltReadback = parseVerifiedCapabilityLeadTime;
