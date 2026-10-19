import {
  DEFAULT_QUICK_ACTIONS,
  MAX_QUICK_ACTIONS,
  MAX_QUICK_ACTION_LABEL_LENGTH,
  MAX_QUICK_ACTION_PROMPT_LENGTH,
  QUICK_ACTION_DISPLAY_LABEL_MAX_LENGTH,
  QuickActionDataValidationError,
  createQuickActionId,
  normalizeQuickActionClickMode,
  normalizeQuickActions,
  quickActionCharacterCount,
  type QuickAction,
  type QuickActionClickMode,
  type QuickActionToolbarCollapse,
} from "./quickActions.js";
import { createSettingsDefaults } from "./settingsDefaults.js";
import { normalizeExtensionSettings } from "./settingsNormalization.js";
import {
  SETTINGS_SNAPSHOT_KEY,
  settingsInputFromStoredValues,
  type SettingsStorageAdapter,
} from "./settingsStorage.js";
import { EXTENSION_SETTING_KEYS, QUICK_ACTION_PIN_LIMIT } from "./settingsSchema.js";

export type QuickActionEditableField = "label" | "displayLabel" | "prompt" | "enabled" | "clickMode";

export type QuickActionMutation =
  | { kind: "update-settings"; values: Record<string, unknown> }
  | {
      kind: "edit-field";
      actionId: string;
      field: QuickActionEditableField;
      value: string | boolean | QuickActionClickMode;
      expectedValue: string | boolean | undefined;
      baselineLength: number;
    }
  | { kind: "reorder"; actionIds: string[]; expectedRevision: string }
  | { kind: "toggle-pin"; actionId: string }
  | { kind: "record-usage"; actionId: string }
  | { kind: "set-toolbar-collapse"; collapsed: boolean }
  | { kind: "add"; action: QuickAction }
  | { kind: "delete"; actionId: string; expectedDataRevision: string; confirmed: boolean }
  | { kind: "append-actions"; actions: QuickAction[]; expectedRevision: string }
  | { kind: "replace-actions"; actions: QuickAction[]; expectedDataRevision: string; confirmed: boolean }
  | { kind: "reset-all"; expectedDataRevision: string; confirmed: boolean };

export interface QuickActionSettingsState {
  quickActions: QuickAction[];
  quickActionPinnedIds: string[];
  quickActionUsage: Record<string, number>;
  quickActionToolbarCollapse: QuickActionToolbarCollapse;
  orderRevision: string;
  dataRevision: string;
}

export type QuickActionMutationResult =
  | { ok: true; state: QuickActionSettingsState }
  | { ok: false; code: string; message: string; state?: QuickActionSettingsState };

const DEFAULT_SETTINGS = createSettingsDefaults();

export function quickActionOrderRevision(actionIds: readonly string[]): string {
  return JSON.stringify(actionIds);
}

export function quickActionDataRevision(actions: readonly QuickAction[]): string {
  return JSON.stringify(actions.map(({ id, label, displayLabel, prompt, enabled, clickMode }) => [
    id, label, displayLabel ?? label, prompt, enabled, clickMode,
  ]));
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}

function requireActionList(value: unknown): Record<string, unknown>[] {
  if (!Array.isArray(value)) throw new QuickActionDataValidationError("快速鈕設定格式無效；已停止寫入。");
  if (value.length > MAX_QUICK_ACTIONS) throw new QuickActionDataValidationError("快速鈕數量超過上限；已停止寫入。");
  const ids = new Set<string>();
  const rows = value.map(candidate => {
    if (!isRecord(candidate)
      || typeof candidate.id !== "string"
      || candidate.id.length === 0
      || candidate.id.trim() !== candidate.id
      || typeof candidate.label !== "string"
      || typeof candidate.prompt !== "string"
      || typeof candidate.enabled !== "boolean"
      || (candidate.displayLabel !== undefined && typeof candidate.displayLabel !== "string")
      || (candidate.clickMode !== undefined && candidate.clickMode !== "fill" && candidate.clickMode !== "send")) {
      throw new QuickActionDataValidationError("快速鈕 ID 或欄位不完整；已保留原始資料並拒絕此次操作。");
    }
    if (ids.has(candidate.id)) throw new QuickActionDataValidationError("快速鈕 ID 重複；已保留原始資料並拒絕此次操作。");
    ids.add(candidate.id);
    return candidate;
  });
  return rows;
}

