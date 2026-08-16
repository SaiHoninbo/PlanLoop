export type Gate2Result = "PASS" | "PARTIAL_PASS" | "FAIL" | "BLOCKED";

export interface Gate2BenchmarkInput {
  safetyContract: "pass" | "fail";
  restoreContract: "pass" | "fail";
  measurableImprovement: boolean;
  longTaskImprovementPercent: number;
  interactionP95ImprovementPercent: number;
  positiveBlocks: number;
  totalBlocks: number;
  regressions: readonly string[];
  blockedReasons: readonly string[];
}

export interface Gate2BenchmarkClassification {
  result: Gate2Result;
  reasons: string[];
}

export type MeasurementRelockPassFail = "PASS" | "FAIL";
export type MeasurementRelockStrategyClassification = "PASS" | "FAIL" | "INCONCLUSIVE";
export type MeasurementRelockPublicationReadiness = "READY" | "BLOCKED";

export interface MeasurementRelockPhaseGuardrail {
  phase: string;
  metric: string;
  controlMedian: number;
  candidateMedian: number;
  regressionPercent: number;
}

export interface MeasurementRelockInput {
  runValidity: MeasurementRelockPassFail;
  ciLowerBoundMs: number;
  nonNegativeBlocks: number;
  totalBlocks: number;
  comparablePhaseGuardrails: readonly MeasurementRelockPhaseGuardrail[];
  closeoutIntegrity: MeasurementRelockPassFail;
}

export interface MeasurementRelockClassification {
  runValidity: MeasurementRelockPassFail;
  primaryMetricResult: MeasurementRelockPassFail;
  phaseGuardrailResult: MeasurementRelockPassFail;
  strategyClassification: MeasurementRelockStrategyClassification;
  publicationReadiness: MeasurementRelockPublicationReadiness;
  reasons: string[];
}

const MINIMUM_MEASURED_BLOCKS = 20;
export const PHASE_GUARDRAIL_REGRESSION_LIMIT_PERCENT = 10;
/** Ignore sub-millisecond median jitter when the percentage denominator is tiny. */
export const PHASE_GUARDRAIL_ABSOLUTE_NOISE_FLOOR_MS = 1;

export function isMaterialPhaseRegression(guardrail: MeasurementRelockPhaseGuardrail): boolean {
  const delta = guardrail.candidateMedian - guardrail.controlMedian;
  if (guardrail.regressionPercent <= PHASE_GUARDRAIL_REGRESSION_LIMIT_PERCENT) return false;
  if (guardrail.metric === "longTaskCount") return delta > 0;
  return delta > PHASE_GUARDRAIL_ABSOLUTE_NOISE_FLOOR_MS;
}

/**
 * @deprecated Legacy Gate 2 classifier retained for historical unit tests.
 * Use classifyMeasurementRelock for the current benchmark path.
 */
export function classifyGate2Benchmark(input: Gate2BenchmarkInput): Gate2BenchmarkClassification {
  const reasons: string[] = [];
  if (input.blockedReasons.length > 0) return { result: "BLOCKED", reasons: [...input.blockedReasons] };
  if (input.safetyContract !== "pass") reasons.push("chatgpt_behavior_broken");
  if (input.restoreContract !== "pass") reasons.push("restore_not_lossless");
  reasons.push(...input.regressions);
  if (reasons.length > 0) return { result: "FAIL", reasons };

  const requiredPositiveBlocks = Math.ceil(input.totalBlocks * 0.8);
  const promotionTargetsMet =
    input.longTaskImprovementPercent >= 30
    && input.interactionP95ImprovementPercent >= 25
    && input.positiveBlocks >= requiredPositiveBlocks
    && input.totalBlocks >= MINIMUM_MEASURED_BLOCKS;
  if (promotionTargetsMet) return { result: "PASS", reasons: [] };

  if (input.measurableImprovement) {
    return {
      result: "PARTIAL_PASS",
      reasons: ["performance_targets_below_promotion_threshold"],
    };
  }
  return { result: "FAIL", reasons: ["performance_regression"] };
}

export function classifyMeasurementRelock(input: MeasurementRelockInput): MeasurementRelockClassification {
  const reasons: string[] = [];
  const requiredNonNegativeBlocks = Math.ceil(input.totalBlocks * 0.8);
  const primaryMetricResult =
    input.ciLowerBoundMs >= 0 && input.nonNegativeBlocks >= requiredNonNegativeBlocks
      ? "PASS"
      : "FAIL";
  if (primaryMetricResult === "FAIL") reasons.push("primary_metric_threshold_not_met");

  const failedGuardrails = input.comparablePhaseGuardrails.filter(isMaterialPhaseRegression);
  const phaseGuardrailResult = failedGuardrails.length === 0 ? "PASS" : "FAIL";
  reasons.push(...failedGuardrails.map(guardrail => `phase_guardrail_regression:${guardrail.phase}:${guardrail.metric}`));

  let strategyClassification: MeasurementRelockStrategyClassification = "INCONCLUSIVE";
  if (input.runValidity === "FAIL") {
    strategyClassification = "INCONCLUSIVE";
    reasons.push("run_validity_failed");
  } else if (primaryMetricResult === "FAIL" || phaseGuardrailResult === "FAIL") {
    strategyClassification = "FAIL";
  } else {
    strategyClassification = "PASS";
  }

  const publicationReadiness =
    strategyClassification === "PASS" && input.closeoutIntegrity === "PASS"
      ? "READY"
      : "BLOCKED";
  if (input.closeoutIntegrity === "FAIL") reasons.push("closeout_integrity_failed");

  return {
    runValidity: input.runValidity,
    primaryMetricResult,
    phaseGuardrailResult,
    strategyClassification,
    publicationReadiness,
    reasons,
  };
}
