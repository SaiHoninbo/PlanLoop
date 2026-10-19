import { createPinAuthority } from "./pinAuthority.js";
import { createWorkflowStatusAuthority } from "./workflowStatusAuthority.js";
import { createPendingNavigationStore, targetPathForConversation } from "./pendingNavigation.js";
import { actionRoute, createPanelToggleController, createPanelToggleState, isSupportedChatGptUrl, isSupportedDiscussionProviderUrl, tabSpecificSidePanelOptions } from "./panelBinding.js";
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
import { createChromeLocalSettingsStorage } from "../shared/settingsStorage.js";
import {
  createSerializedQuickActionMutationProcessor,
  isQuickActionMutation,
} from "../shared/quickActionMutations.js";
import {
  asPanelWindowId,
  nextPanelBindingGeneration,
  resolveUniquePanelWindowId,
  shouldCommitPanelBinding,
} from "./panelWindowBinding.js";
import { WORKFLOW_STATUS_STORAGE_KEY } from "../shared/workflowStatus.js";
import {
  isDiscussionRuntimeMessage,
  type DiscussionRuntimeMessage,
  type DiscussionState,
  type DiscussionBinding,
  type DiscussionRuntimeResponse,
  isDiscussionBinding,
  isDiscussionHash,
  isDiscussionId,
  isDiscussionState,
  isVerifiedDiscussionRoute,
  discussionConversationId,
  discussionConversationIdentity,
  discussionProviderForRoute,
  discussionProviderForUrl,
  discussionRouteMatchesUrl,
  buildRelayEnvelope,
  normalizeRelayBody,
  sha256Hex,
  createDiscussionId,
  DISCUSSION_RESPONSE_TIMEOUT_MS,
} from "../shared/discussionProtocol.js";
import {
  createIdleDiscussionState,
  transitionDiscussionState,
} from "../shared/discussionStateMachine.js";
import { createDiscussionLayout, resolveOpenDiscussionRouteTabs, restoreDiscussionLayout } from "./discussionWindowLayout.js";

const snapshots = new Map<number, PanelSnapshot>();
const pendingActiveMessages = new Map<number, Extract<RuntimeMessage, { type: "ACTIVE_MESSAGE_CHANGED" }>>();
const performanceSnapshots = new Map<number, PerformanceSnapshot>();
const panelTabsByWindow = new Map<number, number>();
const panelConnectionOwners = new Map<number, PanelConnection>();
const panelBindingSuppressed = new Set<number>();
const pendingNavigationInFlight = new Set<string>();
const panelToggleState = createPanelToggleState();
let clipboardReadPermissionState: boolean | undefined;
const quickActionStorage = createChromeLocalSettingsStorage();
const processQuickActionMutation = quickActionStorage
  ? createSerializedQuickActionMutationProcessor(quickActionStorage)
  : null;

