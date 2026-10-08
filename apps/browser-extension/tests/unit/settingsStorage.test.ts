import { describe, expect, it } from "vitest";
import {
  loadSharedSettings,
  saveSharedSettings,
  SETTINGS_SNAPSHOT_KEY,
  type SettingsStorageAdapter,
} from "../../src/shared/settingsStorage.js";

class MemorySettingsStorage implements SettingsStorageAdapter {
  readonly values: Record<string, unknown> = {};

  async get(keys: readonly string[]): Promise<Record<string, unknown>> {
    return Object.fromEntries(keys.filter(key => key in this.values).map(key => [key, this.values[key]]));
  }

  async set(values: Record<string, unknown>): Promise<void> {
    Object.assign(this.values, values);
  }

  async remove(keys: readonly string[]): Promise<void> {
    for (const key of keys) delete this.values[key];
  }
}

describe("settings storage", () => {
  it("keeps legacy individual settings when upgrading from a pre-snapshot build", async () => {
    const storage = new MemorySettingsStorage();
    storage.values.quickActions = [{
      id: "legacy-custom",
      label: "舊版自訂",
      prompt: "更新後仍要保留",
      enabled: true,
      clickMode: "fill",
    }];

    await expect(loadSharedSettings(storage)).resolves.toMatchObject({
      quickActions: [{
        id: "legacy-custom",
        label: "舊版自訂",
        prompt: "更新後仍要保留",
      }],
    });
  });

  it("migrates the toolbar label in legacy settings while retaining pins and usage", async () => {
    const storage = new MemorySettingsStorage();
    storage.values.quickActions = [{
      id: "custom-effect",
      label: "這改動的效果是？",
      prompt: "原提示詞不可變更",
      enabled: true,
      clickMode: "fill",
    }];
    storage.values.quickActionPinnedIds = ["custom-effect"];
    storage.values.quickActionUsage = { "custom-effect": 9 };

    const loaded = await loadSharedSettings(storage);
    expect(loaded.quickActions).toEqual([{
      id: "custom-effect",
      label: "這改動的效果是？",
      displayLabel: "改動效果",
      prompt: "原提示詞不可變更",
      enabled: true,
      clickMode: "fill",
    }]);
    expect(loaded.quickActionPinnedIds).toEqual(["custom-effect"]);
    expect(loaded.quickActionUsage).toEqual({ "custom-effect": 9 });

    await saveSharedSettings(storage, { diagnosticsEnabled: true });
    expect(storage.values[SETTINGS_SNAPSHOT_KEY]).toMatchObject({
      quickActions: [{ id: "custom-effect", displayLabel: "改動效果", prompt: "原提示詞不可變更" }],
      quickActionPinnedIds: ["custom-effect"],
      quickActionUsage: { "custom-effect": 9 },
    });
  });

  it("round-trips custom quick actions through the versioned snapshot", async () => {
    const storage = new MemorySettingsStorage();
    const quickActions = [{
      id: "custom-repo",
      label: "Repo 狀態",
      prompt: "請整理目前 repo 狀態",
      enabled: true,
      clickMode: "fill" as const,
    }];

    await saveSharedSettings(storage, { quickActions });

    expect(storage.values[SETTINGS_SNAPSHOT_KEY]).toMatchObject({ quickActions });
    await expect(loadSharedSettings(storage)).resolves.toMatchObject({ quickActions });
  });

  it("persists quick-action pins and usage beside the original action definitions", async () => {
    const storage = new MemorySettingsStorage();
    const quickActions = [{
      id: "custom-repo",
      label: "Repo 狀態",
      prompt: "請整理目前 repo 狀態",
      enabled: true,
      clickMode: "fill" as const,
    }];

    await saveSharedSettings(storage, {
      quickActions,
      quickActionPinnedIds: ["custom-repo"],
      quickActionUsage: { "custom-repo": 7 },
    });

    expect(storage.values.quickActions).toEqual(quickActions.map(action => ({ ...action, displayLabel: action.label })));
    expect(storage.values.quickActionPinnedIds).toEqual(["custom-repo"]);
    expect(storage.values.quickActionUsage).toEqual({ "custom-repo": 7 });
    await expect(loadSharedSettings(storage)).resolves.toMatchObject({
      quickActions,
      quickActionPinnedIds: ["custom-repo"],
      quickActionUsage: { "custom-repo": 7 },
    });
  });

  it("uses the snapshot to recover a setting missing from legacy individual keys", async () => {
    const storage = new MemorySettingsStorage();
    await saveSharedSettings(storage, {
      quickActions: [{
        id: "custom",
        label: "自訂",
        prompt: "保留這個設定",
        enabled: true,
        clickMode: "fill" as const,
      }],
    });
    delete storage.values.quickActions;

    await expect(loadSharedSettings(storage)).resolves.toMatchObject({
      quickActions: [{ id: "custom", label: "自訂", prompt: "保留這個設定" }],
    });
  });

  it("merges partial writes instead of replacing unrelated user settings", async () => {
    const storage = new MemorySettingsStorage();
    await saveSharedSettings(storage, {
      quickActions: [{
        id: "custom",
        label: "自訂",
        prompt: "保留",
        enabled: true,
        clickMode: "fill" as const,
      }],
      retainedMessages: 42,
    });

    await saveSharedSettings(storage, { diagnosticsEnabled: true });
    await expect(loadSharedSettings(storage)).resolves.toMatchObject({
      quickActions: [{ id: "custom" }],
      retainedMessages: 42,
      diagnosticsEnabled: true,
    });
  });

  it("round-trips the legacy reply collapse value while updating composer collapse", async () => {
    const storage = new MemorySettingsStorage();
    await saveSharedSettings(storage, {
      quickActionToolbarCollapse: { reply: true, composer: false },
    });

    // Side Panel writes the complete compatibility object returned by its
    // controller. The obsolete reply value must survive that write unchanged.
    await saveSharedSettings(storage, {
      quickActionToolbarCollapse: { reply: true, composer: true },
    });

    await expect(loadSharedSettings(storage)).resolves.toMatchObject({
      quickActionToolbarCollapse: { reply: true, composer: true },
    });
  });
});