function validateNewActionLimits(actions: readonly Record<string, unknown>[]): void {
  for (const action of actions) {
    const label = action.label as string;
    const displayLabel = (action.displayLabel ?? label) as string;
    const prompt = action.prompt as string;
    if (quickActionCharacterCount(label) > MAX_QUICK_ACTION_LABEL_LENGTH
      || quickActionCharacterCount(displayLabel) > QUICK_ACTION_DISPLAY_LABEL_MAX_LENGTH
      || quickActionCharacterCount(prompt) > MAX_QUICK_ACTION_PROMPT_LENGTH) {
      throw new QuickActionDataValidationError("新快速鈕文字超過欄位長度限制；未截斷或寫入。");
    }
  }
}

function requirePinnedIds(value: unknown): string[] {
  if (!Array.isArray(value) || value.some(candidate => typeof candidate !== "string")) {
    throw new QuickActionDataValidationError("釘選資料格式無效；已保留原始資料並拒絕此次操作。");
  }
  if (value.length > QUICK_ACTION_PIN_LIMIT || new Set(value).size !== value.length) {
    throw new QuickActionDataValidationError("釘選資料重複或超過上限；已保留原始資料並拒絕此次操作。");
  }
  return [...value] as string[];
}

function requireUsage(value: unknown): Record<string, number> {
  if (!isRecord(value)) throw new QuickActionDataValidationError("使用次數資料格式無效；已保留原始資料並拒絕此次操作。");
  for (const count of Object.values(value)) {
    if (typeof count !== "number" || !Number.isSafeInteger(count) || count < 0) {
      throw new QuickActionDataValidationError("使用次數資料無效；已保留原始資料並拒絕此次操作。");
    }
  }
  return { ...value } as Record<string, number>;
}

function requireCollapse(value: unknown): QuickActionToolbarCollapse {
  if (value === undefined) return { ...DEFAULT_SETTINGS.quickActionToolbarCollapse };
  if (!isRecord(value)
    || typeof value.reply !== "boolean"
    || typeof value.composer !== "boolean") {
    throw new QuickActionDataValidationError("工具列顯示設定格式無效；已保留原始資料並拒絕此次操作。");
  }
  return {
    reply: value.reply === true,
    composer: value.composer === true,
    ...value,
  } as QuickActionToolbarCollapse;
}

function actionState(
  rawActions: readonly Record<string, unknown>[],
  pinnedIds: readonly string[],
  usage: Readonly<Record<string, number>>,
  collapse: QuickActionToolbarCollapse,
): QuickActionSettingsState {
  const actions = normalizeQuickActions(rawActions, DEFAULT_QUICK_ACTIONS) as QuickAction[];
  const ids = actions.map(action => action.id);
  return {
    quickActions: actions,
    quickActionPinnedIds: [...pinnedIds],
    quickActionUsage: { ...usage },
    quickActionToolbarCollapse: { ...collapse },
    orderRevision: quickActionOrderRevision(ids),
    dataRevision: quickActionDataRevision(actions),
  };
}

function fieldValue(action: Record<string, unknown>, field: QuickActionEditableField): unknown {
  return action[field];
}

