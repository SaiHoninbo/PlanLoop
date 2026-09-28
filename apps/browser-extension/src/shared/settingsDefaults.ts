import {
  DEFAULT_QUICK_ACTIONS,
  DEFAULT_QUICK_ACTION_CLICK_MODE,
  DEFAULT_QUICK_ACTION_TOOLBAR_COLLAPSE,
  normalizeQuickActions,
} from "./quickActions.js";
import type { ExtensionSettings } from "./settingsSchema.js";

export const DEFAULT_SETTINGS: ExtensionSettings = {
  performanceProfile: "balanced",
  safeCollapseEnabled: true,
  retainedMessages: 20,
  collapseThreshold: 21,
  mutationDebounceMs: 350,
  skipWhileStreaming: true,
  diagnosticsEnabled: false,
  buildId: "test",
  quickActions: normalizeQuickActions(DEFAULT_QUICK_ACTIONS),
  quickActionPinnedIds: [],
  quickActionUsage: {},
  quickActionClickMode: DEFAULT_QUICK_ACTION_CLICK_MODE,
  quickActionToolbarCollapse: { ...DEFAULT_QUICK_ACTION_TOOLBAR_COLLAPSE },
  pinnedAssistantMessages: [],
  pinnedPreviewLength: 120,
};

export function createSettingsDefaults(overrides: Partial<ExtensionSettings> = {}): ExtensionSettings {
  return {
    ...DEFAULT_SETTINGS,
    ...overrides,
    quickActions: overrides.quickActions
      ? overrides.quickActions.map(action => ({ ...action }))
      : DEFAULT_SETTINGS.quickActions.map(action => ({ ...action })),
    quickActionPinnedIds: overrides.quickActionPinnedIds
      ? [...overrides.quickActionPinnedIds]
      : [...DEFAULT_SETTINGS.quickActionPinnedIds],
    quickActionUsage: overrides.quickActionUsage
      ? { ...overrides.quickActionUsage }
      : { ...DEFAULT_SETTINGS.quickActionUsage },
    quickActionToolbarCollapse: {
      ...DEFAULT_SETTINGS.quickActionToolbarCollapse,
      ...overrides.quickActionToolbarCollapse,
    },
    pinnedAssistantMessages: overrides.pinnedAssistantMessages
      ? overrides.pinnedAssistantMessages.map(pin => ({ ...pin }))
      : [],
  };
}