const DISCUSSION_SESSION_STORAGE_KEY = "planloop.discussion.active.v1";
let discussionState: DiscussionState | null = null;
let discussionRehydrationPromise: Promise<void> | null = null;
let discussionMutationQueue: Promise<void> = Promise.resolve();
let discussionCancellationEpoch = 0;
let discussionWakeRecoveryPromise: Promise<void> | null = null;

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
const pendingPanelActions = new Map<number, "panel" | "two-window-discussion" | "recent-discussions">();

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
    if (preferred?.windowId === windowId && isSupportedDiscussionProviderUrl(preferred.url)) return preferred;
    return undefined;
  }
  const mappedTabId = panelTabsByWindow.get(windowId);
  if (typeof mappedTabId === "number") {
    const mapped = await chrome.tabs.get(mappedTabId).catch(() => undefined);
    if (mapped?.windowId === windowId && isSupportedDiscussionProviderUrl(mapped.url)) return mapped;
    panelTabsByWindow.delete(windowId);
  }
  const windowTabs = await chrome.tabs.query({ windowId });
  const supportedTab = windowTabs.find(tab => tab.active && isSupportedDiscussionProviderUrl(tab.url))
    ?? windowTabs.find(tab => isSupportedDiscussionProviderUrl(tab.url));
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
  if (isSupportedDiscussionProviderUrl(tab.url)) {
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

function isDiscussionPanelSender(sender: chrome.runtime.MessageSender): boolean {
  return sender.id === chrome.runtime.id
    && sender.tab === undefined
    && typeof sender.url === "string"
    && sender.url === chrome.runtime.getURL("sidepanel.html");
}

function isDiscussionContentSender(sender: chrome.runtime.MessageSender): sender is chrome.runtime.MessageSender & { tab: chrome.tabs.Tab & { id: number }; frameId: number } {
  return sender.id === chrome.runtime.id
    && typeof sender.tab?.id === "number"
    && isSupportedDiscussionProviderUrl(sender.tab.url)
    && (sender.frameId === undefined || sender.frameId === 0);
}

function senderMatchesDiscussionBinding(sender: chrome.runtime.MessageSender, binding: DiscussionBinding | undefined): boolean {
  if (!binding || !isDiscussionContentSender(sender)) return false;
  const url = typeof sender.url === "string" ? sender.url : sender.tab.url;
  const expectedProvider = binding.providerId ?? "chatgpt";
  return discussionProviderForUrl(url) === expectedProvider && discussionRouteMatchesUrl(binding.route, url);
}

function discussionSenderPath(sender: chrome.runtime.MessageSender): string | undefined {
  const url = typeof sender.url === "string" ? sender.url : sender.tab?.url;
  if (typeof url !== "string" || !isSupportedDiscussionProviderUrl(url)) return undefined;
  try {
    const pathname = new URL(url).pathname;
    return pathname.length > 1 ? pathname.replace(/\/+$/u, "") : pathname;
  } catch {
    return undefined;
  }
}

/** Return the bound side for a content-originated control signal.  Content
 * pages may pause only their current destination operation; sender identity,
 * tab, route and operation id are all checked before the cancellation epoch
 * is advanced.  A promoted B runtime is accepted only for the one legal
 * candidate route transition. */
function authorizedDiscussionContentPause(
  sender: chrome.runtime.MessageSender,
  message: Extract<DiscussionRuntimeMessage, { type: "DISCUSSION_PAUSE" }>,
  state: DiscussionState | null,
): boolean {
  if (!state?.a || !state.b || !isDiscussionContentSender(sender)
    || state.activeOperationId === undefined || message.operationId !== state.activeOperationId
    || !["WAITING_RESPONSE", "PROMOTION_REPROBE_PENDING"].includes(state.phase)) return false;
  const senderUrl = typeof sender.url === "string" ? sender.url : sender.tab.url;
  const senderPath = discussionSenderPath(sender);
  const senderProvider = discussionProviderForUrl(senderUrl);
  if (senderPath === undefined || senderProvider === null) return false;
  const destinationSide = state.submitCommit?.destinationSide;
  if (destinationSide !== "A" && destinationSide !== "B") return false;
  const binding = destinationSide === "A" ? state.a : state.b;
  const bindingProvider = binding.providerId ?? "chatgpt";
  const routeMatches = senderProvider === bindingProvider && discussionRouteMatchesUrl(binding.route, senderUrl)
    || (destinationSide === "B" && bindingProvider === "chatgpt" && binding.route === "/"
      && state.promotionCandidateRoute === senderPath && discussionRouteMatchesUrl(senderPath, senderUrl));
  return sender.tab.id === binding.tabId && routeMatches;
}

async function rehydrateDiscussionState(): Promise<void> {
  if (discussionRehydrationPromise) return discussionRehydrationPromise;
  discussionRehydrationPromise = (async () => {
    try {
      const stored = await chrome.storage.session.get(DISCUSSION_SESSION_STORAGE_KEY);
      const candidate = stored[DISCUSSION_SESSION_STORAGE_KEY];
      // Runtime validators are the trust boundary. Invalid or stale state is
      // discarded rather than guessed or resumed.
      if (candidate && typeof candidate === "object" && "sessionId" in candidate) {
        discussionState = isDiscussionState(candidate) ? candidate : null;
      } else discussionState = null;
    } catch {
      discussionState = null;
    }
  })().finally(() => { discussionRehydrationPromise = null; });
  return discussionRehydrationPromise;
}

async function persistDiscussionState(next: DiscussionState | null): Promise<void> {
  // Storage is the commit point for session identity and submit intent.  Do
  // not publish a new in-memory state until the durable write succeeds; a
  // failed write must leave the previous state intact and fail closed.
  if (next !== null && !isDiscussionState(next)) throw new Error("Invalid discussion state cannot be persisted.");
  if (next) await chrome.storage.session.set({ [DISCUSSION_SESSION_STORAGE_KEY]: next });
  else await chrome.storage.session.remove(DISCUSSION_SESSION_STORAGE_KEY);
  discussionState = next;
}

/** Evaluate the persisted wall-clock deadline whenever the worker is awake. */
async function evaluateDiscussionDeadline(): Promise<void> {
  await rehydrateDiscussionState();
  const preSubmitRunning = discussionState?.phase === "RUNNING"
    && discussionState.relayId === undefined
    && discussionState.relayDirection === undefined
    && discussionState.submitCommit === undefined
    && discussionState.round === 0;
  if (!discussionState || (!preSubmitRunning
    && discussionState.phase !== "WAITING_RESPONSE" && discussionState.phase !== "PROMOTION_REPROBE_PENDING")
    || discussionState.responseDeadlineAt === undefined
    || Date.now() < discussionState.responseDeadlineAt) return;
  const operationId = discussionState.activeOperationId ?? createDiscussionId("operation");
  if (preSubmitRunning) {
    await commitDiscussionEvent({ type: "PAUSE", reason: "PAUSED_RESPONSE_TIMEOUT", operationId });
  } else {
    await commitDiscussionEvent({ type: "TIMEOUT", operationId });
  }
}

/**
 * Reconcile a source response after an MV3 worker wake without persisting the
 * response body.  The message id/signature pair is the durable authority;
 * the body is re-read only from the exact bound content runtime.
 */
async function reconcileDiscussionSourceAfterWake(): Promise<void> {
  if (discussionWakeRecoveryPromise) return discussionWakeRecoveryPromise;
  discussionWakeRecoveryPromise = (async () => {
    await rehydrateDiscussionState();
    const state = discussionState;
    if (!state || state.phase !== "RUNNING" || state.nextRoundPending === true || !state.a || !state.b
      || !state.sourceMessageId || !state.sourceSignature || !state.activeOperationId) return;
    // START persists the source identity and destination baseline before the
    // first SUBMIT_INTENT. If the worker sleeps in that narrow window there is
    // deliberately no relayId/direction yet; this is still recoverable as the
    // original first A→B operation, but only once and only with the persisted
    // source/destination identities unchanged.
    const preSubmitFirstRelay = state.relayDirection === undefined && state.relayId === undefined && state.submitCommit === undefined
      && state.round === 0 && state.assistantReceipt === undefined;
    if (!preSubmitFirstRelay && state.relayDirection === undefined) return;
    if (state.responseDeadlineAt !== undefined && Date.now() >= state.responseDeadlineAt) {
      await commitDiscussionEvent({ type: "PAUSE", reason: "PAUSED_RESPONSE_TIMEOUT", operationId: state.activeOperationId });
      return;
    }
    const recoveryEpoch = discussionCancellationEpoch;
    const sourceSide = state.relayDirection === "A_TO_B" || state.relayDirection === undefined ? "A" : "B";
    const source = sourceSide === "A" ? state.a : state.b;
    const operationId = state.activeOperationId ?? createDiscussionId("operation");
    const isWakeCurrent = (): boolean => discussionContextIsCurrent(recoveryEpoch, state.sessionId, state.sessionGeneration, operationId)
      && (sourceSide === "A" ? discussionState?.a?.bindingGeneration : discussionState?.b?.bindingGeneration) === source.bindingGeneration;
    const response = await sendDiscussionMessageBounded<DiscussionProbeResponse>(source.tabId, {
      type: "DISCUSSION_CONTENT_PROBE", sessionId: state.sessionId,
      sessionGeneration: state.sessionGeneration, operationId, bindingGeneration: source.bindingGeneration,
      sourceMessageId: state.sourceMessageId,
    }, state.responseDeadlineAt ?? Date.now() + 10_000);
    if (!isWakeCurrent()) return;
    if (state.responseDeadlineAt !== undefined && Date.now() >= state.responseDeadlineAt) {
      await commitDiscussionEvent({ type: "PAUSE", reason: "PAUSED_RESPONSE_TIMEOUT", operationId: state.activeOperationId });
      return;
    }
    if (!isDiscussionResponseFor(response, state.sessionId, state.sessionGeneration, operationId, source.bindingGeneration)) {
      await commitDiscussionEvent({ type: "PAUSE", reason: "PAUSED_SOURCE_CHANGED", ...(state.activeOperationId ? { operationId: state.activeOperationId } : {}) });
      return;
    }
    const probe = response.probe;
    const assistant = response.assistant;
    if (assistant?.tooLarge === true) {
      await commitDiscussionEvent({ type: "PAUSE", reason: "PAUSED_RESPONSE_TOO_LARGE", ...(state.activeOperationId ? { operationId: state.activeOperationId } : {}) });
      return;
    }
    if (assistant?.unsupportedContent === true) {
      await commitDiscussionEvent({ type: "PAUSE", reason: "PAUSED_UNSUPPORTED_RESPONSE_CONTENT", ...(state.activeOperationId ? { operationId: state.activeOperationId } : {}) });
      return;
    }
    if (!probe || probe.route !== source.route || probe.contentRuntimeId !== source.contentRuntimeId
      || !assistant || assistant.messageId !== state.sourceMessageId || assistant.signature !== state.sourceSignature
      || assistant.streaming !== false || typeof assistant.text !== "string" || assistant.text.length === 0) {
      await commitDiscussionEvent({ type: "PAUSE", reason: "PAUSED_SOURCE_CHANGED", ...(state.activeOperationId ? { operationId: state.activeOperationId } : {}) });
      return;
    }
    // The message id/signature were already persisted before the worker slept
    // and have just been revalidated against the exact source runtime.  Do not
    // mutate the live state or perform a redundant write here: a failed write
    // must never leave an in-memory state that is ahead of session storage.
    if (!isWakeCurrent()) return;
    // If the worker died before SUBMIT_INTENT, continue the already-authorized
    // relay from the re-read body. The body remains memory-only and is never
    // written to session/local storage.
    // A RUNNING state without an active operation is the intentional gap
    // between assistant receipt and next-round arming.  Never invent a new
    // operation here: doing so could duplicate a relay after a worker wake.
    if (!state.activeOperationId) return;
    if (!state.submitCommit && (state.relayDirection !== undefined || preSubmitFirstRelay)) {
      const destinationSide = state.relayDirection === "B_TO_A" ? "A" : "B";
      const destination = destinationSide === "A" ? state.a : state.b;
      const destinationProbe = await sendDiscussionMessageBounded<DiscussionProbeResponse>(destination!.tabId, {
        type: "DISCUSSION_CONTENT_PROBE", sessionId: state.sessionId,
        sessionGeneration: state.sessionGeneration, operationId, bindingGeneration: destination!.bindingGeneration,
      }, state.responseDeadlineAt ?? Date.now() + 10_000);
      if (!isWakeCurrent()) return;
      if (state.responseDeadlineAt !== undefined && Date.now() >= state.responseDeadlineAt) {
        await commitDiscussionEvent({ type: "PAUSE", reason: "PAUSED_RESPONSE_TIMEOUT", operationId: state.activeOperationId });
        return;
      }
      const destinationData = destinationProbe?.probe;
      const destinationBaseline = destinationProbe?.baseline;
      const freshDestinationBinding = destinationData
        ? discussionBindingFromProbe(destination!.tabId, destinationData, destination!.bindingGeneration)
        : undefined;
      if (!isDiscussionResponseFor(destinationProbe, state.sessionId, state.sessionGeneration, operationId, destination!.bindingGeneration)
        || !destinationData || destinationData.route !== destination!.route || destinationData.contentRuntimeId !== destination!.contentRuntimeId
        || !freshDestinationBinding
        || freshDestinationBinding.providerId !== (destination!.providerId ?? (destination!.route === "/" ? "chatgpt" : discussionProviderForRoute(destination!.route)))
        || (destination!.conversationIdentity !== undefined && freshDestinationBinding.conversationIdentity !== destination!.conversationIdentity)
        || !isDiscussionDestinationReady(destinationProbe)
        || typeof destinationBaseline?.lastUserMessageOrdinal !== "number"
        || typeof destinationBaseline.lastAssistantMessageOrdinal !== "number") {
        await commitDiscussionEvent({ type: "PAUSE", reason: "PAUSED_REBIND_REQUIRED", ...(state.activeOperationId ? { operationId: state.activeOperationId } : {}) });
        return;
      }
      if (state.destinationBaseline
        && (state.destinationBaseline.lastUserMessageOrdinal !== destinationBaseline.lastUserMessageOrdinal
          || state.destinationBaseline.lastAssistantMessageOrdinal !== destinationBaseline.lastAssistantMessageOrdinal)) {
        await commitDiscussionEvent({ type: "PAUSE", reason: "PAUSED_REBIND_REQUIRED", ...(state.activeOperationId ? { operationId: state.activeOperationId } : {}) });
        return;
      }
      const preparedState = structuredClone(state) as DiscussionState;
      preparedState.destinationBaseline = {
        tabId: destination!.tabId,
        providerId: freshDestinationBinding.providerId,
        ...(freshDestinationBinding.conversationIdentity ? { conversationIdentity: freshDestinationBinding.conversationIdentity } : {}),
        route: destination!.route,
        runtimeId: destination!.contentRuntimeId,
        lastUserMessageOrdinal: destinationBaseline.lastUserMessageOrdinal,
        lastAssistantMessageOrdinal: destinationBaseline.lastAssistantMessageOrdinal,
        destinationSide,
      };
      if (!isWakeCurrent()) return;
      if (state.responseDeadlineAt !== undefined && Date.now() >= state.responseDeadlineAt) {
        await commitDiscussionEvent({ type: "PAUSE", reason: "PAUSED_RESPONSE_TIMEOUT", operationId: state.activeOperationId });
        return;
      }
      try {
        await persistDiscussionState(preparedState);
      } catch {
        await commitDiscussionEvent({ type: "PAUSE", reason: "DISCUSSION_STORAGE_FAILED", ...(state.activeOperationId ? { operationId: state.activeOperationId } : {}) });
        return;
      }
      if (!isWakeCurrent()) return;
      if (state.responseDeadlineAt !== undefined && Date.now() >= state.responseDeadlineAt) {
        await commitDiscussionEvent({ type: "PAUSE", reason: "PAUSED_RESPONSE_TIMEOUT", operationId: state.activeOperationId });
        return;
      }
      await sendDiscussionRelay(operationId, assistant.text, sourceSide, destinationSide, source.bindingGeneration, destination!.bindingGeneration);
    }
  })().finally(() => { discussionWakeRecoveryPromise = null; });
  return discussionWakeRecoveryPromise;
}

function enqueueDiscussionWork(work: () => Promise<void>): Promise<void> {
  const task = discussionMutationQueue.then(work);
  discussionMutationQueue = task.then(() => undefined, () => undefined);
  return task;
}

/** Serialize the lifecycle's single provisional-route observation with the
 * session store before starting its restricted promotion probe.  This avoids
 * a route callback racing rehydrate/STOP and losing the count transition. */
function enqueueDiscussionPromotionTransition(expected: DiscussionState, pathname: string): void {
  const expectedEpoch = discussionCancellationEpoch;
  void enqueueDiscussionWork(async () => {
    await rehydrateDiscussionState();
    const current = discussionState;
    if (discussionCancellationEpoch !== expectedEpoch
      || !current || current.phase !== "WAITING_RESPONSE" || !current.b || current.sessionId !== expected.sessionId || current.sessionGeneration !== expected.sessionGeneration
      || current.b.tabId !== expected.b?.tabId || current.b.route !== "/"
      || !isVerifiedDiscussionRoute(pathname)
      || current.activeOperationId === undefined
      || current.promotionRouteTransitionCount === 1) return;
    const next = structuredClone(current) as DiscussionState;
    if ((current.promotionRouteTransitionCount ?? 0) === 0) {
      next.promotionRouteTransitionCount = 1;
      next.promotionCandidateRoute = pathname;
      try { await persistDiscussionState(next); } catch { return; }
    } else return;
    if (discussionCancellationEpoch !== expectedEpoch || !next.relayId) return;
    if (next.submitCommit?.point === "USER_RECEIPT_VERIFIED") {
      await reconcileDiscussionPromotion(next.relayId, next.submitCommit.userMessageOrdinal, expectedEpoch);
    } else if (next.activeOperationId
      && (next.submitCommit?.point === "SUBMIT_INTENT_PERSISTED" || next.submitCommit?.point === "SUBMIT_ACKNOWLEDGED")) {
      // A full document replacement can unload the old content runtime before
      // it emits USER_RECEIPT. Reconcile once against the promoted candidate
      // runtime; the exact marker remains the sole authority and resubmit is
      // never attempted.
      await recoverUnknownDiscussionSubmit(next.activeOperationId);
    }
  });
}

async function reconcileDiscussionTabLifecycle(tabId: number, nextUrl?: string, removed = false): Promise<void> {
  await rehydrateDiscussionState();
  const state = discussionState;
  if (!state || !state.a || !state.b) return;
  const matchesA = state.a.tabId === tabId;
  const matchesB = state.b.tabId === tabId;
  if (!matchesA && !matchesB) return;
  if (!["LAYOUT", "REPROBE", "FINAL_FREEZE", "READY", "RUNNING", "WAITING_RESPONSE", "PROMOTION_REPROBE_PENDING"].includes(state.phase)) return;
  // A single / -> /c/... transition is reconciled by the restricted
  // promotion probe.  All other route/document changes fence the session.
  const pathname = nextUrl ? (() => { try { return new URL(nextUrl).pathname; } catch { return null; } })() : null;
  if (!removed && matchesB && state.promotionRouteTransitions === 1 && nextUrl !== undefined
    && discussionRouteMatchesUrl(state.b.route, nextUrl)) return;
  if (!removed && matchesB && state.phase === "PROMOTION_REPROBE_PENDING"
    && nextUrl !== undefined && state.promotionCandidateRoute !== undefined
    && discussionRouteMatchesUrl(state.promotionCandidateRoute, nextUrl)) return;
  const legalPromotion = state.phase === "WAITING_RESPONSE" && matchesB && state.b.route === "/" && pathname !== null
    && nextUrl !== undefined && isSupportedChatGptUrl(nextUrl)
    && isVerifiedDiscussionRoute(pathname) && state.relayId !== undefined && (state.promotionRouteTransitions ?? 0) === 0
    && ((state.promotionRouteTransitionCount ?? 0) === 0 || state.promotionCandidateRoute === pathname);
  if (!removed && legalPromotion) {
    enqueueDiscussionPromotionTransition(state, pathname!);
    return;
  }
  const operationId = state.activeOperationId;
  const result = await commitDiscussionEvent({ type: "PAUSE", reason: "PAUSED_REBIND_REQUIRED", ...(operationId ? { operationId } : {}) });
  if (!result.ok) return;
}

/** Fence an in-flight layout synchronously when the browser reports a bound
 * tab/document lifecycle change.  The lifecycle reconciliation itself is
 * queued behind the layout mutation, so waiting for that callback to run
 * would leave a stale operation epoch and allow an old layout to commit. */
function fenceDiscussionForTabLifecycle(tabId: number, nextUrl?: string): void {
  const state = discussionState;
  if (!state?.a || !state.b) return;
  if (!["LAYOUT", "REPROBE", "FINAL_FREEZE", "READY", "RUNNING", "WAITING_RESPONSE", "PROMOTION_REPROBE_PENDING"].includes(state.phase)) return;
  if (state.a.tabId !== tabId && state.b.tabId !== tabId) return;
  const pathname = nextUrl ? (() => { try { return new URL(nextUrl).pathname; } catch { return null; } })() : null;
  if (state.phase === "PROMOTION_REPROBE_PENDING" && state.b.tabId === tabId
    && nextUrl !== undefined && state.promotionCandidateRoute !== undefined
    && discussionRouteMatchesUrl(state.promotionCandidateRoute, nextUrl)) return;
  const legalPromotion = state.phase === "WAITING_RESPONSE"
    && state.b.tabId === tabId && state.b.route === "/"
    && nextUrl !== undefined && isSupportedChatGptUrl(nextUrl)
    && pathname !== null && isVerifiedDiscussionRoute(pathname)
    && state.relayId !== undefined && state.relayDirection === "A_TO_B"
    && state.round === 0 && (state.promotionRouteTransitions ?? 0) === 0
    && ((state.promotionRouteTransitionCount ?? 0) === 0 || state.promotionCandidateRoute === pathname);
  if (legalPromotion) {
    enqueueDiscussionPromotionTransition(state, pathname!);
    return;
  }
  discussionCancellationEpoch += 1;
}

function isDiscussionPromotionLoadingOnly(tabId: number): boolean {
  const state = discussionState;
  return state !== null
    && (state.phase === "WAITING_RESPONSE" || state.phase === "PROMOTION_REPROBE_PENDING")
    && state.b?.tabId === tabId
    && state.b.route === "/"
    && state.relayDirection === "A_TO_B"
    && state.round === 0
    && state.relayId !== undefined
    && (state.promotionRouteTransitions ?? 0) === 0
    && (state.promotionRouteTransitionCount ?? 0) <= 1;
}

function publishDiscussionState(): void {
  if (!discussionState) return;
  // Discussion state is scoped to the panel bound to A; never broadcast relay
  // metadata to every side panel/window.
  sendToPanelConnections({ type: "DISCUSSION_STATE_UPDATE", state: discussionState }, discussionState.a?.tabId);
}

async function commitDiscussionEvent(event: Parameters<typeof transitionDiscussionState>[1]): Promise<Extract<DiscussionRuntimeResponse, { type: "DISCUSSION_OPERATION_RESULT" }>> {
  await rehydrateDiscussionState();
  if (!discussionState) return { type: "DISCUSSION_OPERATION_RESULT", ok: false, code: "DISCUSSION_NOT_ACTIVE", message: "沒有作用中的 discussion session。" };
  const result = transitionDiscussionState(discussionState, event);
  if (!result.ok) {
    // Validation failures that intentionally transition to PAUSED must be
    // durable; returning the cloned state without persisting it would leave
    // a WAITING_RESPONSE session eligible for an unsafe retry after wake.
    if (result.state.phase === "PAUSED" && discussionState.phase !== "PAUSED") {
      await persistDiscussionState(result.state);
      publishDiscussionState();
    }
    return { type: "DISCUSSION_OPERATION_RESULT", ok: false, code: result.code, message: result.message };
  }
  if (!isDiscussionState(result.state)) {
    return { type: "DISCUSSION_OPERATION_RESULT", ok: false, code: "DISCUSSION_STATE_INVALID", message: "discussion state transition failed closed。" };
  }
  try {
    await persistDiscussionState(result.state);
  } catch {
    return { type: "DISCUSSION_OPERATION_RESULT", ok: false, code: "DISCUSSION_STORAGE_FAILED", message: "discussion state 無法安全寫入 session storage，已停止操作。" };
  }
  publishDiscussionState();
  return { type: "DISCUSSION_OPERATION_RESULT", ok: true, state: result.state };
}

type DiscussionProbeResponse = {
  type?: unknown;
  sessionId?: unknown;
  sessionGeneration?: unknown;
  operationId?: unknown;
  bindingGeneration?: unknown;
  probe?: { providerId?: unknown; conversationIdentity?: unknown; route?: unknown; contentRuntimeId?: unknown; verifiedRoute?: unknown; displayGeometry?: unknown; destinationReadiness?: unknown };
  assistant?: { messageId?: unknown; ordinal?: unknown; signature?: unknown; text?: unknown; streaming?: unknown; tooLarge?: unknown; unsupportedContent?: unknown } | null;
  baseline?: { lastUserMessageOrdinal?: unknown; lastAssistantMessageOrdinal?: unknown };
  receipt?: { messageId?: unknown; ordinal?: unknown; markerPresent?: unknown; payloadSignatureCompatible?: unknown } | null;
};

function isDiscussionResponseFor(response: unknown, sessionId: string, sessionGeneration: number, operationId: string, expectedBindingGeneration?: number): response is DiscussionProbeResponse {
  if (!response || typeof response !== "object") return false;
  const candidate = response as DiscussionProbeResponse;
  const allowedKeys = new Set(["type", "sessionId", "sessionGeneration", "operationId", "probe", "assistant", "baseline", "receipt", "bindingGeneration"]);
  if (Object.keys(candidate as Record<string, unknown>).some(key => !allowedKeys.has(key))) return false;
  if (candidate.type !== "DISCUSSION_CONTENT_PROBE_RESULT" && candidate.type !== "DISCUSSION_CONTENT_REPROBE_RESULT") return false;
  if (candidate.sessionId !== sessionId || candidate.sessionGeneration !== sessionGeneration || candidate.operationId !== operationId) return false;
  if (candidate.bindingGeneration !== undefined
    && (typeof candidate.bindingGeneration !== "number" || !Number.isSafeInteger(candidate.bindingGeneration) || candidate.bindingGeneration < 0)) return false;
  if (expectedBindingGeneration !== undefined && candidate.bindingGeneration !== expectedBindingGeneration) return false;
  if (candidate.probe !== undefined) {
    if (!candidate.probe || typeof candidate.probe !== "object" || Array.isArray(candidate.probe)
      || Object.keys(candidate.probe as object).some(key => !["tabId", "providerId", "conversationIdentity", "route", "verifiedRoute", "contentRuntimeId", "displayGeometry", "destinationReadiness"].includes(key))) return false;
    const probe = candidate.probe as Record<string, unknown>;
    if (probe.tabId !== undefined && (typeof probe.tabId !== "number" || !Number.isSafeInteger(probe.tabId) || probe.tabId < 0)) return false;
    if (probe.route !== undefined && (typeof probe.route !== "string" || (probe.route !== "/" && !isVerifiedDiscussionRoute(probe.route)))) return false;
    if (probe.providerId !== undefined && probe.providerId !== "chatgpt" && probe.providerId !== "gemini") return false;
    if (probe.conversationIdentity !== undefined && (typeof probe.conversationIdentity !== "string" || !isDiscussionId(probe.conversationIdentity))) return false;
    if (probe.verifiedRoute !== undefined
      && probe.verifiedRoute !== null
      && (typeof probe.verifiedRoute !== "string" || !/^[A-Za-z0-9_-]+$/u.test(probe.verifiedRoute))) return false;
    if (typeof probe.route === "string" && probe.verifiedRoute !== undefined) {
      const expectedVerifiedRoute = discussionConversationId(probe.route);
      if (probe.verifiedRoute !== expectedVerifiedRoute) return false;
    }
    if (typeof probe.route === "string" && isVerifiedDiscussionRoute(probe.route)) {
      const expectedProvider = discussionProviderForRoute(probe.route);
      const expectedIdentity = discussionConversationIdentity(probe.route);
      if (probe.providerId !== undefined && probe.providerId !== expectedProvider) return false;
      if (expectedProvider === "gemini" && (probe.providerId !== "gemini" || probe.conversationIdentity !== expectedIdentity)) return false;
      if (probe.conversationIdentity !== undefined && probe.conversationIdentity !== expectedIdentity) return false;
    }
    if (probe.contentRuntimeId !== undefined && typeof probe.contentRuntimeId !== "string") return false;
    if (probe.displayGeometry !== undefined) {
      const geometry = probe.displayGeometry;
      if (!geometry || typeof geometry !== "object" || Array.isArray(geometry)
        || Object.keys(geometry as object).some(key => !["availLeft", "availTop", "availWidth", "availHeight"].includes(key))) return false;
      if (!(Object.values(geometry as Record<string, unknown>).every(value => typeof value === "number" && Number.isFinite(value)))) return false;
    }
    if (probe.destinationReadiness !== undefined) {
      const readiness = probe.destinationReadiness;
      if (!readiness || typeof readiness !== "object" || Array.isArray(readiness)
        || Object.keys(readiness as object).some(key => !["composerReady", "composerEmpty", "attachmentPresent", "uploadInProgress", "historicalEdit", "assistantStreaming"].includes(key))) return false;
      if (!Object.values(readiness as Record<string, unknown>).every(value => typeof value === "boolean")) return false;
    }
  }
  if (candidate.baseline !== undefined) {
    if (!candidate.baseline || typeof candidate.baseline !== "object" || Array.isArray(candidate.baseline)
      || Object.keys(candidate.baseline as object).some(key => !["lastUserMessageOrdinal", "lastAssistantMessageOrdinal"].includes(key))) return false;
    if (!Object.values(candidate.baseline as Record<string, unknown>).every(value => typeof value === "number" && Number.isSafeInteger(value))) return false;
  }
  if (candidate.receipt !== undefined && candidate.receipt !== null) {
    if (typeof candidate.receipt !== "object" || Array.isArray(candidate.receipt)
      || Object.keys(candidate.receipt as object).some(key => !["messageId", "ordinal", "markerPresent", "payloadSignatureCompatible"].includes(key))) return false;
    const receipt = candidate.receipt as Record<string, unknown>;
    if (typeof receipt.messageId !== "string" || !isDiscussionId(receipt.messageId)
      || typeof receipt.ordinal !== "number" || !Number.isSafeInteger(receipt.ordinal) || receipt.ordinal < 0
      || typeof receipt.markerPresent !== "boolean" || typeof receipt.payloadSignatureCompatible !== "boolean") return false;
  }
  if (candidate.assistant !== undefined && candidate.assistant !== null) {
    if (typeof candidate.assistant !== "object" || Array.isArray(candidate.assistant)
      || Object.keys(candidate.assistant as object).some(key => !["messageId", "ordinal", "signature", "text", "streaming", "tooLarge", "unsupportedContent"].includes(key))) return false;
    const assistant = candidate.assistant as Record<string, unknown>;
    const flagged = assistant.tooLarge === true || assistant.unsupportedContent === true;
    if (typeof assistant.messageId !== "string" || (!flagged && !isDiscussionId(assistant.messageId))
      || (flagged && assistant.messageId !== "" && !isDiscussionId(assistant.messageId))
      || typeof assistant.ordinal !== "number" || !Number.isSafeInteger(assistant.ordinal) || assistant.ordinal < 0
      || typeof assistant.signature !== "string" || (!flagged && !isDiscussionHash(assistant.signature))
      || (flagged && assistant.signature !== "" && !isDiscussionHash(assistant.signature))
      || typeof assistant.text !== "string" || (!flagged && assistant.text.length === 0) || typeof assistant.streaming !== "boolean"
      || (assistant.tooLarge !== undefined && typeof assistant.tooLarge !== "boolean")
      || (assistant.unsupportedContent !== undefined && typeof assistant.unsupportedContent !== "boolean")) return false;
  }
  return true;
}

function isDiscussionRelaySubmitResponse(response: unknown, sessionId: string, sessionGeneration: number, operationId: string, relayId: string): response is { type: "DISCUSSION_RELAY_SUBMIT_RESULT"; sessionId: string; sessionGeneration: number; operationId: string; relayId: string; accepted: boolean } {
  if (!response || typeof response !== "object") return false;
  const value = response as Record<string, unknown>;
  return Object.keys(value).every(key => ["type", "sessionId", "sessionGeneration", "operationId", "relayId", "accepted"].includes(key))
    && value.type === "DISCUSSION_RELAY_SUBMIT_RESULT"
    && value.sessionId === sessionId && value.sessionGeneration === sessionGeneration && value.operationId === operationId
    && value.relayId === relayId && typeof value.accepted === "boolean";
}

function isDiscussionAssistantProbeResponse(response: unknown, sessionId: string, sessionGeneration: number, operationId: string, relayId: string, expectedBindingGeneration?: number, expectedRoute?: string, expectedRuntimeId?: string): response is { sessionId: string; sessionGeneration: number; operationId: string; relayId: string; providerId?: "chatgpt" | "gemini"; conversationIdentity?: string; route: string; contentRuntimeId: string; bindingGeneration: number; messageId: string; ordinal: number; streaming: boolean; quietWindowMs: number; interveningUserMessage: boolean; tooLarge?: boolean; unsupportedContent?: boolean } {
  if (!response || typeof response !== "object") return false;
  const value = response as Record<string, unknown>;
  if (Object.keys(value).some(key => !["sessionId", "sessionGeneration", "operationId", "relayId", "providerId", "conversationIdentity", "route", "contentRuntimeId", "bindingGeneration", "messageId", "ordinal", "streaming", "quietWindowMs", "interveningUserMessage", "tooLarge", "unsupportedContent"].includes(key))) return false;
  const expectedProvider = expectedRoute === undefined ? undefined : expectedRoute === "/" ? "chatgpt" : discussionProviderForRoute(expectedRoute);
  const expectedIdentity = expectedRoute === undefined || expectedRoute === "/" ? undefined : discussionConversationIdentity(expectedRoute);
  return value.sessionId === sessionId && value.sessionGeneration === sessionGeneration && value.operationId === operationId
    && value.relayId === relayId && typeof value.route === "string" && (isVerifiedDiscussionRoute(value.route) || value.route === "/")
    && (value.providerId === undefined || value.providerId === "chatgpt" || value.providerId === "gemini")
    && (expectedProvider === undefined || value.providerId === expectedProvider || (expectedProvider === "chatgpt" && value.providerId === undefined))
    && (value.conversationIdentity === undefined || (typeof value.conversationIdentity === "string" && isDiscussionId(value.conversationIdentity)))
    && (expectedIdentity === undefined || value.conversationIdentity === expectedIdentity || (expectedProvider === "chatgpt" && value.conversationIdentity === undefined))
    && typeof value.contentRuntimeId === "string" && isDiscussionId(value.contentRuntimeId)
    && typeof value.bindingGeneration === "number" && Number.isSafeInteger(value.bindingGeneration) && value.bindingGeneration >= 0
    && (expectedBindingGeneration === undefined || value.bindingGeneration === expectedBindingGeneration)
    && (expectedRoute === undefined || value.route === expectedRoute)
    && (expectedRuntimeId === undefined || value.contentRuntimeId === expectedRuntimeId)
    && typeof value.messageId === "string" && ((value.tooLarge === true || value.unsupportedContent === true) ? (value.messageId === "" || isDiscussionId(value.messageId)) : isDiscussionId(value.messageId))
    && typeof value.ordinal === "number" && Number.isSafeInteger(value.ordinal) && value.ordinal >= 0
    && typeof value.streaming === "boolean" && typeof value.quietWindowMs === "number" && Number.isFinite(value.quietWindowMs)
    && typeof value.interveningUserMessage === "boolean"
    && (value.tooLarge === undefined || typeof value.tooLarge === "boolean")
    && (value.unsupportedContent === undefined || typeof value.unsupportedContent === "boolean");
}

function isDiscussionDestinationReady(probe: DiscussionProbeResponse | undefined): boolean {
  const readiness = probe?.probe?.destinationReadiness;
  if (!readiness || typeof readiness !== "object") return false;
  const value = readiness as Record<string, unknown>;
  return value.composerReady === true
    && value.composerEmpty === true
    && value.attachmentPresent === false
    && value.uploadInProgress === false
    && value.historicalEdit === false
    && value.assistantStreaming === false;
}

function discussionSideBinding(side: "A" | "B"): DiscussionState["a"] {
  return side === "A" ? discussionState?.a : discussionState?.b;
}

function discussionBindingFromProbe(
  tabId: number,
  probe: NonNullable<DiscussionProbeResponse["probe"]>,
  bindingGeneration: number,
): DiscussionBinding | undefined {
  if (typeof probe.route !== "string" || typeof probe.contentRuntimeId !== "string") return undefined;
  const routeProvider = probe.route === "/" ? "chatgpt" : discussionProviderForRoute(probe.route);
  if (!routeProvider || (probe.providerId !== undefined && probe.providerId !== routeProvider)) return undefined;
  const identity = probe.route === "/" ? undefined : discussionConversationIdentity(probe.route);
  if (identity && probe.conversationIdentity !== undefined && probe.conversationIdentity !== identity) return undefined;
  if (routeProvider === "gemini" && probe.conversationIdentity !== identity) return undefined;
  return {
    tabId,
    providerId: routeProvider,
    ...(identity ? { conversationIdentity: identity } : {}),
    route: probe.route,
    contentRuntimeId: probe.contentRuntimeId,
    bindingGeneration,
  };
}

async function canonicalDiscussionBindingForTab(binding: DiscussionBinding): Promise<DiscussionBinding | undefined> {
  const tab = await chrome.tabs.get(binding.tabId).catch(() => undefined);
  const actualProvider = discussionProviderForUrl(tab?.url);
  const routeProvider = binding.route === "/" ? "chatgpt" : discussionProviderForRoute(binding.route);
  if (!tab?.url || !actualProvider || !routeProvider || actualProvider !== routeProvider
    || (binding.providerId !== undefined && binding.providerId !== actualProvider)
    || !discussionRouteMatchesUrl(binding.route, tab.url)) return undefined;
  const identity = binding.route === "/" ? undefined : discussionConversationIdentity(binding.route);
  if ((binding.conversationIdentity !== undefined && binding.conversationIdentity !== identity)
    || (actualProvider === "gemini" && !identity)) return undefined;
  return {
    ...binding,
    providerId: actualProvider,
    ...(identity ? { conversationIdentity: identity } : {}),
  };
}

function discussionDestinationSide(): "A" | "B" {
  return discussionState?.relayDirection === "B_TO_A" ? "A" : "B";
}

function discussionOperationFailure(code: string, message: string): Extract<DiscussionRuntimeResponse, { type: "DISCUSSION_OPERATION_RESULT" }> {
  return { type: "DISCUSSION_OPERATION_RESULT", ok: false, code, message };
}

/** Bound every content-runtime observation by the persisted wall-clock
 * deadline.  A sleeping/disconnected tab must not extend a five-minute
 * discussion transaction merely because tabs.sendMessage never rejects. */
async function sendDiscussionMessageBounded<T>(tabId: number, message: unknown, deadlineAt: number): Promise<T | undefined> {
  const remaining = deadlineAt - Date.now();
  if (remaining <= 0) return undefined;
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      chrome.tabs.sendMessage(tabId, message) as Promise<T>,
      new Promise<undefined>(resolve => { timer = setTimeout(() => resolve(undefined), remaining); }),
    ]);
  } catch {
    return undefined;
  } finally {
    if (timer !== undefined) clearTimeout(timer);
  }
}

