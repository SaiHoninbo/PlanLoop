import { describe, expect, it } from "vitest";
import {
  createSerializedQuickActionMutationProcessor,
  quickActionOrderRevision,
  type QuickActionMutation,
} from "../../src/shared/quickActionMutations.js";
import {
  loadSharedSettingsResult,
  SETTINGS_SNAPSHOT_KEY,
  type SettingsStorageAdapter,
} from "../../src/shared/settingsStorage.js";

class MemorySettingsStorage implements SettingsStorageAdapter {
  readonly values: Record<string, unknown> = {};
  readonly writes: Record<string, unknown>[] = [];

  async get(keys: readonly string[] | null): Promise<Record<string, unknown>> {
    const copy = structuredClone(this.values);
    if (keys === null) return copy;
    return Object.fromEntries(keys.filter(key => key in copy).map(key => [key, copy[key]]));
  }

  async set(values: Record<string, unknown>): Promise<void> {
    this.writes.push(structuredClone(values));
    Object.assign(this.values, structuredClone(values));
  }

  async remove(keys: readonly string[]): Promise<void> {
    for (const key of keys) delete this.values[key];
  }
}

function seedStorage(): MemorySettingsStorage {
  const storage = new MemorySettingsStorage();
  storage.values.quickActions = [
    { id: "a", label: " 名稱 A ", prompt: ` ${String.fromCharCode(13, 10)}原始範本 A  `, enabled: true, clickMode: "fill", untouched: { marker: 1 } },
    { id: "b", label: "名稱 B", prompt: `B${String.fromCharCode(13, 10)}保留`, enabled: false, clickMode: "send" },
  ];
  storage.values.quickActionPinnedIds = ["b"];
  storage.values.quickActionUsage = { a: 4, b: 9 };
  storage.values.quickActionToolbarCollapse = { reply: true, composer: false };
  storage.values.diagnosticsEnabled = false;
  return storage;
}

function actionRecords(storage: MemorySettingsStorage): Array<Record<string, unknown>> {
  return storage.values.quickActions as Array<Record<string, unknown>>;
}

