import { canonicalContractBytes } from "./canonical.js";

/** ACC-2 V1 observes strategy repetition. It never controls continuation. */
export const INFORMATION_GAIN_KEYS_V1 = [
  "NEW_EVIDENCE", "NEW_STATE", "NEW_CLAIM", "NEW_ARTIFACT", "NEW_FAILURE_CLASS", "NEW_DEPENDENCY",
] as const;
export type InformationGainKeyV1 = typeof INFORMATION_GAIN_KEYS_V1[number];
export type InformationGainValueV1 = boolean | "NOT_PROVEN";

export interface InformationGainAttemptV1 {
  readonly goalId: string;
  readonly repositoryId: string;
  readonly executionRunId: string;
  readonly authorityRevision: number;
  readonly laneId: string;
  readonly strategyId: string;
  readonly turn: number;
  /** Observed start/end ordering, independent of wall-clock resolution. */
  readonly attemptOrdinal: number;
  readonly completionOrdinal: number;
  readonly startedAt: string;
  readonly completedAt: string;
}

/** A Cloud Goal snapshot delta; it is shared progress, never proof caused by this attempt. */
export interface SharedGoalProgressObservationV1 {
  readonly contractVersion: 1;
  readonly scope: "GOAL_SHARED";
  readonly attemptAttribution: "NOT_PROVEN";
  readonly baselineSemanticRevision: number;
  readonly observedSemanticRevision: number;
  readonly revisionAdvanced: boolean;
  readonly sourceSnapshotDigest: string;
  readonly observedAt: string;
  readonly reportedAttemptHistoryV1?: SharedGoalReportedAttemptHistoryV1;
}

export interface SharedGoalReportedAttemptSummaryV1 {
  readonly reportId: string;
  readonly sequence: number;
  readonly reportDigest: string;
  readonly acceptedAt: string;
  readonly jobId: string;
  readonly attempt: InformationGainAttemptV1;
}

export interface SharedGoalReportedAttemptHistoryV1 {
  readonly contractVersion: 1;
  readonly source: "CLOUD_DEVICE_SIGNED_SHADOW_REPORTS";
  readonly attemptAttribution: "NOT_PROVEN";
  readonly observedThrough: string;
  readonly reports: readonly SharedGoalReportedAttemptSummaryV1[];
  readonly hasMore: boolean;
  readonly nextBeforeSequence: number | null;
}

export interface Acc2ShadowAttemptHistoryReadbackV1 {
  readonly contractVersion: 1;
  readonly authority: "CLOUD_AUTHORITATIVE";
  readonly source: "CLOUD_CONTROL_PLANE";
  readonly scope: {
    readonly organizationId: string;
    readonly workspaceId: string;
    readonly sessionId: string;
    readonly membershipId: string;
    readonly deviceId: string;
    readonly goalId: string;
    readonly goalVersionId: string;
    readonly goalVersionDigest: string;
    readonly repositoryId: string;
    readonly repositoryBindingId: string;
    readonly authorityRevision: number;
  };
  readonly reportedAttemptHistoryV1: SharedGoalReportedAttemptHistoryV1;
  readonly executionControl: "NONE";
  readonly enforcement: "DISABLED";
}

/** Signed, device-reported attempt metadata. The signature does not prove the attempt's gains. */
export interface Acc2ShadowAttemptReportFactsV1 {
  readonly requestId: string;
  readonly nonce: string;
  readonly issuedAt: string;
  readonly organizationId: string;
  readonly workspaceId: string;
  readonly sessionId: string;
  readonly deviceId: string;
  readonly goalId: string;
  readonly goalVersionId: string;
  readonly goalVersionDigest: string;
  readonly repositoryId: string;
  readonly repositoryBindingId: string;
  readonly authorityRevision: number;
  readonly jobId: string;
  readonly executionRunId: string;
  readonly baselineSemanticRevision: number;
  readonly attempt: InformationGainAttemptV1;
}

export interface Acc2ShadowAttemptReportEnvelopeV1 {
  readonly contractVersion: 1;
  readonly messageType: "semantic.progress.attempt.report";
  readonly facts: Acc2ShadowAttemptReportFactsV1;
  readonly deviceKeySignature: string;
}

