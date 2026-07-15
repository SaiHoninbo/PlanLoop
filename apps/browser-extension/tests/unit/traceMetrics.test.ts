import { describe, expect, it } from "vitest";
import { extractPlanloopTraceMetrics } from "../../src/benchmark/traceMetrics.js";

describe("trace metrics", () => {
  it("extracts extension UserTiming measures from trace events", () => {
    expect(extractPlanloopTraceMetrics([
      { name: "planloop:observer", ph: "X", dur: 2_500 },
      { name: "planloop:collapse", ph: "X", dur: 7_000 },
      { name: "planloop:restore", ph: "X", dur: 3_250 },
      { name: "unrelated", ph: "X", dur: 99_000 },
    ])).toEqual({
      observerCallbackCount: 1,
      observerWorkDurationMs: 2.5,
      collapseDurationMs: 7,
      restoreDurationMs: 3.25,
    });
  });

  it("ignores non-duration trace events", () => {
    expect(extractPlanloopTraceMetrics([
      { name: "planloop:observer", ph: "I", dur: 2_500 },
      { name: "planloop:collapse", ph: "X" },
    ])).toEqual({
      observerCallbackCount: 0,
      observerWorkDurationMs: 0,
      collapseDurationMs: 0,
      restoreDurationMs: 0,
    });
  });
});
