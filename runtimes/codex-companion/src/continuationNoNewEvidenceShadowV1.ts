import {
  deriveInformationGainV1,
  evaluateNoNewEvidenceShadowV1,
  MAX_NO_NEW_EVIDENCE_ATTEMPTS_V1,
  type InformationGainAttemptV1,
  type NoNewEvidenceReadbackV1,
  type NoNewEvidenceShadowEvaluationV1,
} from "@planloop/shared-contracts";

export type ContinuationNoNewEvidenceInputV1 =
  | { readonly mode: "DISABLED" }
  | {
    readonly mode: "SHADOW";
    /** Explicit observation mapping; lane mode/result is never a strategy identity. */
    readonly strategyIdsByLane: Readonly<Record<string, string>>;
    readonly readProgressObservation: (attempt: InformationGainAttemptV1) => unknown | Promise<unknown>;
  };

export type CompletedContinuationAttemptV1 = Omit<InformationGainAttemptV1, "strategyId">;

export interface ContinuationProgressAttemptBufferV1 {
  readonly attempts: CompletedContinuationAttemptV1[];
  /** One start/end sequence, so concurrent attempts cannot look sequential. */
  eventOrdinal: number;
  truncated: boolean;
  incomplete: boolean;
}

export function createContinuationProgressAttemptBufferV1(): ContinuationProgressAttemptBufferV1 {
  return { attempts: [], eventOrdinal: 0, truncated: false, incomplete: false };
}

const PROGRESS_READ_TIMEOUT_MS = 250;
const IDENTIFIER = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/u;

/** Invoked only after Normal evaluation and checkpointing have finished. */
export async function observeContinuationNoNewEvidenceShadowV1(
  readConfiguration: () => ContinuationNoNewEvidenceInputV1 | undefined,
  buffer: ContinuationProgressAttemptBufferV1,
): Promise<NoNewEvidenceShadowEvaluationV1 | null> {
  const unavailable = (reason: "PROGRESS_PROVIDER_ERROR" | "STRATEGY_NOT_MAPPED" | "ATTEMPT_CAPACITY_EXCEEDED") => Object.freeze({
    ...evaluateNoNewEvidenceShadowV1("SHADOW", []), reasonCodes: Object.freeze([reason]),
  });
  try {
    const config = readConfiguration();
    if (config === undefined) return null;
    if (config.mode !== "SHADOW") return evaluateNoNewEvidenceShadowV1(config.mode, []);
    if (buffer.truncated) return unavailable("ATTEMPT_CAPACITY_EXCEEDED");
    if (buffer.incomplete) return unavailable("PROGRESS_PROVIDER_ERROR");
    const mapping = config.strategyIdsByLane;
    const reader = config.readProgressObservation;
    if (!mapping || typeof mapping !== "object" || Array.isArray(mapping) || typeof reader !== "function") return unavailable("PROGRESS_PROVIDER_ERROR");
    const attempts: InformationGainAttemptV1[] = [];
    for (const completed of [...buffer.attempts].sort((a, b) => a.attemptOrdinal - b.attemptOrdinal)) {
      const strategyId = Object.hasOwn(mapping, completed.laneId) ? mapping[completed.laneId] : undefined;
      // Incomplete mapping cannot prove which strategy an intervening attempt used.
      if (typeof strategyId !== "string" || !IDENTIFIER.test(strategyId)) return unavailable("STRATEGY_NOT_MAPPED");
      attempts.push(Object.freeze({ ...completed, strategyId }));
    }
    if (attempts.length === 0) return evaluateNoNewEvidenceShadowV1("SHADOW", []);
    let timeout: ReturnType<typeof setTimeout> | undefined;
    try {
      const reads = attempts.map(async attempt => {
        try {
          const observation = await reader(attempt);
          const observedThrough = new Date().toISOString();
          const derived = deriveInformationGainV1({ attempt, observation, observedThrough });
          // Detach validated evidence before a provider can later mutate its object.
          return { attempt, observation: derived.observation, observedThrough } satisfies NoNewEvidenceReadbackV1;
        } catch {
          return { attempt, observation: null, observedThrough: attempt.completedAt, failureReason: "PROGRESS_PROVIDER_ERROR" } satisfies NoNewEvidenceReadbackV1;
        }
      });
      const readbacks = await Promise.race([
        Promise.all(reads),
        new Promise<readonly NoNewEvidenceReadbackV1[]>(resolve => {
          timeout = setTimeout(() => resolve(attempts.map(attempt => Object.freeze({
            attempt, observation: null, observedThrough: attempt.completedAt, failureReason: "PROGRESS_PROVIDER_TIMEOUT" as const,
          }))), PROGRESS_READ_TIMEOUT_MS);
        }),
      ]);
      return evaluateNoNewEvidenceShadowV1("SHADOW", readbacks);
    } finally {
      if (timeout !== undefined) clearTimeout(timeout);
    }
  } catch {
    // Configuration accessors, clocks and malformed providers are observation failures.
    return unavailable("PROGRESS_PROVIDER_ERROR");
  }
}

export function retainCompletedContinuationAttemptV1(
  buffer: ContinuationProgressAttemptBufferV1,
  attempt: CompletedContinuationAttemptV1,
): void {
  if (buffer.attempts.length >= MAX_NO_NEW_EVIDENCE_ATTEMPTS_V1) {
    buffer.truncated = true;
    return;
  }
  buffer.attempts.push(Object.freeze({ ...attempt }));
}