export interface InformationGainObservationV1 {
  readonly contractVersion: 1;
  readonly attempt: InformationGainAttemptV1;
  readonly gains: Readonly<Record<InformationGainKeyV1, {
    readonly value: InformationGainValueV1;
    readonly sourceRefs: readonly string[];
    readonly observedAt: string;
  }>>;
  /** Optional Goal-level progress projection; it does not upgrade any per-attempt gain. */
  readonly sharedGoalProgressV1?: SharedGoalProgressObservationV1;
}

export function canonicalAcc2ShadowAttemptReportV1Bytes(facts: Acc2ShadowAttemptReportFactsV1): Uint8Array {
  return canonicalContractBytes("ACC2_SHADOW_ATTEMPT_REPORT", [
    ["request_id", facts.requestId],
    ["nonce", facts.nonce],
    ["issued_at", facts.issuedAt],
    ["organization_id", facts.organizationId],
    ["workspace_id", facts.workspaceId],
    ["session_id", facts.sessionId],
    ["device_id", facts.deviceId],
    ["goal_id", facts.goalId],
    ["goal_version_id", facts.goalVersionId],
    ["goal_version_digest", facts.goalVersionDigest],
    ["repository_id", facts.repositoryId],
    ["repository_binding_id", facts.repositoryBindingId],
    ["authority_revision", String(facts.authorityRevision)],
    ["job_id", facts.jobId],
    ["execution_run_id", facts.executionRunId],
    ["baseline_semantic_revision", String(facts.baselineSemanticRevision)],
    ["attempt_goal_id", facts.attempt.goalId],
    ["attempt_repository_id", facts.attempt.repositoryId],
    ["attempt_execution_run_id", facts.attempt.executionRunId],
    ["attempt_authority_revision", String(facts.attempt.authorityRevision)],
    ["lane_id", facts.attempt.laneId],
    ["strategy_id", facts.attempt.strategyId],
    ["turn", String(facts.attempt.turn)],
    ["attempt_ordinal", String(facts.attempt.attemptOrdinal)],
    ["completion_ordinal", String(facts.attempt.completionOrdinal)],
    ["attempt_started_at", facts.attempt.startedAt],
    ["attempt_completed_at", facts.attempt.completedAt],
  ]);
}

export function parseAcc2ShadowAttemptReportV1(value: unknown): Acc2ShadowAttemptReportEnvelopeV1 {
  const raw = dataRecord(value, ["contractVersion", "messageType", "facts", "deviceKeySignature"]);
  if (!raw || raw.contractVersion !== 1 || raw.messageType !== "semantic.progress.attempt.report") throw new Error("invalid ACC-2 Shadow attempt report");
  const factsRaw = dataRecord(raw.facts, [
    "requestId", "nonce", "issuedAt", "organizationId", "workspaceId", "sessionId", "deviceId",
    "goalId", "goalVersionId", "goalVersionDigest", "repositoryId", "repositoryBindingId", "authorityRevision",
    "jobId", "executionRunId", "baselineSemanticRevision", "attempt",
  ]);
  if (!factsRaw) throw new Error("invalid ACC-2 Shadow attempt report facts");
  const requestId = factsRaw.requestId;
  const nonce = factsRaw.nonce;
  const issuedAt = factsRaw.issuedAt;
  const organizationId = factsRaw.organizationId;
  const workspaceId = factsRaw.workspaceId;
  const sessionId = factsRaw.sessionId;
  const deviceId = factsRaw.deviceId;
  const goalId = factsRaw.goalId;
  const goalVersionId = factsRaw.goalVersionId;
  const goalVersionDigest = factsRaw.goalVersionDigest;
  const repositoryId = factsRaw.repositoryId;
  const repositoryBindingId = factsRaw.repositoryBindingId;
  const authorityRevision = factsRaw.authorityRevision;
  const jobId = factsRaw.jobId;
  const executionRunId = factsRaw.executionRunId;
  const baselineSemanticRevision = factsRaw.baselineSemanticRevision;
  const attempt = snapshotAttempt(factsRaw.attempt);
  const uuid = (input: unknown): input is string => typeof input === "string" && /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/iu.test(input);
  const signature = raw.deviceKeySignature;
  if (!uuid(requestId) || typeof nonce !== "string" || !/^[A-Za-z0-9_-]{16,256}$/u.test(nonce)
    || !timestamp(issuedAt)
    || ![organizationId, workspaceId, sessionId, deviceId, goalId, goalVersionId, repositoryId, repositoryBindingId, jobId, executionRunId].every(uuid)
    || typeof goalVersionDigest !== "string" || !/^[a-f0-9]{64}$/u.test(goalVersionDigest)
    || !positive(authorityRevision)
    || typeof baselineSemanticRevision !== "number" || !Number.isSafeInteger(baselineSemanticRevision) || baselineSemanticRevision < 0
    || !attempt
    || attempt.goalId !== goalId
    || attempt.repositoryId !== repositoryId
    || attempt.executionRunId !== executionRunId
    || attempt.authorityRevision !== authorityRevision
    || !/^acc2-v1-[a-f0-9]{64}$/u.test(attempt.strategyId)
    || typeof signature !== "string" || !/^[A-Za-z0-9_-]{86}$/u.test(signature)) {
    throw new Error("invalid ACC-2 Shadow attempt report facts");
  }
  const facts: Acc2ShadowAttemptReportFactsV1 = Object.freeze({
    requestId,
    nonce,
    issuedAt,
    organizationId: organizationId as string,
    workspaceId: workspaceId as string,
    sessionId: sessionId as string,
    deviceId: deviceId as string,
    goalId: goalId as string,
    goalVersionId: goalVersionId as string,
    goalVersionDigest,
    repositoryId: repositoryId as string,
    repositoryBindingId: repositoryBindingId as string,
    authorityRevision,
    jobId: jobId as string,
    executionRunId: executionRunId as string,
    baselineSemanticRevision,
    attempt,
  });
  return Object.freeze({ contractVersion: 1, messageType: "semantic.progress.attempt.report", facts, deviceKeySignature: signature });
}

