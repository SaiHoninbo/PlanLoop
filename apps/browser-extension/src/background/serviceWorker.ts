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
  ClipboardDiagnosticTransportEvent,
} from "../shared/panelProtocol.js";
import type { PanelSnapshot, PerformanceSnapshot, PerformanceSnapshotPayload } from "../shared/panelProtocol.js";
import { acceptsPerformanceSnapshot, isValidPerformanceSnapshotPayload } from "../shared/performanceSnapshot.js";
import { normalizePinnedAssistantMessages } from "../shared/quickActions.js";
import {
  asPanelWindowId,
  nextPanelBindingGeneration,
  resolveUniquePanelWindowId,
  shouldCommitPanelBinding,
} from "./panelWindowBinding.js";
import { WORKFLOW_STATUS_STORAGE_KEY } from "../shared/workflowStatus.js";

const snapshots = new Map<number, PanelSnapshot>();
const pendingActiveMessages = new Map<number, Extract<RuntimeMessage, { type: "ACTIVE_MESSAGE_CHANGED" }>>();
const performanceSnapshots = new Map<number, PerformanceSnapshot>();
const panelTabsByWindow = new Map<number, number>();
const panelConnectionOwners = new Map<number, PanelConnection>();
const panelBindingSuppressed = new Set<number>();
const pendingNavigationInFlight = new Set<string>();
const panelToggleState = createPanelToggleState();
let clipboardReadPermissionState: boolean | undefined;

const CLIPBOARD_BRIDGE_TIMEOUT_MS = 10_000;
const CLIPBOARD_BRIDGE_MAX_CHUNK_BYTES = 64 * 1024;
const CLIPBOARD_BRIDGE_MAX_CHUNKS = 512;
const clipboardBridgeRequests = new Map<string, ClipboardBridgeRequest>();
let clipboardOffscreenCreation: Promise<void> | null = null;

interface ClipboardBridgeRequest {
  requestId: string;
  tabId: number;
  frameId: number;
  documentId: string;
  timeoutHandle: ReturnType<typeof setTimeout>;
}

function supportedClipboardPermissionSender(sender: chrome.runtime.MessageSender): boolean {
  const tabId = sender.tab?.id;
  if (typeof tabId !== "number" || !isSupportedChatGptUrl(sender.tab?.url)) return false;
  return typeof sender.frameId !== "number" || sender.frameId === 0;
}

function supportedClipboardBridgeSender(sender: chrome.runtime.MessageSender): sender is chrome.runtime.MessageSender & {
  tab: chrome.tabs.Tab & { id: number };
  frameId: number;
  documentId: string;
} {
  return supportedClipboardPermissionSender(sender)
    && sender.frameId === 0
    && typeof sender.documentId === "string"
    && sender.documentId.length > 0
    && typeof sender.tab?.id === "number";
}

function isBridgeRequestId(value: unknown): value is string {
  return typeof value === "string" && /^[A-Za-z0-9._:-]{8,128}$/u.test(value);
}

