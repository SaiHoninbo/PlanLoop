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

export interface InformationGainObservationV1 {
  readonly contractVersion: 1;
  readonly attempt: InformationGainAttemptV1;
  readonly gains: Readonly<Record<InformationGainKeyV1, {
    readonly value: InformationGainValueV1;
    readonly sourceRefs: readonly string[];
    readonly observedAt: string;
  }>>;
}

export type InformationGainDispositionV1 = "PRESENT" | "NONE" | "NOT_PROVEN";
export type NoNewEvidenceModeV1 = "DISABLED" | "SHADOW";
export type NoNewEvidenceReasonV1 =
  | "GAIN_OBSERVED" | "ALL_SIX_GAINS_FALSE" | "GAIN_NOT_PROVEN"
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
function dataRecord(value: unknown, keys: readonly string[]): Record<string, unknown> | null {
  if (!isRecord(value)) return null;
  const descriptors = Object.getOwnPropertyDescriptors(value);
  if (Reflect.ownKeys(descriptors).length !== keys.length || keys.some(key =>
    !Object.hasOwn(descriptors, key) || !Object.hasOwn(descriptors[key], "value"))) return null;
  return Object.fromEntries(keys.map(key => [key, descriptors[key].value]));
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

function snapshotObservation(value: unknown): InformationGainObservationV1 | null {
  const record = dataRecord(value, ["contractVersion", "attempt", "gains"]);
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
  return Object.freeze({ contractVersion: 1, attempt, gains: Object.freeze(gains) as InformationGainObservationV1["gains"] });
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
  const failureReason = record.failureReason;
  if (!attempt || !timestamp(record.observedThrough)
    || (failureReason !== undefined && failureReason !== "PROGRESS_PROVIDER_ERROR" && failureReason !== "PROGRESS_PROVIDER_TIMEOUT" && failureReason !== "STRATEGY_NOT_MAPPED")) return null;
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
  if (INFORMATION_GAIN_KEYS_V1.some(key => retained.gains[key].value === true)) {
    return Object.freeze({ informationGain: "PRESENT", observation: retained, reasonCode: "GAIN_OBSERVED" });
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