export type InformationGainDispositionV1 = "PRESENT" | "NONE" | "NOT_PROVEN";
export type NoNewEvidenceModeV1 = "DISABLED" | "SHADOW";
export type NoNewEvidenceReasonV1 =
  | "GAIN_OBSERVED" | "ALL_SIX_GAINS_FALSE" | "GAIN_NOT_PROVEN"
  | "SHARED_GOAL_PROGRESS_CHANGED"
  | "OBSERVATION_INVALID" | "ATTEMPT_MISMATCH" | "OBSERVATION_TIME_MISMATCH"
  | "ATTEMPT_ORDER_INVALID" | "ATTEMPT_REPLAYED" | "RUN_CONTEXT_MISMATCH"
  | "STRATEGY_ATTEMPTS_OVERLAP" | "TWO_CONSECUTIVE_NONE"
  | "PROGRESS_PROVIDER_ERROR" | "PROGRESS_PROVIDER_TIMEOUT"
  | "STRATEGY_NOT_MAPPED" | "ATTEMPT_CAPACITY_EXCEEDED" | "MODE_NOT_ALLOWED";

export interface NoNewEvidenceReadbackV1 {
  readonly attempt: InformationGainAttemptV1;
  readonly observation: unknown;
  readonly observedThrough: string;
  readonly failureReason?: "PROGRESS_PROVIDER_ERROR" | "PROGRESS_PROVIDER_TIMEOUT" | "STRATEGY_NOT_MAPPED";
}

export interface NoNewEvidenceStrategyObservationV1 {
  readonly attempt: InformationGainAttemptV1;
  readonly observation: InformationGainObservationV1 | null;
  readonly informationGain: InformationGainDispositionV1;
  readonly consecutiveNoneCount: number;
  readonly disposition: "OBSERVE_STRATEGY" | "WOULD_BLOCK_STRATEGY" | "NOT_PROVEN";
  readonly reasonCodes: readonly NoNewEvidenceReasonV1[];
}

export interface NoNewEvidenceShadowEvaluationV1 {
  readonly contractVersion: 1;
  readonly mode: NoNewEvidenceModeV1;
  readonly observations: readonly NoNewEvidenceStrategyObservationV1[];
  /** Historical observations only; these IDs never filter the READY schedule. */
  readonly wouldBlockStrategyIds: readonly string[];
  readonly reasonCodes: readonly NoNewEvidenceReasonV1[];
  readonly normalPathDisposition: "CONTINUE_NORMAL_GOVERNED_PATH";
  readonly executionControl: "NONE";
  readonly enforcement: "DISABLED";
}

