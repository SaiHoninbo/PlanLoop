import { createSettingsDefaults } from "../../shared/settingsNormalization.js";
import {
  createChromeLocalSettingsStorage,
  loadSharedSettings,
  saveSharedSettings,
} from "../../shared/settingsStorage.js";
import { QUICK_ACTION_PIN_LIMIT, type ExtensionSettings } from "../../shared/settingsSchema.js";
import { QUICK_ACTION_DISPLAY_LABEL_MAX_LENGTH, type QuickAction } from "../../shared/quickActions.js";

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
  "quickActionPinnedIds",
  "quickActionUsage",
  "quickActionClickMode",
  "quickActionToolbarCollapse",
  "pinnedAssistantMessages",
] as const;

export let extensionSettings: ExtensionSettings = compiledExtensionSettings;

let quickActionPrioritySaveQueue: Promise<void> = Promise.resolve();

function saveQuickActionPriorityValues(values: Record<string, unknown>): Promise<void> {
  const pending = quickActionPrioritySaveQueue.then(() =>
    saveSharedSettings(createChromeLocalSettingsStorage(), values),
  );
  quickActionPrioritySaveQueue = pending.catch(() => undefined);
  return pending;
}

export function getQuickActionPriorityOrder(
  actions: readonly QuickAction[],
  pinnedIds: readonly string[],
  usage: Readonly<Record<string, number>>,
): QuickAction[] {
  const pinOrder = new Map(pinnedIds.map((actionId, index) => [actionId, index] as const));
  return actions
    .map((action, index) => ({ action, index }))
    .filter(({ action }) => action.enabled && action.label.trim() && action.prompt.trim())
    .sort((left, right) => {
      const leftPinOrder = pinOrder.get(left.action.id);
      const rightPinOrder = pinOrder.get(right.action.id);
      if (leftPinOrder !== undefined || rightPinOrder !== undefined) {
        if (leftPinOrder === undefined) return 1;
        if (rightPinOrder === undefined) return -1;
        return leftPinOrder - rightPinOrder;
      }
      const leftUsage = Number.isFinite(usage[left.action.id])
        && Number.isInteger(usage[left.action.id])
        && usage[left.action.id]! >= 0
        ? usage[left.action.id]!
        : 0;
      const rightUsage = Number.isFinite(usage[right.action.id])
        && Number.isInteger(usage[right.action.id])
        && usage[right.action.id]! >= 0
        ? usage[right.action.id]!
        : 0;
      return rightUsage - leftUsage || left.index - right.index;
    })
    .map(({ action }) => action);
}

export type QuickActionPinToggleResult = "PINNED" | "UNPINNED" | "LIMIT_REACHED" | "UNKNOWN_ACTION" | "SAVE_FAILED";

export async function toggleQuickActionPinned(actionId: string): Promise<QuickActionPinToggleResult> {
  const action = extensionSettings.quickActions.find(candidate => candidate.id === actionId);
  if (!action || !action.enabled || !action.label.trim() || !action.prompt.trim()) return "UNKNOWN_ACTION";

  const previous = extensionSettings;
  const nextPinnedIds = [...extensionSettings.quickActionPinnedIds];
  const pinnedIndex = nextPinnedIds.indexOf(actionId);
  const result: QuickActionPinToggleResult = pinnedIndex >= 0 ? "UNPINNED" : "PINNED";
  if (pinnedIndex >= 0) nextPinnedIds.splice(pinnedIndex, 1);
  else {
    if (nextPinnedIds.length >= QUICK_ACTION_PIN_LIMIT) return "LIMIT_REACHED";
    nextPinnedIds.push(actionId);
  }
  const next = Object.freeze({ ...extensionSettings, quickActionPinnedIds: nextPinnedIds });
  extensionSettings = next;
  try {
    await saveQuickActionPriorityValues({ quickActionPinnedIds: nextPinnedIds });
    return result;
  } catch {
    if (extensionSettings === next) extensionSettings = previous;
    return "SAVE_FAILED";
  }
}

export async function recordQuickActionSuccess(actionId: string): Promise<boolean> {
  if (!extensionSettings.quickActions.some(action => action.id === actionId)) return false;
  const currentCount = extensionSettings.quickActionUsage[actionId];
  const safeCount = typeof currentCount === "number"
    && Number.isFinite(currentCount)
    && Number.isInteger(currentCount)
    && currentCount >= 0
    ? currentCount
    : 0;
  const nextUsage = {
    ...extensionSettings.quickActionUsage,
    [actionId]: safeCount >= Number.MAX_SAFE_INTEGER ? safeCount : safeCount + 1,
  };
  const previous = extensionSettings;
  const next = Object.freeze({ ...extensionSettings, quickActionUsage: nextUsage });
  extensionSettings = next;
  try {
    await saveQuickActionPriorityValues({ quickActionUsage: nextUsage });
    return true;
  } catch {
    if (extensionSettings === next) extensionSettings = previous;
    return false;
  }
}

export function applyPinnedAssistantMessages(
  pinnedAssistantMessages: ExtensionSettings["pinnedAssistantMessages"],
): void {
  extensionSettings = Object.freeze({ ...extensionSettings, pinnedAssistantMessages });
}

export async function persistQuickActionDefinition(
  actionId: string,
  patch: Pick<QuickAction, "label" | "displayLabel" | "prompt" | "enabled" | "clickMode">,
): Promise<boolean> {
  const label = patch.label.trim();
  const prompt = patch.prompt.trim();
  if (!label || !prompt) return false;
  const current = extensionSettings.quickActions.find(action => action.id === actionId);
  if (!current) return false;
  const displayLabel = patch.displayLabel === undefined
    ? current.displayLabel?.trim() || label
    : patch.displayLabel.trim().slice(0, QUICK_ACTION_DISPLAY_LABEL_MAX_LENGTH) || label;
  const previous = extensionSettings;
  const quickActions = extensionSettings.quickActions.map(action =>
    action.id === actionId ? { ...action, ...patch, label, displayLabel, prompt } : action,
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
  collapsed: boolean,
): Promise<void> {
  const quickActionToolbarCollapse = {
    ...extensionSettings.quickActionToolbarCollapse,
    // Reply toolbar state remains in persisted settings for backward
    // compatibility, but the composer is the only supported runtime surface.
    composer: collapsed,
  };
  extensionSettings = Object.freeze({ ...extensionSettings, quickActionToolbarCollapse });
  await saveSharedSettings(createChromeLocalSettingsStorage(), { quickActionToolbarCollapse });
}

export async function loadExtensionSettings(): Promise<ExtensionSettings> {
  const storage = createChromeLocalSettingsStorage();
  extensionSettings = Object.freeze(await loadSharedSettings(storage, compiledExtensionSettings));
  return extensionSettings;
}
