import {
  normalizePinnedAssistantMessages,
  normalizeQuickActionClickMode,
  normalizeQuickActionToolbarCollapse,
  normalizeQuickActions,
} from "./quickActions.js";
import { createSettingsDefaults } from "./settingsDefaults.js";
import type { ExtensionSettings, ExtensionSettingsInput } from "./settingsSchema.js";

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

export function normalizeExtensionSettings(
  input: ExtensionSettingsInput | Record<string, unknown>,
  defaults: ExtensionSettings = createSettingsDefaults(),
): ExtensionSettings {
  const legacyClickMode = normalizeQuickActionClickMode(input.quickActionClickMode);
  return {
    safeCollapseEnabled: booleanSetting(input.safeCollapseEnabled, defaults.safeCollapseEnabled),
    retainedMessages: numberSetting(input.retainedMessages, defaults.retainedMessages, 0, 200),
    collapseThreshold: numberSetting(input.collapseThreshold, defaults.collapseThreshold, 0, 1000),
    mutationDebounceMs: numberSetting(input.mutationDebounceMs, defaults.mutationDebounceMs, 0, 5000),
    skipWhileStreaming: booleanSetting(input.skipWhileStreaming, defaults.skipWhileStreaming),
    diagnosticsEnabled: booleanSetting(input.diagnosticsEnabled, defaults.diagnosticsEnabled),
    buildId: stringSetting(input.buildId, defaults.buildId),
    quickActions: normalizeQuickActions(input.quickActions, defaults.quickActions, legacyClickMode),
    quickActionClickMode: legacyClickMode,
    quickActionToolbarCollapse: normalizeQuickActionToolbarCollapse(input.quickActionToolbarCollapse),
    pinnedAssistantMessages: normalizePinnedAssistantMessages(input.pinnedAssistantMessages),
    pinnedPreviewLength: numberSetting(input.pinnedPreviewLength, defaults.pinnedPreviewLength, 40, 300),
  };
}

export { createSettingsDefaults } from "./settingsDefaults.js";