function validateEdit(
  action: Record<string, unknown>,
  mutation: Extract<QuickActionMutation, { kind: "edit-field" }>,
  legacyClickMode: QuickActionClickMode,
): void {
  const storedValue = fieldValue(action, mutation.field);
  const effectiveValue = mutation.field === "displayLabel" && storedValue === undefined
    ? normalizeQuickActions([action], DEFAULT_QUICK_ACTIONS)[0]?.displayLabel
    : mutation.field === "clickMode" && storedValue === undefined
      ? legacyClickMode
    : storedValue;
  if (effectiveValue !== mutation.expectedValue) {
    throw new MutationConflictError("這筆快捷鈕已在其他介面更新；已保留目前內容，請重新讀取後再編輯。");
  }
  const currentLength = typeof effectiveValue === "string" ? quickActionCharacterCount(effectiveValue) : 0;
  if (mutation.baselineLength !== currentLength) {
    throw new MutationConflictError("快速鈕欄位基準已過期；已保留目前內容，請重新讀取後再編輯。");
  }
  if (mutation.field === "enabled") {
    if (typeof mutation.value !== "boolean") throw new QuickActionDataValidationError("啟用狀態無效；未寫入。");
    return;
  }
  if (typeof mutation.value !== "string") throw new QuickActionDataValidationError("欄位內容無效；未寫入。");
  const limits: Record<Exclude<QuickActionEditableField, "enabled">, number> = {
    label: MAX_QUICK_ACTION_LABEL_LENGTH,
    displayLabel: QUICK_ACTION_DISPLAY_LABEL_MAX_LENGTH,
    prompt: MAX_QUICK_ACTION_PROMPT_LENGTH,
    clickMode: Number.MAX_SAFE_INTEGER,
  };
  if (mutation.field === "clickMode" && mutation.value !== "fill" && mutation.value !== "send") {
    throw new QuickActionDataValidationError("快捷鈕操作模式無效；未寫入。");
  }
  const maxLength = Math.max(limits[mutation.field], mutation.baselineLength);
  if (quickActionCharacterCount(mutation.value) > maxLength) {
    throw new QuickActionDataValidationError(`欄位最多可輸入 ${maxLength} 個字元；未截斷或寫入內容。`);
  }
}

class MutationConflictError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "MutationConflictError";
  }
}

