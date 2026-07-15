import { describe, expect, it } from "vitest";
import {
  createBenchmarkInstrumentation,
  type BenchmarkPhase,
} from "../../src/content/chatgpt/benchmarkInstrumentation.js";

const retainedPhases: readonly BenchmarkPhase[] = [
  "bootstrap",
  "initial_collapse",
  "steady_state_input",
  "steady_state_scroll",
  "restore",
  "integrity_assertions",
];

function createClock() {
  let now = 0;
  let frame: ((timestamp: number) => void) | null = null;
  let timer: (() => void) | null = null;
  return {
    now: () => now,
    requestFrame: (callback: (timestamp: number) => void) => {
      frame = callback;
      return 1;
    },
    cancelFrame: () => {
      frame = null;
    },
    setTimer: (callback: () => void) => {
      timer = callback;
      return 1;
    },
    clearTimer: () => {
      timer = null;
    },
    advanceTo: (timestamp: number) => {
      now = timestamp;
      const callback = frame;
      frame = null;
      callback?.(timestamp);
    },
    tick: () => {
      now += 1;
    },
    fireTimeout: () => {
      const callback = timer;
      timer = null;
      callback?.();
    },
  };
}

function completePhases(
  instrumentation: ReturnType<typeof createBenchmarkInstrumentation>,
  phases: readonly BenchmarkPhase[],
  clock: { tick(): void },
) {
  for (const phase of phases) {
    instrumentation.startPhase(phase);
    clock.tick();
    instrumentation.endPhase(phase);
    clock.tick();
  }
}