export const MAX_NO_NEW_EVIDENCE_ATTEMPTS_V1 = 1_024;
const IDENTIFIER = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/u;
const ATTEMPT_KEYS = ["goalId", "repositoryId", "executionRunId", "authorityRevision", "laneId", "strategyId", "turn", "attemptOrdinal", "completionOrdinal", "startedAt", "completedAt"] as const;
const isRecord = (value: unknown): value is Record<string, unknown> => !!value && typeof value === "object" && !Array.isArray(value);
const positive = (value: unknown): value is number => Number.isSafeInteger(value) && (value as number) > 0;
const timestamp = (value: unknown): value is string => typeof value === "string" && Number.isFinite(Date.parse(value)) && new Date(value).toISOString() === value;
const identifier = (value: unknown): value is string => typeof value === "string" && IDENTIFIER.test(value);

// Read own data descriptors once. Provider accessors cannot change facts between
// validation and detachment, and no arbitrary provider object is retained.
function dataRecord(value: unknown, keys: readonly string[], optionalKeys: readonly string[] = []): Record<string, unknown> | null {
  if (!isRecord(value)) return null;
  const descriptors = Object.getOwnPropertyDescriptors(value);
  const ownKeys = Reflect.ownKeys(descriptors);
  const allowedKeys = new Set([...keys, ...optionalKeys]);
  if (keys.some(key => !Object.hasOwn(descriptors, key))
    || ownKeys.some(key => typeof key !== "string" || !allowedKeys.has(key))
    || ownKeys.some(key => !Object.hasOwn(descriptors[key as string]!, "value"))) return null;
  return Object.fromEntries((ownKeys as string[]).map(key => [key, descriptors[key]!.value]));
}

function snapshotAttempt(value: unknown): InformationGainAttemptV1 | null {
  const record = dataRecord(value, ATTEMPT_KEYS);
  if (!record || ![record.goalId, record.repositoryId, record.executionRunId, record.laneId, record.strategyId].every(identifier)
    || ![record.authorityRevision, record.turn, record.attemptOrdinal, record.completionOrdinal].every(positive)
    || (record.completionOrdinal as number) <= (record.attemptOrdinal as number)
    || !timestamp(record.startedAt) || !timestamp(record.completedAt)
    || Date.parse(record.completedAt) < Date.parse(record.startedAt)) return null;
  return Object.freeze(record) as unknown as InformationGainAttemptV1;
}

function snapshotRefs(value: unknown): readonly string[] | null {
  if (!Array.isArray(value)) return null;
  const descriptors = Object.getOwnPropertyDescriptors(value) as unknown as Record<string, PropertyDescriptor>;
  const length = descriptors.length?.value;
  if (!Number.isSafeInteger(length) || length < 0 || length > 64 || Reflect.ownKeys(descriptors).length !== length + 1) return null;
  const refs: string[] = [];
  for (let i = 0; i < length; i += 1) {
    const descriptor = descriptors[String(i)];
    if (!descriptor || !Object.hasOwn(descriptor, "value") || !identifier(descriptor.value)) return null;
    refs.push(descriptor.value);
  }
  return new Set(refs).size === refs.length ? Object.freeze(refs.sort()) : null;
}

