import { EXTENSION_SETTING_KEYS, type ExtensionSettings } from "./settingsSchema.js";
import { createSettingsDefaults } from "./settingsDefaults.js";
import { normalizeExtensionSettings } from "./settingsNormalization.js";

/**
 * A versioned settings snapshot keeps the complete user-owned settings shape
 * together while the individual keys remain available for backwards
 * compatibility with older extension builds.
 */
export const SETTINGS_SNAPSHOT_KEY = "planloopSettingsSnapshotV1";

export interface SettingsStorageAdapter {
  get(keys: readonly string[] | null): Promise<Record<string, unknown>>;
  set(values: Record<string, unknown>): Promise<void>;
  remove(keys: readonly string[]): Promise<void>;
}

export function createChromeLocalSettingsStorage(): SettingsStorageAdapter | null {
  if (typeof chrome === "undefined" || !chrome.storage?.local) return null;
  return {
    get: async keys => await chrome.storage.local.get(keys === null ? null : [...keys]) as Record<string, unknown>,
    set: async values => { await chrome.storage.local.set(values); },
    remove: async keys => { await chrome.storage.local.remove([...keys]); },
  };
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}

export function settingsInputFromStoredValues(stored: Record<string, unknown>): Record<string, unknown> {
  const rawSnapshot = stored[SETTINGS_SNAPSHOT_KEY];
  if (rawSnapshot !== undefined && !isRecord(rawSnapshot)) {
    throw new Error("設定快照格式無效；已停止儲存以保留原始資料。");
  }
  const snapshot = isRecord(rawSnapshot) ? rawSnapshot : undefined;
  if (!snapshot) return stored;

  // Individual keys are the compatibility layer and take precedence when an
  // older build has already written one of them after the snapshot was made.
  const merged = { ...snapshot, ...stored };
  delete merged[SETTINGS_SNAPSHOT_KEY];
  return merged;
}

export async function readStoredSettings(
  storage: SettingsStorageAdapter,
): Promise<Record<string, unknown>> {
  return settingsInputFromStoredValues(await storage.get([...EXTENSION_SETTING_KEYS, SETTINGS_SNAPSHOT_KEY]));
}

export type SettingsLoadResult =
  | { status: "ready"; settings: ExtensionSettings }
  | { status: "missing"; settings: ExtensionSettings }
  | { status: "read_error"; error: Error }
  | { status: "invalid_data"; error: Error };

export async function loadSharedSettingsResult(
  storage: SettingsStorageAdapter | null,
  defaults: ExtensionSettings = createSettingsDefaults(),
): Promise<SettingsLoadResult> {
  if (!storage) return { status: "read_error", error: new Error("設定儲存空間目前無法使用；已停用設定寫入。") };
  let stored: Record<string, unknown>;
  try {
    stored = await storage.get([...EXTENSION_SETTING_KEYS, SETTINGS_SNAPSHOT_KEY]);
  } catch {
    return { status: "read_error", error: new Error("無法讀取 Extension 設定；已停用設定寫入。") };
  }

  let values: Record<string, unknown>;
  try {
    values = settingsInputFromStoredValues(stored);
    const hasPersistedSettings = EXTENSION_SETTING_KEYS.some(key => Object.prototype.hasOwnProperty.call(values, key));
    if (hasPersistedSettings && !Object.prototype.hasOwnProperty.call(values, "quickActions")) {
      throw new Error("既有設定缺少快速鈕資料；已保留原始資料並停用寫入。");
    }
    const settings = normalizeExtensionSettings(values, defaults);
    return hasPersistedSettings
      ? { status: "ready", settings }
      : { status: "missing", settings };
  } catch {
    return { status: "invalid_data", error: new Error("Extension 設定資料驗證失敗；已保留原始資料並停用寫入。") };
  }
}

/** Reads every key without normalization; use only for a private local backup. */
export async function readRawExtensionStorage(storage: SettingsStorageAdapter): Promise<Record<string, unknown>> {
  return storage.get(null);
}

export async function loadSharedSettings(
  storage: SettingsStorageAdapter | null,
  defaults: ExtensionSettings = createSettingsDefaults(),
): Promise<ExtensionSettings> {
  const result = await loadSharedSettingsResult(storage, defaults);
  if (result.status === "ready" || result.status === "missing") return result.settings;
  throw result.error;
}