async function mutateOnce(storage: SettingsStorageAdapter, mutation: QuickActionMutation): Promise<QuickActionMutationResult> {
  let stored: Record<string, unknown>;
  try {
    stored = await storage.get([...EXTENSION_SETTING_KEYS, SETTINGS_SNAPSHOT_KEY]);
  } catch {
    return { ok: false, code: "STORAGE_READ_FAILED", message: "無法讀取 Extension 設定；未寫入任何資料。" };
  }

  let effective: Record<string, unknown>;
  let rawActions: Record<string, unknown>[];
  let pinnedIds: string[];
  let usage: Record<string, number>;
  let collapse: QuickActionToolbarCollapse;
  try {
    effective = settingsInputFromStoredValues(stored);
    const hasPersistedSettings = EXTENSION_SETTING_KEYS.some(key => Object.prototype.hasOwnProperty.call(effective, key));
    if (hasPersistedSettings && !Object.prototype.hasOwnProperty.call(effective, "quickActions")) {
      throw new QuickActionDataValidationError("既有設定缺少快速鈕資料；已保留原始資料並拒絕此次操作。");
    }
    rawActions = requireActionList(Object.prototype.hasOwnProperty.call(effective, "quickActions")
      ? effective.quickActions
      : DEFAULT_SETTINGS.quickActions);
    normalizeQuickActions(rawActions, DEFAULT_QUICK_ACTIONS);
    pinnedIds = requirePinnedIds(Object.prototype.hasOwnProperty.call(effective, "quickActionPinnedIds")
      ? effective.quickActionPinnedIds
      : []);
    usage = requireUsage(Object.prototype.hasOwnProperty.call(effective, "quickActionUsage")
      ? effective.quickActionUsage
      : {});
    collapse = requireCollapse(effective.quickActionToolbarCollapse);
    const actionIds = new Set(rawActions.map(action => action.id as string));
    if (pinnedIds.some(id => !actionIds.has(id)) || Object.keys(usage).some(id => !actionIds.has(id))) {
      throw new QuickActionDataValidationError("釘選或使用次數包含未知快速鈕 ID；已保留原始資料並拒絕此次操作。");
    }
  } catch (error) {
    return {
      ok: false,
      code: "INVALID_SETTINGS",
      message: error instanceof Error ? error.message : "Extension 設定驗證失敗；未寫入任何資料。",
    };
  }

  const currentState = actionState(rawActions, pinnedIds, usage, collapse);
  const byId = new Map(rawActions.map(action => [action.id as string, action] as const));
  const writeValues: Record<string, unknown> = {};

  try {
    switch (mutation.kind) {
      case "update-settings": {
        const allowedKeys = new Set([
          "performanceProfile", "safeCollapseEnabled", "retainedMessages", "collapseThreshold",
          "mutationDebounceMs", "skipWhileStreaming", "diagnosticsEnabled", "pinnedPreviewLength",
        ]);
        const entries = Object.entries(mutation.values);
        if (entries.length === 0 || entries.some(([key]) => !allowedKeys.has(key))) {
          throw new QuickActionDataValidationError("一般設定更新包含不允許的欄位；未寫入任何資料。");
        }
        const normalized = normalizeExtensionSettings({ ...effective, ...mutation.values });
        for (const [key, value] of entries) {
          if (normalized[key as keyof typeof normalized] !== value) {
            throw new QuickActionDataValidationError("一般設定值無效；未正規化或寫入其他欄位。");
          }
          writeValues[key] = value;
        }
        break;
      }
      case "edit-field": {
        const action = byId.get(mutation.actionId);
        if (!action) return { ok: false, code: "UNKNOWN_ACTION", message: "找不到這顆快速鈕；未寫入任何資料。", state: currentState };
        validateEdit(action, mutation, normalizeQuickActionClickMode(effective.quickActionClickMode));
        rawActions = rawActions.map(candidate => candidate === action
          ? { ...candidate, [mutation.field]: mutation.value }
          : candidate);
        writeValues.quickActions = rawActions;
        break;
      }
      case "reorder": {
        const currentIds = rawActions.map(action => action.id as string);
        if (mutation.expectedRevision !== quickActionOrderRevision(currentIds)) {
          return { ok: false, code: "STALE_ORDER", message: "快捷鈕順序已在其他介面更新；已保留最新順序。", state: currentState };
        }
        if (mutation.actionIds.length !== currentIds.length
          || new Set(mutation.actionIds).size !== currentIds.length
          || mutation.actionIds.some(id => !byId.has(id))) {
          return { ok: false, code: "INVALID_ORDER", message: "排序清單與目前快捷鈕不一致；已保留原順序。", state: currentState };
        }
        rawActions = mutation.actionIds.map(id => byId.get(id)!);
        writeValues.quickActions = rawActions;
        break;
      }
      case "toggle-pin": {
        const action = byId.get(mutation.actionId);
        if (!action || action.enabled !== true || typeof action.label !== "string" || !action.label.trim()
          || typeof action.prompt !== "string" || !action.prompt.trim()) {
          return { ok: false, code: "UNKNOWN_ACTION", message: "只有可用的啟用快捷鈕能釘選；未寫入。", state: currentState };
        }
        const index = pinnedIds.indexOf(mutation.actionId);
        if (index >= 0) pinnedIds.splice(index, 1);
        else {
          if (pinnedIds.length >= QUICK_ACTION_PIN_LIMIT) {
            return { ok: false, code: "PIN_LIMIT", message: "最多可釘選五顆快速鈕；未寫入。", state: currentState };
          }
          pinnedIds.push(mutation.actionId);
        }
        writeValues.quickActionPinnedIds = pinnedIds;
        break;
      }
      case "record-usage": {
        if (!byId.has(mutation.actionId)) return { ok: false, code: "UNKNOWN_ACTION", message: "找不到這顆快速鈕；未寫入使用次數。", state: currentState };
        const count = usage[mutation.actionId] ?? 0;
        usage = { ...usage, [mutation.actionId]: count >= Number.MAX_SAFE_INTEGER ? count : count + 1 };
        writeValues.quickActionUsage = usage;
        break;
      }
      case "set-toolbar-collapse": {
        collapse = { ...collapse, composer: mutation.collapsed };
        writeValues.quickActionToolbarCollapse = collapse;
        break;
      }
      case "add": {
        if (byId.has(mutation.action.id)) return { ok: false, code: "DUPLICATE_ID", message: "新快速鈕 ID 已存在；未寫入。", state: currentState };
        if (rawActions.length >= MAX_QUICK_ACTIONS) return { ok: false, code: "ACTION_LIMIT", message: "快速鈕已達數量上限；未寫入。", state: currentState };
        const added = requireActionList([mutation.action])[0];
        if (!added) throw new QuickActionDataValidationError("新增快速鈕資料不完整；未寫入。");
        validateNewActionLimits([added]);
        rawActions = [...rawActions, added];
        writeValues.quickActions = rawActions;
        break;
      }
      case "delete": {
        if (!mutation.confirmed) return { ok: false, code: "CONFIRMATION_REQUIRED", message: "刪除操作未確認；未寫入。", state: currentState };
        if (mutation.expectedDataRevision !== currentState.dataRevision) {
          return { ok: false, code: "STALE_DATA", message: "快捷鈕資料已更新；已保留最新範本。請重新確認刪除。", state: currentState };
        }
        if (!byId.has(mutation.actionId)) return { ok: false, code: "UNKNOWN_ACTION", message: "找不到要刪除的快速鈕；未寫入。", state: currentState };
        rawActions = rawActions.filter(action => action.id !== mutation.actionId);
        pinnedIds = pinnedIds.filter(id => id !== mutation.actionId);
        delete usage[mutation.actionId];
        writeValues.quickActions = rawActions;
        writeValues.quickActionPinnedIds = pinnedIds;
        writeValues.quickActionUsage = usage;
        break;
      }
      case "append-actions": {
        const currentIds = rawActions.map(action => action.id as string);
        if (mutation.expectedRevision !== quickActionOrderRevision(currentIds)) {
          return { ok: false, code: "STALE_ORDER", message: "範本資料已更新；已保留最新內容。", state: currentState };
        }
        const additions = requireActionList(mutation.actions);
        const combined = new Set(currentIds);
        if (additions.some(action => combined.has(action.id as string))) {
          return { ok: false, code: "DUPLICATE_ID", message: "新增範本包含既有 ID；已保留原始範本。", state: currentState };
        }
        if (rawActions.length + additions.length > MAX_QUICK_ACTIONS) {
          return { ok: false, code: "ACTION_LIMIT", message: "套用範本會超過快速鈕數量上限；未寫入。", state: currentState };
        }
        validateNewActionLimits(additions);
        rawActions = [...rawActions, ...additions];
        writeValues.quickActions = rawActions;
        break;
      }
      case "replace-actions": {
        if (!mutation.confirmed) return { ok: false, code: "CONFIRMATION_REQUIRED", message: "取代範本操作未確認；未寫入。", state: currentState };
        if (mutation.expectedDataRevision !== currentState.dataRevision) {
          return { ok: false, code: "STALE_DATA", message: "快速鈕內容已更新；已保留最新範本。請重新確認取代。", state: currentState };
        }
        rawActions = requireActionList(mutation.actions);
        validateNewActionLimits(rawActions);
        pinnedIds = pinnedIds.filter(id => rawActions.some(action => action.id === id));
        usage = Object.fromEntries(Object.entries(usage).filter(([id]) => rawActions.some(action => action.id === id)));
        writeValues.quickActions = rawActions;
        writeValues.quickActionPinnedIds = pinnedIds;
        writeValues.quickActionUsage = usage;
        break;
      }
      case "reset-all": {
        if (!mutation.confirmed) return { ok: false, code: "CONFIRMATION_REQUIRED", message: "重設操作未確認；未寫入。", state: currentState };
        if (mutation.expectedDataRevision !== currentState.dataRevision) {
          return { ok: false, code: "STALE_DATA", message: "快速鈕資料已更新；已保留最新設定。請重新確認重設。", state: currentState };
        }
        const defaults = createSettingsDefaults();
        for (const key of EXTENSION_SETTING_KEYS) writeValues[key] = defaults[key];
        rawActions = defaults.quickActions.map(action => ({ ...action }));
        pinnedIds = defaults.quickActionPinnedIds;
        usage = defaults.quickActionUsage;
        collapse = defaults.quickActionToolbarCollapse;
        break;
      }
    }
  } catch (error) {
    return {
      ok: false,
      code: error instanceof MutationConflictError ? "EDIT_CONFLICT" : "INVALID_MUTATION",
      message: error instanceof Error ? error.message : "快捷鈕更新失敗；原始資料已保留。",
      state: currentState,
    };
  }

  const snapshotValue = stored[SETTINGS_SNAPSHOT_KEY];
  // A genuinely empty store is distinct from a read/validation failure. On
  // its first explicit user mutation, seed a complete snapshot so a pin or
  // general-setting update cannot make a later read look like a corrupt
  // partial installation. Existing raw values (especially quickActions) take
  // precedence over defaults and are never normalized into the snapshot.
  const snapshot: Record<string, unknown> = {
    ...DEFAULT_SETTINGS,
    ...(isRecord(snapshotValue) ? snapshotValue : {}),
    ...effective,
  };
  Object.assign(snapshot, writeValues);
  try {
    await storage.set({ ...writeValues, [SETTINGS_SNAPSHOT_KEY]: snapshot });
  } catch {
    return { ok: false, code: "STORAGE_WRITE_FAILED", message: "儲存失敗；請重新讀取設定確認內容，未自動重試。", state: currentState };
  }

  return {
    ok: true,
    state: actionState(rawActions, pinnedIds, usage, collapse),
  };
}

