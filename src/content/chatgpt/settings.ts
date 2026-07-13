import { createSettingsDefaults } from "../../shared/settingsNormalization.js";
import {
  createChromeLocalSettingsStorage,
  loadSharedSettings,
  saveSharedSettings,
} from "../../shared/settingsStorage.js";
import type { ExtensionSettings } from "../../shared/settingsSchema.js";
import type { QuickAction, QuickActionClickMode, QuickActionToolbarCollapse } from "../../shared/quickActions.js";

export type { ExtensionSettings } from "../../shared/settingsSchema.js";

const compiledExtensionSettings = Object.freeze(createSettingsDefaults({
  retainedMessages: typeof __PLANLOOP_RETAINED_MESSAGES__ === "undefined" ? 20 : __PLANLOOP_RETAINED_MESSAGES__,
  collapseThreshold: typeof __PLANLOOP_COLLAPSE_THRESHOLD__ === "undefined" ? 21 : __PLANLOOP_COLLAPSE_THRESHOLD__,
  mutationDebounceMs: typeof __PLANLOOP_MUTATION_DEBOUNCE_MS__ === "undefined" ? 350 : __PLANLOOP_MUTATION_DEBOUNCE_MS__,
  skipWhileStreaming: typeof __PLANLOOP_SKIP_STREAMING__ === "undefined" ? true : __PLANLOOP_SKIP_STREAMING__,
  safeCollapseEnabled: typeof __PLANLOOP_ENABLE_SAFE_COLLAPSE__ === "undefined" ? true : __PLANLOOP_ENABLE_SAFE_COLLAPSE__,
  diagnosticsEnabled: typeof __PLANLOOP_DIAGNOSTICS__ === "undefined" ? false : __PLANLOOP_DIAGNOSTICS__,
  buildId: typeof __PLANLOOP_BUILD_ID__ === "undefined" ? "test" : __PLANLOOP_BUILD_ID__,
}));

export const EXTENSION_SETTING_KEYS = [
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
] as const;

export let extensionSettings: ExtensionSettings = compiledExtensionSettings;

export async function persistQuickActionClickMode(actionId: string, clickMode: QuickActionClickMode): Promise<void> {
  const quickActions = extensionSettings.quickActions.map(action =>
    action.id === actionId ? { ...action, clickMode } : action,
  );
  extensionSettings = Object.freeze({ ...extensionSettings, quickActions });
  await saveSharedSettings(createChromeLocalSettingsStorage(), { quickActions });
}

export async function persistQuickActionDefinition(
  actionId: string,
  patch: Pick<QuickAction, "label" | "prompt">,
): Promise<boolean> {
  const label = patch.label.trim();
  const prompt = patch.prompt.trim();
  if (!label || !prompt) return false;
  const current = extensionSettings.quickActions.find(action => action.id === actionId);
  if (!current) return false;
  const previous = extensionSettings;
  const quickActions = extensionSettings.quickActions.map(action =>
    action.id === actionId ? { ...action, label, prompt } : action,
  );
  extensionSettings = Object.freeze({ ...extensionSettings, quickActions });
  try {
    await saveSharedSettings(createChromeLocalSettingsStorage(), { quickActions });
    return true;
  } catch {
    extensionSettings = previous;
    return false;
  }
}

export async function persistQuickActionOrder(actionIds: readonly string[]): Promise<boolean> {
  const current = extensionSettings.quickActions;
  const knownIds = new Set(current.map(action => action.id));
  const requested = [...new Set(actionIds)].filter(actionId => knownIds.has(actionId));
  const requestedIds = new Set(requested);
  const orderedIds = [
    ...requested,
    ...current.map(action => action.id).filter(actionId => !requestedIds.has(actionId)),
  ];
  if (orderedIds.length !== current.length) return false;
  const byId = new Map(current.map(action => [action.id, action] as const));
  const quickActions = orderedIds
    .map(actionId => byId.get(actionId))
    .filter((action): action is QuickAction => Boolean(action));
  const previous = extensionSettings;
  extensionSettings = Object.freeze({ ...extensionSettings, quickActions });
  try {
    await saveSharedSettings(createChromeLocalSettingsStorage(), { quickActions });
    return true;
  } catch {
    extensionSettings = previous;
    return false;
  }
}

export async function persistQuickActionToolbarCollapse(
  location: keyof QuickActionToolbarCollapse,
  collapsed: boolean,
): Promise<void> {
  const quickActionToolbarCollapse = {
    ...extensionSettings.quickActionToolbarCollapse,
    [location]: collapsed,
  };
  extensionSettings = Object.freeze({ ...extensionSettings, quickActionToolbarCollapse });
  await saveSharedSettings(createChromeLocalSettingsStorage(), { quickActionToolbarCollapse });
}

export async function loadExtensionSettings(): Promise<ExtensionSettings> {
  const storage = createChromeLocalSettingsStorage();
  extensionSettings = Object.freeze(await loadSharedSettings(storage, compiledExtensionSettings));
  return extensionSettings;
}
