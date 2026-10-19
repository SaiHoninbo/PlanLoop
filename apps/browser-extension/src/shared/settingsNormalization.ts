import {
  normalizePinnedAssistantMessages,
  normalizeQuickActionClickMode,
  normalizeQuickActionToolbarCollapse,
  normalizeQuickActions,
} from "./quickActions.js";
import { createSettingsDefaults } from "./settingsDefaults.js";
import type { ExtensionSettings, ExtensionSettingsInput } from "./settingsSchema.js";
import { QUICK_ACTION_PIN_LIMIT } from "./settingsSchema.js";
import {
  inferPerformanceProfile,
  matchesPerformanceProfile,
  normalizePerformanceProfile,
  type PerformanceProfileValues,
} from "./performanceProfiles.js";

function numberSetting(value: unknown, fallback: number, minimum: number, maximum: number): number {
  if (typeof value !== "number" || !Number.isFinite(value)) return fallback;
  return Math.min(maximum, Math.max(minimum, Math.trunc(value)));
}

function booleanSetting(value: unknown, fallback: boolean): boolean {
  return typeof value === "boolean" ? value : fallback;
}

function stringSetting(value: unknown, fallback: string): string {
  return typeof value === "string" && value.trim() ? value.trim() : fallback;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}

function normalizeQuickActionPinnedIds(
  value: unknown,
  actions: readonly ExtensionSettings["quickActions"][number][],
  fallback: readonly string[],
): string[] {
  const validIds = new Set(actions.map(action => action.id));
  const source = value === undefined ? fallback : value;
  if (!Array.isArray(source)
    || source.length > QUICK_ACTION_PIN_LIMIT
    || source.some(candidate => typeof candidate !== "string" || !validIds.has(candidate))
    || new Set(source).size !== source.length) {
    throw new Error("快速鈕釘選資料無效；已保留原始資料並停用設定寫入。");
  }
  return [...source] as string[];
}

function normalizeQuickActionUsage(
  value: unknown,
  actions: readonly ExtensionSettings["quickActions"][number][],
  fallback: Readonly<Record<string, number>>,
): Record<string, number> {
  const source = value === undefined ? fallback : value;
  if (!isRecord(source)) throw new Error("快速鈕使用次數資料無效；已保留原始資料並停用設定寫入。");
  const validIds = new Set(actions.map(action => action.id));
  const result: Record<string, number> = {};
  for (const [actionId, candidate] of Object.entries(source)) {
    if (!validIds.has(actionId)
      || typeof candidate !== "number"
      || !Number.isSafeInteger(candidate)
      || candidate < 0) {
      throw new Error("快速鈕使用次數包含無效資料；已保留原始資料並停用設定寫入。");
    }
    result[actionId] = typeof candidate === "number"
      && Number.isFinite(candidate)
      && Number.isInteger(candidate)
      && candidate >= 0
      ? candidate
      : candidate;
  }
  return result;
}

export function normalizeExtensionSettings(
  input: ExtensionSettingsInput | Record<string, unknown>,
  defaults: ExtensionSettings = createSettingsDefaults(),
): ExtensionSettings {
  const legacyClickMode = normalizeQuickActionClickMode(input.quickActionClickMode);
  const profileValues: PerformanceProfileValues = {
    retainedMessages: numberSetting(input.retainedMessages, defaults.retainedMessages, 0, 200),
    collapseThreshold: numberSetting(input.collapseThreshold, defaults.collapseThreshold, 0, 1000),
    mutationDebounceMs: numberSetting(input.mutationDebounceMs, defaults.mutationDebounceMs, 0, 5000),
    skipWhileStreaming: booleanSetting(input.skipWhileStreaming, defaults.skipWhileStreaming),
  };
  const hasProfile = Object.prototype.hasOwnProperty.call(input, "performanceProfile");
  const explicitProfile = normalizePerformanceProfile(input.performanceProfile);
  const performanceProfile = !hasProfile
    ? inferPerformanceProfile(profileValues)
    : explicitProfile === undefined
      ? "custom"
      : explicitProfile === "custom"
        ? "custom"
        : matchesPerformanceProfile(profileValues, explicitProfile) ? explicitProfile : "custom";
  const quickActions = normalizeQuickActions(input.quickActions, defaults.quickActions, legacyClickMode);
  return {
    performanceProfile,
    safeCollapseEnabled: booleanSetting(input.safeCollapseEnabled, defaults.safeCollapseEnabled),
    retainedMessages: profileValues.retainedMessages,
    collapseThreshold: profileValues.collapseThreshold,
    mutationDebounceMs: profileValues.mutationDebounceMs,
    skipWhileStreaming: profileValues.skipWhileStreaming,
    diagnosticsEnabled: booleanSetting(input.diagnosticsEnabled, defaults.diagnosticsEnabled),
    buildId: stringSetting(input.buildId, defaults.buildId),
    quickActions,
    quickActionPinnedIds: normalizeQuickActionPinnedIds(
      input.quickActionPinnedIds,
      quickActions,
      defaults.quickActionPinnedIds,
    ),
    quickActionUsage: normalizeQuickActionUsage(
      input.quickActionUsage,
      quickActions,
      defaults.quickActionUsage,
    ),
    quickActionClickMode: legacyClickMode,
    quickActionToolbarCollapse: normalizeQuickActionToolbarCollapse(input.quickActionToolbarCollapse),
    pinnedAssistantMessages: normalizePinnedAssistantMessages(input.pinnedAssistantMessages),
    pinnedPreviewLength: numberSetting(input.pinnedPreviewLength, defaults.pinnedPreviewLength, 40, 300),
  };
}

export { createSettingsDefaults } from "./settingsDefaults.js";