function discussionContextIsCurrent(epoch: number, sessionId: string, sessionGeneration: number, operationId?: string): boolean {
  return discussionCancellationEpoch === epoch
    && discussionState?.sessionId === sessionId
    && discussionState.sessionGeneration === sessionGeneration
    && (operationId === undefined || discussionState.activeOperationId === operationId);
}

async function pauseDiscussionOperation(operationId: string, reason: string, message: string): Promise<Extract<DiscussionRuntimeResponse, { type: "DISCUSSION_OPERATION_RESULT" }>> {
  const paused = await commitDiscussionEvent({ type: "PAUSE", reason, operationId });
  return paused.ok ? paused : discussionOperationFailure(reason, message);
}

async function sendDiscussionRelay(
  operationId: string,
  sourceText: string,
  sourceSide: "A" | "B",
  destinationSide: "A" | "B",
  sourceBindingGeneration: number,
  destinationBindingGenerationAtSubmit: number,
): Promise<Extract<DiscussionRuntimeResponse, { type: "DISCUSSION_OPERATION_RESULT" }>> {
  if (!discussionState?.a || !discussionState.b || discussionState.phase !== "RUNNING" || sourceSide === destinationSide) {
    return discussionOperationFailure("INVALID_PHASE", "Discussion is not ready for another relay.");
  }
  const operationEpoch = discussionCancellationEpoch;
  const sessionId = discussionState.sessionId;
  const sessionGeneration = discussionState.sessionGeneration;
  const isCurrent = (): boolean => discussionCancellationEpoch === operationEpoch
    && discussionState?.sessionId === sessionId
    && discussionState.sessionGeneration === sessionGeneration
    && discussionState.activeOperationId === operationId;
  let relayId: string;
  let envelope: string;
  let finalPayloadHash: string;
  try {
    relayId = createDiscussionId("relay");
    envelope = buildRelayEnvelope(relayId, sourceText);
    finalPayloadHash = await sha256Hex(normalizeRelayBody(sourceText));
    if (!isCurrent()) return discussionOperationFailure("PAUSED_SESSION_CANCELLED", "discussion operation 已被取消。");
  } catch (error) {
    const code = error instanceof Error && error.message === "PAUSED_RESPONSE_TOO_LARGE" ? "PAUSED_RESPONSE_TOO_LARGE" : "RELAY_PREPARE_FAILED";
    const paused = await commitDiscussionEvent({ type: "PAUSE", reason: code, operationId });
    return paused.ok ? paused : discussionOperationFailure(code, error instanceof Error ? error.message : "relay prepare failed");
  }
  // START persists the response deadline before the first relay so an MV3
  // wake cannot silently grant that transaction a fresh budget.  Later rounds
  // intentionally receive a new deadline when NEXT_ROUND clears it.
  const responseDeadlineAt = discussionState.responseDeadlineAt ?? Date.now() + DISCUSSION_RESPONSE_TIMEOUT_MS;
  if (Date.now() >= responseDeadlineAt) {
    return pauseDiscussionOperation(operationId, "PAUSED_RESPONSE_TIMEOUT", "discussion response deadline 已過期。");
  }
  const destinationBaseline = discussionState.destinationBaseline;
  const destinationBinding = destinationSide === "A" ? discussionState.a : discussionState.b;
  if (!destinationBaseline || !destinationBinding
    || destinationBaseline.tabId !== destinationBinding.tabId
    || destinationBaseline.route !== destinationBinding.route
    || destinationBaseline.runtimeId !== destinationBinding.contentRuntimeId
    || (destinationBaseline.destinationSide !== undefined && destinationBaseline.destinationSide !== destinationSide)) {
    return pauseDiscussionOperation(operationId, "PAUSED_REBIND_REQUIRED", "Destination baseline no longer matches the relay target.");
  }
  const intent = await commitDiscussionEvent({
    type: "SUBMIT_INTENT", operationId, relayId, direction: sourceSide === "A" ? "A_TO_B" : "B_TO_A", sourceBindingGeneration,
    destinationBindingGenerationAtSubmit, finalPayloadHash, responseDeadlineAt,
  });
  if (!intent.ok) return intent;
  if (!isCurrent()) return discussionOperationFailure("PAUSED_SESSION_CANCELLED", "discussion operation 已被取消。");
  const destination = destinationBinding;
  const submitResponseRaw = await sendDiscussionMessageBounded<unknown>(destination.tabId, {
    type: "DISCUSSION_RELAY_SUBMIT", sessionId: discussionState.sessionId,
    sessionGeneration: discussionState.sessionGeneration, relayId, envelope, finalPayloadHash,
    operationId, sourceSide, destinationSide, destinationRoute: destinationBinding.route,
    destinationContentRuntimeId: destinationBinding.contentRuntimeId, baselineUserOrdinal: destinationBaseline.lastUserMessageOrdinal,
    sourceBindingGeneration, destinationBindingGenerationAtSubmit, responseDeadlineAt,
  }, responseDeadlineAt);
  if (!isCurrent()) return discussionOperationFailure("PAUSED_SESSION_CANCELLED", "discussion operation 已被取消。");
  const submitResponse = isDiscussionRelaySubmitResponse(submitResponseRaw, discussionState.sessionId, discussionState.sessionGeneration, operationId, relayId)
    ? submitResponseRaw : undefined;
  if (submitResponse?.accepted !== true) {
    return recoverUnknownDiscussionSubmit(operationId);
  }
  if (!isCurrent()) return discussionOperationFailure("PAUSED_SESSION_CANCELLED", "discussion operation 已被取消。");
  const acknowledged = await commitDiscussionEvent({ type: "SUBMIT_ACK", operationId, relayId, destinationBindingGeneration: destinationBindingGenerationAtSubmit });
  if (acknowledged.ok) void chrome.tabs.sendMessage(destination.tabId, {
    type: "DISCUSSION_SUBMIT_ACK", sessionId: discussionState.sessionId,
    sessionGeneration: discussionState.sessionGeneration, operationId, relayId,
    destinationBindingGeneration: destinationBindingGenerationAtSubmit,
  }).catch(() => undefined);
  return acknowledged;
}

/** Reconcile a persisted submit intent without ever resubmitting the relay. */
async function recoverUnknownDiscussionSubmit(operationId: string): Promise<Extract<DiscussionRuntimeResponse, { type: "DISCUSSION_OPERATION_RESULT" }>> {
  await rehydrateDiscussionState();
  const state = discussionState;
  const commit = state?.submitCommit;
  const destinationSide = commit?.destinationSide;
  const destination = destinationSide === "A" ? state?.a : destinationSide === "B" ? state?.b : undefined;
  const baseline = state?.destinationBaseline;
  if (!state || state.phase !== "WAITING_RESPONSE" || (commit?.point !== "SUBMIT_INTENT_PERSISTED" && commit?.point !== "SUBMIT_ACKNOWLEDGED")
    || (destinationSide !== "A" && destinationSide !== "B")
    || !state.relayId || !destination || !baseline || !state.responseDeadlineAt) {
    return discussionOperationFailure("PAUSED_SUBMIT_OUTCOME_UNKNOWN", "Submit outcome is unknown and cannot be reconciled safely.");
  }
  // A persisted submit intent whose response deadline has already elapsed is
  // a deterministic timeout, not an unknown-submit outcome.  This check is
  // intentionally performed before any recovery probe so a worker wake can
  // never extend the operation beyond its durable deadline.
  if (Date.now() >= state.responseDeadlineAt) {
    return commitDiscussionEvent({ type: "TIMEOUT", operationId });
  }
  const recoveryEpoch = discussionCancellationEpoch;
  const recoverySessionId = state.sessionId;
  const recoverySessionGeneration = state.sessionGeneration;
  const confirmedDestinationSide: "A" | "B" = destinationSide;
  let response: DiscussionProbeResponse | undefined;
  for (let attempt = 0; attempt < 50 && Date.now() < state.responseDeadlineAt; attempt += 1) {
    response = await sendDiscussionMessageBounded<DiscussionProbeResponse>(destination.tabId, {
      type: "DISCUSSION_CONTENT_REPROBE", sessionId: state.sessionId, sessionGeneration: state.sessionGeneration,
      operationId, bindingGeneration: destination.bindingGeneration, restricted: true, relayId: state.relayId,
      baselineOrdinal: baseline.lastUserMessageOrdinal, finalPayloadHash: commit.finalPayloadHash,
    }, state.responseDeadlineAt);
    const candidateRoute = typeof response?.probe?.route === "string" ? response.probe.route : undefined;
    const candidateReceipt = response?.receipt;
    const candidateReceiptPresent = candidateReceipt !== null && candidateReceipt !== undefined
      && typeof candidateReceipt.messageId === "string" && isDiscussionId(candidateReceipt.messageId)
      && typeof candidateReceipt.ordinal === "number" && candidateReceipt.ordinal > baseline.lastUserMessageOrdinal
      && candidateReceipt.markerPresent === true;
    const candidateRouteAcceptable = candidateRoute === destination.route
      || (confirmedDestinationSide === "B" && state.b?.route === "/"
        && state.promotionRouteTransitions === 0 && isVerifiedDiscussionRoute(candidateRoute ?? ""));
    if (response !== undefined
      && isDiscussionResponseFor(response, state.sessionId, state.sessionGeneration, operationId, commit.destinationBindingGenerationAtSubmit)
      && candidateRouteAcceptable && candidateReceiptPresent) break;
    response = undefined;
    await new Promise<void>(resolve => setTimeout(resolve, 200));
  }
  if (Date.now() >= state.responseDeadlineAt) {
    return commitDiscussionEvent({ type: "TIMEOUT", operationId });
  }
  if (!discussionContextIsCurrent(recoveryEpoch, recoverySessionId, recoverySessionGeneration, operationId)) {
    return discussionOperationFailure("PAUSED_SESSION_CANCELLED", "discussion operation 已被取消。");
  }
  if (!isDiscussionResponseFor(response, state.sessionId, state.sessionGeneration, operationId, commit.destinationBindingGenerationAtSubmit)) {
    return commitDiscussionEvent({ type: "PAUSE", reason: "PAUSED_SUBMIT_OUTCOME_UNKNOWN", operationId });
  }
  const responseRoute = typeof response.probe?.route === "string" ? response.probe.route : undefined;
  const responseRuntime = typeof response.probe?.contentRuntimeId === "string" ? response.probe.contentRuntimeId : undefined;
  const legalPromotionCandidate = confirmedDestinationSide === "B" && state.b?.route === "/"
    && (state.promotionRouteTransitions ?? 0) === 0 && state.round === 0 && state.relayDirection === "A_TO_B"
    && responseRoute !== undefined && isVerifiedDiscussionRoute(responseRoute);
  if (responseRoute === undefined || responseRuntime === undefined
    || (!legalPromotionCandidate && (responseRoute !== destination.route || responseRuntime !== destination.contentRuntimeId))) {
    return commitDiscussionEvent({ type: "PAUSE", reason: "PAUSED_SUBMIT_OUTCOME_UNKNOWN", operationId });
  }
  const receipt = response?.receipt;
  const receiptIsExact = receipt && typeof receipt.messageId === "string" && isDiscussionId(receipt.messageId)
    && typeof receipt.ordinal === "number"
    && receipt.ordinal > baseline.lastUserMessageOrdinal
    && receipt.markerPresent === true;
  if (!receiptIsExact) return commitDiscussionEvent({ type: "PAUSE", reason: "PAUSED_SUBMIT_OUTCOME_UNKNOWN", operationId });
  if (!discussionContextIsCurrent(recoveryEpoch, recoverySessionId, recoverySessionGeneration, operationId)) {
    return discussionOperationFailure("PAUSED_SESSION_CANCELLED", "discussion operation 已被取消。");
  }
  if (commit.point === "SUBMIT_INTENT_PERSISTED") {
    const acknowledged = await commitDiscussionEvent({ type: "SUBMIT_ACK", operationId, relayId: state.relayId, destinationBindingGeneration: commit.destinationBindingGenerationAtSubmit });
    if (!acknowledged.ok) return acknowledged;
  }
  const receiptResult = await commitDiscussionEvent({
    type: "USER_RECEIPT", operationId, relayId: state.relayId, destinationSide: confirmedDestinationSide,
    route: responseRoute, contentRuntimeId: responseRuntime, bindingGeneration: commit.destinationBindingGenerationAtSubmit,
    messageId: receipt.messageId as string, ordinal: receipt.ordinal as number, markerPresent: true,
    payloadSignatureCompatible: receipt.payloadSignatureCompatible === true,
  });
  if (!discussionContextIsCurrent(recoveryEpoch, recoverySessionId, recoverySessionGeneration, operationId)) {
    return discussionOperationFailure("PAUSED_SESSION_CANCELLED", "discussion operation 已被取消。");
  }
  if (!receiptResult.ok) return receiptResult;
  const promotionState = discussionState;
  const promotionCandidateReady = promotionState?.b?.route === "/"
    && promotionState.promotionRouteTransitions === 0
    && promotionState.round === 0
    && promotionState.relayDirection === "A_TO_B"
    && isVerifiedDiscussionRoute(responseRoute);
  if (promotionCandidateReady) {
    if (promotionState.promotionRouteTransitionCount === 0) {
      const promotedCandidate = structuredClone(promotionState) as DiscussionState;
      promotedCandidate.promotionRouteTransitionCount = 1;
      promotedCandidate.promotionCandidateRoute = responseRoute;
      try {
        await persistDiscussionState(promotedCandidate);
      } catch {
        return discussionOperationFailure("DISCUSSION_STORAGE_FAILED", "discussion state 無法安全寫入 session storage，已停止操作。");
      }
    }
    const readyPromotionState = discussionState;
    if (readyPromotionState?.promotionRouteTransitionCount === 1
      && readyPromotionState.promotionCandidateRoute === responseRoute) {
      return reconcileDiscussionPromotion(state.relayId, receipt.ordinal as number, discussionCancellationEpoch);
    }
  }
  const current = discussionState;
  // A provisional B root is never an assistant authority.  If the worker
  // wakes after the user receipt but before route promotion, only the
  // restricted promotion probe may continue; probing the root could accept
  // an unrelated assistant response as the relay's causal reply.
  if (current?.b?.route === "/" && confirmedDestinationSide === "B"
    && current.promotionRouteTransitions === 0
    && current.relayDirection === "A_TO_B") {
    return commitDiscussionEvent({ type: "PAUSE", reason: "PAUSED_USER_RECEIPT_UNPROVEN", operationId });
  }
  const currentDestination = confirmedDestinationSide === "A" ? current?.a : current?.b;
  if (!current || !currentDestination) return receiptResult;
  const assistantRecoveryEpoch = discussionCancellationEpoch;
  const assistantStartedAt = Date.now();
  for (let attempt = 0; attempt < 1500 && Date.now() < state.responseDeadlineAt; attempt += 1) {
    if (discussionCancellationEpoch !== assistantRecoveryEpoch) return discussionOperationFailure("PAUSED_SESSION_CANCELLED", "discussion operation 已被取消。");
    const raw = await sendDiscussionMessageBounded<unknown>(currentDestination.tabId, {
      type: "DISCUSSION_ASSISTANT_PROBE", sessionId: current.sessionId,
      sessionGeneration: current.sessionGeneration, operationId,
      relayId: state.relayId, userOrdinal: receipt.ordinal, startedAt: assistantStartedAt,
      bindingGeneration: currentDestination.bindingGeneration,
    }, state.responseDeadlineAt);
    const assistant = isDiscussionAssistantProbeResponse(raw, current.sessionId, current.sessionGeneration, operationId, state.relayId, currentDestination.bindingGeneration, currentDestination.route, currentDestination.contentRuntimeId) ? raw : undefined;
    if (assistant?.tooLarge) return pauseDiscussionOperation(operationId, "PAUSED_RESPONSE_TOO_LARGE", "assistant response 超過 32 KiB 限制。");
    if (assistant?.unsupportedContent) return pauseDiscussionOperation(operationId, "PAUSED_UNSUPPORTED_RESPONSE_CONTENT", "assistant response 不是可轉送的純文字內容。");
    if (assistant?.streaming === false && assistant.quietWindowMs >= 600) {
      const assistantResult = await commitDiscussionEvent({
        type: "ASSISTANT_RECEIPT", operationId, relayId: state.relayId,
        destinationSide: confirmedDestinationSide, route: currentDestination.route,
        contentRuntimeId: currentDestination.contentRuntimeId,
        bindingGeneration: currentDestination.bindingGeneration, messageId: assistant.messageId,
        ordinal: assistant.ordinal, streaming: false, quietWindowMs: assistant.quietWindowMs,
        interveningUserMessage: assistant.interveningUserMessage,
      });
      if (assistantResult.ok && assistantResult.state.phase === "RUNNING") return startNextDiscussionRelay(createDiscussionId("operation"));
      return assistantResult;
    }
    await new Promise<void>(resolve => setTimeout(resolve, 200));
  }
  return commitDiscussionEvent({ type: "TIMEOUT", operationId });
}

