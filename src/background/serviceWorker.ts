import { createPinAuthority } from "./pinAuthority.js";
import { createPendingNavigationStore, targetPathForConversation } from "./pendingNavigation.js";
import { actionRoute, isSupportedChatGptUrl, tabSpecificSidePanelOptions } from "./panelBinding.js";
import type { PanelContext, PinRequest, RuntimeMessage } from "../shared/panelProtocol.js";
import type { PanelSnapshot } from "../shared/panelProtocol.js";

const snapshots = new Map<number, PanelSnapshot>();
const panelTabsByWindow = new Map<number, number>();
const pendingNavigationInFlight = new Set<string>();
interface PanelConnection {
  port: chrome.runtime.Port;
  windowId?: number;
  tabId?: number;
}

const panelConnections = new Set<PanelConnection>();

function isSidePanelUrl(url: string | undefined): boolean {
  if (!url) return false;
  try {
    return new URL(url).pathname.endsWith("/sidepanel.html");
  } catch {
    return false;
  }
}
const pendingNavigation = createPendingNavigationStore({
  read: async () => (await chrome.storage.session.get("planloopPendingNavigationTargets")).planloopPendingNavigationTargets,
  write: async value => { await chrome.storage.session.set({ planloopPendingNavigationTargets: value }); },
});

const pinAuthority = createPinAuthority({
  read: async () => (await chrome.storage.local.get("pinnedAssistantMessages")).pinnedAssistantMessages,
  write: async next => { await chrome.storage.local.set({ pinnedAssistantMessages: next }); },
}, {
  onChanged: async pins => {
    await chrome.runtime.sendMessage({ type: "PIN_CHANGED", pinned: pins }).catch(() => undefined);
  },
});

async function resolveTabId(sender: chrome.runtime.MessageSender): Promise<number | undefined> {
  const isSidePanelSender = isSidePanelUrl(sender.url);
  if (isSidePanelSender) {
    const senderWindowId = sender.tab?.windowId;
    if (typeof senderWindowId === "number") {
      const windowTabs = await chrome.tabs.query({ windowId: senderWindowId });
      const supportedTab = windowTabs.find(tab => tab.active && isSupportedChatGptUrl(tab.url))
        ?? windowTabs.find(tab => isSupportedChatGptUrl(tab.url));
      if (typeof supportedTab?.id === "number") {
        panelTabsByWindow.set(senderWindowId, supportedTab.id);
        return supportedTab.id;
      }
    }
    const focusedWindow = typeof senderWindowId === "number"
      ? undefined
      : await chrome.windows.getLastFocused({ populate: false }).catch(() => undefined);
    const mappedTabId = typeof senderWindowId === "number"
      ? panelTabsByWindow.get(senderWindowId)
      : typeof focusedWindow?.id === "number"
        ? panelTabsByWindow.get(focusedWindow.id)
        : undefined;
    if (typeof mappedTabId === "number" && await chrome.tabs.get(mappedTabId).then(() => true).catch(() => false)) return mappedTabId;
  }
  if (!isSidePanelSender && typeof sender.tab?.id === "number") return sender.tab.id;
  const activeTabs = await chrome.tabs.query({ active: true, lastFocusedWindow: true });
  const supportedActiveTab = activeTabs.find(tab => isSupportedChatGptUrl(tab.url));
  if (typeof (isSidePanelSender ? supportedActiveTab?.id : activeTabs[0]?.id) === "number") {
    const tab = isSidePanelSender ? supportedActiveTab! : activeTabs[0]!;
    if (isSidePanelSender && typeof tab.windowId === "number" && typeof tab.id === "number") panelTabsByWindow.set(tab.windowId, tab.id);
    return tab.id;
  }
  return undefined;
}

function rememberPanelTab(tab: chrome.tabs.Tab | undefined): void {
  if (typeof tab?.windowId !== "number" || typeof tab.id !== "number") return;
  panelTabsByWindow.set(tab.windowId, tab.id);
  for (const connection of panelConnections) {
    if (connection.windowId === tab.windowId) connection.tabId = tab.id;
  }
}