export function parseSharedGoalReportedAttemptHistoryV1(
  value: unknown,
  expected: Pick<InformationGainAttemptV1, "goalId" | "repositoryId">,
): SharedGoalReportedAttemptHistoryV1 {
  const raw = dataRecord(value, ["contractVersion", "source", "attemptAttribution", "observedThrough", "reports", "hasMore", "nextBeforeSequence"]);
  if (!raw || raw.contractVersion !== 1 || raw.source !== "CLOUD_DEVICE_SIGNED_SHADOW_REPORTS"
    || raw.attemptAttribution !== "NOT_PROVEN" || !timestamp(raw.observedThrough)
    || typeof raw.hasMore !== "boolean" || !Array.isArray(raw.reports) || raw.reports.length > 64
    || !(raw.nextBeforeSequence === null || positive(raw.nextBeforeSequence))) {
    throw new Error("invalid ACC-2 reported attempt history");
  }
  const reports: SharedGoalReportedAttemptSummaryV1[] = [];
  const seenReportIds = new Set<string>();
  const seenReportDigests = new Set<string>();
  const reportUuid = (item: unknown): item is string => typeof item === "string"
    && /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/iu.test(item);
  for (const rawReport of raw.reports) {
    const report = dataRecord(rawReport, ["reportId", "sequence", "reportDigest", "acceptedAt", "jobId", "attempt"]);
    const reportAttempt = report ? snapshotAttempt(report.attempt) : null;
    if (!report || !reportUuid(report.reportId) || !positive(report.sequence)
      || typeof report.reportDigest !== "string" || !/^[a-f0-9]{64}$/u.test(report.reportDigest)
      || !timestamp(report.acceptedAt) || Date.parse(report.acceptedAt) > Date.parse(raw.observedThrough)
      || !reportUuid(report.jobId) || !reportAttempt || !reportUuid(reportAttempt.executionRunId)
      || reportAttempt.goalId !== expected.goalId || reportAttempt.repositoryId !== expected.repositoryId
      || Date.parse(report.acceptedAt) < Date.parse(reportAttempt.completedAt)
      || !/^acc2-v1-[a-f0-9]{64}$/u.test(reportAttempt.strategyId)
      || seenReportIds.has(report.reportId as string) || seenReportDigests.has(report.reportDigest as string)) {
      throw new Error("invalid ACC-2 reported attempt");
    }
    seenReportIds.add(report.reportId as string);
    seenReportDigests.add(report.reportDigest as string);
    reports.push(Object.freeze({
      reportId: report.reportId,
      sequence: report.sequence as number,
      reportDigest: report.reportDigest,
      acceptedAt: report.acceptedAt,
      jobId: report.jobId,
      attempt: reportAttempt,
    }));
  }
  if (reports.some((report, index) => index > 0 && report.sequence <= reports[index - 1]!.sequence)
    || (raw.hasMore && (raw.nextBeforeSequence === null
      || reports.length === 0 || raw.nextBeforeSequence !== reports[0]!.sequence))
    || (!raw.hasMore && raw.nextBeforeSequence !== null)) {
    throw new Error("invalid ACC-2 reported attempt pagination");
  }
  return Object.freeze({
    contractVersion: 1,
    source: "CLOUD_DEVICE_SIGNED_SHADOW_REPORTS",
    attemptAttribution: "NOT_PROVEN",
    observedThrough: raw.observedThrough,
    reports: Object.freeze(reports),
    hasMore: raw.hasMore,
    nextBeforeSequence: raw.nextBeforeSequence as number | null,
  });
}

export function parseAcc2ShadowAttemptHistoryReadbackV1(value: unknown): Acc2ShadowAttemptHistoryReadbackV1 {
  const root = dataRecord(value, ["contractVersion", "authority", "source", "scope", "reportedAttemptHistoryV1", "executionControl", "enforcement"]);
  const scope = root ? dataRecord(root.scope, [
    "organizationId", "workspaceId", "sessionId", "membershipId", "deviceId", "goalId", "goalVersionId",
    "goalVersionDigest", "repositoryId", "repositoryBindingId", "authorityRevision",
  ]) : null;
  const uuid = (item: unknown): item is string => typeof item === "string"
    && /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/iu.test(item);
  if (!root || root.contractVersion !== 1 || root.authority !== "CLOUD_AUTHORITATIVE"
    || root.source !== "CLOUD_CONTROL_PLANE" || root.executionControl !== "NONE" || root.enforcement !== "DISABLED"
    || !scope || ![scope.organizationId, scope.workspaceId, scope.sessionId, scope.membershipId, scope.deviceId,
      scope.goalId, scope.goalVersionId, scope.repositoryId, scope.repositoryBindingId].every(uuid)
    || typeof scope.goalVersionDigest !== "string" || !/^[a-f0-9]{64}$/u.test(scope.goalVersionDigest)
    || !positive(scope.authorityRevision)) {
    throw new Error("invalid ACC-2 history authority");
  }
  const parsedScope = Object.freeze({
    organizationId: scope.organizationId as string,
    workspaceId: scope.workspaceId as string,
    sessionId: scope.sessionId as string,
    membershipId: scope.membershipId as string,
    deviceId: scope.deviceId as string,
    goalId: scope.goalId as string,
    goalVersionId: scope.goalVersionId as string,
    goalVersionDigest: scope.goalVersionDigest,
    repositoryId: scope.repositoryId as string,
    repositoryBindingId: scope.repositoryBindingId as string,
    authorityRevision: scope.authorityRevision as number,
  });
  const history = parseSharedGoalReportedAttemptHistoryV1(root.reportedAttemptHistoryV1, parsedScope);
  return Object.freeze({
    contractVersion: 1,
    authority: "CLOUD_AUTHORITATIVE",
    source: "CLOUD_CONTROL_PLANE",
    scope: parsedScope,
    reportedAttemptHistoryV1: history,
    executionControl: "NONE",
    enforcement: "DISABLED",
  });
}