/** Resume the post-receipt wait without re-reading or re-submitting the user
 * relay.  This is the recovery path for a worker pause that happened after
 * USER_RECEIPT_VERIFIED but before ASSISTANT_RECEIPT. */
async function recoverDiscussionAssistantAfterReceipt(operationId: string): Promise<Extract<DiscussionRuntimeResponse, { type: "DISCUSSION_OPERATION_RESULT" }>> {
  await rehydrateDiscussionState();
  const state = discussionState;
  const commit = state?.submitCommit;
  const destinationSide = commit?.destinationSide;
  const destination = destinationSide === "A" ? state?.a : destinationSide === "B" ? state?.b : undefined;
  const userOrdinal = commit?.point === "USER_RECEIPT_VERIFIED" ? commit.userMessageOrdinal : undefined;
  if (!state || state.phase !== "WAITING_RESPONSE" || commit?.point !== "USER_RECEIPT_VERIFIED"
    || (destinationSide !== "A" && destinationSide !== "B") || !destination || !state.relayId
    || typeof userOrdinal !== "number" || !Number.isSafeInteger(userOrdinal)) {
    return discussionOperationFailure("PAUSED_ASSISTANT_RECEIPT_UNPROVEN", "Assistant receipt cannot be reconciled safely.");
  }
  // Never probe assistant causality while B is still the provisional root.
  // A pending promotion must be reconciled through the read-only candidate
  // route probe; without a candidate transition, fail closed and wait for a
  // fresh lifecycle event instead of accepting a root response.
  if (destinationSide === "B" && state.b?.route === "/"
    && state.promotionRouteTransitions === 0
    && state.relayDirection === "A_TO_B") {
    if (state.promotionRouteTransitionCount === 1 && state.promotionCandidateRoute) {
      return reconcileDiscussionPromotion(state.relayId, userOrdinal, discussionCancellationEpoch);
    }
    return commitDiscussionEvent({ type: "PAUSE", reason: "PAUSED_USER_RECEIPT_UNPROVEN", operationId });
  }
  const recoveryEpoch = discussionCancellationEpoch;
  const startedAt = Date.now();
  const deadline = state.responseDeadlineAt ?? startedAt;
  for (let attempt = 0; attempt < 1500 && Date.now() < deadline; attempt += 1) {
    if (discussionCancellationEpoch !== recoveryEpoch) return discussionOperationFailure("PAUSED_SESSION_CANCELLED", "discussion operation 已被取消。");
    if (Date.now() >= deadline) return commitDiscussionEvent({ type: "TIMEOUT", operationId });
    const raw = await sendDiscussionMessageBounded<unknown>(destination.tabId, {
      type: "DISCUSSION_ASSISTANT_PROBE", sessionId: state.sessionId,
      sessionGeneration: state.sessionGeneration, operationId,
      relayId: state.relayId, userOrdinal, startedAt,
      bindingGeneration: destination.bindingGeneration,
    }, deadline);
    const assistant = isDiscussionAssistantProbeResponse(raw, state.sessionId, state.sessionGeneration, operationId, state.relayId, destination.bindingGeneration, destination.route, destination.contentRuntimeId) ? raw : undefined;
    if (assistant?.tooLarge) return pauseDiscussionOperation(operationId, "PAUSED_RESPONSE_TOO_LARGE", "assistant response 超過 32 KiB 限制。");
    if (assistant?.unsupportedContent) return pauseDiscussionOperation(operationId, "PAUSED_UNSUPPORTED_RESPONSE_CONTENT", "assistant response 不是可轉送的純文字內容。");
    if (assistant?.streaming === false && assistant.quietWindowMs >= 600) {
      const received = await commitDiscussionEvent({
        type: "ASSISTANT_RECEIPT", operationId, relayId: state.relayId,
        destinationSide, route: destination.route, contentRuntimeId: destination.contentRuntimeId,
        bindingGeneration: destination.bindingGeneration, messageId: assistant.messageId,
        ordinal: assistant.ordinal, streaming: false, quietWindowMs: assistant.quietWindowMs,
        interveningUserMessage: assistant.interveningUserMessage,
      });
      if (received.ok && received.state.phase === "RUNNING") return startNextDiscussionRelay(createDiscussionId("operation"));
      return received;
    }
    await new Promise<void>(resolve => setTimeout(resolve, 200));
  }
  return commitDiscussionEvent({ type: "PAUSE", reason: "PAUSED_ASSISTANT_RECEIPT_UNPROVEN", operationId });
}

async function startNextDiscussionRelay(operationId: string): Promise<Extract<DiscussionRuntimeResponse, { type: "DISCUSSION_OPERATION_RESULT" }>> {
  await rehydrateDiscussionState();
  if (!discussionState?.a || !discussionState.b || discussionState.phase !== "RUNNING") {
    return discussionOperationFailure("INVALID_PHASE", "Discussion is not ready for the next round.");
  }
  const operationEpoch = discussionCancellationEpoch;
  const sessionId = discussionState.sessionId;
  const sessionGeneration = discussionState.sessionGeneration;
  const isCurrent = (): boolean => discussionCancellationEpoch === operationEpoch
    && discussionState?.sessionId === sessionId
    && discussionState.sessionGeneration === sessionGeneration
    && discussionState.activeOperationId === operationId;
  // NEXT_ROUND is a durable prepare commit.  A worker wake can observe the
  // already-armed RUNNING/nextRoundPending state; in that case continue the
  // probes with the existing operation instead of dispatching NEXT_ROUND a
  // second time (which would fail because the assistant receipt was cleared).
  if (discussionState.nextRoundPending !== true) {
    const cleared = await commitDiscussionEvent({ type: "NEXT_ROUND", operationId });
    if (!cleared.ok) return cleared;
    if (!isCurrent()) return discussionOperationFailure("PAUSED_SESSION_CANCELLED", "discussion operation 已被取消。");
  } else if (discussionState.activeOperationId !== operationId) {
    return discussionOperationFailure("PAUSED_SESSION_CANCELLED", "next-round operation identity 已過期。");
  }
  const stateAfterClear = structuredClone(discussionState) as DiscussionState;
  if (!stateAfterClear?.a || !stateAfterClear.b) return discussionOperationFailure("BINDINGS_REQUIRED", "A/B bindings are unavailable.");
  const sourceSide = stateAfterClear.relayDirection === "A_TO_B" ? "B" : "A";
  const destinationSide = sourceSide === "A" ? "B" : "A";
  // Keep the previous direction while probes are pending.  A failed probe is
  // persisted as a pause; assigning the next direction before its baseline is
  // validated would make a rehydrated state pair the old baseline with the
  // wrong destination side.
  stateAfterClear.activeOperationId = operationId;
  try {
    await persistDiscussionState(stateAfterClear);
  } catch {
    return discussionOperationFailure("DISCUSSION_STORAGE_FAILED", "discussion state 無法安全寫入 session storage，已停止操作。");
  }
  const sourceBinding = sourceSide === "A" ? stateAfterClear.a : stateAfterClear.b;
  const destinationBinding = destinationSide === "A" ? stateAfterClear.a : stateAfterClear.b;
  const probeDeadlineAt = Date.now() + 10_000;
  const [aProbe, bProbe] = await Promise.all([
    sendDiscussionMessageBounded<DiscussionProbeResponse>(stateAfterClear.a.tabId, {
      type: "DISCUSSION_CONTENT_PROBE", sessionId: stateAfterClear.sessionId,
      sessionGeneration: stateAfterClear.sessionGeneration, operationId, bindingGeneration: stateAfterClear.a.bindingGeneration,
    }, probeDeadlineAt),
    sendDiscussionMessageBounded<DiscussionProbeResponse>(stateAfterClear.b.tabId, {
      type: "DISCUSSION_CONTENT_PROBE", sessionId: stateAfterClear.sessionId,
      sessionGeneration: stateAfterClear.sessionGeneration, operationId, bindingGeneration: stateAfterClear.b.bindingGeneration,
    }, probeDeadlineAt),
  ]) as [DiscussionProbeResponse | undefined, DiscussionProbeResponse | undefined];
  if (!isCurrent()) return discussionOperationFailure("PAUSED_SESSION_CANCELLED", "discussion operation 已被取消。");
  if (!isDiscussionResponseFor(aProbe, stateAfterClear.sessionId, stateAfterClear.sessionGeneration, operationId, sourceBinding.bindingGeneration)
    || !isDiscussionResponseFor(bProbe, stateAfterClear.sessionId, stateAfterClear.sessionGeneration, operationId, destinationBinding.bindingGeneration)) {
    return commitDiscussionEvent({ type: "PAUSE", reason: "PAUSED_REBIND_REQUIRED", operationId });
  }
  const sourceProbe = sourceSide === "A" ? aProbe : bProbe;
  const destinationProbe = destinationSide === "A" ? aProbe : bProbe;
  const source = sourceProbe?.assistant;
  const sourceProbeData = sourceProbe?.probe;
  const destinationProbeData = destinationProbe?.probe;
  const destinationBaseline = destinationProbe?.baseline;
  if (source?.tooLarge === true) {
    return pauseDiscussionOperation(operationId, "PAUSED_RESPONSE_TOO_LARGE", "source assistant response 超過 32 KiB 限制。");
  }
  if (source?.unsupportedContent === true) {
    return pauseDiscussionOperation(operationId, "PAUSED_UNSUPPORTED_RESPONSE_CONTENT", "source assistant response 不是可轉送的純文字內容。");
  }
  if (!sourceProbeData || !destinationProbeData || typeof sourceProbeData.route !== "string" || typeof sourceProbeData.contentRuntimeId !== "string"
    || typeof destinationProbeData.route !== "string" || typeof destinationProbeData.contentRuntimeId !== "string"
    || !isDiscussionDestinationReady(destinationProbe)
    || !source || typeof source.messageId !== "string" || !isDiscussionId(source.messageId) || !isDiscussionHash(source.signature) || source.streaming !== false || typeof source.text !== "string"
    || typeof destinationBaseline?.lastUserMessageOrdinal !== "number" || typeof destinationBaseline.lastAssistantMessageOrdinal !== "number") {
    return commitDiscussionEvent({ type: "PAUSE", reason: "PAUSED_REBIND_REQUIRED", operationId });
  }
  if (sourceProbeData.route !== sourceBinding.route || sourceProbeData.contentRuntimeId !== sourceBinding.contentRuntimeId
    || destinationProbeData.route !== destinationBinding.route || destinationProbeData.contentRuntimeId !== destinationBinding.contentRuntimeId) {
    return commitDiscussionEvent({ type: "PAUSE", reason: "PAUSED_REBIND_REQUIRED", operationId });
  }
  const freshSourceBinding = discussionBindingFromProbe(sourceBinding.tabId, sourceProbeData, sourceBinding.bindingGeneration);
  const freshDestinationBinding = discussionBindingFromProbe(destinationBinding.tabId, destinationProbeData, destinationBinding.bindingGeneration);
  if (!freshSourceBinding || !freshDestinationBinding
    || freshSourceBinding.providerId !== (sourceBinding.providerId ?? (sourceBinding.route === "/" ? "chatgpt" : discussionProviderForRoute(sourceBinding.route)))
    || (sourceBinding.conversationIdentity !== undefined && freshSourceBinding.conversationIdentity !== sourceBinding.conversationIdentity)
    || freshDestinationBinding.providerId !== (destinationBinding.providerId ?? (destinationBinding.route === "/" ? "chatgpt" : discussionProviderForRoute(destinationBinding.route)))
    || (destinationBinding.conversationIdentity !== undefined && freshDestinationBinding.conversationIdentity !== destinationBinding.conversationIdentity)) {
    return commitDiscussionEvent({ type: "PAUSE", reason: "PAUSED_REBIND_REQUIRED", operationId });
  }
  if (!isCurrent()) return discussionOperationFailure("PAUSED_SESSION_CANCELLED", "discussion operation 已被取消。");
  const preparedState = structuredClone(discussionState) as DiscussionState;
  preparedState.destinationBaseline = {
    tabId: destinationBinding.tabId,
    providerId: freshDestinationBinding.providerId,
    ...(freshDestinationBinding.conversationIdentity ? { conversationIdentity: freshDestinationBinding.conversationIdentity } : {}),
    route: destinationProbeData.route,
    runtimeId: destinationProbeData.contentRuntimeId,
    lastUserMessageOrdinal: destinationBaseline.lastUserMessageOrdinal, lastAssistantMessageOrdinal: destinationBaseline.lastAssistantMessageOrdinal,
    destinationSide,
  };
  preparedState.relayDirection = sourceSide === "A" ? "A_TO_B" : "B_TO_A";
  preparedState.nextRoundPending = false;
  preparedState.sourceMessageId = source.messageId;
  preparedState.sourceSignature = source.signature;
  try {
    await persistDiscussionState(preparedState);
  } catch {
    return discussionOperationFailure("DISCUSSION_STORAGE_FAILED", "discussion state 無法安全寫入 session storage，已停止操作。");
  }
  if (!isCurrent()) return discussionOperationFailure("PAUSED_SESSION_CANCELLED", "discussion operation 已被取消。");
  return sendDiscussionRelay(operationId, source.text, sourceSide, destinationSide, sourceBinding.bindingGeneration, destinationBinding.bindingGeneration);
}

/** Complete the one permitted provisional B (/) route promotion after a
 * verified relay receipt. This is shared by the normal receipt path and the
 * unknown-submit reconciliation path so a worker wake can never leave B in a
 * half-promoted state or resubmit the relay. */
