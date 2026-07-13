import { EXTENSION_SETTING_KEYS, type ExtensionSettings } from "./settingsSchema.js";
import { createSettingsDefaults } from "./settingsDefaults.js";
import { normalizeExtensionSettings } from "./settingsNormalization.js";

export interface SettingsStorageAdapter {
  get(keys: readonly string[]): Promise<Record<string, unknown>>;
  set(values: Record<string, unknown>): Promise<void>;
  remove(keys: readonly string[]): Promise<void>;
}

export function createChromeLocalSettingsStorage(): SettingsStorageAdapter | null {
  if (typeof chrome === "undefined" || !chrome.storage?.local) return null;
  return {
    get: async keys => await chrome.storage.local.get([...keys]) as Record<string, unknown>,
    set: async values => { await chrome.storage.local.set(values); },
    remove: async keys => { await chrome.storage.local.remove([...keys]); },
  };
}

export async function loadSharedSettings(
  storage: SettingsStorageAdapter | null,
  defaults: ExtensionSettings = createSettingsDefaults(),
): Promise<ExtensionSettings> {
  if (!storage) return normalizeExtensionSettings({}, defaults);
  try {
    return normalizeExtensionSettings(await storage.get(EXTENSION_SETTING_KEYS), defaults);
  } catch {
    return normalizeExtensionSettings({}, defaults);
  }
}

export async function saveSharedSettings(
  storage: SettingsStorageAdapter | null,
  values: Record<string, unknown>,
): Promise<void> {
  if (storage) await storage.set(values);
}
