export const SIDE_PANEL_PATH = "sidepanel.html";

export function isSupportedChatGptUrl(url: string | undefined): boolean {
  if (!url) return false;
  try {
    const parsed = new URL(url);
    return parsed.protocol === "https:" && parsed.hostname === "chatgpt.com";
  } catch {
    return false;
  }
}

export function actionRoute(url: string | undefined): "side_panel" | "options" {
  return isSupportedChatGptUrl(url) ? "side_panel" : "options";
}

export function tabSpecificSidePanelOptions(tabId: number, enabled = true) {
  return enabled
    ? { tabId, path: SIDE_PANEL_PATH, enabled: true }
    : { tabId, enabled: false };
}
