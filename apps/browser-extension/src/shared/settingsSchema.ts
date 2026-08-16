import type {
  PinnedAssistantMessage,
  QuickAction,
  QuickActionClickMode,
  QuickActionToolbarCollapse,
} from "./quickActions.js";
import type { PerformanceProfile } from "./performanceProfiles.js";

export interface ExtensionSettings {
  /** Fixed performance tuning profile; manual values are represented as custom. */
  performanceProfile: PerformanceProfile;
  safeCollapseEnabled: boolean;
  retainedMessages: number;
  collapseThreshold: number;
  mutationDebounceMs: number;
  skipWhileStreaming: boolean;
  diagnosticsEnabled: boolean;
  buildId: string;
  quickActions: QuickAction[];
  quickActionClickMode: QuickActionClickMode;
  quickActionToolbarCollapse: QuickActionToolbarCollapse;
  pinnedAssistantMessages: PinnedAssistantMessage[];
  pinnedPreviewLength: number;
}

export const EXTENSION_SETTING_KEYS = [
  "performanceProfile",
  "safeCollapseEnabled",
  "retainedMessages",
  "collapseThreshold",
  "mutationDebounceMs",
  "skipWhileStreaming",
  "diagnosticsEnabled",
  "quickActions",
  "quickActionClickMode",
  "quickActionToolbarCollapse",
  "pinnedAssistantMessages",
  "pinnedPreviewLength",
] as const;

export type ExtensionSettingsInput = Partial<ExtensionSettings> & Record<string, unknown>;
