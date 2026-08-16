import { describe, expect, it } from "vitest";
import {
  classifyGate2Benchmark,
  classifyMeasurementRelock,
  isMaterialPhaseRegression,
} from "../../src/benchmark/resultClassifier.js";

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

describe("measurement relock classifier", () => {
  it("fails strategy classification when a comparable phase guardrail regresses over ten percent", () => {
    expect(classifyMeasurementRelock({
      runValidity: "PASS",
      ciLowerBoundMs: 55,
      nonNegativeBlocks: 10,
      totalBlocks: 10,
      comparablePhaseGuardrails: [
        {
          phase: "bootstrap",
          metric: "runTaskTotalMs",
          controlMedian: 41.801,
          candidateMedian: 53.314,
          regressionPercent: 27.542,
        },
      ],
      closeoutIntegrity: "PASS",
    })).toMatchObject({
      primaryMetricResult: "PASS",
      phaseGuardrailResult: "FAIL",
      strategyClassification: "FAIL",
      publicationReadiness: "BLOCKED",
      reasons: ["phase_guardrail_regression:bootstrap:runTaskTotalMs"],
    });
  });

  it("does not fail publication on a sub-millisecond percentage spike", () => {
    expect(isMaterialPhaseRegression({
      phase: "steady_state_scroll",
      metric: "runTaskTotalMs",
      controlMedian: 0.12,
      candidateMedian: 0.96,
      regressionPercent: 700,
    })).toBe(false);

    expect(classifyMeasurementRelock({
      runValidity: "PASS",
      ciLowerBoundMs: 55,
      nonNegativeBlocks: 10,
      totalBlocks: 10,
      comparablePhaseGuardrails: [{
        phase: "steady_state_scroll",
        metric: "runTaskTotalMs",
        controlMedian: 0.12,
        candidateMedian: 0.96,
        regressionPercent: 700,
      }],
      closeoutIntegrity: "PASS",
    })).toMatchObject({
      phaseGuardrailResult: "PASS",
      strategyClassification: "PASS",
      publicationReadiness: "READY",
      reasons: [],
    });
  });

  it("still fails a percentage regression when the absolute delta is material", () => {
    expect(isMaterialPhaseRegression({
      phase: "bootstrap",
      metric: "layoutTotalMs",
      controlMedian: 2,
      candidateMedian: 3.1,
      regressionPercent: 55,
    })).toBe(true);
  });

  it("treats a new long task as material even when the count delta is exactly one", () => {
    expect(isMaterialPhaseRegression({
      phase: "steady_state_input",
      metric: "longTaskCount",
      controlMedian: 0,
      candidateMedian: 1,
      regressionPercent: Number.POSITIVE_INFINITY,
    })).toBe(true);
  });

  it("does not fail when long-task counts remain equal at zero", () => {
    expect(isMaterialPhaseRegression({
      phase: "steady_state_input",
      metric: "longTaskCount",
      controlMedian: 0,
      candidateMedian: 0,
      regressionPercent: 0,
    })).toBe(false);
  });
});