const clipboardDiagnosticPhases = new Set([
  "acquisition_start",
  "acquisition_complete",
  "classification_complete",
  "representation_materialization",
  "read_result",
]);
const clipboardDiagnosticMimePattern = /^[a-z0-9!#$&^_.+-]+\/[a-z0-9!#$&^_.+-]+$/u;
const clipboardDiagnosticTokenPattern = /^[A-Z0-9:_-]{1,64}$/u;

function validClipboardDiagnosticMimeList(value: unknown): value is string[] {
  return Array.isArray(value)
    && value.length <= 32
    && value.every(item => typeof item === "string" && item.length > 0 && item.length <= 128 && clipboardDiagnosticMimePattern.test(item));
}

function validClipboardDiagnosticEvent(value: unknown): value is ClipboardDiagnosticTransportEvent {
  if (!value || typeof value !== "object") return false;
  const candidate = value as Record<string, unknown>;
  const allowedKeys = new Set([
    "context", "phase", "at", "durationMs", "mimeCategory", "byteSize", "chunkCount", "itemCount",
    "mimeTypes", "mimeTypesPerItem", "selectedImageMime", "unsupportedReason", "getTypeAttempted",
    "representationMime", "blobType", "signatureValidationResult", "resultCode",
  ]);
  if (Object.keys(candidate).some(key => !allowedKeys.has(key))) return false;
  if (candidate.context !== "OFFSCREEN" || typeof candidate.phase !== "string" || !clipboardDiagnosticPhases.has(candidate.phase)) return false;
  if (typeof candidate.at !== "number" || !Number.isFinite(candidate.at) || candidate.at < 0 || candidate.at > Number.MAX_SAFE_INTEGER) return false;
  for (const key of ["durationMs", "byteSize", "chunkCount", "itemCount"] as const) {
    if (candidate[key] !== undefined
      && (typeof candidate[key] !== "number" || !Number.isFinite(candidate[key]) || candidate[key] < 0 || candidate[key] > Number.MAX_SAFE_INTEGER)) return false;
  }
  if (candidate.mimeCategory !== undefined && !["plain", "rich", "image", "file", "empty", "unknown"].includes(candidate.mimeCategory as string)) return false;
  if (candidate.mimeTypes !== undefined && !validClipboardDiagnosticMimeList(candidate.mimeTypes)) return false;
  if (candidate.mimeTypesPerItem !== undefined
    && (!Array.isArray(candidate.mimeTypesPerItem)
      || candidate.mimeTypesPerItem.length > 32
      || !candidate.mimeTypesPerItem.every(item => validClipboardDiagnosticMimeList(item)))) return false;
  if (candidate.selectedImageMime !== undefined && !["image/png", "image/jpeg", "image/webp"].includes(candidate.selectedImageMime as string)) return false;
  if (candidate.unsupportedReason !== undefined && !["FILE", "IMAGE"].includes(candidate.unsupportedReason as string)) return false;
  for (const key of ["getTypeAttempted", "signatureValidationResult"] as const) {
    if (candidate[key] !== undefined && typeof candidate[key] !== "boolean") return false;
  }
  for (const key of ["representationMime", "blobType"] as const) {
    if (candidate[key] !== undefined
      && (typeof candidate[key] !== "string" || candidate[key].length === 0 || candidate[key].length > 128 || !clipboardDiagnosticMimePattern.test(candidate[key]))) return false;
  }
  return candidate.resultCode === undefined
    || (typeof candidate.resultCode === "string" && clipboardDiagnosticTokenPattern.test(candidate.resultCode));
}

function isClipboardOffscreenSender(sender: chrome.runtime.MessageSender): boolean {
  return sender.id === chrome.runtime.id && sender.tab === undefined && sender.url === chrome.runtime.getURL("offscreen.html");
}

async function ensureClipboardOffscreenDocument(): Promise<void> {
  if (clipboardOffscreenCreation) return clipboardOffscreenCreation;
  clipboardOffscreenCreation = (async () => {
    const offscreenUrl = chrome.runtime.getURL("offscreen.html");
    const contexts = await chrome.runtime.getContexts({
      contextTypes: [chrome.runtime.ContextType.OFFSCREEN_DOCUMENT],
      documentUrls: [offscreenUrl],
    });
    if (contexts.length > 0) return;
    await chrome.offscreen.createDocument({
      url: "offscreen.html",
      reasons: [chrome.offscreen.Reason.CLIPBOARD],
      justification: "Read one user-requested clipboard image for the active ChatGPT composer.",
    });
  })().finally(() => {
    clipboardOffscreenCreation = null;
  });
  return clipboardOffscreenCreation;
}

function bridgeMessageOptions(request: ClipboardBridgeRequest): chrome.tabs.MessageSendOptions {
  return { frameId: request.frameId, documentId: request.documentId };
}

async function sendBridgeToContent(request: ClipboardBridgeRequest, message: RuntimeMessage): Promise<boolean> {
  try {
    await chrome.tabs.sendMessage(request.tabId, message, bridgeMessageOptions(request));
    return true;
  } catch {
    return false;
  }
}

function closeClipboardOffscreen(): void {
  if (clipboardBridgeRequests.size !== 0) return;
  void chrome.offscreen.closeDocument().catch(() => undefined);
}

async function finishClipboardBridge(requestId: string, result?: Extract<RuntimeMessage, { type: "CLIPBOARD_BRIDGE_RESULT" }>): Promise<void> {
  const request = clipboardBridgeRequests.get(requestId);
  if (!request) return;
  clearTimeout(request.timeoutHandle);
  clipboardBridgeRequests.delete(requestId);
  if (result) await sendBridgeToContent(request, result);
  closeClipboardOffscreen();
}

function validateBridgeChunk(message: Extract<RuntimeMessage, { type: "CLIPBOARD_BRIDGE_CHUNK" }>): boolean {
  return isBridgeRequestId(message.requestId)
    && Number.isInteger(message.index)
    && Number.isInteger(message.total)
    && message.total >= 1
    && message.total <= CLIPBOARD_BRIDGE_MAX_CHUNKS
    && message.index >= 0
    && message.index < message.total
    && message.bytes.length <= CLIPBOARD_BRIDGE_MAX_CHUNK_BYTES
    && message.bytes.every(byte => Number.isInteger(byte) && byte >= 0 && byte <= 255)
    && (message.mimeType === "image/png" || message.mimeType === "image/jpeg" || message.mimeType === "image/webp");
}

function refreshClipboardReadPermissionState(): void {
  void chrome.permissions.contains({ permissions: ["clipboardRead"] }).then(granted => {
    clipboardReadPermissionState = granted;
  }).catch(() => {
    clipboardReadPermissionState = undefined;
  });
}

refreshClipboardReadPermissionState();
if (chrome.permissions?.onAdded) {
  chrome.permissions.onAdded.addListener(permissions => {
    if (permissions.permissions?.includes("clipboardRead")) clipboardReadPermissionState = true;
  });
}
if (chrome.permissions?.onRemoved) {
  chrome.permissions.onRemoved.addListener(permissions => {
    if (permissions.permissions?.includes("clipboardRead")) clipboardReadPermissionState = false;
  });
}

type SidePanelLifecycleInfo = { tabId?: number; windowId: number; path: string };
type SidePanelApi = typeof chrome.sidePanel & {
  close(options: { tabId: number }): Promise<void>;
  onOpened?: { addListener(listener: (info: SidePanelLifecycleInfo) => void): void };
  onClosed?: { addListener(listener: (info: SidePanelLifecycleInfo) => void): void };
};
const sidePanelApi = chrome.sidePanel as SidePanelApi;
interface PanelConnection {
  port: chrome.runtime.Port;
  documentId?: string;
  windowId?: number;
  tabId?: number;
  lifecycleGeneration?: number;
  bindGeneration: number;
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
const panelOptionState = new Map<number, boolean>();
const panelOptionInFlight = new Map<number, Promise<void>>();

const pinAuthority = createPinAuthority({
  read: async () => (await chrome.storage.local.get("pinnedAssistantMessages")).pinnedAssistantMessages,
  write: async next => { await chrome.storage.local.set({ pinnedAssistantMessages: next }); },
}, {
  onChanged: async pins => {
    await chrome.runtime.sendMessage({ type: "PIN_CHANGED", pinned: pins }).catch(() => undefined);
  },
});

function panelConnectionFor(
  sender: chrome.runtime.MessageSender,
  declaredWindowId?: number,
): PanelConnection | undefined {
  if (!isSidePanelUrl(sender.url)) return undefined;
  if (sender.documentId) {
    const connection = [...panelConnections].find(candidate => candidate.documentId === sender.documentId);
    if (!connection) return undefined;
    if (declaredWindowId !== undefined && connection.windowId !== declaredWindowId) return undefined;
    return connection;
  }
  const matches = [...panelConnections].filter(connection => connection.windowId !== undefined);
  const windowId = resolveUniquePanelWindowId(declaredWindowId ?? sender.tab?.windowId, matches.map(connection => connection.windowId!));
  if (windowId === undefined) return undefined;
  const windowMatches = matches.filter(connection => connection.windowId === windowId);
  return windowMatches.length === 1 ? windowMatches[0] : undefined;
}

async function tabForWindow(windowId: number, preferredTabId?: number): Promise<chrome.tabs.Tab | undefined> {
  if (typeof preferredTabId === "number") {
    const preferred = await chrome.tabs.get(preferredTabId).catch(() => undefined);
    if (preferred?.windowId === windowId && isSupportedChatGptUrl(preferred.url)) return preferred;
    return undefined;
  }
  const mappedTabId = panelTabsByWindow.get(windowId);
  if (typeof mappedTabId === "number") {
    const mapped = await chrome.tabs.get(mappedTabId).catch(() => undefined);
    if (mapped?.windowId === windowId && isSupportedChatGptUrl(mapped.url)) return mapped;
    panelTabsByWindow.delete(windowId);
  }
  const windowTabs = await chrome.tabs.query({ windowId });
  const supportedTab = windowTabs.find(tab => tab.active && isSupportedChatGptUrl(tab.url))
    ?? windowTabs.find(tab => isSupportedChatGptUrl(tab.url));
  if (typeof supportedTab?.id === "number") {
    panelTabsByWindow.set(windowId, supportedTab.id);
    return supportedTab;
  }
  return undefined;
}

async function resolveTabId(
  sender: chrome.runtime.MessageSender,
  declaredWindowId?: number,
  requestedTabId?: number,
): Promise<number | undefined> {
  const isSidePanelSender = isSidePanelUrl(sender.url);
  if (isSidePanelSender) {
    const connection = panelConnectionFor(sender, declaredWindowId);
    const windowId = connection?.windowId;
    if (!connection || typeof windowId !== "number") return undefined;
    const tab = await tabForWindow(windowId, requestedTabId);
    if (!tab || typeof tab.id !== "number") return undefined;
    connection.tabId = tab.id;
    return tab.id;
  }
  if (typeof sender.tab?.id === "number") return sender.tab.id;
  return undefined;
}

const workflowStatusAuthority = createWorkflowStatusAuthority({
  read: async () => (await chrome.storage.local.get(WORKFLOW_STATUS_STORAGE_KEY))[WORKFLOW_STATUS_STORAGE_KEY],
  write: async cards => { await chrome.storage.local.set({ [WORKFLOW_STATUS_STORAGE_KEY]: cards }); },
});

function rememberPanelTab(tab: chrome.tabs.Tab | undefined): void {
  if (typeof tab?.windowId !== "number" || typeof tab.id !== "number") return;
  panelTabsByWindow.set(tab.windowId, tab.id);
  if (isSupportedChatGptUrl(tab.url)) {
    // Pre-enable supported tabs outside the click handler so the eventual
    // user-gesture-bound sidePanel.open call does not race setOptions.
    void setTabPanel(tab.id, true).catch(() => undefined);
    void publishPanelContext(tab.id);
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

async function bindPanelConnection(connection: PanelConnection, windowId: number): Promise<void> {
  const generation = nextPanelBindingGeneration(connection.bindGeneration);
  connection.bindGeneration = generation;
  connection.windowId = windowId;
  const previousTabId = connection.tabId;
  if (typeof previousTabId === "number" && panelConnectionOwners.get(previousTabId) === connection) {
    panelConnectionOwners.delete(previousTabId);
  }
  connection.tabId = undefined;
  connection.lifecycleGeneration = undefined;
  const tab = await tabForWindow(windowId);
  if (!shouldCommitPanelBinding({
    connectionLive: panelConnections.has(connection),
    currentGeneration: connection.bindGeneration,
    requestGeneration: generation,
    currentWindowId: connection.windowId,
    requestWindowId: windowId,
  })) return;
  connection.tabId = tab?.id;
  if (typeof connection.tabId === "number") {
    if (panelBindingSuppressed.has(connection.tabId) && panelToggleState.toggleTarget(connection.tabId) !== true) {
      connection.tabId = undefined;
      return;
    }
    panelConnectionOwners.set(connection.tabId, connection);
    connection.lifecycleGeneration = panelToggleState.markOpened(connection.tabId);
    publishPanelVisibility(connection.tabId, true);
  }
}

async function setTabPanel(tabId: number, supported: boolean): Promise<void> {
  if (panelOptionState.get(tabId) === supported) return;
  const existing = panelOptionInFlight.get(tabId);
  if (existing) {
    await existing;
    if (panelOptionState.get(tabId) === supported) return;
  }
  const update = chrome.sidePanel.setOptions(tabSpecificSidePanelOptions(tabId, supported))
    .then(() => {
      panelOptionState.set(tabId, supported);
    })
    .finally(() => {
      if (panelOptionInFlight.get(tabId) === update) panelOptionInFlight.delete(tabId);
    });
  panelOptionInFlight.set(tabId, update);
  await update;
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
  const pendingTarget = panelToggleState.toggleTarget(tabId);
  if (open && !panelToggleState.isOpen(tabId) && pendingTarget !== true) return;
  if (!open && panelToggleState.isOpen(tabId) && pendingTarget !== false) return;
  const generation = panelToggleState.lifecycleGeneration(tabId);
  // Do not make the toggle response depend on whether the content receiver
  // is currently attached. A tab can briefly have no receiver during a
  // document/side-panel lifecycle transition.
  void chrome.tabs.sendMessage(tabId, { type: "PANEL_VISIBILITY_CHANGED", tabId, open, generation }).catch(() => undefined);
  void publishPanelContext(tabId);
  if (open) {
    void requestPerformanceSnapshot(tabId).then(snapshot => {
      if (snapshot && panelToggleState.isOpen(tabId)) sendToPanelConnections({ type: "PERFORMANCE_SNAPSHOT", snapshot }, tabId);
    });
  } else {
    performanceSnapshots.delete(tabId);
  }
}

const panelToggleController = createPanelToggleController(panelToggleState, {
  open: async tabId => {
    panelBindingSuppressed.delete(tabId);
    // Capture the open promise synchronously so Chromium still sees the
    // originating user gesture. Enabling is started only after that call has
    // been issued; it is also eagerly pre-enabled by rememberPanelTab.
    const openPromise = chrome.sidePanel.open({ tabId });
    const enablePromise = setTabPanel(tabId, true);
    const timeout = new Promise<"timeout">(resolve => {
      setTimeout(() => resolve("timeout"), 1500);
    });
    const outcome = await Promise.race([
      openPromise.then(() => "opened" as const).catch(() => "rejected" as const),
      timeout,
    ]);
    if (outcome === "opened" || panelToggleState.isOpen(tabId)) {
      void enablePromise.catch(() => undefined);
      return;
    }

    // If the first call was rejected or remained pending while options were
    // being enabled, retry the idempotent open exactly once after the option
    // update settles. This recovery never retries the toggle decision itself.
    await enablePromise.catch(() => undefined);
    // Chrome may resolve setOptions before the tab-specific Side Panel route
    // is observable to open(). Give that idempotent enablement a short bounded
    // propagation window instead of racing the second open call.
    await new Promise<void>(resolve => setTimeout(resolve, 50));
    const recoveryTimeout = new Promise<"timeout">(resolve => {
      setTimeout(() => resolve("timeout"), 1500);
    });
    const recovery = await Promise.race([
      chrome.sidePanel.open({ tabId }).then(() => "opened" as const).catch(() => "rejected" as const),
      recoveryTimeout,
    ]);
    if (recovery === "opened" || panelToggleState.isOpen(tabId)) return;
    if (outcome === "timeout") {
      throw new Error("Side Panel open timed out.");
    }
    throw new Error("Side Panel open rejected.");
  },
  close: async tabId => {
    await sidePanelApi.close({ tabId });
    panelBindingSuppressed.add(tabId);
  },
});

function ensureSidePanelOpen(tabId: number): Promise<void> {
  panelBindingSuppressed.delete(tabId);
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

async function openForTab(tab: chrome.tabs.Tab): Promise<{ ok: true; open: true; generation: number } | { ok: false; message: string }> {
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
    return { ok: true, open: true, generation: panelToggleState.lifecycleGeneration(tab.id) };
  } catch {
    return { ok: false, message: "無法自動開啟 PlanLoop 面板，請再試一次。" };
  }
}

async function toggleSidePanelForTab(tab: chrome.tabs.Tab): Promise<ToggleSidePanelResponse> {
  const result = await panelToggleController(tab);
  if (result.ok && typeof tab.id === "number") {
    rememberPanelTab(tab);
    return { ...result, generation: panelToggleState.lifecycleGeneration(tab.id) };
  }
  return result;
}

async function activeTab(
  sender: chrome.runtime.MessageSender,
  declaredWindowId?: number,
  requestedTabId?: number,
): Promise<chrome.tabs.Tab | undefined> {
  const tabId = await resolveTabId(sender, declaredWindowId, requestedTabId);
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

async function validateStablePinTarget(
  sender: chrome.runtime.MessageSender,
  request: PinRequest,
  declaredWindowId?: number,
): Promise<number> {
  if (request.role !== "assistant") throw new Error("Only assistant messages can be pinned.");
  const tabId = await resolveTabId(sender, declaredWindowId);
  if (typeof tabId !== "number") throw new Error("A bound ChatGPT tab is required to pin a message.");
  // Pin authorization must use a snapshot owned by the current content
  // lifecycle. The cached snapshot may still belong to the previous document
  // when the UI control becomes clickable during initial hydration, so a
  // cache fallback would authorize against stale context.
  const snapshot = await requestAuthoritativeSnapshot(tabId);
  const node = snapshot?.supportedChatGptPage && snapshot.conversationKey === request.conversationKey.trim()
    ? snapshot.nodes.find(candidate => candidate.messageId === request.messageId.trim())
    : undefined;
  if (!node || node.identityQuality !== "stable" || node.role !== "assistant" || !node.canPin) {
    throw new Error("A unique stable assistant message identity is required to pin.");
  }
  return tabId;
}

async function requestAuthoritativeSnapshot(tabId: number): Promise<PanelSnapshot | undefined> {
  // Keep authorization fail-closed while allowing the content document a
  // bounded hydration window before the pin control becomes actionable.
  // The cumulative wait is capped below two seconds; no stale cache fallback
  // is used.
  for (const delay of [0, 50, 100, 150, 200, 250, 300, 350] as const) {
    if (delay > 0) await new Promise<void>(resolve => setTimeout(resolve, delay));
    const response = await chrome.tabs.sendMessage(tabId, { type: "PANEL_REQUEST_SNAPSHOT" }).catch(() => undefined) as
      | { type?: string; snapshot?: PanelSnapshot }
      | undefined;
    // Content snapshots use the -1 sentinel until the worker attaches the
    // real tab id. Trust the sender tab, then normalize only a complete,
    // current snapshot before caching; never fall back to stale state.
    const candidate = response?.snapshot;
    if (!candidate || (candidate.tabId !== -1 && candidate.tabId !== tabId)
      || candidate.supportedChatGptPage !== true
      || !candidate.conversationKey.trim()
      || !candidate.contentRuntimeId.trim()) continue;
    const snapshot = { ...candidate, tabId };
    snapshots.set(tabId, snapshot);
    return snapshot;
  }
  return undefined;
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

async function requestPerformanceSnapshot(tabId: number): Promise<PerformanceSnapshot | undefined> {
  if (!panelToggleState.isOpen(tabId)) return performanceSnapshots.get(tabId);
  const response = await chrome.tabs.sendMessage(tabId, { type: "PANEL_REQUEST_PERFORMANCE" }).catch(() => undefined) as
    | { snapshot?: PerformanceSnapshotPayload | null }
    | undefined;
  if (!response) return performanceSnapshots.get(tabId);
  if (response.snapshot === null) {
    performanceSnapshots.delete(tabId);
    sendToPanelConnections({ type: "PERFORMANCE_SNAPSHOT_CLEARED", tabId }, tabId);
    return undefined;
  }
  if (!response.snapshot || !isValidPerformanceSnapshotPayload(response.snapshot)) return performanceSnapshots.get(tabId);
  const snapshot = { ...response.snapshot, tabId } as PerformanceSnapshot;
  const previous = performanceSnapshots.get(tabId);
  if (previous && !acceptsPerformanceSnapshot(previous, response.snapshot)) return previous;
  performanceSnapshots.set(tabId, snapshot);
  return snapshot;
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
    if (result.ok && typeof tab.id === "number") publishPanelVisibility(tab.id, result.open);
    if (!result.ok) console.error("PlanLoop failed to toggle its panel", result.code, result.message);
  });
});

sidePanelApi.onOpened?.addListener(info => {
  const tabId = panelTabId(info);
  if (typeof tabId !== "number") return;
  // An onOpened event without a pending open target can be a replay from an
  // older Side Panel document. Only the current open request may advance the
  // lifecycle; a newly connected panel owns its state through bindPanelConnection.
  if (panelToggleState.toggleTarget(tabId) !== true) return;
  panelToggleState.markOpened(tabId);
  publishPanelVisibility(tabId, true);
});

sidePanelApi.onClosed?.addListener(info => {
  const tabId = panelTabId(info);
  if (typeof tabId !== "number") return;
  panelBindingSuppressed.add(tabId);
  const wasOpen = panelToggleState.isOpen(tabId);
  const pendingTarget = panelToggleState.toggleTarget(tabId);
  if (pendingTarget === true || (panelToggleState.isOpen(tabId) && pendingTarget !== false)) {
    // An onClosed event does not carry a document/lifecycle identity. When the
    // current toggle is opening, or the tab is already open without a close
    // in flight, it is a delayed close from a superseded document. The current
    // connection's guarded disconnect or pending close owns the real lifecycle.
    return;
  }
  // Chrome can replay a close notification for a document that was already
  // closed before the current lifecycle began. It must not enqueue a stale
  // false visibility message that can arrive after a later successful open.
  if (!wasOpen && pendingTarget !== false) return;
  panelToggleState.markClosed(tabId);
  publishPanelVisibility(tabId, false);
});

chrome.runtime.onConnect.addListener(port => {
  if (port.name !== "planloop-sidepanel") return;
  const connection: PanelConnection = {
    port,
    documentId: port.sender?.documentId,
    bindGeneration: 0,
  };
  panelConnections.add(connection);
  port.onDisconnect.addListener(() => {
    connection.bindGeneration = nextPanelBindingGeneration(connection.bindGeneration);
    panelConnections.delete(connection);
    const disconnectedTabId = typeof connection.tabId === "number"
      ? connection.tabId
      : typeof connection.windowId === "number"
        ? panelTabsByWindow.get(connection.windowId)
        : undefined;
    if (typeof disconnectedTabId === "number") {
      // A new Side Panel document may bind the same tab before the old port's
      // disconnect callback runs. Only the current connection owner may close
      // the authoritative lifecycle; stale ports must be ignored.
      if (panelConnectionOwners.get(disconnectedTabId) !== connection) return;
      panelConnectionOwners.delete(disconnectedTabId);
      const pendingTarget = panelToggleState.toggleTarget(disconnectedTabId);
      // A port disconnect is a transport lifecycle event, not proof that the
      // browser-side panel was closed. During reopen Chrome can disconnect the
      // old document before the replacement binds; committing CLOSED here
      // would overwrite the new OPEN lifecycle. Only an explicit close toggle
      // may commit CLOSED from this callback. Physical closes are committed by
      // sidePanel.onClosed with its own authoritative event.
      if (pendingTarget !== false) return;
      if (typeof connection.lifecycleGeneration !== "number"
        || !panelToggleState.ownsLifecycle(disconnectedTabId, connection.lifecycleGeneration)) return;
      if (!panelToggleState.isOpen(disconnectedTabId) && pendingTarget !== false) return;
      panelToggleState.markClosed(disconnectedTabId);
      publishPanelVisibility(disconnectedTabId, false);
    }
  });
  port.onMessage.addListener(message => {
    if (message && typeof message === "object" && (message as { type?: unknown }).type === "PANEL_PORT_READY") {
      const declaredWindowId = asPanelWindowId((message as { windowId?: unknown }).windowId);
      if (declaredWindowId === undefined) {
        connection.bindGeneration = nextPanelBindingGeneration(connection.bindGeneration);
        connection.windowId = undefined;
        connection.tabId = undefined;
        connection.lifecycleGeneration = undefined;
        return;
      }
      void bindPanelConnection(connection, declaredWindowId);
    }
  });
});

chrome.runtime.onMessage.addListener((message: RuntimeMessage, sender, sendResponse) => {
  if (message.type === "CLIPBOARD_BRIDGE_REQUEST") {
    if (!supportedClipboardBridgeSender(sender)
      || !isBridgeRequestId(message.requestId)
      || !message.activation
      || message.activation.eventTrusted !== true
      || message.activation.userActivationActive !== true
      || clipboardBridgeRequests.has(message.requestId)) {
      sendResponse({ type: "CLIPBOARD_BRIDGE_REQUEST_RESULT", requestId: message.requestId, accepted: false });
      return false;
    }
    const request: ClipboardBridgeRequest = {
      requestId: message.requestId,
      tabId: sender.tab.id,
      frameId: sender.frameId,
      documentId: sender.documentId,
      timeoutHandle: setTimeout(() => {
        void finishClipboardBridge(message.requestId, {
          type: "CLIPBOARD_BRIDGE_RESULT",
          requestId: message.requestId,
          status: "FAILED",
        });
      }, CLIPBOARD_BRIDGE_TIMEOUT_MS),
    };
    clipboardBridgeRequests.set(message.requestId, request);
    // Acknowledge before any await so the content document retains a clear
    // request lineage while the offscreen document is being created.
    sendResponse({ type: "CLIPBOARD_BRIDGE_REQUEST_RESULT", requestId: message.requestId, accepted: true });
    void ensureClipboardOffscreenDocument()
      .then(() => chrome.runtime.sendMessage({
        type: "CLIPBOARD_BRIDGE_OFFSCREEN_READ",
        requestId: message.requestId,
      } satisfies Extract<RuntimeMessage, { type: "CLIPBOARD_BRIDGE_OFFSCREEN_READ" }>))
      .catch(() => finishClipboardBridge(message.requestId, {
        type: "CLIPBOARD_BRIDGE_RESULT",
        requestId: message.requestId,
        status: "FAILED",
      }));
    return false;
  }

  if (message.type === "CLIPBOARD_BRIDGE_CHUNK") {
    if (!isClipboardOffscreenSender(sender) || !validateBridgeChunk(message)) return false;
    const request = clipboardBridgeRequests.get(message.requestId);
    if (!request) return false;
    void sendBridgeToContent(request, message).then(ok => sendResponse({ ok })).catch(() => sendResponse({ ok: false }));
    return true;
  }

  if (message.type === "CLIPBOARD_DIAGNOSTIC_EVENT") {
    // Diagnostics are accepted only from the exact offscreen document and
    // while the originating bridge request is still active. This preserves
    // tab/frame/document binding and drops stale or injected events.
    if (!isClipboardOffscreenSender(sender)
      || !isBridgeRequestId(message.requestId)
      || !validClipboardDiagnosticEvent(message.event)) return false;
    const request = clipboardBridgeRequests.get(message.requestId);
    if (!request) return false;
    void sendBridgeToContent(request, message);
    return false;
  }

  if (message.type === "CLIPBOARD_BRIDGE_RESULT") {
    if (!isClipboardOffscreenSender(sender) || !isBridgeRequestId(message.requestId)) return false;
    const request = clipboardBridgeRequests.get(message.requestId);
    if (!request) return false;
    // Only the final result releases the request and closes the offscreen
    // document; chunks remain in-flight until this exact request completes.
    void finishClipboardBridge(message.requestId, message)
      .then(() => sendResponse({ ok: true }))
      .catch(() => sendResponse({ ok: false }));
    return true;
  }

  if (message.type === "CLIPBOARD_PERMISSION_STATE_REQUEST") {
    if (!supportedClipboardPermissionSender(sender)) {
      sendResponse({ type: "CLIPBOARD_PERMISSION_STATE_RESULT", granted: false });
      return false;
    }
    if (typeof clipboardReadPermissionState === "boolean") {
      sendResponse({ type: "CLIPBOARD_PERMISSION_STATE_RESULT", granted: clipboardReadPermissionState });
      return false;
    }
    void chrome.permissions.contains({ permissions: ["clipboardRead"] }).then(granted => {
      clipboardReadPermissionState = granted;
      sendResponse({ type: "CLIPBOARD_PERMISSION_STATE_RESULT", granted });
    }).catch(() => sendResponse({ type: "CLIPBOARD_PERMISSION_STATE_RESULT", granted: false }));
    return true;
  }

  if (message.type === "CLIPBOARD_PERMISSION_REQUEST") {
    if (!supportedClipboardPermissionSender(sender)
      || !message.activation
      || message.activation.eventTrusted !== true
      || message.activation.userActivationActive !== true) {
      sendResponse({ type: "CLIPBOARD_PERMISSION_RESULT", granted: false, requiresFreshActivation: true });
      return false;
    }
    // Keep this call on the synchronous message-handler path. Awaiting a
    // permission-state query first can consume the browser's transient user
    // activation and make the prompt fail closed in Chromium/Edge.
    let request: Promise<boolean>;
    const previouslyGranted = chrome.permissions.contains({ permissions: ["clipboardRead"] }).catch(() => false);
    try {
      request = chrome.permissions.request({ permissions: ["clipboardRead"] });
    } catch {
      sendResponse({ type: "CLIPBOARD_PERMISSION_RESULT", granted: false, requiresFreshActivation: true });
      return false;
    }
    void Promise.all([previouslyGranted, request]).then(([wasGranted, granted]) => {
      clipboardReadPermissionState = granted;
      sendResponse({ type: "CLIPBOARD_PERMISSION_RESULT", granted, requiresFreshActivation: !wasGranted });
    }).catch(() => {
      clipboardReadPermissionState = undefined;
      sendResponse({ type: "CLIPBOARD_PERMISSION_RESULT", granted: false, requiresFreshActivation: true });
    });
    return true;
  }

  void (async () => {
    if (message.type === "PANEL_PREPARE") {
      const tabId = sender.tab?.id;
      if (typeof tabId !== "number") {
        sendResponse({ ok: false });
        return;
      }
      await setTabPanel(tabId, true);
      sendResponse({ ok: true });
      return;
    }
    if (message.type === "TOGGLE_SIDE_PANEL_REQUEST") {
      const response = sender.tab ? await toggleSidePanelForTab(sender.tab) : {
        ok: false,
        code: "TAB_UNAVAILABLE",
        message: "找不到目前 ChatGPT 分頁。",
      } satisfies ToggleSidePanelResponse;
      // Complete the originating runtime request first. Sending a nested
      // tabs message before sendResponse can race the content-side promise
      // during the same document lifecycle.
      sendResponse(response);
      if (response.ok && typeof sender.tab?.id === "number") {
        const responseTabId = sender.tab.id;
        queueMicrotask(() => publishPanelVisibility(responseTabId, response.open));
      }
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
      const tab = await activeTab(sender, message.windowId);
      rememberPanelTab(tab);
      const context = contextFor(tab) ?? { tabId: -1, supportedChatGptPage: false };
      const snapshot = context.tabId >= 0 && context.supportedChatGptPage
        ? await requestSnapshot(context.tabId)
        : undefined;
      const performanceSnapshot = context.tabId >= 0 && context.supportedChatGptPage && panelToggleState.isOpen(context.tabId)
        ? await requestPerformanceSnapshot(context.tabId)
        : undefined;
      sendResponse({ type: "PANEL_READY_RESPONSE", context, snapshot, performanceSnapshot: performanceSnapshot ?? null });
      return;
    }

    if (message.type === "PANEL_REQUEST_PERFORMANCE") {
      const tab = await activeTab(sender, message.windowId, message.tabId);
      rememberPanelTab(tab);
      const tabId = tab?.id;
      const performanceSnapshot = typeof tabId === "number" && panelToggleState.isOpen(tabId)
        ? await requestPerformanceSnapshot(tabId)
        : undefined;
      sendResponse({ type: "PERFORMANCE_SNAPSHOT_RESPONSE", performanceSnapshot: performanceSnapshot ?? null });
      return;
    }

    if (message.type === "PANEL_REQUEST_SNAPSHOT" || message.type === "PANEL_REQUESTED_RESYNC") {
      const tab = await activeTab(sender, message.windowId, message.tabId);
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
        rememberPanelTab(sender.tab);
        await setTabPanel(tabId, true).catch(() => undefined);
        const snapshot = { ...message.snapshot, tabId };
        snapshots.set(tabId, snapshot);
        sendToPanelConnections({ type: "FULL_SNAPSHOT", snapshot }, tabId);
        const pendingActive = pendingActiveMessages.get(tabId);
        if (pendingActive && pendingActive.contentRuntimeId === snapshot.contentRuntimeId) {
          pendingActiveMessages.delete(tabId);
          snapshots.set(tabId, { ...snapshot, snapshotRevision: Math.max(snapshot.snapshotRevision, pendingActive.snapshotRevision) });
          sendToPanelConnections({ ...pendingActive, tabId }, tabId);
        }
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
        // A content snapshot is not a visibility lifecycle event. Do not send
        // a stale closed/open signal while a toggle is in flight; those async
        // messages can otherwise overtake the authoritative toggle response.
        const pendingTarget = panelToggleState.toggleTarget(tabId);
        if (panelToggleState.isOpen(tabId) || pendingTarget === true) {
          void publishPanelVisibility(tabId, true);
        }
        await attemptPendingNavigation(tabId, snapshot.conversationKey);
      }
      sendResponse({ ok: true });
      return;
    }

    if (message.type === "PERFORMANCE_SNAPSHOT") {
      const tabId = sender.tab?.id;
      if (typeof tabId !== "number" || !panelToggleState.isOpen(tabId)) {
        sendResponse({ ok: false, ignored: true });
        return;
      }
      const payload = message.snapshot as PerformanceSnapshotPayload;
      if (!isValidPerformanceSnapshotPayload(payload)) {
        sendResponse({ ok: false, ignored: true });
        return;
      }
      const snapshot = { ...payload, tabId } as PerformanceSnapshot;
      const previous = performanceSnapshots.get(tabId);
      if (previous && !acceptsPerformanceSnapshot(previous, payload)) {
        sendResponse({ ok: false, ignored: true });
        return;
      }
      performanceSnapshots.set(tabId, snapshot);
      sendToPanelConnections({ type: "PERFORMANCE_SNAPSHOT", snapshot }, tabId);
      sendResponse({ ok: true });
      return;
    }

    if (message.type === "ACTIVE_MESSAGE_CHANGED") {
      const tabId = sender.tab?.id;
      if (typeof tabId === "number") {
        const previous = snapshots.get(tabId);
        if (!previous || previous.contentRuntimeId !== message.contentRuntimeId) {
          pendingActiveMessages.set(tabId, message);
          sendResponse({ ok: true, pending: true });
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
      const tabId = await validateStablePinTarget(sender, message.request, message.windowId);
      const before = normalizePinnedAssistantMessages((await chrome.storage.local.get("pinnedAssistantMessages")).pinnedAssistantMessages);
      const wasPinned = before.some(pin => pin.conversationKey === message.request.conversationKey.trim() && pin.messageId === message.request.messageId.trim());
      const pinned = await pinAuthority.setPin(message.request);
      const response: PinMutationResponse = {
        ok: true,
        type: "PIN_RESULT",
        operation: "added",
        pinned,
        evictedCount: Math.max(0, before.length + (wasPinned ? 0 : 1) - pinned.length),
      };
      sendResponse(response);
      // The mutation response is authoritative for the requesting content
      // document. Notify the page after acknowledging it so a nested message
      // during a cold content lifecycle cannot delay or swallow the result.
      queueMicrotask(() => {
        void chrome.tabs.sendMessage(tabId, { type: "PIN_CHANGED", pinned }).catch(() => undefined);
      });
      return;
    }

    if (message.type === "REMOVE_PIN") {
      const pinned = await pinAuthority.removePin(message.request);
      const tabId = await resolveTabId(sender, message.windowId);
      sendResponse({ ok: true, type: "PIN_RESULT", operation: "removed", pinned, evictedCount: 0 } satisfies PinMutationResponse);
      if (typeof tabId === "number") {
        queueMicrotask(() => {
          void chrome.tabs.sendMessage(tabId, { type: "PIN_CHANGED", pinned }).catch(() => undefined);
        });
      }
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
      const tabId = await resolveTabId(sender, message.windowId, message.tabId);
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
      const tab = await activeTab(sender, message.windowId);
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
    // A navigation creates a new content lifecycle. Do not let an open state
    // from the previous document make the first toggle of the new document
    // behave like a close.
    panelToggleState.markClosed(tabId);
    snapshots.delete(tabId);
    pendingActiveMessages.delete(tabId);
    performanceSnapshots.delete(tabId);
    void setTabPanel(tabId, true).catch(() => undefined);
    const next = contextFor(tab);
    if (next) sendToPanelConnections({ type: "PANEL_CONTEXT_CHANGED", context: next }, tabId);
    return;
  }
  if (!changeInfo.url) return;
  if (!isSidePanelUrl(tab.url)) rememberPanelTab(tab);
  panelToggleState.markClosed(tabId);
  snapshots.delete(tabId);
  pendingActiveMessages.delete(tabId);
  performanceSnapshots.delete(tabId);
  void setTabPanel(tabId, isSupportedChatGptUrl(changeInfo.url)).catch(() => undefined);
  const next = contextFor(tab);
  if (next) sendToPanelConnections({ type: "PANEL_CONTEXT_CHANGED", context: next }, tabId);
});

chrome.tabs.onRemoved.addListener(tabId => {
  snapshots.delete(tabId);
  pendingActiveMessages.delete(tabId);
  performanceSnapshots.delete(tabId);
  panelOptionState.delete(tabId);
  panelOptionInFlight.delete(tabId);
  panelConnectionOwners.delete(tabId);
  panelToggleState.markClosed(tabId);
  for (const [windowId, mappedTabId] of panelTabsByWindow) {
    if (mappedTabId === tabId) panelTabsByWindow.delete(windowId);
  }
  void pendingNavigation.clear(tabId);
});
