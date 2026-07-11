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

export function classifyGate2Benchmark(input: Gate2BenchmarkInput): Gate2BenchmarkClassification {
  const reasons: string[] = [];
  if (input.blockedReasons.length > 0) return { result: "BLOCKED", reasons: [...input.blockedReasons] };
  if (input.safetyContract !== "pass") reasons.push("chatgpt_behavior_broken");
  if (input.restoreContract !== "pass") reasons.push("restore_not_lossless");
  reasons.push(...input.regressions);
  if (reasons.length > 0) return { result: "FAIL", reasons };

  const promotionTargetsMet =
    input.longTaskImprovementPercent >= 30
    && input.interactionP95ImprovementPercent >= 25
    && input.positiveBlocks >= 8
    && input.totalBlocks === 10;
  if (promotionTargetsMet) return { result: "PASS", reasons: [] };

  if (input.measurableImprovement) {
    return {
      result: "PARTIAL_PASS",
      reasons: ["performance_targets_below_promotion_threshold"],
    };
  }
  return { result: "FAIL", reasons: ["performance_regression"] };
}
