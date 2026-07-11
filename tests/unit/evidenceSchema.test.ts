import { describe, expect, it } from "vitest";
import {
  BENCHMARK_CONDITIONS,
  BENCHMARK_ORDER_SEED,
  MEASURED_BLOCKS,
  WARMUP_RUNS_DISCARDED,
  seededBenchmarkBlocks,
} from "../../src/benchmark/evidenceSchema.js";

describe("benchmark evidence schema", () => {
  it("locks the block design and condition inventory", () => {
    expect(BENCHMARK_ORDER_SEED).toBe("planloop-g2-v1");
    expect(WARMUP_RUNS_DISCARDED).toBe(3);
    expect(MEASURED_BLOCKS).toBe(10);
    expect(BENCHMARK_CONDITIONS).toEqual(["native_control", "retained_20", "retained_40", "retained_80"]);

    const blocks = seededBenchmarkBlocks();
    expect(blocks).toHaveLength(13);
    expect(blocks.filter(block => !block.measured)).toHaveLength(3);
    expect(blocks.filter(block => block.measured)).toHaveLength(10);
    for (const block of blocks) {
      expect([...block.order].sort()).toEqual([...BENCHMARK_CONDITIONS].sort());
    }
  });
});
