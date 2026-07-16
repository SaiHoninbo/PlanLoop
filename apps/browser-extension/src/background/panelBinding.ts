import type { ToggleSidePanelResponse } from "../shared/panelProtocol.js";

export const SIDE_PANEL_PATH = "sidepanel.html";

export interface PanelToggleState {
  isOpen(tabId: number): boolean;
  beginToggle(tabId: number): boolean;
  finishToggle(tabId: number, open: boolean): void;
  cancelToggle(tabId: number): void;
  markOpened(tabId: number): void;
  markClosed(tabId: number): void;
}

export function createPanelToggleState(initialOpenTabs: Iterable<number> = []): PanelToggleState {
  const openTabs = new Set(initialOpenTabs);
  const pendingTabs = new Set<number>();
  return {
    isOpen: tabId => openTabs.has(tabId),
    beginToggle: tabId => {
      if (pendingTabs.has(tabId)) return false;
      pendingTabs.add(tabId);
      return true;
    },
    finishToggle: (tabId, open) => {
      pendingTabs.delete(tabId);
      if (open) openTabs.add(tabId);
      else openTabs.delete(tabId);
    },
    cancelToggle: tabId => { pendingTabs.delete(tabId); },
    markOpened: tabId => { openTabs.add(tabId); },
    markClosed: tabId => { openTabs.delete(tabId); },
  };
}

export interface PanelToggleTab {
  id?: number;
  url?: string;
}

export interface PanelToggleApi {
  open(tabId: number): Promise<void>;
  close(tabId: number): Promise<void>;
}

export function createPanelToggleController(
  state: PanelToggleState,
  api: PanelToggleApi,
): (tab: PanelToggleTab) => Promise<ToggleSidePanelResponse> {
  return async tab => {
    if (typeof tab.id !== "number") return { ok: false, code: "TAB_UNAVAILABLE", message: "找不到目前 ChatGPT 分頁。" };
    if (actionRoute(tab.url) !== "side_panel") return { ok: false, code: "UNSUPPORTED_PAGE", message: "目前分頁不是支援的 ChatGPT 頁面。" };
    if (!state.beginToggle(tab.id)) {
      return { ok: false, code: "TOGGLE_IN_FLIGHT", message: "正在處理 PlanLoop 面板，請稍候。" };
    }

    const nextOpen = !state.isOpen(tab.id);
    try {
      if (nextOpen) await api.open(tab.id);
      else await api.close(tab.id);
      state.finishToggle(tab.id, nextOpen);
      return { ok: true, open: nextOpen };
    } catch (error) {
      state.cancelToggle(tab.id);
      const message = error instanceof Error ? error.message : "Chrome 無法切換 Side Panel。";
      return {
        ok: false,
        code: nextOpen
          ? (/not enabled|enable/i.test(message) ? "PANEL_NOT_ENABLED" : "OPEN_REJECTED")
          : "CLOSE_REJECTED",
        message: nextOpen
          ? "無法自動開啟 PlanLoop 面板，請再試一次。"
          : "無法關閉 PlanLoop 面板，請使用面板右上角的關閉按鈕。",
      };
    }
  };
}

export function isSupportedChatGptUrl(url: string | undefined): boolean {
  if (!url) return false;
  try {
    const parsed = new URL(url);
    return parsed.protocol === "https:" && parsed.hostname === "chatgpt.com";
  } catch {
    return false;
  }
}

export function actionRoute(url: string | undefined): "side_panel" | "unsupported" {
  return isSupportedChatGptUrl(url) ? "side_panel" : "unsupported";
}

export function tabSpecificSidePanelOptions(tabId: number, enabled = true) {
  return enabled
    ? { tabId, path: SIDE_PANEL_PATH, enabled: true }
    : { tabId, enabled: false };
}
