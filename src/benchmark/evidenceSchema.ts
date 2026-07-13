/**
 * Legacy Gate 2 evidence schema retained for historical unit-test coverage.
 * The current measurement relock defines its execution inputs in the harness
 * and does not import this module at runtime.
 */
export const BENCHMARK_SCHEMA_VERSION = "PLANLOOP_COMPANION_GATE2_BENCHMARK_EVIDENCE_V1";
export const MEASUREMENT_RELOCK_SCHEMA_VERSION = "PLANLOOP_COMPANION_MEASUREMENT_RELOCK_EVIDENCE_V1";
export const MEASUREMENT_RELOCK_CLOSEOUT_SCHEMA_VERSION = "PLANLOOP_COMPANION_MEASUREMENT_RELOCK_CLOSEOUT_INTEGRITY_V1";
export const BENCHMARK_ORDER_SEED = "planloop-g2-v1";
export const MEASUREMENT_RELOCK_ORDER_SEED = "planloop-measurement-relock-v1";
export const WARMUP_RUNS_DISCARDED = 3;
export const MEASURED_BLOCKS = 20;
export const MEASUREMENT_RELOCK_MEASURED_BLOCKS = 10;

export const BENCHMARK_CONDITIONS = [
  "native_control",
  "retained_20",
  "retained_40",
  "retained_80",
] as const;

export type BenchmarkCondition = typeof BENCHMARK_CONDITIONS[number];

export const MEASUREMENT_RELOCK_CONDITIONS = [
  "extension_no_collapse_control",
  "retained_40_current_strategy",
] as const;

export type MeasurementRelockCondition = typeof MEASUREMENT_RELOCK_CONDITIONS[number];

export interface BenchmarkBlock {
  blockId: number;
  measured: boolean;
  order: BenchmarkCondition[];
}

export function seededBenchmarkBlocks(): BenchmarkBlock[] {
  const totalBlocks = WARMUP_RUNS_DISCARDED + MEASURED_BLOCKS;
  return Array.from({ length: totalBlocks }, (_, blockId) => {
    const order = [...BENCHMARK_CONDITIONS];
    let state = 0;
    for (const char of `${BENCHMARK_ORDER_SEED}:${blockId}`) state = (state * 33 + char.charCodeAt(0)) >>> 0;
    for (let index = order.length - 1; index > 0; index -= 1) {
      state = (1664525 * state + 1013904223) >>> 0;
      const swap = state % (index + 1);
      [order[index], order[swap]] = [order[swap]!, order[index]!];
    }
    return { blockId, measured: blockId >= WARMUP_RUNS_DISCARDED, order };
  });
}