export function createSerializedQuickActionMutationProcessor(storage: SettingsStorageAdapter) {
  let queue: Promise<void> = Promise.resolve();
  return (mutation: QuickActionMutation): Promise<QuickActionMutationResult> => {
    const pending = queue.then(() => mutateOnce(storage, mutation));
    queue = pending.then(() => undefined, () => undefined);
    return pending;
  };
}

export function isQuickActionMutation(value: unknown): value is QuickActionMutation {
  if (!isRecord(value) || typeof value.kind !== "string") return false;
  switch (value.kind) {
    case "update-settings":
      return isRecord(value.values);
    case "edit-field":
      return typeof value.actionId === "string"
        && ["label", "displayLabel", "prompt", "enabled", "clickMode"].includes(String(value.field))
        && (typeof value.value === "string" || typeof value.value === "boolean")
        && Number.isSafeInteger(value.baselineLength)
        && (typeof value.expectedValue === "string" || typeof value.expectedValue === "boolean" || value.expectedValue === undefined);
    case "reorder":
      return Array.isArray(value.actionIds) && value.actionIds.every(id => typeof id === "string") && typeof value.expectedRevision === "string";
    case "toggle-pin":
    case "record-usage":
      return typeof value.actionId === "string";
    case "set-toolbar-collapse":
      return typeof value.collapsed === "boolean";
    case "add":
      return isRecord(value.action);
    case "delete":
      return typeof value.actionId === "string" && typeof value.expectedDataRevision === "string" && typeof value.confirmed === "boolean";
    case "append-actions":
      return Array.isArray(value.actions) && typeof value.expectedRevision === "string";
    case "replace-actions":
      return Array.isArray(value.actions) && typeof value.expectedDataRevision === "string" && typeof value.confirmed === "boolean";
    case "reset-all":
      return typeof value.expectedDataRevision === "string" && typeof value.confirmed === "boolean";
    default:
      return false;
  }
}

