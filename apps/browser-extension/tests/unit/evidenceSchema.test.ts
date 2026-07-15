import { describe, expect, it } from "vitest";
import {
  BENCHMARK_CONDITIONS,
  BENCHMARK_ORDER_SEED,
  MEASUREMENT_RELOCK_CLOSEOUT_SCHEMA_VERSION,
  MEASUREMENT_RELOCK_CONDITIONS,
  MEASUREMENT_RELOCK_MEASURED_BLOCKS,
  MEASUREMENT_RELOCK_ORDER_SEED,
  MEASUREMENT_RELOCK_SCHEMA_VERSION,
  MEASURED_BLOCKS,
  WARMUP_RUNS_DISCARDED,
  seededBenchmarkBlocks,
} from "../../src/benchmark/evidenceSchema.js";

describe("benchmark evidence schema", () => {
  it("locks the block design and condition inventory", () => {
    expect(BENCHMARK_ORDER_SEED).toBe("planloop-g2-v1");
    expect(WARMUP_RUNS_DISCARDED).toBe(3);
    expect(MEASURED_BLOCKS).toBe(20);
    expect(BENCHMARK_CONDITIONS).toEqual(["native_control", "retained_20", "retained_40", "retained_80"]);

    const blocks = seededBenchmarkBlocks();
    expect(blocks).toHaveLength(23);
    expect(blocks.filter(block => !block.measured)).toHaveLength(3);
    expect(blocks.filter(block => block.measured)).toHaveLength(20);
    for (const block of blocks) {
      expect([...block.order].sort()).toEqual([...BENCHMARK_CONDITIONS].sort());
    }
  });

  it("locks the measurement relock evidence identity", () => {
    expect(MEASUREMENT_RELOCK_SCHEMA_VERSION).toBe("PLANLOOP_COMPANION_MEASUREMENT_RELOCK_EVIDENCE_V1");
    expect(MEASUREMENT_RELOCK_CLOSEOUT_SCHEMA_VERSION).toBe("PLANLOOP_COMPANION_MEASUREMENT_RELOCK_CLOSEOUT_INTEGRITY_V1");
    expect(MEASUREMENT_RELOCK_ORDER_SEED).toBe("planloop-measurement-relock-v1");
    expect(MEASUREMENT_RELOCK_MEASURED_BLOCKS).toBe(10);
    expect(MEASUREMENT_RELOCK_CONDITIONS).toEqual([
      "extension_no_collapse_control",
      "retained_40_current_strategy",
    ]);
  });
});
