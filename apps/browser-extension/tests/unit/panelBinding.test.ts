import { describe, expect, it } from "vitest";
import {
  actionRoute,
  createPanelToggleController,
  createPanelToggleState,
  isSupportedChatGptUrl,
  tabSpecificSidePanelOptions,
} from "../../src/background/panelBinding.js";

describe("tab-specific panel binding", () => {
  it("routes ChatGPT tabs to the side panel and rejects unsupported tabs", () => {
    expect(isSupportedChatGptUrl("https://chatgpt.com/c/demo")).toBe(true);
    expect(isSupportedChatGptUrl("https://example.com/")).toBe(false);
    expect(actionRoute("https://chatgpt.com/c/demo")).toBe("side_panel");
    expect(actionRoute("chrome://settings/")).toBe("unsupported");
  });

  it("always binds panel options to the requested tab", () => {
    expect(tabSpecificSidePanelOptions(42, true)).toEqual({
      tabId: 42,
      path: "sidepanel.html",
      enabled: true,
    });
    expect(tabSpecificSidePanelOptions(42, false)).toEqual({ tabId: 42, enabled: false });
  });

  it("tracks per-tab visibility and rejects duplicate toggle attempts", () => {
    const state = createPanelToggleState();

    expect(state.isOpen(42)).toBe(false);
    expect(state.beginToggle(42)).toBe(true);
    expect(state.beginToggle(42)).toBe(false);

    state.finishToggle(42, true);
    expect(state.isOpen(42)).toBe(true);
    expect(state.beginToggle(42)).toBe(true);
    state.finishToggle(42, false);
    expect(state.isOpen(42)).toBe(false);
  });

  it("clears visibility when Chrome reports that a panel was closed", () => {
    const state = createPanelToggleState([42]);

    state.markClosed(42);

    expect(state.isOpen(42)).toBe(false);
    expect(state.beginToggle(42)).toBe(true);
  });

  it("opens, closes, and opens again through one controller", async () => {
    const state = createPanelToggleState();
    const calls: string[] = [];
    const toggle = createPanelToggleController(state, {
      open: async tabId => { calls.push(`open:${tabId}`); },
      close: async tabId => { calls.push(`close:${tabId}`); },
    });

    await expect(toggle({ id: 42, url: "https://chatgpt.com/c/demo" })).resolves.toEqual({ ok: true, open: true });
    await expect(toggle({ id: 42, url: "https://chatgpt.com/c/demo" })).resolves.toEqual({ ok: true, open: false });
    await expect(toggle({ id: 42, url: "https://chatgpt.com/c/demo" })).resolves.toEqual({ ok: true, open: true });
    expect(calls).toEqual(["open:42", "close:42", "open:42"]);
  });

  it("returns a clear error and unlocks the tab when a toggle fails", async () => {
    const state = createPanelToggleState();
    const toggle = createPanelToggleController(state, {
      open: async () => { throw new Error("open rejected"); },
      close: async () => undefined,
    });

    await expect(toggle({ id: 42, url: "https://chatgpt.com/c/demo" })).resolves.toEqual({
      ok: false,
      code: "OPEN_REJECTED",
      message: "無法自動開啟 PlanLoop 面板，請再試一次。",
    });
    expect(state.isOpen(42)).toBe(false);
    expect(state.beginToggle(42)).toBe(true);
  });

  it("rejects a second request while the first toggle is in flight", async () => {
    const state = createPanelToggleState();
    let release!: () => void;
    const pending = new Promise<void>(resolve => { release = resolve; });
    const toggle = createPanelToggleController(state, {
      open: async () => pending,
      close: async () => undefined,
    });

    const first = toggle({ id: 42, url: "https://chatgpt.com/c/demo" });
    await expect(toggle({ id: 42, url: "https://chatgpt.com/c/demo" })).resolves.toEqual({
      ok: false,
      code: "TOGGLE_IN_FLIGHT",
      message: "正在處理 PlanLoop 面板，請稍候。",
    });
    release();
    await expect(first).resolves.toEqual({ ok: true, open: true });
  });
});