export async function sendQuickActionMutation(mutation: QuickActionMutation): Promise<QuickActionMutationResult> {
  if (typeof chrome === "undefined" || !chrome.runtime?.sendMessage) {
    return { ok: false, code: "RUNTIME_UNAVAILABLE", message: "快捷鈕儲存服務目前無法使用；未寫入。" };
  }
  try {
    const response = await chrome.runtime.sendMessage({ type: "QUICK_ACTION_MUTATION", mutation });
    if (response && typeof response === "object" && (response as { type?: unknown }).type === "QUICK_ACTION_MUTATION_RESULT") {
      return response as QuickActionMutationResult;
    }
  } catch {
    return { ok: false, code: "RUNTIME_UNAVAILABLE", message: "快捷鈕儲存服務無回應；未自動重試。" };
  }
  return { ok: false, code: "INVALID_RESPONSE", message: "快捷鈕儲存服務回應無效；未寫入。" };
}

export function createQuickAction(action?: Partial<QuickAction>): QuickAction {
  const id = createQuickActionId();
  return {
    id,
    label: action?.label ?? "新快速鈕",
    displayLabel: action?.displayLabel ?? "新快速鈕",
    prompt: action?.prompt ?? "",
    enabled: action?.enabled ?? false,
    clickMode: action?.clickMode ?? "fill",
  };
}
