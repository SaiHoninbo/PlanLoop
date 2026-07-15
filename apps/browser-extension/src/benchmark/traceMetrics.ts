/**
 * Legacy Gate 2 trace helpers retained for historical unit-test coverage.
 * This module is not part of the extension runtime or current relock path.
 */
export interface TraceEventLike {
  name?: string;
  ph?: string;
  dur?: number;
}

export interface PlanloopTraceMetrics {
  observerCallbackCount: number;
  observerWorkDurationMs: number;
  collapseDurationMs: number;
  restoreDurationMs: number;
}

function durationMs(event: TraceEventLike): number {
  return event.ph === "X" && typeof event.dur === "number" ? event.dur / 1000 : 0;
}

export function extractPlanloopTraceMetrics(events: readonly TraceEventLike[]): PlanloopTraceMetrics {
  const metrics: PlanloopTraceMetrics = {
    observerCallbackCount: 0,
    observerWorkDurationMs: 0,
    collapseDurationMs: 0,
    restoreDurationMs: 0,
  };
  for (const event of events) {
    const duration = durationMs(event);
    if (duration === 0) continue;
    if (event.name === "planloop:observer") {
      metrics.observerCallbackCount += 1;
      metrics.observerWorkDurationMs += duration;
    } else if (event.name === "planloop:collapse") {
      metrics.collapseDurationMs += duration;
    } else if (event.name === "planloop:restore") {
      metrics.restoreDurationMs += duration;
    }
  }
  return metrics;
}
