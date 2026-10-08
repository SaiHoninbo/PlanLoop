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
      { id: "a", label: "A", displayLabel: "A", prompt: "do", enabled: true, clickMode: "fill" },
      { id: "b", label: "empty prompt", displayLabel: "empty prompt", prompt: "", enabled: false, clickMode: "fill" },
    ]);
  });

  it("keeps the toolbar display label independent from the full name and prompt", () => {
    const result = normalizeQuickActions([{
      id: "custom-review",
      label: "這改動的效果是？",
      displayLabel: "改動效果",
      prompt: "請用原始完整提示詞檢查。",
      enabled: true,
    }], []);

    expect(result).toEqual([{
      id: "custom-review",
      label: "這改動的效果是？",
      displayLabel: "改動效果",
      prompt: "請用原始完整提示詞檢查。",
      enabled: true,
      clickMode: "fill",
    }]);
  });

  it("migrates known legacy toolbar names without changing full names or prompts", () => {
    const result = normalizeQuickActions([
      { id: "repo", label: "比對本地repo給 Codex", prompt: "保留 Repo 提示詞", enabled: true },
      { id: "development", label: "以上面討論，細看本地repo給下一段開發", prompt: "保留開發提示詞", enabled: true },
      { id: "simple", label: "簡易 客觀 收斂與思考", prompt: "保留客觀提示詞", enabled: true },
      { id: "deep", label: "深度 收斂、再計畫", prompt: "保留深度提示詞", enabled: true },
      { id: "effect", label: "這改動的效果是？", prompt: "保留原提示詞", enabled: true },
      { id: "next", label: "完成了?下一步?", prompt: "保留第二個提示詞", enabled: true },
      { id: "pinned-custom", label: "自訂釘選", prompt: "保留第三個提示詞", enabled: true },
    ], []);

    expect(result.map(action => [action.label, action.displayLabel, action.prompt])).toEqual([
      ["比對本地repo給 Codex", "比對 Repo", "保留 Repo 提示詞"],
      ["以上面討論，細看本地repo給下一段開發", "開發下一步", "保留開發提示詞"],
      ["簡易 客觀 收斂與思考", "客觀收斂", "保留客觀提示詞"],
      ["深度 收斂、再計畫", "深度收斂", "保留深度提示詞"],
      ["這改動的效果是？", "改動效果", "保留原提示詞"],
      ["完成了?下一步?", "下一步", "保留第二個提示詞"],
      ["自訂釘選", "自訂釘選", "保留第三個提示詞"],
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
