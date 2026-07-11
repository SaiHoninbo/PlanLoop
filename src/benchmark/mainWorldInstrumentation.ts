export const EVENT_TIMING_DURATION_THRESHOLD_MS = 16;
export const REQUIRED_DISTINCT_INTERACTIONS = 20;

export interface EventTimingLike {
  interactionId?: number;
  duration: number;
}

export interface EventTimingSummary {
  result: "PASS" | "BLOCKED";
  blockedSubtype?: "BLOCKED_EVENT_TIMING_SAMPLE_INCOMPLETE";
  distinctInteractions: number;
  requiredDistinctInteractions: number;
  interactionDurationsMs: number[];
  p95Ms: number | null;
}

export function percentile(values: readonly number[], percentileRank: number): number | null {
  if (values.length === 0) return null;
  const sorted = [...values].sort((left, right) => left - right);
  const index = Math.max(0, Math.min(sorted.length - 1, Math.ceil(sorted.length * percentileRank) - 1));
  return sorted[index] ?? null;
}

export function summarizeEventTiming(
  entries: readonly EventTimingLike[],
  requiredDistinctInteractions = REQUIRED_DISTINCT_INTERACTIONS,
): EventTimingSummary {
  const byInteraction = new Map<number, number>();
  for (const entry of entries) {
    const interactionId = entry.interactionId ?? 0;
    if (interactionId === 0) continue;
    const previous = byInteraction.get(interactionId);
    if (previous === undefined || entry.duration > previous) byInteraction.set(interactionId, entry.duration);
  }
  const interactionDurationsMs = [...byInteraction.entries()]
    .sort((left, right) => left[0] - right[0])
    .map(([, duration]) => duration);
  const distinctInteractions = interactionDurationsMs.length;
  const base = {
    distinctInteractions,
    requiredDistinctInteractions,
    interactionDurationsMs,
    p95Ms: percentile(interactionDurationsMs, 0.95),
  };
  if (distinctInteractions < requiredDistinctInteractions) {
    return {
      ...base,
      result: "BLOCKED",
      blockedSubtype: "BLOCKED_EVENT_TIMING_SAMPLE_INCOMPLETE",
    };
  }
  return { ...base, result: "PASS" };
}

export function createMainWorldInstrumentationInitScript(): string {
  return `(() => {
    const entries = [];
    const eventObserver = new PerformanceObserver(list => {
      for (const entry of list.getEntries()) {
        entries.push({ interactionId: entry.interactionId || 0, duration: entry.duration });
      }
    });
    eventObserver.observe({ type: "event", durationThreshold: ${EVENT_TIMING_DURATION_THRESHOLD_MS}, buffered: true });
    const longTasks = [];
    const longTaskObserver = new PerformanceObserver(list => {
      for (const entry of list.getEntries()) longTasks.push({ startTime: entry.startTime, duration: entry.duration });
    });
    longTaskObserver.observe({ type: "longtask", buffered: true });
    Object.defineProperty(window, "__planloopMainWorldMetrics", {
      value: () => ({ eventTimingEntries: [...entries], longTasks: [...longTasks] }),
      configurable: false,
    });
  })();`;
}