describe("serialized Quick Action mutations", () => {
  it("edits by stable ID without normalizing the prompt or replacing unknown record fields", async () => {
    const storage = seedStorage();
    const promptBefore = actionRecords(storage)[0]!.prompt;
    const processor = createSerializedQuickActionMutationProcessor(storage);

    const result = await processor({
      kind: "edit-field",
      actionId: "a",
      field: "label",
      value: "新名稱",
      expectedValue: " 名稱 A ",
      baselineLength: 6,
    });

    expect(result.ok).toBe(true);
    expect(actionRecords(storage)[0]).toMatchObject({ label: "新名稱", prompt: promptBefore, untouched: { marker: 1 } });
    expect(storage.writes).toHaveLength(1);
    expect(storage.writes[0]).toHaveProperty("quickActions");
    expect(storage.writes[0]).toHaveProperty(SETTINGS_SNAPSHOT_KEY);
    expect((storage.values[SETTINGS_SNAPSHOT_KEY] as Record<string, unknown>).quickActions).toEqual(storage.values.quickActions);
  });

  it("reorders the canonical array while preserving pins, usage, prompts, and disabled actions", async () => {
    const storage = seedStorage();
    const promptsBefore = actionRecords(storage).map(action => action.prompt);
    const processor = createSerializedQuickActionMutationProcessor(storage);

    const result = await processor({
      kind: "reorder",
      actionIds: ["b", "a"],
      expectedRevision: quickActionOrderRevision(["a", "b"]),
    });

    expect(result.ok).toBe(true);
    expect(actionRecords(storage).map(action => action.id)).toEqual(["b", "a"]);
    expect(actionRecords(storage).map(action => action.prompt)).toEqual([...promptsBefore].reverse());
    expect(storage.values.quickActionPinnedIds).toEqual(["b"]);
    expect(storage.values.quickActionUsage).toEqual({ a: 4, b: 9 });
    expect(storage.writes).toHaveLength(1);
  });

  it("rejects a stale or incomplete order without writing", async () => {
    const storage = seedStorage();
    const processor = createSerializedQuickActionMutationProcessor(storage);
    const stale = await processor({ kind: "reorder", actionIds: ["b", "a"], expectedRevision: "stale" });
    const incomplete = await processor({ kind: "reorder", actionIds: ["a"], expectedRevision: quickActionOrderRevision(["a", "b"]) });

    expect(stale).toMatchObject({ ok: false, code: "STALE_ORDER" });
    expect(incomplete).toMatchObject({ ok: false, code: "INVALID_ORDER" });
    expect(storage.writes).toHaveLength(0);
    expect(actionRecords(storage).map(action => action.id)).toEqual(["a", "b"]);
  });

  it("rejects a field edit based on a stale value even when the character count matches", async () => {
    const storage = seedStorage();
    const actions = actionRecords(storage);
    actions[0] = { ...actions[0]!, label: " 別名 A " };
    const result = await createSerializedQuickActionMutationProcessor(storage)({
      kind: "edit-field",
      actionId: "a",
      field: "label",
      value: "本地尚未確認",
      expectedValue: " 名稱 A ",
      baselineLength: 6,
    });

    expect(result).toMatchObject({ ok: false, code: "EDIT_CONFLICT" });
    expect(actionRecords(storage)[0]!.label).toBe(" 別名 A ");
    expect(storage.writes).toHaveLength(0);
  });

  it("rejects missing and duplicate existing IDs without repairing them", async () => {
    for (const brokenActions of [
      [{ label: "欠 ID", prompt: "不覆蓋", enabled: true }],
      [
        { id: "duplicate", label: "第一筆", prompt: "保留一", enabled: true },
        { id: "duplicate", label: "第二筆", prompt: "保留二", enabled: true },
      ],
    ]) {
      const storage = seedStorage();
      storage.values.quickActions = brokenActions;
      const before = structuredClone(storage.values.quickActions);
      const result = await createSerializedQuickActionMutationProcessor(storage)({ kind: "record-usage", actionId: "a" });
      expect(result.ok).toBe(false);
      expect(storage.values.quickActions).toEqual(before);
      expect(storage.writes).toHaveLength(0);
    }
  });

  it("rejects incomplete persisted settings instead of repopulating default templates", async () => {
    const storage = new MemorySettingsStorage();
    storage.values.diagnosticsEnabled = true;
    const result = await createSerializedQuickActionMutationProcessor(storage)({ kind: "update-settings", values: { retainedMessages: 50 } });

    expect(result.ok).toBe(false);
    expect(storage.values).toEqual({ diagnosticsEnabled: true });
    expect(storage.writes).toHaveLength(0);
  });

  it("seeds a complete settings snapshot on the first explicit mutation of an empty store", async () => {
    const storage = new MemorySettingsStorage();
    const result = await createSerializedQuickActionMutationProcessor(storage)({
      kind: "update-settings",
      values: { diagnosticsEnabled: true },
    });

    expect(result.ok).toBe(true);
    const snapshot = storage.values[SETTINGS_SNAPSHOT_KEY] as Record<string, unknown>;
    expect(snapshot.quickActions).toBeInstanceOf(Array);
    expect(snapshot.diagnosticsEnabled).toBe(true);
    const loaded = await loadSharedSettingsResult(storage);
    expect(loaded.status).toBe("ready");
    if (loaded.status === "ready") expect(loaded.settings.quickActions.length).toBeGreaterThan(0);
  });

  it("serializes field edits and reorder intents, and rereads data after processor restart", async () => {
    const storage = seedStorage();
    const processor = createSerializedQuickActionMutationProcessor(storage);
    const promptBefore = actionRecords(storage)[0]!.prompt;
    const fieldEdit: QuickActionMutation = {
      kind: "edit-field",
      actionId: "a",
      field: "displayLabel",
      value: "新版短標籤",
      expectedValue: " 名稱 A ",
      baselineLength: 6,
    };
    const reorder: QuickActionMutation = {
      kind: "reorder",
      actionIds: ["b", "a"],
      expectedRevision: quickActionOrderRevision(["a", "b"]),
    };
    const [edited, reordered] = await Promise.all([processor(fieldEdit), processor(reorder)]);

    expect(edited.ok).toBe(true);
    expect(reordered.ok).toBe(true);
    expect(actionRecords(storage).map(action => action.id)).toEqual(["b", "a"]);
    expect(actionRecords(storage)[1]).toMatchObject({ displayLabel: "新版短標籤", prompt: promptBefore });

    // A restarted service worker gets a fresh queue, but each operation reads
    // the persistent latest values before merging its own intent.
    const restartedProcessor = createSerializedQuickActionMutationProcessor(storage);
    const used = await restartedProcessor({ kind: "record-usage", actionId: "b" });
    expect(used.ok).toBe(true);
    expect(actionRecords(storage).map(action => action.id)).toEqual(["b", "a"]);
    expect(storage.values.quickActionUsage).toEqual({ a: 4, b: 10 });
    expect(actionRecords(storage)[1]!.prompt).toBe(promptBefore);
  });

  it("uses the same writer for unrelated settings so snapshots cannot overwrite quick-action data", async () => {
    const storage = seedStorage();
    const originalActions = structuredClone(storage.values.quickActions);
    const processor = createSerializedQuickActionMutationProcessor(storage);
    const result = await processor({ kind: "update-settings", values: { diagnosticsEnabled: true } });

    expect(result.ok).toBe(true);
    expect(storage.values.diagnosticsEnabled).toBe(true);
    expect(storage.values.quickActions).toEqual(originalActions);
    expect((storage.values[SETTINGS_SNAPSHOT_KEY] as Record<string, unknown>).quickActions).toEqual(originalActions);
    expect(storage.writes).toHaveLength(1);
  });

  it("keeps confirmed destructive operations behind explicit confirmation", async () => {
    const storage = seedStorage();
    const processor = createSerializedQuickActionMutationProcessor(storage);
    const result = await processor({
      kind: "delete",
      actionId: "a",
      expectedDataRevision: "ignored-until-confirmed",
      confirmed: false,
    });

    expect(result).toMatchObject({ ok: false, code: "CONFIRMATION_REQUIRED" });
    expect(storage.writes).toHaveLength(0);
  });
});