async function reconcileDiscussionPromotion(relayId: string, userOrdinal: number, operationEpoch: number): Promise<Extract<DiscussionRuntimeResponse, { type: "DISCUSSION_OPERATION_RESULT" }>> {
  await rehydrateDiscussionState();
  const state = discussionState;
  const promotionAlreadyPending = state?.phase === "PROMOTION_REPROBE_PENDING";
  if (!state?.b || (!promotionAlreadyPending && state.phase !== "WAITING_RESPONSE") || state.activeOperationId === undefined
    || state.submitCommit?.point !== "USER_RECEIPT_VERIFIED"
    || state.b.route !== "/" || state.promotionRouteTransitions !== 0) {
    return discussionOperationFailure("PAUSED_USER_RECEIPT_UNPROVEN", "Promotion is no longer available.");
  }
  // The content runtime can observe its own user-message receipt before the
  // tab lifecycle callback reports the / -> /c/... transition.  Keep the
  // relay in WAITING_RESPONSE and defer promotion until that authoritative
  // transition arrives; never probe the provisional root runtime.
  if ((state.promotionRouteTransitionCount ?? 0) === 0) return { type: "DISCUSSION_OPERATION_RESULT", ok: true, state };
  if ((state.promotionRouteTransitionCount ?? 0) !== 1 || !state.promotionCandidateRoute) {
    return discussionOperationFailure("PAUSED_USER_RECEIPT_UNPROVEN", "Promotion route transition is invalid.");
  }
  const promotionSessionId = state.sessionId;
  const promotionSessionGeneration = state.sessionGeneration;
  const isCurrent = (): boolean => discussionCancellationEpoch === operationEpoch
    && discussionState?.sessionId === promotionSessionId
    && discussionState.sessionGeneration === promotionSessionGeneration
    && discussionState.relayId === relayId;
  if (!isCurrent()) return discussionOperationFailure("PAUSED_SESSION_CANCELLED", "discussion operation 已被取消。");
  const promotionOperationId = promotionAlreadyPending
    ? state.activeOperationId
    : createDiscussionId("operation");
  if (state.responseDeadlineAt !== undefined && Date.now() >= state.responseDeadlineAt) {
    return commitDiscussionEvent({ type: "TIMEOUT", operationId: state.activeOperationId });
  }
  if (!promotionAlreadyPending) {
    const started = await commitDiscussionEvent({ type: "PROMOTION_REPROBE_STARTED", operationId: promotionOperationId, relayId });
    if (!started.ok) return started;
    if (!isCurrent()) return discussionOperationFailure("PAUSED_SESSION_CANCELLED", "discussion operation 已被取消。");
  }
  if (state.responseDeadlineAt !== undefined && Date.now() >= state.responseDeadlineAt) {
    return commitDiscussionEvent({ type: "TIMEOUT", operationId: promotionOperationId });
  }
  const promotionProbeDeadline = Math.min(state.responseDeadlineAt ?? Date.now(), Date.now() + 10_000);
  let promotionProbe: DiscussionProbeResponse | undefined;
  for (let attempt = 0; attempt < 50 && Date.now() < promotionProbeDeadline; attempt += 1) {
    if (!isCurrent()) return discussionOperationFailure("PAUSED_SESSION_CANCELLED", "discussion operation 已被取消。");
    const candidateProbe = await sendDiscussionMessageBounded<DiscussionProbeResponse>(state.b.tabId, {
      type: "DISCUSSION_CONTENT_REPROBE", sessionId: state.sessionId,
      sessionGeneration: state.sessionGeneration, operationId: promotionOperationId,
      bindingGeneration: state.b.bindingGeneration, restricted: true,
      relayId, baselineOrdinal: userOrdinal, finalPayloadHash: state.submitCommit?.finalPayloadHash, inclusiveReceipt: true,
    }, promotionProbeDeadline);
    const candidate = candidateProbe?.probe;
    const exactReceipt = Boolean(candidateProbe?.receipt
      && typeof candidateProbe.receipt.messageId === "string"
      && isDiscussionId(candidateProbe.receipt.messageId)
      && typeof candidateProbe.receipt.ordinal === "number"
      && candidateProbe.receipt.ordinal >= userOrdinal
      && candidateProbe.receipt.markerPresent === true);
    if (isDiscussionResponseFor(candidateProbe, state.sessionId, state.sessionGeneration, promotionOperationId, state.b.bindingGeneration)
      && candidate && typeof candidate.route === "string" && typeof candidate.contentRuntimeId === "string"
      && candidate.providerId === "chatgpt"
      && isVerifiedDiscussionRoute(candidate.route) && candidate.route === state.promotionCandidateRoute && exactReceipt) {
      promotionProbe = candidateProbe;
      break;
    }
    if (Date.now() < promotionProbeDeadline) await new Promise<void>(resolve => setTimeout(resolve, 200));
  }
  if (!isCurrent()) return discussionOperationFailure("PAUSED_SESSION_CANCELLED", "discussion operation 已被取消。");
  if (state.responseDeadlineAt !== undefined && Date.now() >= state.responseDeadlineAt) {
    return commitDiscussionEvent({ type: "TIMEOUT", operationId: promotionOperationId });
  }
  const candidate = promotionProbe?.probe;
  const exactReceipt = Boolean(promotionProbe?.receipt
    && typeof promotionProbe.receipt.messageId === "string"
    && isDiscussionId(promotionProbe.receipt.messageId)
    && typeof promotionProbe.receipt.ordinal === "number"
    && promotionProbe.receipt.ordinal >= userOrdinal
    && promotionProbe.receipt.markerPresent === true);
  if (!isDiscussionResponseFor(promotionProbe, state.sessionId, state.sessionGeneration, promotionOperationId, state.b.bindingGeneration)
    || !candidate || typeof candidate.route !== "string" || typeof candidate.contentRuntimeId !== "string"
    || candidate.providerId !== "chatgpt"
    || !isVerifiedDiscussionRoute(candidate.route) || candidate.route !== state.promotionCandidateRoute || !exactReceipt) {
    return (await commitDiscussionEvent({ type: "PAUSE", reason: "PAUSED_USER_RECEIPT_UNPROVEN", operationId: promotionOperationId }));
  }
  if (!isCurrent()) return discussionOperationFailure("PAUSED_SESSION_CANCELLED", "discussion operation 已被取消。");
  const candidateBaseline = promotionProbe.baseline;
  const promotedBinding = discussionBindingFromProbe(state.b.tabId, candidate, state.b.bindingGeneration);
  if (!promotedBinding || promotedBinding.providerId !== "chatgpt") {
    return commitDiscussionEvent({ type: "PAUSE", reason: "PAUSED_USER_RECEIPT_UNPROVEN", operationId: promotionOperationId });
  }
  const promotedBaseline = candidateBaseline
    && typeof candidateBaseline.lastUserMessageOrdinal === "number"
    && typeof candidateBaseline.lastAssistantMessageOrdinal === "number"
    ? {
      tabId: state.b.tabId, providerId: promotedBinding.providerId, conversationIdentity: promotedBinding.conversationIdentity,
      route: candidate.route, runtimeId: candidate.contentRuntimeId, destinationSide: "B" as const,
      lastUserMessageOrdinal: candidateBaseline.lastUserMessageOrdinal,
      lastAssistantMessageOrdinal: candidateBaseline.lastAssistantMessageOrdinal,
    }
    : undefined;
  let result = await commitDiscussionEvent({
    type: "PROMOTION_REPROBE_COMPLETED", operationId: promotionOperationId, relayId,
    binding: promotedBinding,
    exactReceipt: true, destinationBaseline: promotedBaseline,
  });
  if (!result.ok) return result;
  if (!isCurrent()) return discussionOperationFailure("PAUSED_SESSION_CANCELLED", "discussion operation 已被取消。");
  const promotedState = discussionState;
  if (!promotedState?.b || promotedState.submitCommit?.point !== "USER_RECEIPT_VERIFIED") return result;
  const assistantStartedAt = Date.now();
  let assistant: { messageId: string; ordinal: number; streaming: boolean; quietWindowMs: number; interveningUserMessage: boolean } | undefined;
  const deadline = promotedState.responseDeadlineAt ?? Date.now();
  if (Date.now() >= deadline) return commitDiscussionEvent({ type: "TIMEOUT", operationId: promotionOperationId });
  for (let attempt = 0; attempt < 1500 && !assistant && Date.now() < deadline; attempt += 1) {
    if (!isCurrent()) return discussionOperationFailure("PAUSED_SESSION_CANCELLED", "discussion operation 已被取消。");
    const raw = await sendDiscussionMessageBounded<unknown>(promotedState.b.tabId, {
      type: "DISCUSSION_ASSISTANT_PROBE", sessionId: promotedState.sessionId,
      sessionGeneration: promotedState.sessionGeneration, operationId: promotionOperationId,
      relayId, userOrdinal, startedAt: assistantStartedAt,
      bindingGeneration: promotedState.b.bindingGeneration,
    }, deadline);
    const validated = isDiscussionAssistantProbeResponse(raw, promotedState.sessionId, promotedState.sessionGeneration, promotionOperationId, relayId, promotedState.b.bindingGeneration, promotedState.b.route, promotedState.b.contentRuntimeId) ? raw : undefined;
    if (validated?.tooLarge) return pauseDiscussionOperation(promotionOperationId, "PAUSED_RESPONSE_TOO_LARGE", "assistant response 超過 32 KiB 限制。");
    if (validated?.unsupportedContent) return pauseDiscussionOperation(promotionOperationId, "PAUSED_UNSUPPORTED_RESPONSE_CONTENT", "assistant response 不是可轉送的純文字內容。");
    if (validated && validated.streaming === false && validated.quietWindowMs >= 600) assistant = validated;
    else await new Promise<void>(resolve => setTimeout(resolve, 200));
  }
  if (!assistant) return commitDiscussionEvent({ type: "TIMEOUT", operationId: promotionOperationId });
  result = await commitDiscussionEvent({ type: "ASSISTANT_RECEIPT", operationId: promotionOperationId, relayId, destinationSide: "B", route: promotedState.b.route, contentRuntimeId: promotedState.b.contentRuntimeId, bindingGeneration: promotedState.b.bindingGeneration, messageId: assistant.messageId, ordinal: assistant.ordinal, streaming: false, quietWindowMs: assistant.quietWindowMs, interveningUserMessage: assistant.interveningUserMessage });
  if (result.ok && result.state.phase === "RUNNING") return startNextDiscussionRelay(createDiscussionId("operation"));
  return result;
}

/** Resume a paused discussion only after fresh A/B probes and a new freeze.
 * Binding identity changes receive a per-side generation bump; session
 * generation remains unchanged so this is still the same discussion. */
async function resumeDiscussionBindings(operationId: string): Promise<Extract<DiscussionRuntimeResponse, { type: "DISCUSSION_OPERATION_RESULT" }>> {
  await rehydrateDiscussionState();
  const state = discussionState;
  if (!state?.a || !state.b || state.phase !== "REPROBE") return discussionOperationFailure("PAUSED_REBIND_REQUIRED", "Resume requires fresh A/B reprobe.");
  const resumeEpoch = discussionCancellationEpoch;
  const resumeSessionId = state.sessionId;
  const resumeSessionGeneration = state.sessionGeneration;
  const wasNextRoundPending = state.nextRoundPending === true;
  const isResumeCurrent = (): boolean => discussionContextIsCurrent(resumeEpoch, resumeSessionId, resumeSessionGeneration, operationId);
  const isResumeSessionCurrent = (): boolean => discussionContextIsCurrent(resumeEpoch, resumeSessionId, resumeSessionGeneration);
  const started = await commitDiscussionEvent({ type: "REPROBE_STARTED", operationId, aBindingGeneration: state.a.bindingGeneration, bBindingGeneration: state.b.bindingGeneration });
  if (!started.ok) return started;
  if (!isResumeSessionCurrent()) return discussionOperationFailure("PAUSED_SESSION_CANCELLED", "discussion operation 已被取消。");
  const sourceSide = state.relayDirection === "B_TO_A" ? "B" : "A";
  const reprobeDeadlineAt = Date.now() + 10_000;
  const [aProbe, bProbe] = await Promise.all([
    sendDiscussionMessageBounded<DiscussionProbeResponse>(state.a.tabId, { type: "DISCUSSION_CONTENT_PROBE", sessionId: state.sessionId, sessionGeneration: state.sessionGeneration, operationId, bindingGeneration: state.a.bindingGeneration, ...(sourceSide === "A" && state.sourceMessageId ? { sourceMessageId: state.sourceMessageId } : {}) }, reprobeDeadlineAt),
    sendDiscussionMessageBounded<DiscussionProbeResponse>(state.b.tabId, { type: "DISCUSSION_CONTENT_PROBE", sessionId: state.sessionId, sessionGeneration: state.sessionGeneration, operationId, bindingGeneration: state.b.bindingGeneration, ...(sourceSide === "B" && state.sourceMessageId ? { sourceMessageId: state.sourceMessageId } : {}) }, reprobeDeadlineAt),
  ]) as [DiscussionProbeResponse | undefined, DiscussionProbeResponse | undefined];
  if (!isResumeSessionCurrent()) return discussionOperationFailure("PAUSED_SESSION_CANCELLED", "discussion operation 已被取消。");
  if (!isDiscussionResponseFor(aProbe, state.sessionId, state.sessionGeneration, operationId, state.a.bindingGeneration)
    || !isDiscussionResponseFor(bProbe, state.sessionId, state.sessionGeneration, operationId, state.b.bindingGeneration)) {
    return commitDiscussionEvent({ type: "PAUSE", reason: "PAUSED_REBIND_REQUIRED", operationId });
  }
  const aData = aProbe.probe;
  const bData = bProbe.probe;
  if (!aData || !bData || typeof aData.route !== "string" || typeof aData.contentRuntimeId !== "string"
    || typeof bData.route !== "string" || typeof bData.contentRuntimeId !== "string") {
    return commitDiscussionEvent({ type: "PAUSE", reason: "PAUSED_REBIND_REQUIRED", operationId });
  }
  const aProbeBinding = discussionBindingFromProbe(state.a.tabId, aData, state.a.bindingGeneration);
  const bProbeBinding = discussionBindingFromProbe(state.b.tabId, bData, state.b.bindingGeneration);
  if (!aProbeBinding || !bProbeBinding
    || aProbeBinding.providerId !== (state.a.providerId ?? "chatgpt")
    || bProbeBinding.providerId !== (state.b.providerId ?? "chatgpt")) {
    return commitDiscussionEvent({ type: "PAUSE", reason: "PAUSED_REBIND_REQUIRED", operationId });
  }
  const aChanged = aProbeBinding.route !== state.a.route || aProbeBinding.contentRuntimeId !== state.a.contentRuntimeId
    || aProbeBinding.conversationIdentity !== state.a.conversationIdentity;
  const bChanged = bProbeBinding.route !== state.b.route || bProbeBinding.contentRuntimeId !== state.b.contentRuntimeId
    || bProbeBinding.conversationIdentity !== state.b.conversationIdentity;
  const aBinding = { ...aProbeBinding, bindingGeneration: state.a.bindingGeneration + (aChanged ? 1 : 0) };
  const bBinding = { ...bProbeBinding, bindingGeneration: state.b.bindingGeneration + (bChanged ? 1 : 0) };
  const aDone = await commitDiscussionEvent({ type: "REPROBE_COMPLETED", operationId, binding: aBinding });
  if (!aDone.ok) return commitDiscussionEvent({ type: "PAUSE", reason: "PAUSED_REBIND_REQUIRED", operationId });
  if (!isResumeSessionCurrent()) return discussionOperationFailure("PAUSED_SESSION_CANCELLED", "discussion operation 已被取消。");
  const bDone = await commitDiscussionEvent({ type: "REPROBE_COMPLETED", operationId, binding: bBinding });
  if (!bDone.ok) return commitDiscussionEvent({ type: "PAUSE", reason: "PAUSED_REBIND_REQUIRED", operationId });
  if (!isResumeSessionCurrent()) return discussionOperationFailure("PAUSED_SESSION_CANCELLED", "discussion operation 已被取消。");
  const finalState = discussionState;
  if (!finalState?.a || !finalState.b) return discussionOperationFailure("PAUSED_REBIND_REQUIRED", "Fresh A/B binding disappeared.");
  const frozen = await commitDiscussionEvent({ type: "FINAL_FREEZE", operationId, a: finalState.a, b: finalState.b });
  if (!frozen.ok) return frozen;
  if (!isResumeSessionCurrent()) return discussionOperationFailure("PAUSED_SESSION_CANCELLED", "discussion operation 已被取消。");
  const readyState = discussionState;
  if (!readyState?.a || !readyState.b) return discussionOperationFailure("PAUSED_REBIND_REQUIRED", "Fresh A/B binding disappeared after freeze.");
  const destinationSide = state.relayDirection === "B_TO_A" ? "A" : "B";
  const destinationProbe = destinationSide === "A" ? aProbe : bProbe;
  const destinationBinding = destinationSide === "A" ? readyState.a : readyState.b;
  const baseline = destinationProbe.baseline;
  const sourceProbe = sourceSide === "A" ? aProbe : bProbe;
  const sourceAssistant = sourceProbe.assistant;
  // Resume is a fresh PREPARE, not merely a binding refresh.  Revalidate the
  // destination's exact composer state before freezing it again, otherwise a
  // user draft/upload or an in-flight assistant could be silently overwritten.
  if (!isDiscussionDestinationReady(destinationProbe)) {
    return commitDiscussionEvent({ type: "PAUSE", reason: "PAUSED_REBIND_REQUIRED", operationId });
  }
  if (!isResumeSessionCurrent()) return discussionOperationFailure("PAUSED_SESSION_CANCELLED", "discussion operation 已被取消。");
  // A paused pre-START session has no source message yet.  Once both sides
  // have been freshly probed and frozen, it is safely READY; requiring an
  // assistant snapshot here would make an otherwise valid session impossible
  // to resume.
  if (!wasNextRoundPending && !finalState.sourceMessageId) return { type: "DISCUSSION_OPERATION_RESULT", ok: true, state: frozen.state };
  // The source body is intentionally not persisted.  A resumed session must
  // prove the exact source message is still present, stable, completed and
  // relayable before it can return to READY/RUNNING.
  if (!finalState.sourceMessageId
    || !sourceAssistant
    || sourceAssistant.messageId !== finalState.sourceMessageId
    || !isDiscussionId(sourceAssistant.messageId)
    || !isDiscussionHash(sourceAssistant.signature)
    || sourceAssistant.signature !== finalState.sourceSignature
    || sourceAssistant.streaming !== false
    || sourceAssistant.tooLarge === true
    || sourceAssistant.unsupportedContent === true
    || typeof sourceAssistant.text !== "string"
    || sourceAssistant.text.length === 0
    || typeof sourceAssistant.ordinal !== "number"
    || !Number.isSafeInteger(sourceAssistant.ordinal)
    || sourceAssistant.ordinal < 0) {
    return commitDiscussionEvent({ type: "PAUSE", reason: "PAUSED_SOURCE_CHANGED", operationId });
  }
  if (!baseline || typeof baseline.lastUserMessageOrdinal !== "number" || typeof baseline.lastAssistantMessageOrdinal !== "number") {
    return commitDiscussionEvent({ type: "PAUSE", reason: "PAUSED_REBIND_REQUIRED", operationId });
  }
  const startedNext = await commitDiscussionEvent({
    type: "START", operationId, sourceMessageId: sourceAssistant.messageId,
    sourceSignature: sourceAssistant.signature as string,
    destinationBaseline: {
      tabId: destinationBinding.tabId, providerId: destinationBinding.providerId, conversationIdentity: destinationBinding.conversationIdentity,
      route: destinationBinding.route, runtimeId: destinationBinding.contentRuntimeId,
      lastUserMessageOrdinal: baseline.lastUserMessageOrdinal, lastAssistantMessageOrdinal: baseline.lastAssistantMessageOrdinal,
      destinationSide,
    },
    responseDeadlineAt: Date.now() + DISCUSSION_RESPONSE_TIMEOUT_MS,
  });
  if (!startedNext.ok) return startedNext;
  if (!isResumeSessionCurrent()) return discussionOperationFailure("PAUSED_SESSION_CANCELLED", "discussion operation 已被取消。");
  return sendDiscussionRelay(operationId, sourceAssistant.text as string, sourceSide, destinationSide, readyState[sourceSide.toLowerCase() as "a" | "b"]!.bindingGeneration, destinationBinding.bindingGeneration);
}

