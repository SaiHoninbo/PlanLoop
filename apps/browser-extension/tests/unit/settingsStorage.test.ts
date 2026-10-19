import { describe, expect, it } from "vitest";
import {
  loadSharedSettings,
  loadSharedSettingsResult,
  readRawExtensionStorage,
  SETTINGS_SNAPSHOT_KEY,
  type SettingsStorageAdapter,
} from "../../src/shared/settingsStorage.js";

class MemorySettingsStorage implements SettingsStorageAdapter {
  readonly values: Record<string, unknown> = {};
  failRead = false;
  reads: (readonly string[] | null)[] = [];

  async get(keys: readonly string[] | null): Promise<Record<string, unknown>> {
    if (this.failRead) throw new Error("storage unavailable");
    this.reads.push(keys);
    if (keys === null) return structuredClone(this.values);
    return Object.fromEntries(keys.filter(key => key in this.values).map(key => [key, this.values[key]]));
  }

  async set(values: Record<string, unknown>): Promise<void> {
    Object.assign(this.values, structuredClone(values));
  }

  async remove(keys: readonly string[]): Promise<void> {
    for (const key of keys) delete this.values[key];
  }
}

describe("settings storage", () => {
  it("distinguishes empty storage from read failures", async () => {
    const storage = new MemorySettingsStorage();
    await expect(loadSharedSettingsResult(storage)).resolves.toMatchObject({ status: "missing" });
    storage.failRead = true;
    await expect(loadSharedSettingsResult(storage)).resolves.toMatchObject({ status: "read_error" });
    await expect(loadSharedSettings(storage)).rejects.toThrow(/無法讀取/u);
  });

  it("fails closed on malformed persisted action records", async () => {
    const storage = new MemorySettingsStorage();
    storage.values.quickActions = [{ label: "缺少 ID", prompt: "保留", enabled: true }];
    await expect(loadSharedSettingsResult(storage)).resolves.toMatchObject({ status: "invalid_data" });
    await expect(loadSharedSettings(storage)).rejects.toThrow(/驗證失敗/u);
  });

  it("does not treat a partial saved settings record as an empty first install", async () => {
    const storage = new MemorySettingsStorage();
    storage.values.diagnosticsEnabled = true;
    await expect(loadSharedSettingsResult(storage)).resolves.toMatchObject({ status: "invalid_data" });
  });

  it("reads the entire raw Extension storage without normalizing or omitting unrelated keys", async () => {
    const storage = new MemorySettingsStorage();
    const prompt = ` ${String.fromCharCode(13, 10)}原始提示詞  `;
    storage.values.quickActions = [{ id: "legacy", label: " 名稱 ", prompt, enabled: true, clickMode: "fill" }];
    storage.values.privateUnrelatedSetting = { preserved: true };

    const raw = await readRawExtensionStorage(storage);
    expect(storage.reads.at(-1)).toBeNull();
    expect(raw.quickActions).toEqual(storage.values.quickActions);
    expect((raw.quickActions as Array<{ prompt: string }>)[0]!.prompt).toBe(prompt);
    expect(raw.privateUnrelatedSetting).toEqual({ preserved: true });
  });

  it("uses a versioned snapshot to recover a missing legacy individual key", async () => {
    const storage = new MemorySettingsStorage();
    storage.values.quickActions = [{ id: "snapshot-action", label: "快照", prompt: "保留", enabled: true }];
    storage.values[SETTINGS_SNAPSHOT_KEY] = {
      quickActions: storage.values.quickActions,
      quickActionPinnedIds: [],
      quickActionUsage: {},
    };
    delete storage.values.quickActions;

    await expect(loadSharedSettings(storage)).resolves.toMatchObject({
      quickActions: [{ id: "snapshot-action", label: "快照", prompt: "保留" }],
    });
  });
});