describe("benchmark instrumentation", () => {
  it("records one trusted input through the next animation frame", () => {
    const clock = createClock();
    const instrumentation = createBenchmarkInstrumentation({
      identity: { trialId: "trial-1", condition: "retained_40_current_strategy", buildHash: "build-1" },
      applicablePhases: retainedPhases,
      now: clock.now,
      requestFrame: clock.requestFrame,
      cancelFrame: clock.cancelFrame,
      setTimer: clock.setTimer,
      clearTimer: clock.clearTimer,
    });

    instrumentation.recordInput({ isTrusted: true } as InputEvent);
    clock.advanceTo(12);

    expect(instrumentation.snapshot().input).toMatchObject({
      trustedInputEvents: 1,
      samples: [12],
      overlappingInputMeasurements: 0,
      unexpectedInputEvents: 0,
    });
  });

  it("rejects phase overlap and duplicate phase starts", () => {
    const marks: string[] = [];
    const clock = createClock();
    const instrumentation = createBenchmarkInstrumentation({
      identity: { trialId: "trial-2", condition: "retained_40_current_strategy", buildHash: "build-2" },
      applicablePhases: retainedPhases,
      now: clock.now,
      requestFrame: clock.requestFrame,
      cancelFrame: clock.cancelFrame,
      setTimer: clock.setTimer,
      clearTimer: clock.clearTimer,
      mark: name => marks.push(name),
      measure: name => marks.push(name),
    });

    instrumentation.startPhase("bootstrap");
    clock.tick();
    instrumentation.startPhase("initial_collapse");
    instrumentation.endPhase("bootstrap");
    clock.tick();
    instrumentation.startPhase("bootstrap");

    expect(instrumentation.snapshot()).toMatchObject({
      valid: false,
      invalidReasons: expect.arrayContaining([
        "phase_overlap:bootstrap:initial_collapse",
        "duplicate_phase_start:bootstrap",
      ]),
    });
    expect(marks).toContain("planloop:g2m:v1:trial-2:retained_40_current_strategy:bootstrap:start");
  });

  it("invalidates a trial when a second trusted input arrives before the frame", () => {
    const clock = createClock();
    const instrumentation = createBenchmarkInstrumentation({
      identity: { trialId: "trial-3", condition: "retained_40_current_strategy", buildHash: "build-3" },
      applicablePhases: retainedPhases,
      now: clock.now,
      requestFrame: clock.requestFrame,
      cancelFrame: clock.cancelFrame,
      setTimer: clock.setTimer,
      clearTimer: clock.clearTimer,
    });

    instrumentation.recordInput({ isTrusted: true } as InputEvent);
    instrumentation.recordInput({ isTrusted: true } as InputEvent);

    expect(instrumentation.snapshot()).toMatchObject({
      valid: false,
      input: { trustedInputEvents: 2, overlappingInputMeasurements: 1 },
      invalidReasons: ["overlapping_input_measurement"],
    });
  });

  it("invalidates an input measurement that does not receive a frame before its timeout", () => {
    const clock = createClock();
    const instrumentation = createBenchmarkInstrumentation({
      identity: { trialId: "trial-4", condition: "retained_40_current_strategy", buildHash: "build-4" },
      applicablePhases: retainedPhases,
      now: clock.now,
      requestFrame: clock.requestFrame,
      cancelFrame: clock.cancelFrame,
      setTimer: clock.setTimer,
      clearTimer: clock.clearTimer,
    });

    instrumentation.recordInput({ isTrusted: true } as InputEvent);
    clock.fireTimeout();

    expect(instrumentation.snapshot()).toMatchObject({
      valid: false,
      invalidReasons: ["input_to_next_frame_timeout"],
    });
  });

  it("rejects a phase that is not applicable to the no-collapse control", () => {
    const clock = createClock();
    const instrumentation = createBenchmarkInstrumentation({
      identity: { trialId: "trial-5", condition: "extension_no_collapse_control", buildHash: "build-5" },
      applicablePhases: ["bootstrap", "steady_state_input", "steady_state_scroll", "integrity_assertions"],
      now: clock.now,
      requestFrame: clock.requestFrame,
      cancelFrame: clock.cancelFrame,
      setTimer: clock.setTimer,
      clearTimer: clock.clearTimer,
    });

    instrumentation.startPhase("initial_collapse");

    expect(instrumentation.snapshot()).toMatchObject({
      valid: false,
      invalidReasons: ["unexpected_phase_start:initial_collapse"],
    });
  });

  it("reports applicable and not-applicable phase manifests for each condition", () => {
    const clock = createClock();
    const instrumentation = createBenchmarkInstrumentation({
      identity: { trialId: "trial-5b", condition: "extension_no_collapse_control", buildHash: "build-5b" },
      applicablePhases: ["bootstrap", "steady_state_input", "steady_state_scroll", "integrity_assertions"],
      now: clock.now,
      requestFrame: clock.requestFrame,
      cancelFrame: clock.cancelFrame,
      setTimer: clock.setTimer,
      clearTimer: clock.clearTimer,
    });

    expect(instrumentation.snapshot().phaseManifest).toEqual({
      applicable: ["bootstrap", "steady_state_input", "steady_state_scroll", "integrity_assertions"],
      notApplicable: ["initial_collapse", "restore"],
      validation: "PASS",
    });
  });

  it("requires exactly fifty completed input samples before finalizing a trial", () => {
    const clock = createClock();
    const instrumentation = createBenchmarkInstrumentation({
      identity: { trialId: "trial-6", condition: "retained_40_current_strategy", buildHash: "build-6" },
      applicablePhases: retainedPhases,
      now: clock.now,
      requestFrame: clock.requestFrame,
      cancelFrame: clock.cancelFrame,
      setTimer: clock.setTimer,
      clearTimer: clock.clearTimer,
    });
    completePhases(instrumentation, retainedPhases, clock);
    instrumentation.recordInput({ isTrusted: true } as InputEvent);
    clock.advanceTo(5);

    expect(instrumentation.finalize()).toMatchObject({
      valid: false,
      invalidReasons: expect.arrayContaining(["input_sample_count:1"]),
    });
  });

  it("permits only one finalized payload snapshot", () => {
    const clock = createClock();
    const instrumentation = createBenchmarkInstrumentation({
      identity: { trialId: "trial-7", condition: "retained_40_current_strategy", buildHash: "build-7" },
      applicablePhases: retainedPhases,
      now: clock.now,
      requestFrame: clock.requestFrame,
      cancelFrame: clock.cancelFrame,
      setTimer: clock.setTimer,
      clearTimer: clock.clearTimer,
    });
    completePhases(instrumentation, retainedPhases, clock);
    for (let index = 0; index < 50; index += 1) {
      instrumentation.recordInput({ isTrusted: true } as InputEvent);
      clock.advanceTo(index + 1);
    }

    expect(instrumentation.finalize().valid).toBe(true);
    expect(instrumentation.finalize()).toMatchObject({
      valid: false,
      invalidReasons: ["duplicate_payload_snapshot"],
    });
  });

  it("reports each settled input sample once and invalidates hidden-document trials", () => {
    const clock = createClock();
    const settledCounts: number[] = [];
    const instrumentation = createBenchmarkInstrumentation({
      identity: { trialId: "trial-8", condition: "retained_40_current_strategy", buildHash: "build-8" },
      applicablePhases: retainedPhases,
      now: clock.now,
      requestFrame: clock.requestFrame,
      cancelFrame: clock.cancelFrame,
      setTimer: clock.setTimer,
      clearTimer: clock.clearTimer,
      onInputSample: count => settledCounts.push(count),
    });

    instrumentation.recordInput({ isTrusted: true } as InputEvent);
    clock.advanceTo(3);
    instrumentation.markDocumentHidden();

    expect(settledCounts).toEqual([1]);
    expect(instrumentation.snapshot()).toMatchObject({
      valid: false,
      invalidReasons: ["document_hidden_during_trial"],
    });
  });
});