async function handleDiscussionMessage(message: DiscussionRuntimeMessage, sender: chrome.runtime.MessageSender, sendResponse: (response?: unknown) => void): Promise<boolean> {
  if (!isDiscussionPanelSender(sender) && !isDiscussionContentSender(sender)) {
    sendResponse({ type: "DISCUSSION_OPERATION_RESULT", ok: false, code: "UNTRUSTED_SENDER", message: "不受信任的 discussion sender。" });
    return false;
  }
  await rehydrateDiscussionState();
  await evaluateDiscussionDeadline();
  if (isDiscussionPanelSender(sender) && discussionState?.a) {
    const panel = panelConnectionFor(sender);
    if (!panel || panel.tabId !== discussionState.a.tabId) {
      sendResponse({ type: "DISCUSSION_OPERATION_RESULT", ok: false, code: "PANEL_CONTEXT_MISMATCH", message: "discussion panel 未綁定至 A 來源視窗。" });
      return false;
    }
  }
  // A panel wake is an explicit reconciliation opportunity for MV3 state. Do
  // not perform this probe for content receipts themselves, where a valid
  // receipt may already be in flight; only panel-driven wake/resume requests
  // can trigger the content-free source/submit reconciliation.
  if (isDiscussionPanelSender(sender)
    && (message.type === "DISCUSSION_STATE_REQUEST" || message.type === "DISCUSSION_RESUME" || message.type === "DISCUSSION_NEXT_ROUND")) {
    if (message.type === "DISCUSSION_STATE_REQUEST") await reconcileDiscussionSourceAfterWake();
    const recovered = discussionState?.submitCommit?.point === "SUBMIT_INTENT_PERSISTED"
      || discussionState?.submitCommit?.point === "SUBMIT_ACKNOWLEDGED";
    if (recovered && discussionState?.phase === "WAITING_RESPONSE" && discussionState.activeOperationId) {
      await recoverUnknownDiscussionSubmit(discussionState.activeOperationId);
    } else if (discussionState?.phase === "PROMOTION_REPROBE_PENDING"
      && discussionState.submitCommit?.point === "USER_RECEIPT_VERIFIED"
      && discussionState.activeOperationId
      && discussionState.relayId
      && discussionState.submitCommit.userMessageOrdinal !== undefined) {
      // A worker may sleep after PROMOTION_REPROBE_STARTED. Reuse the
      // persisted promotion operation and restricted probe; never probe the
      // provisional root assistant or create a replacement operation.
      await reconcileDiscussionPromotion(
        discussionState.relayId,
        discussionState.submitCommit.userMessageOrdinal,
        discussionCancellationEpoch,
      );
    } else if (message.type === "DISCUSSION_STATE_REQUEST"
      && discussionState?.phase === "RUNNING"
      && discussionState.nextRoundPending === true
      && discussionState.activeOperationId) {
      // A worker wake during the explicit next-round prepare state resumes
      // that prepare; it must never reinterpret the previous relay as a new
      // source and submit it again.
      await startNextDiscussionRelay(discussionState.activeOperationId);
    } else if (message.type === "DISCUSSION_STATE_REQUEST"
      && discussionState?.phase === "RUNNING"
      && discussionState.submitCommit?.point === "USER_RECEIPT_VERIFIED"
      && discussionState.activeOperationId === undefined) {
      // The worker may have slept between assistant receipt and arming the
      // next round. Reconcile that persisted commit point exactly once.
      await startNextDiscussionRelay(createDiscussionId("operation"));
    } else if (discussionState?.phase === "WAITING_RESPONSE"
      && discussionState.submitCommit?.point === "USER_RECEIPT_VERIFIED"
      && discussionState.activeOperationId) {
      await recoverDiscussionAssistantAfterReceipt(discussionState.activeOperationId);
    }
  }
  const operationEpoch = discussionCancellationEpoch;
  if (message.type === "DISCUSSION_STATE_REQUEST") {
    if (!isDiscussionPanelSender(sender)) {
      sendResponse({ type: "DISCUSSION_OPERATION_RESULT", ok: false, code: "PANEL_REQUIRED", message: "discussion state 只能由 Side Panel 讀取。" });
      return false;
    }
    if (discussionState?.a) {
      const panel = panelConnectionFor(sender);
      if (!panel || panel.tabId !== discussionState.a.tabId) {
        sendResponse({ type: "DISCUSSION_OPERATION_RESULT", ok: false, code: "PANEL_CONTEXT_MISMATCH", message: "discussion state 不可由未綁定的 Side Panel 讀取。" });
        return false;
      }
    }
    sendResponse({ type: "DISCUSSION_STATE_RESPONSE", state: discussionState });
    return false;
  }
  if (message.type === "DISCUSSION_NEW_SESSION") {
    if (!isDiscussionPanelSender(sender)) { sendResponse({ type: "DISCUSSION_OPERATION_RESULT", ok: false, code: "PANEL_REQUIRED", message: "只有 Side Panel 可以建立 session。" }); return false; }
    const next = transitionDiscussionState(discussionState ?? createIdleDiscussionState(), { type: "NEW_SESSION", sessionId: message.sessionId, maxRounds: message.maxRounds });
    if (!next.ok) { sendResponse({ type: "DISCUSSION_OPERATION_RESULT", ok: false, code: next.code, message: next.message }); return false; }
    await persistDiscussionState(next.state);
    publishDiscussionState();
    sendResponse({ type: "DISCUSSION_OPERATION_RESULT", ok: true, state: next.state });
    return false;
  }
  if (!discussionState || ("sessionId" in message && message.sessionId !== discussionState.sessionId)
    || ("sessionGeneration" in message && message.sessionGeneration !== discussionState.sessionGeneration)) {
    sendResponse({ type: "DISCUSSION_OPERATION_RESULT", ok: false, code: "STALE_SESSION", message: "session identity 已過期。" });
    return false;
  }
  const panelOnlyDiscussionMessages = new Set([
    "DISCUSSION_SELECT_A", "DISCUSSION_SELECT_B", "DISCUSSION_SELECT_B_ROUTE", "DISCUSSION_START",
    "DISCUSSION_RESUME", "DISCUSSION_STOP", "DISCUSSION_LAYOUT_REQUEST", "DISCUSSION_NEXT_ROUND",
    "DISCUSSION_RESTORE_ORIGINAL_LAYOUT",
  ]);
  if (panelOnlyDiscussionMessages.has(message.type) && !isDiscussionPanelSender(sender)) {
    sendResponse({ type: "DISCUSSION_OPERATION_RESULT", ok: false, code: "PANEL_REQUIRED", message: "只有 Side Panel 可以執行 discussion 控制操作。" });
    return false;
  }
  if (message.type === "DISCUSSION_PAUSE" && !isDiscussionPanelSender(sender)
    && !authorizedDiscussionContentPause(sender, message, discussionState)) {
    sendResponse({ type: "DISCUSSION_OPERATION_RESULT", ok: false, code: "CONTENT_CONTEXT_MISMATCH", message: "只有目前 relay 目的地 content runtime 可以要求 pause。" });
    return false;
  }
  const operationId = "operationId" in message && typeof message.operationId === "string" ? message.operationId : undefined;
  let result: Extract<DiscussionRuntimeResponse, { type: "DISCUSSION_OPERATION_RESULT" }>;
  if (message.type === "DISCUSSION_SELECT_A" || message.type === "DISCUSSION_SELECT_B") {
    const binding = await canonicalDiscussionBindingForTab(message.binding);
    result = binding
      ? await commitDiscussionEvent({ type: message.type === "DISCUSSION_SELECT_A" ? "SELECT_A" : "SELECT_B", binding, operationId: message.operationId })
      : { type: "DISCUSSION_OPERATION_RESULT", ok: false, code: "BINDING_PROVIDER_MISMATCH", message: "conversation route 與目前 tab provider 不一致，已拒絕綁定。" };
  } else if (message.type === "DISCUSSION_SELECT_B_ROUTE") {
    result = await commitDiscussionEvent({ type: "SELECT_B_ROUTE", candidate: {
      route: message.route,
      ...(message.providerId === undefined ? {} : { providerId: message.providerId }),
      ...(message.conversationIdentity === undefined ? {} : { conversationIdentity: message.conversationIdentity }),
      ...(message.catalogId === undefined ? {} : { catalogId: message.catalogId }),
      ...(message.tabHint === undefined ? {} : { tabHint: message.tabHint }),
    }, operationId: message.operationId });
  } else if (message.type === "DISCUSSION_START") {
    if (!isDiscussionPanelSender(sender) || !discussionState.a || !discussionState.b || discussionState.phase !== "READY") {
      result = { type: "DISCUSSION_OPERATION_RESULT", ok: false, code: "START_NOT_READY", message: "A/B 必須先完成 layout、reprobe 與 final freeze。" };
    } else {
      const operationId = createDiscussionId("operation");
      const startProbeDeadlineAt = Date.now() + 10_000;
      const [aProbe, bProbe] = await Promise.all([
        sendDiscussionMessageBounded<DiscussionProbeResponse>(discussionState.a.tabId, { type: "DISCUSSION_CONTENT_PROBE", sessionId: discussionState.sessionId, sessionGeneration: discussionState.sessionGeneration, operationId, bindingGeneration: discussionState.a.bindingGeneration }, startProbeDeadlineAt),
        sendDiscussionMessageBounded<DiscussionProbeResponse>(discussionState.b.tabId, { type: "DISCUSSION_CONTENT_PROBE", sessionId: discussionState.sessionId, sessionGeneration: discussionState.sessionGeneration, operationId, bindingGeneration: discussionState.b.bindingGeneration }, startProbeDeadlineAt),
      ]) as [
        { probe?: { route?: unknown; contentRuntimeId?: unknown; verifiedRoute?: unknown }; assistant?: { messageId?: unknown; signature?: unknown; text?: unknown } } | undefined,
        { probe?: { route?: unknown; contentRuntimeId?: unknown; verifiedRoute?: unknown }; baseline?: { lastUserMessageOrdinal?: unknown; lastAssistantMessageOrdinal?: unknown } } | undefined,
      ];
      if (operationEpoch !== discussionCancellationEpoch) {
        result = { type: "DISCUSSION_OPERATION_RESULT", ok: false, code: "PAUSED_SESSION_CANCELLED", message: "discussion operation 已被取消。" };
      } else if (!isDiscussionResponseFor(aProbe, discussionState.sessionId, discussionState.sessionGeneration, operationId, discussionState.a.bindingGeneration)
        || !isDiscussionResponseFor(bProbe, discussionState.sessionId, discussionState.sessionGeneration, operationId, discussionState.b.bindingGeneration)) {
        result = { type: "DISCUSSION_OPERATION_RESULT", ok: false, code: "REPROBE_FAILED", message: "A/B content probe 回應已過期。" };
      } else {
      const aProbeData = aProbe?.probe;
      const bProbeData = bProbe?.probe;
      const source = aProbe?.assistant;
      const bBaseline = bProbe?.baseline;
      const freshABinding = aProbeData ? discussionBindingFromProbe(discussionState.a.tabId, aProbeData, discussionState.a.bindingGeneration) : undefined;
      const freshBBinding = bProbeData ? discussionBindingFromProbe(discussionState.b.tabId, bProbeData, discussionState.b.bindingGeneration) : undefined;
      if (source?.tooLarge === true) {
        result = await commitDiscussionEvent({ type: "PAUSE", reason: "PAUSED_RESPONSE_TOO_LARGE" });
      } else if (source?.unsupportedContent === true) {
        result = await commitDiscussionEvent({ type: "PAUSE", reason: "PAUSED_UNSUPPORTED_RESPONSE_CONTENT" });
      } else if (!aProbeData || !bProbeData || typeof aProbeData.route !== "string" || typeof bProbeData.route !== "string"
        || typeof aProbeData.contentRuntimeId !== "string" || typeof bProbeData.contentRuntimeId !== "string"
        || !isDiscussionDestinationReady(bProbe)
        || !source || typeof source.messageId !== "string" || !isDiscussionId(source.messageId) || !isDiscussionHash(source.signature) || source.streaming !== false || typeof source.text !== "string"
        || typeof bBaseline?.lastUserMessageOrdinal !== "number" || typeof bBaseline.lastAssistantMessageOrdinal !== "number") {
        result = { type: "DISCUSSION_OPERATION_RESULT", ok: false, code: "REPROBE_FAILED", message: "A/B content probe 或 source assistant 不完整。" };
      } else if (!freshABinding || !freshBBinding
        || freshABinding.providerId !== (discussionState.a.providerId ?? "chatgpt")
        || freshBBinding.providerId !== (discussionState.b.providerId ?? "chatgpt")
        || aProbeData.route !== discussionState.a.route || aProbeData.contentRuntimeId !== discussionState.a.contentRuntimeId
        || bProbeData.route !== discussionState.b.route || bProbeData.contentRuntimeId !== discussionState.b.contentRuntimeId
        || freshABinding.conversationIdentity !== discussionState.a.conversationIdentity
        || freshBBinding.conversationIdentity !== discussionState.b.conversationIdentity) {
        result = { type: "DISCUSSION_OPERATION_RESULT", ok: false, code: "PAUSED_REBIND_REQUIRED", message: "START 前 A/B runtime 或 route 已變更，必須重新 freeze。" };
      } else {
          const frozen = await commitDiscussionEvent({
          type: "FINAL_FREEZE", operationId, a: freshABinding,
          b: freshBBinding,
        });
        if (!frozen.ok) result = frozen;
        else {
          if (operationEpoch !== discussionCancellationEpoch) result = { type: "DISCUSSION_OPERATION_RESULT", ok: false, code: "PAUSED_SESSION_CANCELLED", message: "discussion operation 已被取消。" };
          else result = await commitDiscussionEvent({
            type: "START", operationId, sourceMessageId: source.messageId, sourceSignature: source.signature,
            destinationBaseline: { tabId: discussionState.b.tabId, providerId: freshBBinding.providerId, conversationIdentity: freshBBinding.conversationIdentity, route: bProbeData.route, runtimeId: bProbeData.contentRuntimeId, lastUserMessageOrdinal: bBaseline.lastUserMessageOrdinal, lastAssistantMessageOrdinal: bBaseline.lastAssistantMessageOrdinal, destinationSide: "B" },
            responseDeadlineAt: Date.now() + 5 * 60 * 1000,
          });
          if (result.ok) {
            if (operationEpoch !== discussionCancellationEpoch) {
              result = { type: "DISCUSSION_OPERATION_RESULT", ok: false, code: "PAUSED_SESSION_CANCELLED", message: "discussion operation 已被取消。" };
            } else {
              result = await sendDiscussionRelay(
                operationId,
                source.text as string,
                "A",
                "B",
                discussionState.a.bindingGeneration,
                discussionState.b.bindingGeneration,
              );
            }
          }
        }
      }
      }
    }
  } else if (message.type === "DISCUSSION_PAUSE") {
    result = await commitDiscussionEvent({ type: "PAUSE", reason: message.reason, operationId: message.operationId });
  } else if (message.type === "DISCUSSION_RESUME") {
    result = await commitDiscussionEvent({ type: "RESUME", operationId: message.operationId });
    if (result.ok && (result.state.phase === "WAITING_RESPONSE" || result.state.phase === "PROMOTION_REPROBE_PENDING")
      && result.state.responseDeadlineAt !== undefined && Date.now() >= result.state.responseDeadlineAt) {
      result = await commitDiscussionEvent({ type: "TIMEOUT", operationId: message.operationId });
    } else if (result.ok && result.state.phase === "WAITING_RESPONSE"
      && (result.state.submitCommit?.point === "SUBMIT_INTENT_PERSISTED" || result.state.submitCommit?.point === "SUBMIT_ACKNOWLEDGED")) {
      result = await recoverUnknownDiscussionSubmit(message.operationId);
    } else if (result.ok && result.state.phase === "WAITING_RESPONSE"
      && result.state.submitCommit?.point === "USER_RECEIPT_VERIFIED") {
      result = await recoverDiscussionAssistantAfterReceipt(message.operationId);
    } else if (result.ok && result.state.phase === "RUNNING" && result.state.assistantReceipt !== undefined) {
      // The assistant receipt is already durable. Continue from the completed
      // cycle without probing/accepting that same assistant a second time.
      result = await startNextDiscussionRelay(message.operationId);
    } else if (result.ok && result.state.phase === "REPROBE") {
      result = await resumeDiscussionBindings(message.operationId);
    }
  } else if (message.type === "DISCUSSION_STOP") {
    result = await commitDiscussionEvent({ type: "STOP" });
  } else if (message.type === "DISCUSSION_LAYOUT_REQUEST") {
    const bRouteCandidate = discussionState.bRouteCandidate;
    if (!discussionState.a || (!discussionState.b && !bRouteCandidate)) {
      result = { type: "DISCUSSION_OPERATION_RESULT", ok: false, code: "BINDINGS_REQUIRED", message: "A/B bindings 尚未完成。" };
    } else if (message.aBindingGeneration !== discussionState.a.bindingGeneration || message.bBindingGeneration !== (discussionState.b?.bindingGeneration ?? 0)) {
      result = { type: "DISCUSSION_OPERATION_RESULT", ok: false, code: "STALE_BINDING", message: "layout request binding generation 已過期。" };
    } else {
      const operationIdForLayout = createDiscussionId("operation");
      const layoutStart = await commitDiscussionEvent({ type: "LAYOUT_STARTED", operationId: operationIdForLayout });
      if (!layoutStart.ok) result = layoutStart;
      else {
        const aTab = await chrome.tabs.get(discussionState.a.tabId).catch(() => undefined);
        const bTab = discussionState.b ? await chrome.tabs.get(discussionState.b.tabId).catch(() => undefined) : undefined;
        if (operationEpoch !== discussionCancellationEpoch) result = await pauseDiscussionOperation(operationIdForLayout, "PAUSED_SESSION_CANCELLED", "layout operation 已被取消。");
        else if (typeof aTab?.windowId !== "number") result = await pauseDiscussionOperation(operationIdForLayout, "LAYOUT_MANUAL_ASSIST_REQUIRED", "找不到 A window。");
        else if (discussionState.b && typeof bTab?.windowId !== "number") result = await pauseDiscussionOperation(operationIdForLayout, "LAYOUT_MANUAL_ASSIST_REQUIRED", "找不到已綁定的 B tab/window；不會自動建立重複 conversation。");
        else {
          const geometryProbe = await sendDiscussionMessageBounded<DiscussionProbeResponse>(discussionState.a.tabId, {
            type: "DISCUSSION_CONTENT_PROBE", sessionId: discussionState.sessionId,
            sessionGeneration: discussionState.sessionGeneration, operationId: operationIdForLayout, bindingGeneration: discussionState.a.bindingGeneration,
          }, Date.now() + 10_000);
          const candidateGeometry = geometryProbe?.probe?.displayGeometry;
          const geometry = candidateGeometry && typeof candidateGeometry === "object"
            && Number.isFinite((candidateGeometry as { availLeft?: unknown }).availLeft)
            && Number.isFinite((candidateGeometry as { availTop?: unknown }).availTop)
            && Number.isFinite((candidateGeometry as { availWidth?: unknown }).availWidth)
            && Number.isFinite((candidateGeometry as { availHeight?: unknown }).availHeight)
            && (candidateGeometry as { availWidth: number }).availWidth > 0
            && (candidateGeometry as { availHeight: number }).availHeight > 0
            ? candidateGeometry as { availLeft: number; availTop: number; availWidth: number; availHeight: number }
            : undefined;
          if (!geometry) result = await pauseDiscussionOperation(operationIdForLayout, "LAYOUT_MANUAL_ASSIST_REQUIRED", "無法取得目前顯示器 geometry。");
          else if (operationEpoch !== discussionCancellationEpoch) result = await pauseDiscussionOperation(operationIdForLayout, "PAUSED_SESSION_CANCELLED", "layout operation 已被取消。");
          else {
            // A recent-catalog route can refer to a conversation that is
            // already open but whose content runtime is not known to the
            // panel. Resolve that tab before creating any new window. A stale
            // tab hint is only an optimization; the exact route and current
            // topology remain authoritative. Multiple matching tabs are
            // ambiguous and must never be silently duplicated.
            let resolvedRouteBinding: DiscussionBinding | undefined;
            let resolvedRouteWindowId: number | undefined;
            let routeResolutionResult: Extract<DiscussionRuntimeResponse, { type: "DISCUSSION_OPERATION_RESULT" }> | undefined;
            if (bRouteCandidate) {
              const openTabs = await chrome.tabs.query({});
              if (operationEpoch !== discussionCancellationEpoch) {
                routeResolutionResult = await pauseDiscussionOperation(operationIdForLayout, "PAUSED_SESSION_CANCELLED", "layout operation 已被取消。");
              } else {
                const resolution = resolveOpenDiscussionRouteTabs(openTabs, bRouteCandidate.route, discussionState.a.tabId);
                if (resolution.kind === "AMBIGUOUS") {
                  routeResolutionResult = await pauseDiscussionOperation(operationIdForLayout, "LAYOUT_MANUAL_ASSIST_REQUIRED", "同一 B conversation 已有多個開啟 tab，無法安全判定要移動哪一個。");
                } else if (resolution.kind === "UNSAFE") {
                  routeResolutionResult = await pauseDiscussionOperation(operationIdForLayout, "LAYOUT_MANUAL_ASSIST_REQUIRED", "已開啟的 B tab 被釘選、分組或受管理，無法安全移動。");
                } else if (resolution.kind === "ONE") {
                  const existingProbe = await sendDiscussionMessageBounded<DiscussionProbeResponse>(resolution.tabId, {
                    type: "DISCUSSION_CONTENT_PROBE", sessionId: discussionState.sessionId,
                    sessionGeneration: discussionState.sessionGeneration, operationId: operationIdForLayout,
                    bindingGeneration: 0,
                  }, Date.now() + 10_000);
                  if (operationEpoch !== discussionCancellationEpoch) {
                    routeResolutionResult = await pauseDiscussionOperation(operationIdForLayout, "PAUSED_SESSION_CANCELLED", "layout operation 已被取消。");
                  } else {
                    const existingProbeData = existingProbe?.probe;
                    const existingBinding = existingProbeData
                      ? discussionBindingFromProbe(resolution.tabId, existingProbeData, 0)
                      : undefined;
                    if (!isDiscussionResponseFor(existingProbe, discussionState.sessionId, discussionState.sessionGeneration, operationIdForLayout, 0)
                      || !existingProbeData || existingProbeData.route !== bRouteCandidate.route
                      || !existingBinding
                      || existingBinding.providerId !== (bRouteCandidate.providerId ?? discussionProviderForRoute(bRouteCandidate.route))
                      || existingBinding.conversationIdentity !== (bRouteCandidate.conversationIdentity ?? discussionConversationIdentity(bRouteCandidate.route))) {
                      routeResolutionResult = await pauseDiscussionOperation(operationIdForLayout, "LAYOUT_MANUAL_ASSIST_REQUIRED", "已開啟的 B tab content handshake 失敗。");
                    } else {
                      resolvedRouteBinding = existingBinding;
                      resolvedRouteWindowId = resolution.windowId;
                    }
                  }
                }
              }
            }
            if (routeResolutionResult) {
              result = routeResolutionResult;
              // An explicit manual-assist/cancellation result above owns the
              // response; do not continue into window creation.
            } else {
            const layout = await createDiscussionLayout({
              windows: {
                get: async id => chrome.windows.get(id, { populate: true }) as Promise<import("./discussionWindowLayout.js").DiscussionWindowRecord>,
                create: async options => chrome.windows.create(options) as Promise<import("./discussionWindowLayout.js").DiscussionWindowRecord>,
                update: async (id, options) => chrome.windows.update(id, options) as Promise<import("./discussionWindowLayout.js").DiscussionWindowRecord>,
                remove: async id => { await chrome.windows.remove(id); },
              },
              tabs: { move: (tabId, options) => chrome.tabs.move(tabId, options) },
              }, discussionState.a, discussionState.b ?? resolvedRouteBinding ?? bRouteCandidate!, aTab.windowId, discussionState.b ? bTab?.windowId : resolvedRouteWindowId, geometry);
            if (!layout.ok) result = await pauseDiscussionOperation(operationIdForLayout, layout.code, layout.message);
            else if (operationEpoch !== discussionCancellationEpoch) result = await pauseDiscussionOperation(operationIdForLayout, "PAUSED_SESSION_CANCELLED", "layout operation 已被取消。");
            else {
              let reassigned: Extract<DiscussionRuntimeResponse, { type: "DISCUSSION_OPERATION_RESULT" }>;
              if (discussionState.b) {
                reassigned = operationEpoch !== discussionCancellationEpoch
                  ? await pauseDiscussionOperation(operationIdForLayout, "PAUSED_SESSION_CANCELLED", "layout operation 已被取消。")
                  : layout.snapshot.createdBTabId !== undefined && layout.snapshot.createdBTabId !== discussionState.b.tabId
                    ? await commitDiscussionEvent({ type: "REASSIGN_B_TAB", operationId: operationIdForLayout, tabId: layout.snapshot.createdBTabId, bindingGeneration: discussionState.b.bindingGeneration + 1 })
                    : { type: "DISCUSSION_OPERATION_RESULT", ok: true as const, state: discussionState };
              } else if (bRouteCandidate && resolvedRouteBinding) {
                if (operationEpoch !== discussionCancellationEpoch) {
                  reassigned = await pauseDiscussionOperation(operationIdForLayout, "PAUSED_SESSION_CANCELLED", "layout operation 已被取消。");
                } else {
                  reassigned = await commitDiscussionEvent({ type: "ASSIGN_B_BINDING", operationId: operationIdForLayout, binding: resolvedRouteBinding });
                }
              } else if (bRouteCandidate && layout.snapshot.createdBTabId !== undefined) {
                const createdBProbe = await sendDiscussionMessageBounded<DiscussionProbeResponse>(layout.snapshot.createdBTabId, {
                  type: "DISCUSSION_CONTENT_PROBE", sessionId: discussionState.sessionId, sessionGeneration: discussionState.sessionGeneration,
                  operationId: operationIdForLayout, bindingGeneration: 0,
                }, Date.now() + 10_000);
                const createdBData = createdBProbe?.probe;
                const createdBinding = createdBData
                  ? discussionBindingFromProbe(layout.snapshot.createdBTabId, createdBData, 0)
                  : undefined;
                if (!isDiscussionResponseFor(createdBProbe, discussionState.sessionId, discussionState.sessionGeneration, operationIdForLayout, 0)
                  || !createdBData || createdBData.route !== bRouteCandidate.route || !createdBinding
                  || createdBinding.providerId !== (bRouteCandidate.providerId ?? discussionProviderForRoute(bRouteCandidate.route))
                  || createdBinding.conversationIdentity !== (bRouteCandidate.conversationIdentity ?? discussionConversationIdentity(bRouteCandidate.route))) {
                  await restoreDiscussionLayout({
                    windows: {
                      get: async id => chrome.windows.get(id, { populate: true }) as Promise<import("./discussionWindowLayout.js").DiscussionWindowRecord>,
                      create: async options => chrome.windows.create(options) as Promise<import("./discussionWindowLayout.js").DiscussionWindowRecord>,
                      update: async (id, options) => chrome.windows.update(id, options) as Promise<import("./discussionWindowLayout.js").DiscussionWindowRecord>,
                      remove: async id => { await chrome.windows.remove(id); },
                    },
                    tabs: { move: (tabId, options) => chrome.tabs.move(tabId, options) },
                  }, layout.snapshot, layout.bWindowId, layout.snapshot.createdBTabId, bRouteCandidate.route);
                  reassigned = await pauseDiscussionOperation(operationIdForLayout, "LAYOUT_MANUAL_ASSIST_REQUIRED", "新建 B route 的 content handshake 失敗。");
                } else if (operationEpoch !== discussionCancellationEpoch) {
                  reassigned = await pauseDiscussionOperation(operationIdForLayout, "PAUSED_SESSION_CANCELLED", "layout operation 已被取消。");
                } else {
                  reassigned = await commitDiscussionEvent({ type: "ASSIGN_B_BINDING", operationId: operationIdForLayout, binding: createdBinding });
                }
              } else {
                reassigned = await pauseDiscussionOperation(operationIdForLayout, "LAYOUT_MANUAL_ASSIST_REQUIRED", "新建 B window 的 tab identity 無法確認。");
              }
              if (!reassigned.ok) result = await pauseDiscussionOperation(operationIdForLayout, reassigned.code, reassigned.message);
              const completed = reassigned.ok && operationEpoch === discussionCancellationEpoch
                ? await commitDiscussionEvent({ type: "LAYOUT_COMPLETED", operationId: operationIdForLayout, snapshot: layout.snapshot })
                : reassigned.ok
                  ? await pauseDiscussionOperation(operationIdForLayout, "PAUSED_SESSION_CANCELLED", "layout operation 已被取消。")
                  : reassigned;
              if (!completed.ok) result = await pauseDiscussionOperation(operationIdForLayout, completed.code, completed.message);
              else {
                const layoutState = discussionState;
                if (!layoutState?.a || !layoutState.b) {
                  result = await pauseDiscussionOperation(operationIdForLayout, "LAYOUT_MANUAL_ASSIST_REQUIRED", "B binding disappeared after layout.");
                } else {
                const reprobeOperationId = createDiscussionId("operation");
                const reprobeStarted = operationEpoch !== discussionCancellationEpoch
                  ? { type: "DISCUSSION_OPERATION_RESULT", ok: false as const, code: "PAUSED_SESSION_CANCELLED", message: "layout operation 已被取消。" }
                  : await commitDiscussionEvent({ type: "REPROBE_STARTED", operationId: reprobeOperationId, aBindingGeneration: layoutState.a.bindingGeneration, bBindingGeneration: layoutState.b.bindingGeneration });
                if (!reprobeStarted.ok) result = await pauseDiscussionOperation(reprobeOperationId, reprobeStarted.code, reprobeStarted.message);
                else {
                  const [aReprobe, bReprobe] = await Promise.all([
                    sendDiscussionMessageBounded<DiscussionProbeResponse>(layoutState.a.tabId, { type: "DISCUSSION_CONTENT_REPROBE", sessionId: layoutState.sessionId, sessionGeneration: layoutState.sessionGeneration, operationId: reprobeOperationId, bindingGeneration: layoutState.a.bindingGeneration }, Date.now() + 10_000),
                    sendDiscussionMessageBounded<DiscussionProbeResponse>(layoutState.b.tabId, { type: "DISCUSSION_CONTENT_REPROBE", sessionId: layoutState.sessionId, sessionGeneration: layoutState.sessionGeneration, operationId: reprobeOperationId, bindingGeneration: layoutState.b.bindingGeneration }, Date.now() + 10_000),
                  ]) as [DiscussionProbeResponse | undefined, DiscussionProbeResponse | undefined];
                  if (operationEpoch !== discussionCancellationEpoch) result = await pauseDiscussionOperation(reprobeOperationId, "PAUSED_SESSION_CANCELLED", "layout operation 已被取消。");
                  else if (!isDiscussionResponseFor(aReprobe, layoutState.sessionId, layoutState.sessionGeneration, reprobeOperationId, layoutState.a.bindingGeneration)
                    || !isDiscussionResponseFor(bReprobe, layoutState.sessionId, layoutState.sessionGeneration, reprobeOperationId, layoutState.b.bindingGeneration)
                    || typeof aReprobe.probe?.route !== "string" || typeof aReprobe.probe.contentRuntimeId !== "string"
                    || typeof bReprobe.probe?.route !== "string" || typeof bReprobe.probe.contentRuntimeId !== "string") result = await pauseDiscussionOperation(reprobeOperationId, "REPROBE_FAILED", "A/B fresh content reprobe 失敗。");
                  else {
                    const aFreshBinding = discussionBindingFromProbe(layoutState.a.tabId, aReprobe.probe, layoutState.a.bindingGeneration);
                    const bFreshBinding = discussionBindingFromProbe(layoutState.b.tabId, bReprobe.probe, layoutState.b.bindingGeneration);
                    const aChanged = !aFreshBinding || aFreshBinding.route !== layoutState.a.route || aFreshBinding.contentRuntimeId !== layoutState.a.contentRuntimeId || aFreshBinding.conversationIdentity !== layoutState.a.conversationIdentity;
                    const bChanged = !bFreshBinding || bFreshBinding.route !== layoutState.b.route || bFreshBinding.contentRuntimeId !== layoutState.b.contentRuntimeId || bFreshBinding.conversationIdentity !== layoutState.b.conversationIdentity;
                    const aBinding = aFreshBinding && aFreshBinding.providerId === (layoutState.a.providerId ?? "chatgpt")
                      ? { ...aFreshBinding, bindingGeneration: layoutState.a.bindingGeneration + (aChanged ? 1 : 0) }
                      : undefined;
                    const bBinding = bFreshBinding && bFreshBinding.providerId === (layoutState.b.providerId ?? "chatgpt")
                      ? { ...bFreshBinding, bindingGeneration: layoutState.b.bindingGeneration + (bChanged ? 1 : 0) }
                      : undefined;
                    if (operationEpoch !== discussionCancellationEpoch) {
                      result = await pauseDiscussionOperation(reprobeOperationId, "PAUSED_SESSION_CANCELLED", "layout operation 已被取消。");
                    } else if (!aBinding || !bBinding) {
                      result = await pauseDiscussionOperation(reprobeOperationId, "PAUSED_REBIND_REQUIRED", "A/B provider identity changed during layout.");
                    } else {
                      const aDone = await commitDiscussionEvent({ type: "REPROBE_COMPLETED", operationId: reprobeOperationId, binding: aBinding });
                      if (!aDone.ok) result = await pauseDiscussionOperation(reprobeOperationId, aDone.code, aDone.message);
                      else if (operationEpoch !== discussionCancellationEpoch) {
                        result = await pauseDiscussionOperation(reprobeOperationId, "PAUSED_SESSION_CANCELLED", "layout operation 已被取消。");
                      } else {
                        const bDone = await commitDiscussionEvent({ type: "REPROBE_COMPLETED", operationId: reprobeOperationId, binding: bBinding });
                        if (!bDone.ok) result = await pauseDiscussionOperation(reprobeOperationId, bDone.code, bDone.message);
                        else if (operationEpoch !== discussionCancellationEpoch) {
                          result = await pauseDiscussionOperation(reprobeOperationId, "PAUSED_SESSION_CANCELLED", "layout operation 已被取消。");
                        } else {
                          result = await commitDiscussionEvent({ type: "FINAL_FREEZE", operationId: reprobeOperationId, a: aBinding, b: bBinding });
                          if (!result.ok) result = await pauseDiscussionOperation(reprobeOperationId, result.code, result.message);
                        }
                      }
                    }
                  }
                }
                }
              }
            }
          }
        }
            }
          }
      }
  } else if (message.type === "DISCUSSION_NEXT_ROUND") {
    if (!discussionState.a || !discussionState.b
      || message.aBindingGeneration !== discussionState.a.bindingGeneration
      || message.bBindingGeneration !== discussionState.b.bindingGeneration) {
      result = { type: "DISCUSSION_OPERATION_RESULT", ok: false, code: "STALE_BINDING", message: "next-round request binding generation 已過期。" };
    } else result = await startNextDiscussionRelay(createDiscussionId("operation"));
  } else if (message.type === "DISCUSSION_RESTORE_ORIGINAL_LAYOUT") {
    if (!discussionState.a || !discussionState.b
      || message.aBindingGeneration !== discussionState.a.bindingGeneration
      || message.bBindingGeneration !== discussionState.b.bindingGeneration) {
      result = { type: "DISCUSSION_OPERATION_RESULT", ok: false, code: "STALE_BINDING", message: "restore request binding generation 已過期。" };
    } else if (["LAYOUT", "REPROBE", "FINAL_FREEZE", "RUNNING", "WAITING_RESPONSE", "PROMOTION_REPROBE_PENDING"].includes(discussionState.phase)) {
      result = { type: "DISCUSSION_OPERATION_RESULT", ok: false, code: "RESTORE_MANUAL_ASSIST_REQUIRED", message: "discussion 正在執行，必須先 PAUSE 後才能還原 layout。" };
    } else if (!discussionState.layoutSnapshot) result = { type: "DISCUSSION_OPERATION_RESULT", ok: false, code: "NO_LAYOUT_SNAPSHOT", message: "沒有可還原的 layout snapshot。" };
    else {
      const restoreEpoch = discussionCancellationEpoch;
      const restoreSessionId = discussionState.sessionId;
      const restoreSessionGeneration = discussionState.sessionGeneration;
      const restoreATabId = discussionState.a.tabId;
      const restoreBTabId = discussionState.b.tabId;
      const restoreABindingGeneration = discussionState.a.bindingGeneration;
      const restoreBBindingGeneration = discussionState.b.bindingGeneration;
      const currentBTab = discussionState.b?.tabId === undefined
        ? undefined
        : await chrome.tabs.get(discussionState.b.tabId).catch(() => undefined);
      const restored = await restoreDiscussionLayout({
        windows: {
          get: async id => chrome.windows.get(id, { populate: true }) as Promise<import("./discussionWindowLayout.js").DiscussionWindowRecord>,
          create: async options => chrome.windows.create(options) as Promise<import("./discussionWindowLayout.js").DiscussionWindowRecord>,
          update: async (id, options) => chrome.windows.update(id, options) as Promise<import("./discussionWindowLayout.js").DiscussionWindowRecord>,
          remove: async id => { await chrome.windows.remove(id); },
        },
        tabs: { move: (tabId, options) => chrome.tabs.move(tabId, options) },
      }, discussionState.layoutSnapshot, currentBTab?.windowId, discussionState.b?.tabId, discussionState.b?.route);
      if (!restored.ok) {
        result = { type: "DISCUSSION_OPERATION_RESULT", ok: false, code: restored.code, message: restored.message };
      } else if (discussionCancellationEpoch !== restoreEpoch
        || discussionState?.sessionId !== restoreSessionId
        || discussionState?.sessionGeneration !== restoreSessionGeneration
        || discussionState?.a?.tabId !== restoreATabId
        || discussionState?.b?.tabId !== restoreBTabId
        || discussionState?.a?.bindingGeneration !== restoreABindingGeneration
        || discussionState?.b?.bindingGeneration !== restoreBBindingGeneration) {
        // Window operations are not transactional with session state.  If a
        // STOP/new session/rebind won the race, never write the old snapshot
        // deletion into the newer session; surface manual reconciliation
        // instead of claiming a stale restore succeeded.
        result = { type: "DISCUSSION_OPERATION_RESULT", ok: false, code: "PAUSED_SESSION_CANCELLED", message: "layout restore 已被更新的 discussion session 取消；請人工確認視窗位置。" };
      } else {
        const restoredState = structuredClone(discussionState) as DiscussionState;
        delete restoredState.layoutSnapshot;
        try {
          await persistDiscussionState(restoredState);
          publishDiscussionState();
          result = { type: "DISCUSSION_OPERATION_RESULT", ok: true, state: restoredState };
        } catch {
          result = { type: "DISCUSSION_OPERATION_RESULT", ok: false, code: "DISCUSSION_STORAGE_FAILED", message: "layout 已還原，但 discussion state 無法安全寫入 session storage。" };
        }
      }
    }
  } else if (message.type === "DISCUSSION_RELAY_SUBMIT") {
    // Relay submission is an instruction emitted by the background to the B
    // content runtime, never an authority operation accepted from content.
    // The content listener handles the direct tab message and returns its
    // acknowledgement to the caller; accepting a reverse content->background
    // relay would allow a page to manufacture a submit commit.
    result = { type: "DISCUSSION_OPERATION_RESULT", ok: false, code: "BACKGROUND_ONLY", message: "relay submit 只能由 background 發送至 B content runtime。" };
  } else if (message.type === "DISCUSSION_SUBMIT_ACK") {
    // ACK is a background -> destination-content notification.  It is never
    // accepted as a content -> background mutation, otherwise a page could
    // forge the second submit commit point and strand receipt reconciliation.
    result = { type: "DISCUSSION_OPERATION_RESULT", ok: false, code: "BACKGROUND_ONLY", message: "submit acknowledgement 只能由 background 發送至 content runtime。" };
  } else if (message.type === "DISCUSSION_USER_RECEIPT") {
    const expectedDestinationSide = discussionDestinationSide();
    const expectedDestinationBinding = discussionSideBinding(expectedDestinationSide);
    const provisionalPromotion = discussionState.b?.route === "/"
      && discussionState.promotionRouteTransitions === 0
      && discussionState.round === 0
      && discussionState.relayDirection === "A_TO_B";
    const promotionRouteMatches = provisionalPromotion
      && isVerifiedDiscussionRoute(message.route)
      && ((discussionState.promotionRouteTransitionCount ?? 0) === 0
        || message.route === discussionState.promotionCandidateRoute);
    const boundRouteMatches = !provisionalPromotion
      && message.route === expectedDestinationBinding?.route
      && message.contentRuntimeId === expectedDestinationBinding?.contentRuntimeId;
    const promotionSenderMatches = provisionalPromotion && isDiscussionContentSender(sender)
      && discussionProviderForUrl(sender.tab.url) === "chatgpt"
      && discussionRouteMatchesUrl(message.route, sender.tab.url);
    const boundSenderMatches = !provisionalPromotion && senderMatchesDiscussionBinding(sender, expectedDestinationBinding);
    result = !isDiscussionContentSender(sender) || sender.tab.id !== expectedDestinationBinding?.tabId
      || message.destinationSide !== expectedDestinationSide
      || (!(promotionRouteMatches && promotionSenderMatches) && !(boundRouteMatches && boundSenderMatches))
      ? { type: "DISCUSSION_OPERATION_RESULT", ok: false, code: "DESTINATION_MISMATCH", message: "user receipt 來源不符合目前 destination。" }
      : await commitDiscussionEvent({ type: "USER_RECEIPT", operationId: message.operationId, relayId: message.relayId, destinationSide: message.destinationSide, route: message.route, contentRuntimeId: message.contentRuntimeId, bindingGeneration: message.bindingGeneration, messageId: message.messageId, ordinal: message.ordinal, markerPresent: message.markerPresent, payloadSignatureCompatible: message.payloadSignatureCompatible });
    if (result.ok && discussionState?.b?.route === "/" && (discussionState.promotionRouteTransitions ?? 0) === 0) {
      result = await reconcileDiscussionPromotion(message.relayId, message.ordinal, operationEpoch);
    }
  } else if (message.type === "DISCUSSION_ASSISTANT_RECEIPT") {
    const expectedAssistantSide = discussionDestinationSide();
    const expectedAssistantBinding = discussionSideBinding(expectedAssistantSide);
    const provisionalPromotion = expectedAssistantSide === "B"
      && discussionState.b?.route === "/"
      && discussionState.promotionRouteTransitions === 0;
    result = provisionalPromotion
      ? { type: "DISCUSSION_OPERATION_RESULT", ok: false, code: "PROMOTION_PENDING", message: "B 尚未完成 new-chat promotion，暫不能接受 assistant receipt。" }
      : !isDiscussionContentSender(sender) || sender.tab.id !== expectedAssistantBinding?.tabId
      || message.destinationSide !== expectedAssistantSide
      || message.route !== expectedAssistantBinding?.route
      || message.contentRuntimeId !== expectedAssistantBinding?.contentRuntimeId
      || !senderMatchesDiscussionBinding(sender, expectedAssistantBinding)
      ? { type: "DISCUSSION_OPERATION_RESULT", ok: false, code: "DESTINATION_MISMATCH", message: "assistant receipt 來源不符合目前 destination。" }
      : await commitDiscussionEvent({ type: "ASSISTANT_RECEIPT", operationId: message.operationId, relayId: message.relayId, destinationSide: message.destinationSide, route: message.route, contentRuntimeId: message.contentRuntimeId, bindingGeneration: message.bindingGeneration, messageId: message.messageId, ordinal: message.ordinal, streaming: message.streaming, quietWindowMs: message.quietWindowMs, interveningUserMessage: message.interveningUserMessage });
    if (result.ok && result.state.phase === "RUNNING") result = await startNextDiscussionRelay(createDiscussionId("operation"));
  } else if (message.type === "DISCUSSION_ASSISTANT_PROBE") {
    result = { type: "DISCUSSION_OPERATION_RESULT", ok: false, code: "UNSUPPORTED_OPERATION", message: "Assistant probe is content-only." };
  } else {
    result = { type: "DISCUSSION_OPERATION_RESULT", ok: false, code: "UNSUPPORTED_OPERATION", message: "Operation requires content probe or is not available in this context." };
  }
  sendResponse(result);
  return false;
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
  const providerId = discussionProviderForUrl(tab.url) ?? undefined;
  const rawSnapshot = snapshots.get(tab.id);
  const snapshotProviderId = rawSnapshot?.providerId ?? "chatgpt";
  const snapshot = rawSnapshot && snapshotProviderId === providerId
    && discussionRouteMatchesUrl(rawSnapshot.conversationKey, tab.url)
    ? rawSnapshot
    : undefined;
  const supportedChatGptPage = providerId !== undefined;
  return {
    tabId: tab.id,
    ...(providerId ? { providerId } : {}),
    ...(snapshot?.conversationIdentity ? { conversationIdentity: snapshot.conversationIdentity } : {}),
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
  if (message && typeof message === "object" && message.type === "QUICK_ACTION_MUTATION") {
    if (sender.id !== chrome.runtime.id || !isQuickActionMutation(message.mutation) || !processQuickActionMutation) {
      sendResponse({
        type: "QUICK_ACTION_MUTATION_RESULT",
        ok: false,
        code: "INVALID_REQUEST",
        message: "快速鈕更新請求無效；未寫入任何資料。",
      });
      return false;
    }
    const pending = processQuickActionMutation(message.mutation);
    void pending.then(
      result => sendResponse({ type: "QUICK_ACTION_MUTATION_RESULT", ...result }),
      () => sendResponse({
        type: "QUICK_ACTION_MUTATION_RESULT",
        ok: false,
        code: "MUTATION_FAILED",
        message: "快速鈕更新失敗；原始資料已保留。",
      }),
    );
    return true;
  }
  if (message && typeof message === "object" && typeof (message as { type?: unknown }).type === "string"
    && (message as { type: string }).type.startsWith("DISCUSSION_")
    && !isDiscussionRuntimeMessage(message)) {
    sendResponse({ type: "DISCUSSION_OPERATION_RESULT", ok: false, code: "INVALID_DISCUSSION_MESSAGE", message: "discussion message 欄位或 binding 無效。" });
    return false;
  }
  if (isDiscussionRuntimeMessage(message)) {
    // Only an identity-matching panel control or destination-bound content
    // pause may cancel in-flight work.  A stale panel/content sender can
    // otherwise invalidate the current operation before the queued handler
    // rejects that stale message.
    const panelConnection = isDiscussionPanelSender(sender) ? panelConnectionFor(sender) : undefined;
    const panelBoundToDiscussion = isDiscussionPanelSender(sender)
      && (!discussionState?.a || panelConnection?.tabId === discussionState.a.tabId);
    const panelCancellation = (message.type === "DISCUSSION_STOP" || message.type === "DISCUSSION_PAUSE")
      && panelBoundToDiscussion
      && discussionState?.sessionId === message.sessionId
      && discussionState.sessionGeneration === message.sessionGeneration;
    const contentPauseCancellation = message.type === "DISCUSSION_PAUSE"
      && authorizedDiscussionContentPause(sender, message, discussionState);
    if (panelCancellation || contentPauseCancellation) {
      discussionCancellationEpoch += 1;
    }
    // Discussion operations are serialized so a delayed layout/receipt cannot
    // commit over a newer session. Invalid/unknown discussion fields are
    // rejected before they enter the queue.
    const task = discussionMutationQueue.then(() => handleDiscussionMessage(message, sender, sendResponse));
    discussionMutationQueue = task.then(() => undefined, () => undefined);
    void task.catch(() => sendResponse({ type: "DISCUSSION_OPERATION_RESULT", ok: false, code: "DISCUSSION_FAILED_CLOSED", message: "discussion operation failed closed。" }));
    return true;
  }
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
      const action = message.action ?? "panel";
      if (typeof sender.tab?.id === "number") pendingPanelActions.set(sender.tab.id, action);
      const result = sender.tab
        ? await openForTab(sender.tab)
        : { ok: false, message: "找不到目前 ChatGPT 分頁。" };
      // If the panel was already open, no new PANEL_READY handshake is
      // guaranteed. Deliver the action over the existing bound port so a
      // menu click cannot remain stranded in pendingPanelActions forever.
      if (result.ok && typeof sender.tab?.id === "number") {
        const connection = [...panelConnections].find(candidate => candidate.tabId === sender.tab!.id);
        if (connection) {
          pendingPanelActions.delete(sender.tab.id);
          try { connection.port.postMessage({ type: "PANEL_ACTION", action }); } catch { panelConnections.delete(connection); }
        }
      }
      sendResponse(result);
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
      const performanceSnapshot = context.tabId >= 0 && context.providerId === "chatgpt" && panelToggleState.isOpen(context.tabId)
        ? await requestPerformanceSnapshot(context.tabId)
        : undefined;
      const panelAction = typeof context.tabId === "number" && context.tabId >= 0
        ? pendingPanelActions.get(context.tabId)
        : undefined;
      if (typeof context.tabId === "number" && context.tabId >= 0) pendingPanelActions.delete(context.tabId);
      sendResponse({ type: "PANEL_READY_RESPONSE", context, snapshot, performanceSnapshot: performanceSnapshot ?? null, ...(panelAction ? { panelAction } : {}) });
      return;
    }

    if (message.type === "PANEL_REQUEST_PERFORMANCE") {
      const tab = await activeTab(sender, message.windowId, message.tabId);
      rememberPanelTab(tab);
      const tabId = tab?.id;
      const performanceSnapshot = typeof tabId === "number" && isSupportedChatGptUrl(tab?.url) && panelToggleState.isOpen(tabId)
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
            ...(snapshot.providerId ? { providerId: snapshot.providerId } : {}),
            ...(snapshot.conversationIdentity ? { conversationIdentity: snapshot.conversationIdentity } : {}),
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
        if ((snapshot.providerId ?? "chatgpt") === "chatgpt") await attemptPendingNavigation(tabId, snapshot.conversationKey);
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

// chrome.storage.session is intentionally ephemeral. A browser/extension
// lifecycle reset therefore terminates active discussion rather than trying
// to infer or resume a historical relay.
chrome.runtime.onStartup?.addListener(() => {
  discussionState = null;
  void chrome.storage.session.remove(DISCUSSION_SESSION_STORAGE_KEY).catch(() => undefined);
});
chrome.runtime.onInstalled?.addListener(() => {
  discussionState = null;
  void chrome.storage.session.remove(DISCUSSION_SESSION_STORAGE_KEY).catch(() => undefined);
});

chrome.runtime.onInstalled.addListener(() => {
  void chrome.sidePanel.setPanelBehavior({ openPanelOnActionClick: false }).catch(() => undefined);
  void pendingNavigation.purgeExpired();
  void chrome.tabs.query({}).then(tabs => {
    for (const tab of tabs) if (typeof tab.id === "number" && isSupportedDiscussionProviderUrl(tab.url)) void setTabPanel(tab.id, true).catch(() => undefined);
  }).catch(() => undefined);
});

chrome.runtime.onStartup.addListener(() => {
  void pendingNavigation.purgeExpired();
  void chrome.tabs.query({}).then(tabs => {
    for (const tab of tabs) if (typeof tab.id === "number" && isSupportedDiscussionProviderUrl(tab.url)) void setTabPanel(tab.id, true).catch(() => undefined);
  }).catch(() => undefined);
});

chrome.tabs.onActivated.addListener(({ tabId }) => {
  void enqueueDiscussionWork(evaluateDiscussionDeadline);
  void chrome.tabs.get(tabId).then(tab => {
    if (!isSidePanelUrl(tab.url)) rememberPanelTab(tab);
    const next = contextFor(tab);
    if (next?.supportedChatGptPage && typeof tab.id === "number") void setTabPanel(tab.id, true).catch(() => undefined);
    if (next) sendToPanelConnections({ type: "PANEL_CONTEXT_CHANGED", context: next }, tabId);
  }).catch(() => undefined);
});

chrome.tabs.onUpdated.addListener((tabId, changeInfo, tab) => {
  const promotionLoadingOnly = changeInfo.status === "loading" && !changeInfo.url && isDiscussionPromotionLoadingOnly(tabId);
  if (changeInfo.url || (changeInfo.status === "loading" && !promotionLoadingOnly)) fenceDiscussionForTabLifecycle(tabId, changeInfo.url);
  void enqueueDiscussionWork(evaluateDiscussionDeadline);
  if (changeInfo.url) void enqueueDiscussionWork(() => reconcileDiscussionTabLifecycle(tabId, changeInfo.url));
  else if (changeInfo.status === "loading" && !promotionLoadingOnly) void enqueueDiscussionWork(() => reconcileDiscussionTabLifecycle(tabId));
  if (changeInfo.status === "loading" && isSupportedDiscussionProviderUrl(tab.url)) {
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
  void setTabPanel(tabId, isSupportedDiscussionProviderUrl(changeInfo.url)).catch(() => undefined);
  const next = contextFor(tab);
  if (next) sendToPanelConnections({ type: "PANEL_CONTEXT_CHANGED", context: next }, tabId);
});

chrome.tabs.onRemoved.addListener(tabId => {
  fenceDiscussionForTabLifecycle(tabId);
  void enqueueDiscussionWork(() => reconcileDiscussionTabLifecycle(tabId, undefined, true));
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
