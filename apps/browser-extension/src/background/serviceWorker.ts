import { createPinAuthority } from "./pinAuthority.js";
import { createWorkflowStatusAuthority } from "./workflowStatusAuthority.js";
import { createPendingNavigationStore, targetPathForConversation } from "./pendingNavigation.js";
import { actionRoute, createPanelToggleController, createPanelToggleState, isSupportedChatGptUrl, tabSpecificSidePanelOptions } from "./panelBinding.js";
import type {
  PanelContext,
  PinRequest,
  PinMutationResponse,
  RuntimeMessage,
  SelectedContextCaptureResponse,
  ToggleSidePanelResponse,
  WorkflowStatusMutationResponse,
} from "../shared/panelProtocol.js";
import type { PanelSnapshot } from "../shared/panelProtocol.js";
import { normalizePinnedAssistantMessages } from "../shared/quickActions.js";
import { WORKFLOW_STATUS_STORAGE_KEY } from "../shared/workflowStatus.js";

const snapshots = new Map<number, PanelSnapshot>();
const panelTabsByWindow = new Map<number, number>();
const pendingNavigationInFlight = new Set<string>();
const panelToggleState = createPanelToggleState();

type SidePanelLifecycleInfo = { tabId?: number; windowId: number; path: string };
type SidePanelApi = typeof chrome.sidePanel & {
  close(options: { tabId: number }): Promise<void>;
  onOpened?: { addListener(listener: (info: SidePanelLifecycleInfo) => void): void };
  onClosed?: { addListener(listener: (info: SidePanelLifecycleInfo) => void): void };
};
const sidePanelApi = chrome.sidePanel as SidePanelApi;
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

const openInFlight = new Map<number, Promise<void>>();

const pinAuthority = createPinAuthority({
  read: async () => (await chrome.storage.local.get("pinnedAssistantMessages")).pinnedAssistantMessages,
  write: async next => { await chrome.storage.local.set({ pinnedAssistantMessages: next }); },
}, {
  onChanged: async pins => {
    await chrome.runtime.sendMessage({ type: "PIN_CHANGED", pinned: pins }).catch(() => undefined);
  },
});

