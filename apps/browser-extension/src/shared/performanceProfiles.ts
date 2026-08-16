export type PerformanceProfile = "eco" | "balanced" | "responsive" | "custom";

export interface PerformanceProfileValues {
  retainedMessages: number;
  collapseThreshold: number;
  mutationDebounceMs: number;
  skipWhileStreaming: boolean;
}

export const PERFORMANCE_PROFILE_VALUES: Readonly<Record<Exclude<PerformanceProfile, "custom">, PerformanceProfileValues>> = {
  eco: { retainedMessages: 12, collapseThreshold: 13, mutationDebounceMs: 700, skipWhileStreaming: true },
  balanced: { retainedMessages: 20, collapseThreshold: 21, mutationDebounceMs: 350, skipWhileStreaming: true },
  responsive: { retainedMessages: 40, collapseThreshold: 41, mutationDebounceMs: 150, skipWhileStreaming: true },
};

export const PROFILE_OWNED_KEYS = [
  "retainedMessages",
  "collapseThreshold",
  "mutationDebounceMs",
  "skipWhileStreaming",
] as const;

export function isPerformanceProfile(value: unknown): value is PerformanceProfile {
  return value === "eco" || value === "balanced" || value === "responsive" || value === "custom";
}

export function matchesPerformanceProfile(
  values: PerformanceProfileValues,
  profile: Exclude<PerformanceProfile, "custom">,
): boolean {
  const expected = PERFORMANCE_PROFILE_VALUES[profile];
  return PROFILE_OWNED_KEYS.every(key => values[key] === expected[key]);
}

export function inferPerformanceProfile(values: PerformanceProfileValues): PerformanceProfile {
  for (const profile of ["eco", "balanced", "responsive"] as const) {
    if (matchesPerformanceProfile(values, profile)) return profile;
  }
  return "custom";
}

export function normalizePerformanceProfile(value: unknown): PerformanceProfile | undefined {
  return isPerformanceProfile(value) ? value : undefined;
}
