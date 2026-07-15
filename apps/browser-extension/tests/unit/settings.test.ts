import { describe, expect, it } from "vitest";
import { extensionSettings } from "../../src/content/chatgpt/settings.js";

describe("extension settings", () => {
  it("provides safe defaults outside a Vite build", () => {
    expect(extensionSettings).toMatchObject({
      safeCollapseEnabled: true,
      retainedMessages: 20,
      collapseThreshold: 21,
      mutationDebounceMs: 350,
      skipWhileStreaming: true,
      diagnosticsEnabled: false,
      quickActionClickMode: "fill",
      quickActionToolbarCollapse: { reply: false, composer: false },
      pinnedAssistantMessages: [],
    });
    expect(extensionSettings.quickActions).toHaveLength(13);
    expect(extensionSettings.quickActions.every(action => action.clickMode === "fill")).toBe(true);
    expect(extensionSettings.quickActions.find(action => action.id === "retry")?.label).toBe("重答");
    expect(extensionSettings.quickActions.find(action => action.id === "markmap")?.prompt).toContain("fenced markdown code block");
  });
});