function snapshotObservation(value: unknown): InformationGainObservationV1 | null {
  const record = dataRecord(value, ["contractVersion", "attempt", "gains"], ["sharedGoalProgressV1"]);
  if (!record || record.contractVersion !== 1) return null;
  const attempt = snapshotAttempt(record.attempt);
  const dimensions = dataRecord(record.gains, INFORMATION_GAIN_KEYS_V1);
  if (!attempt || !dimensions) return null;
  const gains: Partial<Record<InformationGainKeyV1, InformationGainObservationV1["gains"][InformationGainKeyV1]>> = {};
  for (const key of INFORMATION_GAIN_KEYS_V1) {
    const gain = dataRecord(dimensions[key], ["value", "sourceRefs", "observedAt"]);
    if (!gain || (gain.value !== true && gain.value !== false && gain.value !== "NOT_PROVEN") || !timestamp(gain.observedAt)) return null;
    const sourceRefs = snapshotRefs(gain.sourceRefs);
    if (!sourceRefs || (gain.value !== "NOT_PROVEN" && sourceRefs.length === 0)) return null;
    gains[key] = Object.freeze({ value: gain.value, sourceRefs, observedAt: gain.observedAt });
  }
  const sharedProgressRecord = record.sharedGoalProgressV1 === undefined
    ? null
    : dataRecord(record.sharedGoalProgressV1,
      ["contractVersion", "scope", "attemptAttribution", "baselineSemanticRevision", "observedSemanticRevision", "revisionAdvanced", "sourceSnapshotDigest", "observedAt"],
      ["reportedAttemptHistoryV1"]);
  let sharedGoalProgressV1: SharedGoalProgressObservationV1 | undefined;
  if (record.sharedGoalProgressV1 !== undefined) {
    if (!sharedProgressRecord
      || sharedProgressRecord.contractVersion !== 1
      || sharedProgressRecord.scope !== "GOAL_SHARED"
      || sharedProgressRecord.attemptAttribution !== "NOT_PROVEN"
      || !Number.isSafeInteger(sharedProgressRecord.baselineSemanticRevision)
      || (sharedProgressRecord.baselineSemanticRevision as number) < 0
      || !Number.isSafeInteger(sharedProgressRecord.observedSemanticRevision)
      || (sharedProgressRecord.observedSemanticRevision as number) < (sharedProgressRecord.baselineSemanticRevision as number)
      || sharedProgressRecord.revisionAdvanced !== ((sharedProgressRecord.observedSemanticRevision as number) > (sharedProgressRecord.baselineSemanticRevision as number))
      || typeof sharedProgressRecord.sourceSnapshotDigest !== "string"
      || !/^[a-f0-9]{64}$/u.test(sharedProgressRecord.sourceSnapshotDigest)
      || !timestamp(sharedProgressRecord.observedAt)) return null;
    const observedAt = sharedProgressRecord.observedAt as string;
    let reportedAttemptHistoryV1: SharedGoalReportedAttemptHistoryV1 | undefined;
    if (sharedProgressRecord.reportedAttemptHistoryV1 !== undefined) {
      try {
        reportedAttemptHistoryV1 = parseSharedGoalReportedAttemptHistoryV1(sharedProgressRecord.reportedAttemptHistoryV1, attempt);
      } catch {
        return null;
      }
    }
    sharedGoalProgressV1 = Object.freeze({
      contractVersion: 1,
      scope: "GOAL_SHARED",
      attemptAttribution: "NOT_PROVEN",
      baselineSemanticRevision: sharedProgressRecord.baselineSemanticRevision as number,
      observedSemanticRevision: sharedProgressRecord.observedSemanticRevision as number,
      revisionAdvanced: sharedProgressRecord.revisionAdvanced as boolean,
      sourceSnapshotDigest: sharedProgressRecord.sourceSnapshotDigest,
      observedAt,
      ...(reportedAttemptHistoryV1 ? { reportedAttemptHistoryV1 } : {}),
    });
  }
  return Object.freeze({ contractVersion: 1, attempt, gains: Object.freeze(gains) as InformationGainObservationV1["gains"],
    ...(sharedGoalProgressV1 ? { sharedGoalProgressV1 } : {}) });
}

export function isInformationGainAttemptV1(value: unknown): value is InformationGainAttemptV1 {
  try { return snapshotAttempt(value) !== null; } catch { return false; }
}

export function isInformationGainObservationV1(value: unknown): value is InformationGainObservationV1 {
  try { return snapshotObservation(value) !== null; } catch { return false; }
}

