import { describe, expect, it } from "vitest";
import { classifyGate2Benchmark } from "../../src/benchmark/resultClassifier.js";

describe("Gate 2 benchmark classifier", () => {
  it("passes only when safety, restore, targets, and directional consistency pass", () => {
    expect(classifyGate2Benchmark({
      safetyContract: "pass",
      restoreContract: "pass",
      measurableImprovement: true,
      longTaskImprovementPercent: 31,
      interactionP95ImprovementPercent: 26,
      positiveBlocks: 16,
      totalBlocks: 20,
      regressions: [],
      blockedReasons: [],
    })).toMatchObject({ result: "PASS" });
  });

  it("returns PARTIAL_PASS when safety and restore pass but promotion targets are below target", () => {
    expect(classifyGate2Benchmark({
      safetyContract: "pass",
      restoreContract: "pass",
      measurableImprovement: true,
      longTaskImprovementPercent: 8,
      interactionP95ImprovementPercent: 6,
      positiveBlocks: 16,
      totalBlocks: 20,
      regressions: [],
      blockedReasons: [],
    })).toMatchObject({ result: "PARTIAL_PASS" });
  });

  it("fails for restore loss or performance regressions", () => {
    expect(classifyGate2Benchmark({
      safetyContract: "pass",
      restoreContract: "fail",
      measurableImprovement: true,
      longTaskImprovementPercent: 40,
      interactionP95ImprovementPercent: 30,
      positiveBlocks: 18,
      totalBlocks: 20,
      regressions: [],
      blockedReasons: [],
    })).toMatchObject({ result: "FAIL", reasons: ["restore_not_lossless"] });
  });

  it("blocks invalid benchmark evidence before classifying performance", () => {
    expect(classifyGate2Benchmark({
      safetyContract: "pass",
      restoreContract: "pass",
      measurableImprovement: true,
      longTaskImprovementPercent: 40,
      interactionP95ImprovementPercent: 30,
      positiveBlocks: 18,
      totalBlocks: 20,
      regressions: [],
      blockedReasons: ["BLOCKED_EVENT_TIMING_SAMPLE_INCOMPLETE"],
    })).toMatchObject({ result: "BLOCKED", reasons: ["BLOCKED_EVENT_TIMING_SAMPLE_INCOMPLETE"] });
  });
});
