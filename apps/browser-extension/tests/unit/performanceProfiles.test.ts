import { describe, expect, it } from "vitest";
import { createSettingsDefaults, normalizeExtensionSettings } from "../../src/shared/settingsNormalization.js";
import {
  inferPerformanceProfile,
  matchesPerformanceProfile,
  normalizePerformanceProfile,
  PERFORMANCE_PROFILE_VALUES,
} from "../../src/shared/performanceProfiles.js";

describe("performance profiles", () => {
  it("defines the fixed profiles", () => {
    expect(PERFORMANCE_PROFILE_VALUES.eco).toEqual({ retainedMessages: 12, collapseThreshold: 13, mutationDebounceMs: 700, skipWhileStreaming: true });
    expect(PERFORMANCE_PROFILE_VALUES.balanced).toEqual({ retainedMessages: 20, collapseThreshold: 21, mutationDebounceMs: 350, skipWhileStreaming: true });
    expect(PERFORMANCE_PROFILE_VALUES.responsive).toEqual({ retainedMessages: 40, collapseThreshold: 41, mutationDebounceMs: 150, skipWhileStreaming: true });
  });

  it("infers only complete matches", () => {
    expect(inferPerformanceProfile(PERFORMANCE_PROFILE_VALUES.balanced)).toBe("balanced");
    expect(matchesPerformanceProfile({ ...PERFORMANCE_PROFILE_VALUES.balanced, mutationDebounceMs: 351 }, "balanced")).toBe(false);
    expect(inferPerformanceProfile({ ...PERFORMANCE_PROFILE_VALUES.responsive, skipWhileStreaming: false })).toBe("custom");
  });

  it("migrates legacy values without overwriting them", () => {
    const settings = normalizeExtensionSettings({ retainedMessages: 20, collapseThreshold: 21, mutationDebounceMs: 350, skipWhileStreaming: true }, createSettingsDefaults());
    expect(settings.performanceProfile).toBe("balanced");
    expect(settings.retainedMessages).toBe(20);
    expect(settings.collapseThreshold).toBe(21);
    expect(settings.mutationDebounceMs).toBe(350);
  });

  it("fails safe to custom for invalid or mismatched explicit profiles", () => {
    const defaults = createSettingsDefaults();
    expect(normalizeExtensionSettings({ performanceProfile: "invalid", ...PERFORMANCE_PROFILE_VALUES.balanced }, defaults).performanceProfile).toBe("custom");
    expect(normalizeExtensionSettings({ performanceProfile: "eco", ...PERFORMANCE_PROFILE_VALUES.balanced }, defaults).performanceProfile).toBe("custom");
    expect(normalizePerformanceProfile("custom")).toBe("custom");
  });
});