function sendToPanelConnections(message: RuntimeMessage, tabId?: number): void {
  for (const connection of panelConnections) {
    if (typeof tabId === "number" && connection.tabId !== tabId) continue;
    try {
      connection.port.postMessage(message);
    } catch {
      panelConnections.delete(connection);
    }
  }
}

async function bindPanelConnection(connection: PanelConnection): Promise<void> {
  const senderWindowId = connection.port.sender?.tab?.windowId;
  const focusedWindow = await chrome.windows.getLastFocused({ populate: false }).catch(() => undefined);
  connection.windowId = typeof senderWindowId === "number" ? senderWindowId : focusedWindow?.id;
  const tab = await activeTab(connection.port.sender ?? { url: "chrome-extension://planloop/sidepanel.html" });
  connection.tabId = tab?.id;
}

async function setTabPanel(tabId: number, supported: boolean): Promise<void> {
  await chrome.sidePanel.setOptions(tabSpecificSidePanelOptions(tabId, supported));
}

async function openForTab(tab: chrome.tabs.Tab): Promise<void> {
  if (typeof tab.id !== "number") return;
  rememberPanelTab(tab);
  if (actionRoute(tab.url) === "side_panel") {
    await setTabPanel(tab.id, true);
    await chrome.sidePanel.open({ tabId: tab.id });
    return;
  }
  await setTabPanel(tab.id, false).catch(() => undefined);
  await chrome.runtime.openOptionsPage();
}

async function activeTab(sender: chrome.runtime.MessageSender): Promise<chrome.tabs.Tab | undefined> {
  const tabId = await resolveTabId(sender);
  if (typeof tabId !== "number") return undefined;
  return await chrome.tabs.get(tabId).catch(() => undefined);
}

function contextFor(tab: chrome.tabs.Tab | undefined): PanelContext | undefined {
  if (!tab || typeof tab.id !== "number") return undefined;
  return {
    tabId: tab.id,
    supportedChatGptPage: isSupportedChatGptUrl(tab.url),
    conversationKey: snapshots.get(tab.id)?.conversationKey,
  };
}

async function validateStablePinTarget(sender: chrome.runtime.MessageSender, request: PinRequest): Promise<number> {
  if (request.role !== "assistant") throw new Error("Only assistant messages can be pinned.");
  const tabId = await resolveTabId(sender);
  if (typeof tabId !== "number") throw new Error("A bound ChatGPT tab is required to pin a message.");
  const snapshot = snapshots.get(tabId);
  const node = snapshot?.supportedChatGptPage && snapshot.conversationKey === request.conversationKey.trim()
    ? snapshot.nodes.find(candidate => candidate.messageId === request.messageId.trim())
    : undefined;
  if (!node || node.identityQuality !== "stable" || node.role !== "assistant" || !node.canPin) {
    throw new Error("A unique stable assistant message identity is required to pin.");
  }
  return tabId;
}

async function requestSnapshot(tabId: number): Promise<PanelSnapshot | undefined> {
  const response = await chrome.tabs.sendMessage(tabId, { type: "PANEL_REQUEST_SNAPSHOT" }).catch(() => undefined) as
    | { type?: string; snapshot?: PanelSnapshot }
    | undefined;
  if (response?.snapshot) {
    const snapshot = { ...response.snapshot, tabId };
    snapshots.set(tabId, snapshot);
    return snapshot;
  }
  return snapshots.get(tabId);
}

async function attemptPendingNavigation(tabId: number, conversationKey: string): Promise<boolean> {
  const pending = await pendingNavigation.peekForContentReady(tabId, conversationKey);
  if (!pending || pendingNavigationInFlight.has(pending.requestId)) return false;
  pendingNavigationInFlight.add(pending.requestId);
  try {
    const result = await chrome.tabs.sendMessage(tabId, {
      type: "NAVIGATE_TO_MESSAGE",
      messageId: pending.messageId,
      requestId: pending.requestId,
    }).catch(() => undefined) as { ok?: boolean; requestId?: string } | undefined;
    if (!result?.ok || result.requestId !== pending.requestId) return false;
    return await pendingNavigation.acknowledgeConsumed(tabId, pending.requestId);
  } finally {
    pendingNavigationInFlight.delete(pending.requestId);
  }
}