const workflowStatusAuthority = createWorkflowStatusAuthority({
  read: async () => (await chrome.storage.local.get(WORKFLOW_STATUS_STORAGE_KEY))[WORKFLOW_STATUS_STORAGE_KEY],
  write: async cards => { await chrome.storage.local.set({ [WORKFLOW_STATUS_STORAGE_KEY]: cards }); },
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
  if (typeof connection.tabId === "number") {
    panelToggleState.markOpened(connection.tabId);
    publishPanelVisibility(connection.tabId, true);
  }
}

async function setTabPanel(tabId: number, supported: boolean): Promise<void> {
  await chrome.sidePanel.setOptions(tabSpecificSidePanelOptions(tabId, supported));
}

function panelTabId(info: SidePanelLifecycleInfo): number | undefined {
  return typeof info.tabId === "number" ? info.tabId : panelTabsByWindow.get(info.windowId);
}

async function publishPanelContext(tabId: number): Promise<void> {
  const tab = await chrome.tabs.get(tabId).catch(() => undefined);
  const context = contextFor(tab);
  if (context) sendToPanelConnections({ type: "PANEL_CONTEXT_CHANGED", context }, tabId);
}

function publishPanelVisibility(tabId: number, open: boolean): void {
  void chrome.tabs.sendMessage(tabId, { type: "PANEL_VISIBILITY_CHANGED", tabId, open }).catch(() => undefined);
  void publishPanelContext(tabId);
}

const panelToggleController = createPanelToggleController(panelToggleState, {
  open: async tabId => { await chrome.sidePanel.open({ tabId }); },
  close: async tabId => { await sidePanelApi.close({ tabId }); },
});

function ensureSidePanelOpen(tabId: number): Promise<void> {
  if (panelToggleState.isOpen(tabId)) return Promise.resolve();
  const existing = openInFlight.get(tabId);
  if (existing) return existing;

  const opening = chrome.sidePanel.open({ tabId }).then(() => {
    panelToggleState.markOpened(tabId);
  }).finally(() => {
    if (openInFlight.get(tabId) === opening) openInFlight.delete(tabId);
  });
  openInFlight.set(tabId, opening);
  return opening;
}

async function openForTab(tab: chrome.tabs.Tab): Promise<{ ok: true } | { ok: false; message: string }> {
  if (typeof tab.id !== "number") {
    return { ok: false, message: "找不到目前 ChatGPT 分頁。" };
  }
  if (actionRoute(tab.url) !== "side_panel") {
    return { ok: false, message: "目前分頁不是支援的 ChatGPT 頁面。" };
  }

  // Start the open call before awaiting any other Chrome operation so a click
  // from the content script keeps the browser's user-gesture context.
  const openPromise = ensureSidePanelOpen(tab.id);
  try {
    await openPromise;
    await setTabPanel(tab.id, true);
    rememberPanelTab(tab);
    publishPanelVisibility(tab.id, true);
    return { ok: true };
  } catch {
    return { ok: false, message: "無法自動開啟 PlanLoop 面板，請再試一次。" };
  }
}

async function toggleSidePanelForTab(tab: chrome.tabs.Tab): Promise<ToggleSidePanelResponse> {
  const result = await panelToggleController(tab);
  if (result.ok && typeof tab.id === "number") {
    rememberPanelTab(tab);
    publishPanelVisibility(tab.id, result.open);
  }
  return result;
}

async function activeTab(sender: chrome.runtime.MessageSender): Promise<chrome.tabs.Tab | undefined> {
  const tabId = await resolveTabId(sender);
  if (typeof tabId !== "number") return undefined;
  return await chrome.tabs.get(tabId).catch(() => undefined);
}

function contextFor(tab: chrome.tabs.Tab | undefined): PanelContext | undefined {
  if (!tab || typeof tab.id !== "number") return undefined;
  const supportedChatGptPage = isSupportedChatGptUrl(tab.url);
  const snapshot = snapshots.get(tab.id);
  return {
    tabId: tab.id,
    supportedChatGptPage,
    conversationKey: snapshot?.conversationKey,
    syncState: supportedChatGptPage ? (snapshot ? "ready" : "loading") : undefined,
    contentRuntimeId: snapshot?.contentRuntimeId,
    panelOpen: supportedChatGptPage ? panelToggleState.isOpen(tab.id) : false,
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

async function publishWorkflowStatusState(): Promise<Awaited<ReturnType<typeof workflowStatusAuthority.load>>> {
  const state = await workflowStatusAuthority.load();
  sendToPanelConnections({ type: "WORKFLOW_STATUS_STATE", ...state });
  return state;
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
  void toggleSidePanelForTab(tab).then(result => {
    if (!result.ok) console.error("PlanLoop failed to toggle its panel", result.code, result.message);
  });
});

sidePanelApi.onOpened?.addListener(info => {
  const tabId = panelTabId(info);
  if (typeof tabId !== "number") return;
  panelToggleState.markOpened(tabId);
  publishPanelVisibility(tabId, true);
});

sidePanelApi.onClosed?.addListener(info => {
  const tabId = panelTabId(info);
  if (typeof tabId !== "number") return;
  panelToggleState.markClosed(tabId);
  publishPanelVisibility(tabId, false);
});

chrome.runtime.onConnect.addListener(port => {
  if (port.name !== "planloop-sidepanel") return;
  const connection: PanelConnection = { port };
  panelConnections.add(connection);
  port.onDisconnect.addListener(() => {
    panelConnections.delete(connection);
    const disconnectedTabId = typeof connection.tabId === "number"
      ? connection.tabId
      : typeof connection.windowId === "number"
        ? panelTabsByWindow.get(connection.windowId)
        : undefined;
    if (typeof disconnectedTabId === "number") {
      panelToggleState.markClosed(disconnectedTabId);
      publishPanelVisibility(disconnectedTabId, false);
    }
  });
  port.onMessage.addListener(message => {
    if (message && typeof message === "object" && (message as { type?: unknown }).type === "PANEL_PORT_READY") {
      void bindPanelConnection(connection);
    }
  });
});

chrome.runtime.onMessage.addListener((message: RuntimeMessage, sender, sendResponse) => {
  void (async () => {
    if (message.type === "TOGGLE_SIDE_PANEL_REQUEST") {
      sendResponse(sender.tab ? await toggleSidePanelForTab(sender.tab) : {
        ok: false,
        code: "TAB_UNAVAILABLE",
        message: "找不到目前 ChatGPT 分頁。",
      } satisfies ToggleSidePanelResponse);
      return;
    }

    if (message.type === "OPEN_SIDE_PANEL_REQUEST") {
      sendResponse(sender.tab
        ? await openForTab(sender.tab)
        : { ok: false, message: "找不到目前 ChatGPT 分頁。" });
      return;
    }

    if (message.type === "CAPTURE_SELECTED_CONTEXT_REQUEST") {
      const tab = await activeTab(sender);
      if (typeof tab?.id !== "number" || !isSupportedChatGptUrl(tab.url)) {
        sendResponse({
          type: "SELECTED_CONTEXT_CAPTURE_RESULT",
          ok: false,
          code: "UNSUPPORTED_PAGE",
          message: "請在 ChatGPT 頁面選取內容後再試一次。",
        } satisfies SelectedContextCaptureResponse);
        return;
      }
      const captured = await chrome.tabs.sendMessage(tab.id, { type: "CAPTURE_SELECTED_CONTEXT" }).catch(() => undefined) as
        | SelectedContextCaptureResponse
        | undefined;
      sendResponse(captured?.type === "SELECTED_CONTEXT_CAPTURE_RESULT"
        ? captured
        : {
            type: "SELECTED_CONTEXT_CAPTURE_RESULT",
            ok: false,
            code: "CAPTURE_UNAVAILABLE",
            message: "目前無法讀取選取內容，請重新整理 ChatGPT 後再試一次。",
          } satisfies SelectedContextCaptureResponse);
      return;
    }

    if (message.type === "WORKFLOW_STATUS_REQUEST_LIST") {
      const state = await workflowStatusAuthority.load();
      sendResponse({ type: "WORKFLOW_STATUS_STATE", ...state });
      return;
    }

    if (message.type === "WORKFLOW_STATUS_CREATE") {
      await workflowStatusAuthority.create({ ...message.draft, sourceKind: "USER_CREATED" });
      const state = await publishWorkflowStatusState();
      sendResponse({ type: "WORKFLOW_STATUS_RESULT", ok: true, cards: state.cards } satisfies WorkflowStatusMutationResponse);
      return;
    }

    if (message.type === "WORKFLOW_STATUS_CREATE_FROM_HANDOFF") {
      await workflowStatusAuthority.createFromHandoff({
        title: message.draft.title,
        goal: message.draft.goal,
        expectedResult: message.draft.expectedResult,
        nextAction: message.draft.nextAction,
      });
      const state = await publishWorkflowStatusState();
      sendResponse({ type: "WORKFLOW_STATUS_RESULT", ok: true, cards: state.cards } satisfies WorkflowStatusMutationResponse);
      return;
    }

    if (message.type === "WORKFLOW_STATUS_UPDATE") {
      await workflowStatusAuthority.update(message.cardId, message.patch);
      const state = await publishWorkflowStatusState();
      sendResponse({ type: "WORKFLOW_STATUS_RESULT", ok: true, cards: state.cards } satisfies WorkflowStatusMutationResponse);
      return;
    }

    if (message.type === "WORKFLOW_STATUS_DELETE") {
      await workflowStatusAuthority.remove(message.cardId);
      const state = await publishWorkflowStatusState();
      sendResponse({ type: "WORKFLOW_STATUS_RESULT", ok: true, cards: state.cards } satisfies WorkflowStatusMutationResponse);
      return;
    }

    if (message.type === "WORKFLOW_STATUS_CLEAR_ALL") {
      await workflowStatusAuthority.clear();
      const state = await publishWorkflowStatusState();
      sendResponse({ type: "WORKFLOW_STATUS_RESULT", ok: true, cards: state.cards } satisfies WorkflowStatusMutationResponse);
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
        await setTabPanel(tabId, true).catch(() => undefined);
        const snapshot = { ...message.snapshot, tabId };
        snapshots.set(tabId, snapshot);
        sendToPanelConnections({ type: "FULL_SNAPSHOT", snapshot }, tabId);
        sendToPanelConnections({
          type: "PANEL_CONTEXT_CHANGED",
          context: {
            tabId,
            conversationKey: snapshot.conversationKey,
            supportedChatGptPage: true,
            syncState: "ready",
            contentRuntimeId: snapshot.contentRuntimeId,
            panelOpen: panelToggleState.isOpen(tabId),
          },
        }, tabId);
        publishPanelVisibility(tabId, panelToggleState.isOpen(tabId));
        await attemptPendingNavigation(tabId, snapshot.conversationKey);
      }
      sendResponse({ ok: true });
      return;
    }

    if (message.type === "ACTIVE_MESSAGE_CHANGED") {
      const tabId = sender.tab?.id;
      if (typeof tabId === "number") {
        const previous = snapshots.get(tabId);
        if (!previous || previous.contentRuntimeId !== message.contentRuntimeId) {
          sendResponse({ ok: false });
          return;
        }
        snapshots.set(tabId, { ...previous, snapshotRevision: message.snapshotRevision });
        sendToPanelConnections({ ...message, tabId }, tabId);
        sendResponse({ ok: true });
        return;
      }
      sendResponse({ ok: false });
      return;
    }

    if (message.type === "SET_PIN") {
      const tabId = await validateStablePinTarget(sender, message.request);
      const before = normalizePinnedAssistantMessages((await chrome.storage.local.get("pinnedAssistantMessages")).pinnedAssistantMessages);
      const wasPinned = before.some(pin => pin.conversationKey === message.request.conversationKey.trim() && pin.messageId === message.request.messageId.trim());
      const pinned = await pinAuthority.setPin(message.request);
      await chrome.tabs.sendMessage(tabId, { type: "PIN_CHANGED", pinned }).catch(() => undefined);
      const response: PinMutationResponse = {
        ok: true,
        type: "PIN_RESULT",
        operation: "added",
        pinned,
        evictedCount: Math.max(0, before.length + (wasPinned ? 0 : 1) - pinned.length),
      };
      sendResponse(response);
      return;
    }

    if (message.type === "REMOVE_PIN") {
      const pinned = await pinAuthority.removePin(message.request);
      const tabId = await resolveTabId(sender);
      if (typeof tabId === "number") await chrome.tabs.sendMessage(tabId, { type: "PIN_CHANGED", pinned }).catch(() => undefined);
      sendResponse({ ok: true, type: "PIN_RESULT", operation: "removed", pinned, evictedCount: 0 } satisfies PinMutationResponse);
      return;
    }

    if (message.type === "CLEAR_PINS") {
      const before = normalizePinnedAssistantMessages((await chrome.storage.local.get("pinnedAssistantMessages")).pinnedAssistantMessages);
      const pinned = await pinAuthority.clearPins();
      await chrome.runtime.sendMessage({ type: "PIN_CHANGED", pinned }).catch(() => undefined);
      sendResponse({ ok: true, type: "PIN_RESULT", operation: "cleared", pinned, evictedCount: before.length } satisfies PinMutationResponse);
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
    if (message.type === "SET_PIN" || message.type === "REMOVE_PIN" || message.type === "CLEAR_PINS") {
      sendResponse({ ok: false, type: "PIN_RESULT", code: "PIN_MUTATION_FAILED", message: error instanceof Error ? error.message : "收藏操作失敗，請稍後再試。" } satisfies PinMutationResponse);
      return;
    }
    if (message.type === "WORKFLOW_STATUS_CREATE"
      || message.type === "WORKFLOW_STATUS_CREATE_FROM_HANDOFF"
      || message.type === "WORKFLOW_STATUS_UPDATE"
      || message.type === "WORKFLOW_STATUS_DELETE"
      || message.type === "WORKFLOW_STATUS_CLEAR_ALL") {
      sendResponse({ type: "WORKFLOW_STATUS_RESULT", ok: false, code: "WORKFLOW_STATUS_MUTATION_FAILED", message: error instanceof Error ? error.message : "工作卡操作失敗，請稍後再試。" } satisfies WorkflowStatusMutationResponse);
      return;
    }
    sendResponse({ ok: false, error: error instanceof Error ? error.message : "runtime request failed" });
  });
  return true;
});

chrome.runtime.onInstalled.addListener(() => {
  void chrome.sidePanel.setPanelBehavior({ openPanelOnActionClick: false }).catch(() => undefined);
  void pendingNavigation.purgeExpired();
  void chrome.tabs.query({}).then(tabs => {
    for (const tab of tabs) if (typeof tab.id === "number" && isSupportedChatGptUrl(tab.url)) void setTabPanel(tab.id, true).catch(() => undefined);
  }).catch(() => undefined);
});

chrome.runtime.onStartup.addListener(() => {
  void pendingNavigation.purgeExpired();
  void chrome.tabs.query({}).then(tabs => {
    for (const tab of tabs) if (typeof tab.id === "number" && isSupportedChatGptUrl(tab.url)) void setTabPanel(tab.id, true).catch(() => undefined);
  }).catch(() => undefined);
});

chrome.tabs.onActivated.addListener(({ tabId }) => {
  void chrome.tabs.get(tabId).then(tab => {
    if (!isSidePanelUrl(tab.url)) rememberPanelTab(tab);
    const next = contextFor(tab);
    if (next?.supportedChatGptPage && typeof tab.id === "number") void setTabPanel(tab.id, true).catch(() => undefined);
    if (next) sendToPanelConnections({ type: "PANEL_CONTEXT_CHANGED", context: next }, tabId);
  }).catch(() => undefined);
});

chrome.tabs.onUpdated.addListener((tabId, changeInfo, tab) => {
  if (changeInfo.status === "loading" && isSupportedChatGptUrl(tab.url)) {
    snapshots.delete(tabId);
    void setTabPanel(tabId, true).catch(() => undefined);
    const next = contextFor(tab);
    if (next) sendToPanelConnections({ type: "PANEL_CONTEXT_CHANGED", context: next }, tabId);
    return;
  }
  if (!changeInfo.url) return;
  if (!isSidePanelUrl(tab.url)) rememberPanelTab(tab);
  snapshots.delete(tabId);
  void setTabPanel(tabId, isSupportedChatGptUrl(changeInfo.url)).catch(() => undefined);
  const next = contextFor(tab);
  if (next) sendToPanelConnections({ type: "PANEL_CONTEXT_CHANGED", context: next }, tabId);
});

chrome.tabs.onRemoved.addListener(tabId => {
  snapshots.delete(tabId);
  panelToggleState.markClosed(tabId);
  for (const [windowId, mappedTabId] of panelTabsByWindow) {
    if (mappedTabId === tabId) panelTabsByWindow.delete(windowId);
  }
  void pendingNavigation.clear(tabId);
});
