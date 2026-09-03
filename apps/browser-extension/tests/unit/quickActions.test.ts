import { describe, expect, it } from "vitest";
import {
  DEFAULT_QUICK_ACTIONS,
  formatQuickActionsForClipboard,
  normalizePinnedAssistantMessages,
  normalizeQuickActionClickMode,
  normalizeQuickActionToolbarCollapse,
  normalizeQuickActions,
} from "../../src/shared/quickActions.js";

describe("quick action contracts", () => {
  it("ships the canonical 13-button defaults", () => {
    expect(DEFAULT_QUICK_ACTIONS).toHaveLength(13);
    expect(DEFAULT_QUICK_ACTIONS.every(action => action.clickMode === "fill")).toBe(true);
    expect(DEFAULT_QUICK_ACTIONS.map(action => action.label)).toEqual([
      "記事", "繼續", "品質", "總結", "反思", "重答", "翻中", "翻英", "臉書", "短點", "長點", "重寫", "心智圖",
    ]);
    expect(DEFAULT_QUICK_ACTIONS.find(action => action.id === "quality")?.prompt).toContain("不要直接重寫完整答案");
    expect(DEFAULT_QUICK_ACTIONS.find(action => action.id === "markmap")?.prompt).toContain("不要輸出 Mermaid");
  });

  it("normalizes invalid actions without resetting valid siblings", () => {
    const result = normalizeQuickActions([
      { id: "a", label: " A ", prompt: " do ", enabled: true },
      { id: "a", label: "duplicate", prompt: "ignored", enabled: true },
      { id: "b", label: "empty prompt", prompt: "", enabled: true },
      { id: "c", label: "", prompt: "discard", enabled: true },
    ], []);

    expect(result).toEqual([
      { id: "a", label: "A", prompt: "do", enabled: true, clickMode: "fill" },
      { id: "b", label: "empty prompt", prompt: "", enabled: false, clickMode: "fill" },
    ]);
  });

  it("migrates legacy actions using the old global mode only when needed", () => {
    const result = normalizeQuickActions([
      { id: "legacy", label: "Legacy", prompt: "keep", enabled: true },
      { id: "explicit", label: "Explicit", prompt: "keep", enabled: true, clickMode: "send" },
      { id: "invalid", label: "Invalid", prompt: "keep", enabled: true, clickMode: "unknown" },
    ], [], "send");

    expect(result.map(action => action.clickMode)).toEqual(["send", "send", "fill"]);
  });

  it("keeps only the newest ten valid pinned messages", () => {
    const result = normalizePinnedAssistantMessages(Array.from({ length: 12 }, (_, index) => ({
      conversationKey: "/c/demo",
      messageId: `m${index}`,
    })));
    expect(result.map(item => item.messageId)).toEqual(["m2", "m3", "m4", "m5", "m6", "m7", "m8", "m9", "m10", "m11"]);
  });

  it("keeps the latest duplicate occurrence and moves it to the newest position", () => {
    expect(normalizePinnedAssistantMessages([
      { conversationKey: "/c/demo", messageId: "m1", preview: "舊內容" },
      { conversationKey: "/c/demo", messageId: "m2", preview: "第二則" },
      { conversationKey: "/c/demo", messageId: "m1", preview: "新內容" },
    ])).toEqual([
      { conversationKey: "/c/demo", messageId: "m2", preview: "第二則" },
      { conversationKey: "/c/demo", messageId: "m1", preview: "新內容" },
    ]);
  });

  it("fails closed to fill mode", () => {
    expect(normalizeQuickActionClickMode("unknown")).toBe("fill");
    expect(normalizeQuickActionClickMode("send")).toBe("send");
  });

  it("formats every quick action with numbering and preserved line breaks", () => {
    expect(formatQuickActionsForClipboard([
      { id: "a", label: " 摘要 ", prompt: "第一行\r\n第二行", enabled: true, clickMode: "fill" },
      { id: "b", label: "停用", prompt: "", enabled: false, clickMode: "send" },
    ])).toBe([
      "1. 快捷鈕名稱：摘要",
      "   指令內容：",
      "   第一行",
      "   第二行",
      "",
      "2. 快捷鈕名稱：停用",
      "   指令內容：（未填寫）",
    ].join("\n"));
  });

  it("returns an empty string for an empty quick-action list", () => {
    expect(formatQuickActionsForClipboard([])).toBe("");
  });

  it("defaults both toolbar groups to expanded and normalizes invalid state", () => {
    expect(normalizeQuickActionToolbarCollapse(undefined)).toEqual({ reply: false, composer: false });
    expect(normalizeQuickActionToolbarCollapse({ reply: true, composer: "bad" })).toEqual({ reply: true, composer: false });
  });
});