chrome.action.onClicked.addListener(tab => {
  void openForTab(tab).catch(() => undefined);
});

chrome.runtime.onConnect.addListener(port => {
  if (port.name !== "planloop-sidepanel") return;
  const connection: PanelConnection = { port };
  panelConnections.add(connection);
  port.onDisconnect.addListener(() => panelConnections.delete(connection));
  port.onMessage.addListener(message => {
    if (message && typeof message === "object" && (message as { type?: unknown }).type === "PANEL_PORT_READY") {
      void bindPanelConnection(connection);
    }
  });
});

chrome.runtime.onMessage.addListener((message: RuntimeMessage, sender, sendResponse) => {
  void (async () => {
    if (message.type === "OPEN_SIDE_PANEL_REQUEST") {
      if (sender.tab) await openForTab(sender.tab);
      sendResponse({ ok: true });
      return;
    }

    if (message.type === "PANEL_READY" || message.type === "PANEL_REQUEST_CONTEXT") {
      const tab = await activeTab(sender);
      rememberPanelTab(tab);
      const context = contextFor(tab) ?? { tabId: -1, supportedChatGptPage: false };
      const snapshot = context.tabId >= 0 && context.supportedChatGptPage
        ? await requestSnapshot(context.tabId)
        : undefined;
      sendResponse({ type: "PANEL_READY_RESPONSE", context, snapshot });
      return;
    }

    if (message.type === "PANEL_REQUEST_SNAPSHOT" || message.type === "PANEL_REQUESTED_RESYNC") {
      const tab = await activeTab(sender);
      rememberPanelTab(tab);
      const context = contextFor(tab) ?? { tabId: -1, supportedChatGptPage: false };
      const snapshot = context.tabId >= 0 && context.supportedChatGptPage
        ? await requestSnapshot(context.tabId)
        : undefined;
      sendResponse({ type: "PANEL_SNAPSHOT_RESPONSE", context, snapshot });
      return;
    }

    if (message.type === "CONTENT_READY" || message.type === "FULL_SNAPSHOT") {
      const tabId = sender.tab?.id;
      if (typeof tabId === "number") {
        const snapshot = { ...message.snapshot, tabId };
        snapshots.set(tabId, snapshot);
        sendToPanelConnections({ type: "FULL_SNAPSHOT", snapshot }, tabId);
        sendToPanelConnections({
          type: "PANEL_CONTEXT_CHANGED",
          context: { tabId, conversationKey: snapshot.conversationKey, supportedChatGptPage: true },
        }, tabId);
        await attemptPendingNavigation(tabId, snapshot.conversationKey);
      }
      sendResponse({ ok: true });
      return;
    }

    if (message.type === "ACTIVE_MESSAGE_CHANGED") {
      const tabId = sender.tab?.id;
      if (typeof tabId === "number") {
        const previous = snapshots.get(tabId);
        if (previous) snapshots.set(tabId, { ...previous, snapshotRevision: message.snapshotRevision });
        sendToPanelConnections({ ...message, tabId }, tabId);
        sendResponse({ ok: true });
        return;
      }
      sendResponse({ ok: false });
      return;
    }

    if (message.type === "SET_PIN") {
      const tabId = await validateStablePinTarget(sender, message.request);
      const pinned = await pinAuthority.setPin(message.request);
      await chrome.tabs.sendMessage(tabId, { type: "PIN_CHANGED", pinned }).catch(() => undefined);
      sendResponse({ type: "PIN_RESULT", pinned });
      return;
    }

    if (message.type === "REMOVE_PIN") {
      const pinned = await pinAuthority.removePin(message.request);
      const tabId = await resolveTabId(sender);
      if (typeof tabId === "number") await chrome.tabs.sendMessage(tabId, { type: "PIN_CHANGED", pinned }).catch(() => undefined);
      sendResponse({ type: "PIN_RESULT", pinned });
      return;
    }

    if (message.type === "CLEAR_PINS") {
      const pinned = await pinAuthority.clearPins();
      await chrome.runtime.sendMessage({ type: "PIN_CHANGED", pinned }).catch(() => undefined);
      sendResponse({ type: "PIN_RESULT", pinned });
      return;
    }

    if (message.type === "NAVIGATE_TO_NODE") {
      const tabId = await resolveTabId(sender);
      if (typeof tabId === "number") {
        await chrome.tabs.sendMessage(tabId, { type: "NAVIGATE_TO_NODE", nodeKey: message.nodeKey }).catch(() => undefined);
      }
      sendResponse({ ok: true });
      return;
    }

    if (message.type === "NAVIGATE_TO_PIN") {
      if (message.request.role !== "assistant" || !message.request.conversationKey.trim() || !message.request.messageId.trim()) {
        sendResponse({ ok: false });
        return;
      }
      const targetPath = targetPathForConversation(message.request.conversationKey);
      const tab = await activeTab(sender);
      if (typeof tab?.id !== "number" || !targetPath) {
        sendResponse({ ok: false });
        return;
      }
      rememberPanelTab(tab);
      const target = await pendingNavigation.set({
        requestId: typeof crypto.randomUUID === "function" ? crypto.randomUUID() : `pending-${Date.now()}`,
        tabId: tab.id,
        conversationKey: message.request.conversationKey.trim(),
        messageId: message.request.messageId.trim(),
        targetPath,
      });
      const current = snapshots.get(tab.id);
      if (current?.conversationKey === target.conversationKey) {
        sendResponse({ ok: await attemptPendingNavigation(tab.id, target.conversationKey) });
        return;
      }
      try {
        await chrome.tabs.update(tab.id, { url: targetPath });
        sendResponse({ ok: true });
      } catch {
        await pendingNavigation.clear(tab.id);
        sendResponse({ ok: false });
      }
      return;
    }

    sendResponse({ ok: false });
  })().catch(error => {
    sendResponse({ ok: false, error: error instanceof Error ? error.message : "runtime request failed" });
  });
  return true;
});