function snapshotReadback(value: unknown): NoNewEvidenceReadbackV1 | null {
  let record = dataRecord(value, ["attempt", "observation", "observedThrough"]);
  record ??= dataRecord(value, ["attempt", "observation", "observedThrough", "failureReason"]);
  if (!record) return null;
  const attempt = snapshotAttempt(record.attempt);
  const failureReason = record.failureReason === "PROGRESS_PROVIDER_ERROR" ? "PROGRESS_PROVIDER_ERROR"
    : record.failureReason === "PROGRESS_PROVIDER_TIMEOUT" ? "PROGRESS_PROVIDER_TIMEOUT"
      : record.failureReason === "STRATEGY_NOT_MAPPED" ? "STRATEGY_NOT_MAPPED" : undefined;
  if (!attempt || !timestamp(record.observedThrough)
    || (record.failureReason !== undefined && failureReason === undefined)) return null;
  return Object.freeze({ attempt, observation: snapshotObservation(record.observation), observedThrough: record.observedThrough,
    ...(failureReason === undefined ? {} : { failureReason }) });
}

export function deriveInformationGainV1(readback: NoNewEvidenceReadbackV1): {
  readonly informationGain: InformationGainDispositionV1;
  readonly observation: InformationGainObservationV1 | null;
  readonly reasonCode: NoNewEvidenceReasonV1;
} {
  const unknown = (reasonCode: NoNewEvidenceReasonV1) => Object.freeze({ informationGain: "NOT_PROVEN" as const, observation: null, reasonCode });
  let snapshot: NoNewEvidenceReadbackV1 | null;
  try { snapshot = snapshotReadback(readback); } catch { return unknown("OBSERVATION_INVALID"); }
  if (!snapshot) return unknown("OBSERVATION_INVALID");
  if (snapshot.failureReason) return unknown(snapshot.failureReason);
  const retained = snapshot.observation as InformationGainObservationV1 | null;
  if (!retained) return unknown("OBSERVATION_INVALID");
  if (!ATTEMPT_KEYS.every(key => retained.attempt[key] === snapshot.attempt[key])) return unknown("ATTEMPT_MISMATCH");
  if (INFORMATION_GAIN_KEYS_V1.some(key =>
    Date.parse(retained.gains[key].observedAt) < Date.parse(snapshot.attempt.completedAt)
    || Date.parse(retained.gains[key].observedAt) > Date.parse(snapshot.observedThrough))) return unknown("OBSERVATION_TIME_MISMATCH");
  if (retained.sharedGoalProgressV1
    && (Date.parse(retained.sharedGoalProgressV1.observedAt) < Date.parse(snapshot.attempt.completedAt)
      || Date.parse(retained.sharedGoalProgressV1.observedAt) > Date.parse(snapshot.observedThrough))) return unknown("OBSERVATION_TIME_MISMATCH");
  if (INFORMATION_GAIN_KEYS_V1.some(key => retained.gains[key].value === true)) {
    return Object.freeze({ informationGain: "PRESENT", observation: retained, reasonCode: "GAIN_OBSERVED" });
  }
  if (retained.sharedGoalProgressV1?.revisionAdvanced) {
    return Object.freeze({ informationGain: "NOT_PROVEN", observation: retained, reasonCode: "SHARED_GOAL_PROGRESS_CHANGED" });
  }
  const none = INFORMATION_GAIN_KEYS_V1.every(key => retained.gains[key].value === false);
  return Object.freeze({ informationGain: none ? "NONE" : "NOT_PROVEN", observation: retained, reasonCode: none ? "ALL_SIX_GAINS_FALSE" : "GAIN_NOT_PROVEN" });
}

