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

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}

function settingsInputFromStoredValues(stored: Record<string, unknown>): Record<string, unknown> {
  const snapshot = isRecord(stored[SETTINGS_SNAPSHOT_KEY]) ? stored[SETTINGS_SNAPSHOT_KEY] : undefined;
  if (!snapshot) return stored;

  // Individual keys are the compatibility layer and take precedence when an
  // older build has already written one of them after the snapshot was made.
  const merged = { ...snapshot, ...stored };
  delete merged[SETTINGS_SNAPSHOT_KEY];
  return merged;
}

function persistedSettingsValues(settings: ExtensionSettings): Record<string, unknown> {
  return Object.fromEntries(
    EXTENSION_SETTING_KEYS.map(key => [key, settings[key]]),
  );
}

async function readStoredSettings(
  storage: SettingsStorageAdapter,
): Promise<Record<string, unknown>> {
  return settingsInputFromStoredValues(await storage.get([...EXTENSION_SETTING_KEYS, SETTINGS_SNAPSHOT_KEY]));
}

export async function loadSharedSettings(
  storage: SettingsStorageAdapter | null,
  defaults: ExtensionSettings = createSettingsDefaults(),
): Promise<ExtensionSettings> {
  if (!storage) return normalizeExtensionSettings({}, defaults);
  try {
    return normalizeExtensionSettings(await readStoredSettings(storage), defaults);
  } catch {
    return normalizeExtensionSettings({}, defaults);
  }
}

export async function saveSharedSettings(
  storage: SettingsStorageAdapter | null,
  values: Record<string, unknown>,
): Promise<void> {
  if (!storage) return;

  // Merge with the current persisted state so the snapshot is complete, but
  // write only the caller's individual keys. Separate content and Side Panel
  // runtimes can save concurrently; partial writes keep those updates from
  // clobbering one another while the snapshot remains a recovery source.
  const current = normalizeExtensionSettings(await readStoredSettings(storage));
  const next = normalizeExtensionSettings({ ...current, ...values }, current);
  const persisted = persistedSettingsValues(next);
  await storage.set({
    ...Object.fromEntries(
      Object.keys(values)
        .filter(key => (EXTENSION_SETTING_KEYS as readonly string[]).includes(key))
        .map(key => [key, persisted[key]]),
    ),
    [SETTINGS_SNAPSHOT_KEY]: persisted,
  });
}