chrome.runtime.onInstalled.addListener(() => {
  void chrome.sidePanel.setPanelBehavior({ openPanelOnActionClick: false }).catch(() => undefined);
  void pendingNavigation.purgeExpired();
});

chrome.runtime.onStartup.addListener(() => {
  void pendingNavigation.purgeExpired();
});

chrome.tabs.onActivated.addListener(({ tabId }) => {
  void chrome.tabs.get(tabId).then(tab => {
    if (!isSidePanelUrl(tab.url)) rememberPanelTab(tab);
    const next = contextFor(tab);
    if (next) sendToPanelConnections({ type: "PANEL_CONTEXT_CHANGED", context: next }, tabId);
  }).catch(() => undefined);
});

chrome.tabs.onUpdated.addListener((tabId, changeInfo, tab) => {
  if (!changeInfo.url) return;
  if (!isSidePanelUrl(tab.url)) rememberPanelTab(tab);
  snapshots.delete(tabId);
  void setTabPanel(tabId, isSupportedChatGptUrl(changeInfo.url)).catch(() => undefined);
  const next = contextFor(tab);
  if (next) sendToPanelConnections({ type: "PANEL_CONTEXT_CHANGED", context: next }, tabId);
});

chrome.tabs.onRemoved.addListener(tabId => {
  snapshots.delete(tabId);
  for (const [windowId, mappedTabId] of panelTabsByWindow) {
    if (mappedTabId === tabId) panelTabsByWindow.delete(windowId);
  }
  void pendingNavigation.clear(tabId);
});
