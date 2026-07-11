import { describe, expect, it } from "vitest";
import {
  EVENT_TIMING_DURATION_THRESHOLD_MS,
  summarizeEventTiming,
} from "../../src/benchmark/mainWorldInstrumentation.js";

describe("main-world Event Timing instrumentation", () => {
  it("uses the locked minimum duration threshold", () => {
    expect(EVENT_TIMING_DURATION_THRESHOLD_MS).toBe(16);
  });

  it("groups by non-zero interactionId and uses the maximum duration per interaction", () => {
    const summary = summarizeEventTiming([
      { interactionId: 0, duration: 500 },
      { interactionId: 1, duration: 17 },
      { interactionId: 1, duration: 24 },
      ...Array.from({ length: 19 }, (_, index) => ({ interactionId: index + 2, duration: 20 + index })),
    ]);

    expect(summary.result).toBe("PASS");
    expect(summary.distinctInteractions).toBe(20);
    expect(summary.interactionDurationsMs).toEqual([
      24, 20, 21, 22, 23,
      24, 25, 26, 27, 28,
      29, 30, 31, 32, 33,
      34, 35, 36, 37, 38,
    ]);
    expect(summary.p95Ms).toBe(37);
  });

  it("blocks instead of filling missing Event Timing samples with zeroes", () => {
    const summary = summarizeEventTiming([
      { interactionId: 1, duration: 20 },
      { interactionId: 2, duration: 22 },
    ]);

    expect(summary).toMatchObject({
      result: "BLOCKED",
      blockedSubtype: "BLOCKED_EVENT_TIMING_SAMPLE_INCOMPLETE",
      distinctInteractions: 2,
      requiredDistinctInteractions: 20,
    });
    expect(summary.interactionDurationsMs).toEqual([20, 22]);
  });
});
