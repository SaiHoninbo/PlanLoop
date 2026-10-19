import { createSettingsDefaults } from "../../shared/settingsNormalization.js";
import { createChromeLocalSettingsStorage, loadSharedSettingsResult } from "../../shared/settingsStorage.js";
import { type ExtensionSettings } from "../../shared/settingsSchema.js";
import { quickActionCharacterCount, type QuickAction } from "../../shared/quickActions.js";
import { quickActionOrderRevision, sendQuickActionMutation } from "../../shared/quickActionMutations.js";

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
export let extensionSettingsReady = false;
let extensionSettingsReadInitialized = false;

function applyMutationState(state: {
  quickActions: QuickAction[];
  quickActionPinnedIds: string[];
  quickActionUsage: Record<string, number>;
  quickActionToolbarCollapse: ExtensionSettings["quickActionToolbarCollapse"];
}): void {
  extensionSettings = Object.freeze({
    ...extensionSettings,
    quickActions: state.quickActions,
    quickActionPinnedIds: state.quickActionPinnedIds,
    quickActionUsage: state.quickActionUsage,
    quickActionToolbarCollapse: state.quickActionToolbarCollapse,
  });
}

export function getQuickActionPriorityOrder(
  actions: readonly QuickAction[],
  _pinnedIds: readonly string[],
  _usage: Readonly<Record<string, number>>,
): QuickAction[] {
  return actions.filter(action => action.enabled && action.label.trim().length > 0 && action.prompt.trim().length > 0);
}

export type QuickActionPinToggleResult = "PINNED" | "UNPINNED" | "LIMIT_REACHED" | "UNKNOWN_ACTION" | "SAVE_FAILED";

export async function toggleQuickActionPinned(actionId: string): Promise<QuickActionPinToggleResult> {
  const before = extensionSettings.quickActionPinnedIds.includes(actionId);
  const result = await sendQuickActionMutation({ kind: "toggle-pin", actionId });
  if (result.state) applyMutationState(result.state);
  if (result.ok) return before ? "UNPINNED" : "PINNED";
  if (result.code === "PIN_LIMIT") return "LIMIT_REACHED";
  if (result.code === "UNKNOWN_ACTION") return "UNKNOWN_ACTION";
  return "SAVE_FAILED";
}

export async function recordQuickActionSuccess(actionId: string): Promise<boolean> {
  const result = await sendQuickActionMutation({ kind: "record-usage", actionId });
  if (result.state) applyMutationState(result.state);
  return result.ok;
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
  const current = extensionSettings.quickActions.find(action => action.id === actionId);
  if (!current) return false;
  for (const field of ["label", "displayLabel", "prompt", "enabled", "clickMode"] as const) {
    if (patch[field] === undefined || patch[field] === current[field]) continue;
    const result = await sendQuickActionMutation({
      kind: "edit-field",
      actionId,
      field,
      value: patch[field],
      expectedValue: current[field],
      baselineLength: typeof current[field] === "string" ? quickActionCharacterCount(current[field]) : 0,
    });
    if (result.state) applyMutationState(result.state);
    if (!result.ok) return false;
  }
  return true;
}

export async function persistQuickActionOrder(
  actionIds: readonly string[],
  expectedRevision = quickActionOrderRevision(extensionSettings.quickActions.map(action => action.id)),
): Promise<boolean> {
  const result = await sendQuickActionMutation({ kind: "reorder", actionIds: [...actionIds], expectedRevision });
  if (result.state) applyMutationState(result.state);
  return result.ok;
}

export async function persistQuickActionToolbarCollapse(
  collapsed: boolean,
): Promise<void> {
  const result = await sendQuickActionMutation({ kind: "set-toolbar-collapse", collapsed });
  if (result.state) applyMutationState(result.state);
}

export async function loadExtensionSettings(): Promise<ExtensionSettings> {
  const storage = createChromeLocalSettingsStorage();
  const result = await loadSharedSettingsResult(storage, compiledExtensionSettings);
  if (result.status === "ready") {
    extensionSettings = Object.freeze(result.settings);
    extensionSettingsReadInitialized = true;
    extensionSettingsReady = true;
  } else if (result.status === "missing" && !extensionSettingsReadInitialized) {
    extensionSettings = Object.freeze(result.settings);
    extensionSettingsReadInitialized = true;
    extensionSettingsReady = true;
  } else if (result.status === "missing") {
    extensionSettingsReady = false;
  } else {
    extensionSettingsReady = false;
  }
  return extensionSettings;
}
