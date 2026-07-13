import { describe, expect, it } from "vitest";
import {
  actionRoute,
  isSupportedChatGptUrl,
  tabSpecificSidePanelOptions,
} from "../../src/background/panelBinding.js";

describe("tab-specific panel binding", () => {
  it("routes ChatGPT tabs to the side panel and other tabs to options", () => {
    expect(isSupportedChatGptUrl("https://chatgpt.com/c/demo")).toBe(true);
    expect(isSupportedChatGptUrl("https://example.com/")).toBe(false);
    expect(actionRoute("https://chatgpt.com/c/demo")).toBe("side_panel");
    expect(actionRoute("chrome://settings/")).toBe("options");
  });

  it("always binds panel options to the requested tab", () => {
    expect(tabSpecificSidePanelOptions(42, true)).toEqual({
      tabId: 42,
      path: "sidepanel.html",
      enabled: true,
    });
    expect(tabSpecificSidePanelOptions(42, false)).toEqual({ tabId: 42, enabled: false });
  });
});