/** Pure bounded derivation. History is supplied per Normal run and never persisted. */
export function evaluateNoNewEvidenceShadowV1(
  mode: unknown,
  readbacks: readonly NoNewEvidenceReadbackV1[],
): NoNewEvidenceShadowEvaluationV1 {
  const finish = (observations: readonly NoNewEvidenceStrategyObservationV1[], reasons: readonly NoNewEvidenceReasonV1[] = []): NoNewEvidenceShadowEvaluationV1 => Object.freeze({
    contractVersion: 1,
    mode: mode === "SHADOW" ? "SHADOW" : "DISABLED",
    observations: Object.freeze([...observations]),
    wouldBlockStrategyIds: Object.freeze([...new Set(observations.filter(row => row.disposition === "WOULD_BLOCK_STRATEGY").map(row => row.attempt.strategyId))].sort()),
    reasonCodes: Object.freeze([...reasons]),
    normalPathDisposition: "CONTINUE_NORMAL_GOVERNED_PATH",
    executionControl: "NONE",
    enforcement: "DISABLED",
  });
  if (mode !== "SHADOW") return finish([], mode === "DISABLED" ? [] : ["MODE_NOT_ALLOWED"]);
  try {
  if (!Array.isArray(readbacks)) return finish([], ["OBSERVATION_INVALID"]);
  if (readbacks.length > MAX_NO_NEW_EVIDENCE_ATTEMPTS_V1) return finish([], ["ATTEMPT_CAPACITY_EXCEEDED"]);
  const snapshots = readbacks.map(snapshotReadback);
  if (snapshots.some(row => row === null)) return finish([], ["OBSERVATION_INVALID"]);
  readbacks = snapshots as readonly NoNewEvidenceReadbackV1[];
  // A complete one-run start/end sequence is required; omissions are unknown.
  const eventOrdinals = readbacks.flatMap(row => [row.attempt.attemptOrdinal, row.attempt.completionOrdinal]);
  const complete = new Set(eventOrdinals).size === readbacks.length * 2
    && eventOrdinals.every(value => value <= readbacks.length * 2);
  if (!complete) return finish([], ["ATTEMPT_ORDER_INVALID"]);
  const ordinals = new Map<number, number>();
  const laneTurns = new Map<string, number>();
  for (const row of readbacks) ordinals.set(row.attempt.attemptOrdinal, (ordinals.get(row.attempt.attemptOrdinal) ?? 0) + 1);
  for (const row of readbacks) {
    const key = `${row.attempt.laneId}:${row.attempt.turn}`;
    laneTurns.set(key, (laneTurns.get(key) ?? 0) + 1);
  }
  const origin = readbacks[0]?.attempt;
  if (origin && readbacks.some(row => ["goalId", "repositoryId", "executionRunId", "authorityRevision"].some(key => row.attempt[key as keyof InformationGainAttemptV1] !== origin[key as keyof InformationGainAttemptV1]))) return finish([], ["RUN_CONTEXT_MISMATCH"]);
  const streaks = new Map<string, { count: number; completionOrdinal: number }>();
  const observations: NoNewEvidenceStrategyObservationV1[] = [];
  let previousOrdinal = 0;
  for (const readback of readbacks) {
    const attempt = Object.freeze({ ...readback.attempt });
    const previous = streaks.get(attempt.strategyId);
    let derived = deriveInformationGainV1(readback);
    let invalid: NoNewEvidenceReasonV1 | undefined;
    if ((ordinals.get(attempt.attemptOrdinal) ?? 0) !== 1 || (laneTurns.get(`${attempt.laneId}:${attempt.turn}`) ?? 0) !== 1) invalid = "ATTEMPT_REPLAYED";
    else if (attempt.attemptOrdinal <= previousOrdinal) invalid = "ATTEMPT_ORDER_INVALID";
    else if (previous && attempt.attemptOrdinal <= previous.completionOrdinal) invalid = "STRATEGY_ATTEMPTS_OVERLAP";
    if (invalid) derived = { informationGain: "NOT_PROVEN", observation: null, reasonCode: invalid };
    const count = derived.informationGain === "NONE" ? (previous?.count ?? 0) + 1 : 0;
    streaks.set(attempt.strategyId, { count, completionOrdinal: Math.max(previous?.completionOrdinal ?? 0, attempt.completionOrdinal) });
    previousOrdinal = Math.max(previousOrdinal, attempt.attemptOrdinal);
    const wouldBlock = count >= 2;
    observations.push(Object.freeze({
      attempt,
      observation: derived.observation,
      informationGain: derived.informationGain,
      consecutiveNoneCount: count,
      disposition: wouldBlock ? "WOULD_BLOCK_STRATEGY" : derived.informationGain === "NOT_PROVEN" ? "NOT_PROVEN" : "OBSERVE_STRATEGY",
      reasonCodes: Object.freeze<NoNewEvidenceReasonV1[]>(wouldBlock ? [derived.reasonCode, "TWO_CONSECUTIVE_NONE"] : [derived.reasonCode]),
    }));
  }
  return finish(observations);
  } catch {
    return finish([], ["OBSERVATION_INVALID"]);
  }
}
