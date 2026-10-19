import "./sidepanel.css";
import { applySnapshotEvent, createEmptySnapshotState, type SnapshotState } from "../shared/snapshotProtocol.js";
import type { PanelContext, PanelSnapshot, PanelPortMessage, PerformanceSnapshot, RuntimeMessage } from "../shared/panelProtocol.js";
import {
  createDiscussionId,
  discussionConversationIdentity,
  discussionProviderForRoute,
  isDiscussionState,
  isVerifiedDiscussionRoute,
  type DiscussionProviderId,
} from "../shared/discussionProtocol.js";
import type { DiscussionState } from "../shared/discussionProtocol.js";
import { createChromeLocalSettingsStorage, loadSharedSettingsResult } from "../shared/settingsStorage.js";
import { createSettingsDefaults } from "../shared/settingsDefaults.js";
import { applyPerformanceProfileToForm, markPerformanceProfileCustom, renderSettingsDrawer, readSettingsDrawer } from "../ui/settingsFormController.js";
import { readQuickActionEditIntent, readQuickActionEditors, renderQuickActionEditors } from "../ui/settingsFormController.js";
import { applyQuickActionTemplatePack, DEFAULT_QUICK_ACTION_TEMPLATE_PACK_ID, getQuickActionTemplatePack, QUICK_ACTION_TEMPLATE_PACKS } from "../shared/quickActionTemplatePacks.js";
import { DEFAULT_QUICK_ACTIONS, formatQuickActionsForClipboard, quickActionCharacterCount } from "../shared/quickActions.js";
import { createQuickAction, quickActionDataRevision, quickActionOrderRevision, sendQuickActionMutation } from "../shared/quickActionMutations.js";
import { MAX_PINNED_MESSAGES, normalizePinnedAssistantMessages } from "../shared/quickActions.js";
import { listRecentDiscussionTemplates, rememberDiscussionTemplate } from "../shared/discussionCatalog.js";
import { EXTENSION_SETTING_KEYS } from "../shared/settingsSchema.js";
import type { ExtensionSettings } from "../shared/settingsSchema.js";
import type { PerformanceProfile } from "../shared/performanceProfiles.js";
import {
  handoffDownloadFileName,
  normalizeHandoffDraft,
  renderHandoffMarkdown,
  serializeHandoffJson,
  type HandoffEditableField,
  type SelectedContextHandoff,
} from "../shared/handoffContract.js";
import { isSelectedContextCaptureResponse, isWorkflowStatusMutationResponse, isWorkflowStatusStateMessage } from "../shared/panelProtocol.js";
import {
  type WorkflowStatus,
  type WorkflowStatusCard,
  type WorkflowStatusCardPatch,
} from "../shared/workflowStatus.js";

const MAX_WORKFLOW_STATUS_CARDS = 100;

const contextLabel = document.querySelector<HTMLElement>("#context-label")!;
const pinnedCount = document.querySelector<HTMLElement>("#pinned-count")!;
const pinnedList = document.querySelector<HTMLElement>("#pinned-list")!;
const nodeCount = document.querySelector<HTMLElement>("#node-count")!;
const conversationList = document.querySelector<HTMLElement>("#conversation-list")!;
const settingsForm = document.querySelector<HTMLFormElement>("#sidepanel-settings-form")!;
const conversationPanel = document.querySelector<HTMLElement>("#conversation-panel")!;
const settingsPanel = document.querySelector<HTMLElement>("#settings-panel")!;
const quickActionsPanel = document.querySelector<HTMLElement>("#quick-actions-panel")!;
const handoffPanel = document.querySelector<HTMLElement>("#handoff-panel")!;
const settingsStatus = document.querySelector<HTMLElement>("#settings-status")!;
const quickActionsSummary = document.querySelector<HTMLElement>("#quick-actions-summary")!;
const copyQuickActionsButton = document.querySelector<HTMLButtonElement>("#sidepanel-copy-quick-actions")!;
const performanceStatusCard = document.querySelector<HTMLElement>("#performance-status-card")!;
const performanceProfileValue = document.querySelector<HTMLElement>("#performance-profile-value")!;
const performanceMessageCount = document.querySelector<HTMLElement>("#performance-message-count")!;
const performanceCollapsedCount = document.querySelector<HTMLElement>("#performance-collapsed-count")!;
const performanceObserverCount = document.querySelector<HTMLElement>("#performance-observer-count")!;
const performanceReconcileMs = document.querySelector<HTMLElement>("#performance-reconcile-ms")!;
const performanceObserverWorkMs = document.querySelector<HTMLElement>("#performance-observer-work-ms")!;
const performanceStreamingState = document.querySelector<HTMLElement>("#performance-streaming-state")!;
const performanceStreamingLabel = document.querySelector<HTMLElement>("#performance-streaming-state .performance-streaming-label")!;
const performanceUpdatedAt = document.querySelector<HTMLElement>("#performance-updated-at")!;
const performanceMetricRows = new Map(
  [...document.querySelectorAll<HTMLElement>("[data-performance-metric]")]
    .map(row => [row.dataset.performanceMetric ?? "", row] as const)
    .filter(([key]) => key.length > 0),
);
const onboardingCard = document.querySelector<HTMLElement>("#onboarding-card")!;
const onboardingDismiss = document.querySelector<HTMLButtonElement>("#onboarding-dismiss")!;
const captureSelectedContextButton = document.querySelector<HTMLButtonElement>("#capture-selected-context")!;
const handoffStatus = document.querySelector<HTMLElement>("#handoff-status")!;
const handoffPreview = document.querySelector<HTMLElement>("#handoff-preview")!;
const clearHandoffButton = document.querySelector<HTMLButtonElement>("#clear-handoff")!;
const exportHandoffMarkdownButton = document.querySelector<HTMLButtonElement>("#export-handoff-markdown")!;
const exportHandoffJsonButton = document.querySelector<HTMLButtonElement>("#export-handoff-json")!;
const createWorkflowCardFromHandoffButton = document.querySelector<HTMLButtonElement>("#create-workflow-card-from-handoff")!;
const workflowStatusPanel = document.querySelector<HTMLElement>("#workflow-status-panel")!;
const workflowStatusCount = document.querySelector<HTMLElement>("#workflow-status-count")!;
const workflowStatusStatus = document.querySelector<HTMLElement>("#workflow-status-status")!;
const workflowStatusEmpty = document.querySelector<HTMLElement>("#workflow-status-empty")!;
const workflowStatusList = document.querySelector<HTMLElement>("#workflow-status-list")!;
const createWorkflowCardButton = document.querySelector<HTMLButtonElement>("#create-workflow-card")!;
const createWorkflowCardFromHandoffPanelButton = document.querySelector<HTMLButtonElement>("#create-workflow-card-from-handoff-panel")!;
const clearWorkflowCardsButton = document.querySelector<HTMLButtonElement>("#clear-workflow-cards")!;
const workflowCardForm = document.querySelector<HTMLFormElement>("#workflow-card-form")!;
const workflowCardFormHeading = document.querySelector<HTMLElement>("#workflow-card-form-heading")!;
const workflowCardTitle = document.querySelector<HTMLInputElement>("#workflow-card-title")!;
const workflowCardGoal = document.querySelector<HTMLTextAreaElement>("#workflow-card-goal")!;
const workflowCardStatus = document.querySelector<HTMLSelectElement>("#workflow-card-status")!;
const workflowCardBlockerField = document.querySelector<HTMLElement>("#workflow-card-blocker-field")!;
const workflowCardBlocker = document.querySelector<HTMLTextAreaElement>("#workflow-card-blocker")!;
const workflowCardNextAction = document.querySelector<HTMLTextAreaElement>("#workflow-card-next-action")!;
const cancelWorkflowCardButton = document.querySelector<HTMLButtonElement>("#cancel-workflow-card")!;
const handoffFields = {
  title: document.querySelector<HTMLInputElement>("#handoff-title")!,
  goal: document.querySelector<HTMLTextAreaElement>("#handoff-goal")!,
  selectedContext: document.querySelector<HTMLTextAreaElement>("#handoff-selected-context")!,
  constraints: document.querySelector<HTMLTextAreaElement>("#handoff-constraints")!,
  expectedResult: document.querySelector<HTMLTextAreaElement>("#handoff-expected-result")!,
};

const ONBOARDING_STORAGE_KEY = "planloopOnboardingDismissed";

let context: PanelContext | null = null;
let state: SnapshotState = createEmptySnapshotState();
let contextEpoch = 0;
let settings: ExtensionSettings = createSettingsDefaults();
let settingsWritable = false;
let settingsReadInitialized = false;
let settingsFormDirty = false;
let settingsSaveTimer: number | null = null;
let settingsSaveQueue: Promise<void> = Promise.resolve();
let settingsSaveRequest = 0;
const quickActionFieldTimers = new Map<string, number>();
const quickActionFieldQueues = new Map<string, Promise<boolean>>();
const quickActionFieldPending = new Map<string, {
  control: HTMLInputElement | HTMLTextAreaElement;
  expectedValue: string | boolean | undefined;
  baselineLength: number;
  rebaseAfterPrevious: boolean;
}>();
const quickActionFieldBaselines = new Map<string, number>();
const quickActionFieldInFlight = new Map<string, number>();
const composingQuickActionFields = new Set<EventTarget>();
let refreshSettingsAfterQuickActionBlur = false;
let latestPerformanceSnapshot: PerformanceSnapshot | null = null;
let performanceAnimationFrame: number | null = null;
let performanceAnimationGeneration = 0;
let lastEcoAnimationAt = Number.NEGATIVE_INFINITY;
let handoff: SelectedContextHandoff | null = null;
let workflowCards: WorkflowStatusCard[] = [];
let workflowEditorMode: "create" | "edit" | "handoff" | null = null;
let workflowEditingCardId: string | null = null;
const nodeButtons = new Map<string, HTMLButtonElement>();
const nodeByKey = new Map<string, PanelSnapshot["nodes"][number]>();
const DISTANCE_CLASSES = ["distance-0", "distance-1", "distance-2", "distance-3", "distance-4", "distance-5", "distance-6", "distance-7", "distance-far"] as const;
let autoFollow = true;
let autoFollowResumeHandle: number | null = null;
let discussionStateView: DiscussionState | null = null;
let discussionControls: HTMLElement | null = null;
type PerformanceMetricKey =
  | "profile"
  | "messageCount"
  | "collapsedCount"
  | "observerCallbackCount"
  | "lastReconcileMs"
  | "observerWorkTotalMs"
  | "streaming"
  | "updatedAt";

const PERFORMANCE_PROFILE_LABELS: Record<string, string> = {
  eco: "省資源（更新較少）",
  balanced: "平衡（速度與資源折衷）",
  responsive: "快速（較即時，但耗用較高）",
  custom: "自訂（手動設定）",
};

type PerformanceViewValues = Record<PerformanceMetricKey, string> & { updatedAtLabel: string };

function performanceProfileLabel(profile: PerformanceProfile): string {
  return PERFORMANCE_PROFILE_LABELS[String(profile)] ?? "自訂（手動設定）";
}
type PanelTab = "conversation" | "settings" | "quick-actions" | "handoff" | "workflow-status";

async function showOnboardingIfNeeded(): Promise<void> {
  try {
    const stored = await chrome.storage.local.get(ONBOARDING_STORAGE_KEY);
    if (stored[ONBOARDING_STORAGE_KEY] === true) return;
  } catch {
    // Keep the explanation visible when local storage is unavailable.
  }
  onboardingCard.hidden = false;
  onboardingDismiss.focus();
}

onboardingDismiss.addEventListener("click", () => {
  onboardingCard.hidden = true;
  void chrome.storage.local.set({ [ONBOARDING_STORAGE_KEY]: true }).catch(() => undefined);
});

function performanceViewValues(snapshot: PerformanceSnapshot): PerformanceViewValues {
  const updatedAt = new Date(snapshot.updatedAt);
  const updatedAtLabel = updatedAt.toLocaleString();
  return {
    profile: performanceProfileLabel(snapshot.profile),
    messageCount: `${snapshot.messageCount} 則`,
    collapsedCount: `${snapshot.collapsedCount} 則`,
    observerCallbackCount: `${snapshot.observerCallbackCount} 次`,
    lastReconcileMs: snapshot.lastReconcileMs.toFixed(1),
    observerWorkTotalMs: snapshot.observerWorkTotalMs.toFixed(1),
    streaming: snapshot.streaming ? "回覆中" : "已完成",
    updatedAt: "已更新",
    updatedAtLabel,
  };
}

function invalidatePerformanceAnimations(preserveLive = false): void {
  performanceAnimationGeneration += 1;
  if (performanceAnimationFrame !== null) {
    cancelAnimationFrame(performanceAnimationFrame);
    performanceAnimationFrame = null;
  }
  performanceStatusCard.classList.remove("updated");
  for (const row of performanceMetricRows.values()) {
    row.classList.remove("changed");
    if (!preserveLive) row.classList.remove("live");
  }
}

function schedulePerformanceAnimation(profile: string, changedMetrics: readonly PerformanceMetricKey[]): void {
  const visualChanges = changedMetrics.filter(metric => metric !== "updatedAt");
  if (visualChanges.length === 0) return;

  const animationProfile = profile === "eco" || profile === "balanced" || profile === "responsive" ? profile : "balanced";
  const now = performance.now();
  if (animationProfile === "eco") {
    if (now - lastEcoAnimationAt < 1000) return;
    lastEcoAnimationAt = now;
  }

  const generation = performanceAnimationGeneration;
  performanceAnimationFrame = requestAnimationFrame(() => {
    performanceAnimationFrame = null;
    if (generation !== performanceAnimationGeneration) return;
    if (animationProfile === "eco") {
      performanceStatusCard.classList.add("updated");
      return;
    }
    for (const metric of visualChanges) performanceMetricRows.get(metric)?.classList.add("changed");
  });
}

const panelWindowIdPromise = chrome.windows.getCurrent({ populate: false })
  .then(window => typeof window.id === "number" ? window.id : undefined)
  .catch(() => undefined);

let panelPort: chrome.runtime.Port | null = null;
let panelConnectionGeneration = 0;
let panelReadyGeneration = 0;
let panelReconnectTimer: number | null = null;
let panelReconnectAttempt = 0;
const PANEL_RECONNECT_DELAYS_MS = [50, 100, 200, 400, 800] as const;
const PANEL_RECONNECT_MAX_ATTEMPTS = PANEL_RECONNECT_DELAYS_MS.length;
let panelStableTimer: number | null = null;

function markPanelReconnecting(): void {
  clearConversationState();
  clearPerformanceState();
  contextLabel.textContent = "正在重新連線目前 ChatGPT 對話…";
}

function schedulePanelReconnect(): void {
  if (panelReconnectTimer !== null || panelPort || document.visibilityState === "hidden") return;
  if (panelReconnectAttempt >= PANEL_RECONNECT_MAX_ATTEMPTS) return;
  const delay = PANEL_RECONNECT_DELAYS_MS[panelReconnectAttempt];
  panelReconnectAttempt += 1;
  panelReconnectTimer = window.setTimeout(() => {
    panelReconnectTimer = null;
    if (document.visibilityState === "hidden") {
      // A hidden panel must not spend its bounded retry budget. Visible resume
      // will perform the next connection attempt.
      panelReconnectAttempt = Math.max(0, panelReconnectAttempt - 1);
      return;
    }
    if (panelPort) return;
    connectPanelPort();
  }, delay);
}

function rehydratePanel(generation: number): void {
  const requestEpoch = contextEpoch;
  void send({ type: "PANEL_READY" }).then(response => {
    if (generation !== panelConnectionGeneration || !panelPort || contextEpoch !== requestEpoch) return;
    applyPanelResponse(response);
    panelReadyGeneration = generation;
  });
}

function connectPanelPort(): void {
  if (panelPort || document.visibilityState === "hidden") return;
  const generation = ++panelConnectionGeneration;
  try {
    const nextPort = chrome.runtime.connect({ name: "planloop-sidepanel" });
    panelPort = nextPort;
    if (panelStableTimer !== null) window.clearTimeout(panelStableTimer);
    panelStableTimer = window.setTimeout(() => {
      panelStableTimer = null;
      panelReconnectAttempt = 0;
    }, 3000);
    nextPort.onMessage.addListener((message: PanelPortMessage) => {
      if (generation !== panelConnectionGeneration || message.type === "PANEL_PORT_READY") return;
      handlePanelRuntimeMessage(message);
    });
    nextPort.onDisconnect.addListener(() => {
      if (generation !== panelConnectionGeneration) return;
      panelPort = null;
      panelReadyGeneration = 0;
      if (panelStableTimer !== null) {
        window.clearTimeout(panelStableTimer);
        panelStableTimer = null;
      }
      markPanelReconnecting();
      schedulePanelReconnect();
    });
    void panelWindowIdPromise.then(windowId => {
      if (generation !== panelConnectionGeneration || !panelPort) return;
      try {
        nextPort.postMessage({ type: "PANEL_PORT_READY", windowId });
      } catch {
        nextPort.disconnect();
        return;
      }
      rehydratePanel(generation);
    });
  } catch {
    panelPort = null;
    markPanelReconnecting();
    schedulePanelReconnect();
  }
}

function recoverPanelPortOnResume(): void {
  if (document.visibilityState !== "visible") return;
  if (panelPort) {
    if (panelReadyGeneration !== panelConnectionGeneration) rehydratePanel(panelConnectionGeneration);
    return;
  }
  // A disconnect can schedule a delayed retry immediately before the panel is
  // hidden. Visible resume is a stronger lifecycle signal: cancel that stale
  // timer and reconnect now instead of waiting for a hidden-state backoff.
  if (panelReconnectTimer !== null) {
    window.clearTimeout(panelReconnectTimer);
    panelReconnectTimer = null;
    panelReconnectAttempt = Math.max(0, panelReconnectAttempt - 1);
  }
  connectPanelPort();
  if (!panelPort) schedulePanelReconnect();
}

function send(message: RuntimeMessage): Promise<unknown> {
  // Discussion validators intentionally reject unknown fields. The legacy
  // panel envelope carries windowId, but discussion requests are already
  // session-bound and must not receive that extra field.
  if (message.type.startsWith("DISCUSSION_")) return chrome.runtime.sendMessage(message).catch(() => undefined);
  return panelWindowIdPromise.then(windowId => chrome.runtime.sendMessage(
    typeof windowId === "number" ? { ...message, windowId } : message,
  )).catch(() => undefined);
}

function clearConversationState(): void {
  state = createEmptySnapshotState();
  nodeButtons.clear();
  nodeByKey.clear();
  conversationList.replaceChildren();
  nodeCount.textContent = "0";
}

function clearPerformanceState(): void {
  invalidatePerformanceAnimations();
  lastEcoAnimationAt = Number.NEGATIVE_INFINITY;
  latestPerformanceSnapshot = null;
  performanceStatusCard.dataset.state = "unavailable";
  delete performanceStatusCard.dataset.profile;
  delete performanceStatusCard.dataset.motionProfile;
  delete performanceStatusCard.dataset.streaming;
  performanceProfileValue.textContent = "—";
  performanceMessageCount.textContent = "—";
  performanceCollapsedCount.textContent = "—";
  performanceObserverCount.textContent = "—";
  performanceReconcileMs.textContent = "—";
  performanceObserverWorkMs.textContent = "—";
  performanceStreamingLabel.textContent = "—";
  performanceStreamingState.removeAttribute("aria-label");
  performanceUpdatedAt.textContent = "—";
  performanceUpdatedAt.removeAttribute("title");
  performanceUpdatedAt.removeAttribute("aria-label");
}

function setContext(next: PanelContext): boolean {
  const changed = context?.tabId !== next.tabId
    || context?.conversationKey !== next.conversationKey
    || context?.providerId !== next.providerId
    || context?.conversationIdentity !== next.conversationIdentity
    || context?.supportedChatGptPage !== next.supportedChatGptPage
    || context?.syncState !== next.syncState
    || context?.contentRuntimeId !== next.contentRuntimeId;
  context = next;
  if (changed) contextEpoch += 1;
  contextLabel.textContent = !next.supportedChatGptPage
    ? "目前分頁不是支援的討論頁面"
    : next.syncState === "loading"
      ? `正在同步目前 ${next.providerId === "gemini" ? "Gemini" : "ChatGPT"} 對話…`
      : `${next.providerId === "gemini" ? "Gemini" : "ChatGPT"} 對話`;
  renderDiscussionControls();
  if (changed) {
    clearConversationState();
    clearPerformanceState();
    renderPinned();
    if (handoff) {
      handoff = null;
      renderHandoffPreview();
      handoffStatus.textContent = "目前分頁已變更，已清除舊的本機 Handoff 預覽。";
    }
  }
  return changed;
}

function navigate(nodeKey: string): void {
  if (!context || context.tabId < 0) return;
  void send({ type: "NAVIGATE_TO_NODE", tabId: context.tabId, nodeKey });
}

function navigatePinned(pin: PanelSnapshot["pinned"][number]): void {
  const currentConversation = state.snapshot?.conversationKey;
  const node = currentConversation === pin.conversationKey
    ? state.snapshot?.nodes.find(candidate => candidate.messageId === pin.messageId && candidate.canNavigateAcrossConversation)
    : undefined;
  if (node) {
    navigate(node.nodeKey);
    return;
  }
  void send({
    type: "NAVIGATE_TO_PIN",
    request: { role: "assistant", conversationKey: pin.conversationKey, messageId: pin.messageId, preview: pin.preview },
  });
}

function renderPinned(): void {
  pinnedCount.textContent = `${state.pinned.length} / ${MAX_PINNED_MESSAGES}`;
  if (state.pinned.length === 0) {
    pinnedList.replaceChildren(Object.assign(document.createElement("p"), { className: "empty-state", textContent: "滑過 GPT 回覆後按收藏，收藏內容會出現在這裡。" }));
    return;
  }
  pinnedList.replaceChildren(...state.pinned.map(pin => {
    const button = document.createElement("button");
    button.type = "button";
    button.className = "pinned-button";
    button.dataset.messageId = pin.messageId;
    const role = document.createElement("span");
    role.className = "pinned-role";
    role.textContent = "GPT";
    const preview = document.createElement("span");
    preview.className = "pinned-preview";
    preview.textContent = (pin.preview || pin.messageId).slice(0, settings.pinnedPreviewLength);
    button.append(role, preview);
    button.addEventListener("click", () => navigatePinned(pin));
    return button;
  }));
}

function updateDistanceClass(button: HTMLButtonElement, node: PanelSnapshot["nodes"][number], activeKey: string | undefined): void {
  for (const className of DISTANCE_CLASSES) button.classList.remove(className);
  const activeNode = activeKey ? nodeByKey.get(activeKey) : undefined;
  const distance = activeNode ? Math.abs(node.ordinal - activeNode.ordinal) : Number.POSITIVE_INFINITY;
  const isActive = node.nodeKey === activeKey;
  button.classList.add(distance <= 7 ? `distance-${distance}` : "distance-far");
  button.classList.toggle("active", isActive);
  button.setAttribute("aria-current", isActive ? "true" : "false");

  const roleLabel = button.querySelector<HTMLElement>(".node-role-label");
  const role = node.role === "assistant" ? "GPT" : "我";
  const label = isActive ? "目前" : role;
  if (roleLabel) roleLabel.textContent = label;
  button.setAttribute("aria-label", `${label}：${node.preview || "訊息載入中…"}`);
}

function nearbyNodeKeys(key: string | undefined): string[] {
  if (!key) return [];
  const node = nodeByKey.get(key);
  if (!node) return [];
  return [...nodeByKey.values()]
    .filter(candidate => Math.abs(candidate.ordinal - node.ordinal) <= 7)
    .map(candidate => candidate.nodeKey);
}

function updateActiveNode(previousKey: string | undefined, nextKey: string | undefined): void {
  const affected = new Set([...nearbyNodeKeys(previousKey), ...nearbyNodeKeys(nextKey)]);
  for (const key of affected) {
    const node = nodeByKey.get(key);
    const button = nodeButtons.get(key);
    if (node && button) updateDistanceClass(button, node, nextKey);
  }
  if (!autoFollow || !nextKey) return;
  const button = nodeButtons.get(nextKey);
  button?.scrollIntoView({
    block: "nearest",
    behavior: window.matchMedia?.("(prefers-reduced-motion: reduce)").matches ? "auto" : "smooth",
  });
}

function renderNodes(): void {
  const nodes = state.snapshot?.nodes ?? [];
  // A fresh content runtime can deliver the full snapshot before its first
  // active-node event. Render a deterministic first node until that event
  // arrives so the panel never presents a list with no current context.
  const activeKey = state.activeNodeKey ?? nodes[0]?.nodeKey;
  nodeCount.textContent = String(nodes.length);
  nodeButtons.clear();
  nodeByKey.clear();
  const buttons = nodes.map(node => {
    nodeByKey.set(node.nodeKey, node);
    const button = document.createElement("button");
    button.type = "button";
    button.className = `node-button ${node.role === "assistant" ? "assistant-node" : "user-node"} ${node.identityQuality === "ephemeral" ? "ephemeral" : ""}`;
    button.dataset.nodeKey = node.nodeKey;
    button.setAttribute("aria-current", "false");
    const role = document.createElement("span");
    role.className = `node-role ${node.role === "assistant" ? "assistant" : "user"}`;
    const roleIcon = document.createElement("span");
    roleIcon.className = "node-role-icon";
    roleIcon.textContent = node.role === "assistant" ? "✦" : "●";
    const roleLabel = document.createElement("span");
    roleLabel.className = "node-role-label";
    roleLabel.textContent = node.role === "assistant" ? "GPT" : "我";
    role.append(roleIcon, roleLabel);
    const preview = document.createElement("span");
    preview.className = "node-preview";
    preview.textContent = node.preview || "訊息載入中…";
    button.append(role, preview);
    button.setAttribute("aria-label", `${node.role === "assistant" ? "GPT" : "我"}：${node.preview || "訊息載入中…"}`);
    button.addEventListener("click", () => navigate(node.nodeKey));
    nodeButtons.set(node.nodeKey, button);
    updateDistanceClass(button, node, activeKey);
    return button;
  });
  conversationList.replaceChildren(...buttons);
}

function setSettingsWritesEnabled(enabled: boolean): void {
  settingsWritable = enabled;
  for (const control of settingsForm.querySelectorAll<HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement | HTMLButtonElement>("input, textarea, select, button")) {
    control.disabled = !enabled;
  }
}

function acceptSettingsLoadResult(result: Awaited<ReturnType<typeof loadSharedSettingsResult>>): boolean {
  if (result.status === "missing" && settingsReadInitialized) {
    setSettingsWritesEnabled(false);
    settingsStatus.textContent = "已讀取過的 Extension 設定突然消失；保留最後確認資料並停用寫入。";
    return false;
  }
  if (result.status !== "ready" && result.status !== "missing") {
    setSettingsWritesEnabled(false);
    settingsStatus.textContent = result.error.message;
    return false;
  }
  settings = result.settings;
  settingsReadInitialized = true;
  settingsStatus.textContent = "";
  setSettingsWritesEnabled(true);
  initializeTemplatePacks();
  renderSettingsSurface();
  return true;
}

function hasFocusedQuickActionEditor(): boolean {
  return Boolean(document.activeElement?.closest(".quick-action-editor"));
}

function updateQuickActionsSummary(): void {
  quickActionsSummary.textContent = `目前共有 ${settings.quickActions.filter(action => action.enabled).length} / ${settings.quickActions.length} 顆啟用中的快速鈕。稍後查看最多保留 ${MAX_PINNED_MESSAGES} 則收藏。`;
}

function pendingQuickActionFields(): Set<string> {
  return new Set([...quickActionFieldPending.keys(), ...quickActionFieldInFlight.keys()]);
}

function renderQuickActionEditorSurface(): void {
  renderQuickActionEditors(settingsForm, settings.quickActions, { preserveFields: pendingQuickActionFields() });
}

function applyQuickActionMutationState(state: {
  quickActions: ExtensionSettings["quickActions"];
  quickActionPinnedIds: string[];
  quickActionUsage: Record<string, number>;
  quickActionToolbarCollapse: ExtensionSettings["quickActionToolbarCollapse"];
}): void {
  settings = {
    ...settings,
    quickActions: state.quickActions,
    quickActionPinnedIds: state.quickActionPinnedIds,
    quickActionUsage: state.quickActionUsage,
    quickActionToolbarCollapse: state.quickActionToolbarCollapse,
  };
  updateQuickActionsSummary();
  renderQuickActionEditorSurface();
}

async function refreshSettingsFromStorage(): Promise<boolean> {
  const result = await loadSharedSettingsResult(createChromeLocalSettingsStorage(), settings);
  const accepted = acceptSettingsLoadResult(result);
  if (!accepted) renderSettingsSurface();
  return accepted;
}

function renderSettingsSurface(): void {
  renderPinned();
  updateQuickActionsSummary();
  if (!settingsFormDirty) {
    renderSettingsDrawer(settingsForm, settings, {
      preserveQuickActionEditors: hasFocusedQuickActionEditor(),
      preserveQuickActionFields: pendingQuickActionFields(),
    });
  }
}

function queueSettingsAutoSave(): void {
  if (!settingsWritable) return;
  settingsFormDirty = true;
  if (settingsSaveTimer !== null) window.clearTimeout(settingsSaveTimer);
  settingsSaveTimer = window.setTimeout(() => {
    settingsSaveTimer = null;
    enqueueSettingsSave("設定已自動儲存。", false);
  }, 350);
}

function enqueueSettingsSave(statusMessage: string, renderAfterSave: boolean): void {
  if (!settingsWritable) return;
  const request = ++settingsSaveRequest;
  settingsSaveQueue = settingsSaveQueue.then(async () => {
    let values: Record<string, unknown>;
    try {
      values = readSettingsDrawer(settingsForm, settings);
    } catch (error) {
      if (request === settingsSaveRequest) settingsStatus.textContent = error instanceof Error ? error.message : "設定儲存失敗。";
      return;
    }

    try {
      const mutation = await sendQuickActionMutation({ kind: "update-settings", values });
      if (!mutation.ok) {
        if (request === settingsSaveRequest) settingsStatus.textContent = mutation.message;
        return;
      }
      const result = await loadSharedSettingsResult(createChromeLocalSettingsStorage(), settings);
      if (request !== settingsSaveRequest) return;
      if (result.status !== "ready" && result.status !== "missing") {
        setSettingsWritesEnabled(false);
        settingsStatus.textContent = result.error.message;
        return;
      }
      settings = result.settings;
      settingsFormDirty = false;
      settingsStatus.textContent = statusMessage;
      updateQuickActionsSummary();
      if (renderAfterSave) renderSettingsSurface();
    } catch (error) {
      if (request === settingsSaveRequest) settingsStatus.textContent = error instanceof Error ? error.message : "設定儲存失敗。";
    }
  });
}

function quickActionFieldKey(actionId: string, field: string): string {
  return `${actionId}\u0000${field}`;
}

function quickActionControl(target: EventTarget | null): HTMLInputElement | HTMLTextAreaElement | null {
  if (!(target instanceof document.defaultView!.Element)) return null;
  return target.closest<HTMLInputElement | HTMLTextAreaElement>(".quick-action-editor [data-field]");
}

function savePendingQuickActionField(key: string): Promise<boolean> {
  const pending = quickActionFieldPending.get(key);
  if (!pending) return Promise.resolve(true);
  if (composingQuickActionFields.has(pending.control) || !settingsWritable) return Promise.resolve(false);
  quickActionFieldPending.delete(key);
  const previousQueue = quickActionFieldQueues.get(key) ?? Promise.resolve(true);
  quickActionFieldInFlight.set(key, (quickActionFieldInFlight.get(key) ?? 0) + 1);
  let task: Promise<boolean>;
  task = previousQueue.then(async () => {
    if (!await previousQueue) return false;
    if (!pending.control.isConnected) return false;
    let intent;
    try {
      intent = readQuickActionEditIntent(settingsForm, pending.control, settings.quickActions);
      if (!intent) return false;
    } catch (error) {
      settingsStatus.textContent = error instanceof Error ? error.message : "快速鈕欄位無法驗證；未寫入。";
      return false;
    }
    const current = settings.quickActions.find(action => action.id === intent.actionId);
    if (!current) {
      settingsStatus.textContent = "找不到這顆快速鈕；未寫入欄位內容。";
      return false;
    }
    const expectedValue = pending.rebaseAfterPrevious ? current[intent.field] : pending.expectedValue;
    const baselineValue = typeof expectedValue === "string" ? expectedValue : "";
    const result = await sendQuickActionMutation({
      kind: "edit-field",
      actionId: intent.actionId,
      field: intent.field,
      value: intent.value,
      expectedValue,
      baselineLength: pending.rebaseAfterPrevious
        ? quickActionCharacterCount(baselineValue)
        : pending.baselineLength,
    });
    if (result.state) {
      applyQuickActionMutationState(result.state);
      const savedAction = result.state.quickActions.find(action => action.id === intent.actionId);
      if (savedAction) {
        const savedValue = savedAction[intent.field];
        quickActionFieldBaselines.set(key, typeof savedValue === "string" ? quickActionCharacterCount(savedValue) : 0);
      }
    }
    settingsStatus.textContent = result.ok ? "快速鈕欄位已自動儲存。" : result.message;
    return result.ok;
  }).catch(error => {
    settingsStatus.textContent = error instanceof Error ? error.message : "快速鈕欄位儲存失敗；未自動重試。";
    return false;
  }).finally(() => {
    const remaining = (quickActionFieldInFlight.get(key) ?? 1) - 1;
    if (remaining <= 0) quickActionFieldInFlight.delete(key);
    else quickActionFieldInFlight.set(key, remaining);
    if (quickActionFieldQueues.get(key) === task) quickActionFieldQueues.delete(key);
  });
  quickActionFieldQueues.set(key, task);
  return task;
}

function queueQuickActionFieldSave(target: EventTarget | null): void {
  if (!settingsWritable || !(target instanceof document.defaultView!.Element)) return;
  if (target instanceof document.defaultView!.InputEvent && target.isComposing) return;
  let intent;
  try {
    intent = readQuickActionEditIntent(settingsForm, target, settings.quickActions);
  } catch (error) {
    settingsStatus.textContent = error instanceof Error ? error.message : "快速鈕欄位無法驗證；未寫入。";
    return;
  }
  if (!intent) return;
  const control = target.closest<HTMLInputElement | HTMLTextAreaElement>("[data-field]");
  if (!control) return;
  const key = quickActionFieldKey(intent.actionId, intent.field);
  const previousPending = quickActionFieldPending.get(key);
  const baselineLength = previousPending?.baselineLength
    ?? quickActionFieldBaselines.get(key)
    ?? intent.baselineLength;
  quickActionFieldBaselines.set(key, baselineLength);
  quickActionFieldPending.set(key, {
    control,
    expectedValue: previousPending?.expectedValue ?? intent.expectedValue,
    baselineLength,
    rebaseAfterPrevious: previousPending?.rebaseAfterPrevious ?? quickActionFieldQueues.has(key),
  });
  const timer = quickActionFieldTimers.get(key);
  if (timer !== undefined) window.clearTimeout(timer);
  quickActionFieldTimers.set(key, window.setTimeout(() => {
    quickActionFieldTimers.delete(key);
    savePendingQuickActionField(key);
  }, 350));
}

function flushQuickActionFieldSaves(): Promise<boolean> {
  if (composingQuickActionFields.size > 0) {
    settingsStatus.textContent = "請先完成中文輸入法組字，再執行快速鈕結構操作。";
    return Promise.resolve(false);
  }
  for (const [key, timer] of quickActionFieldTimers) {
    window.clearTimeout(timer);
    quickActionFieldTimers.delete(key);
    void savePendingQuickActionField(key);
  }
  for (const key of quickActionFieldPending.keys()) void savePendingQuickActionField(key);
  const pendingTasks = [...new Set(quickActionFieldQueues.values())];
  return Promise.all(pendingTasks).then(results => results.every(Boolean));
}

async function mutateQuickActions(
  mutation: Parameters<typeof sendQuickActionMutation>[0],
  successMessage: string,
): Promise<boolean> {
  if (!settingsWritable) {
    settingsStatus.textContent = "設定尚未確認有效；目前已停用寫入。";
    return false;
  }
  const result = await sendQuickActionMutation(mutation);
  if (result.state) applyQuickActionMutationState(result.state);
  settingsStatus.textContent = result.ok ? successMessage : result.message;
  return result.ok;
}

function renderPerformanceSnapshot(snapshot: PerformanceSnapshot): void {
  if (!context || snapshot.tabId !== context.tabId || snapshot.conversationKey !== context.conversationKey) return;
  if (latestPerformanceSnapshot
    && latestPerformanceSnapshot.contentRuntimeId === snapshot.contentRuntimeId
    && snapshot.snapshotRevision <= latestPerformanceSnapshot.snapshotRevision) return;
  const previous = latestPerformanceSnapshot;
  const previousValues = previous ? performanceViewValues(previous) : null;
  const nextValues = performanceViewValues(snapshot);
  const motionProfile = snapshot.profile === "eco" || snapshot.profile === "balanced" || snapshot.profile === "responsive"
    ? snapshot.profile
    : "balanced";
  const preserveLive = motionProfile === "responsive"
    && snapshot.streaming
    && performanceMetricRows.get("streaming")?.classList.contains("live") === true;
  invalidatePerformanceAnimations(preserveLive);
  latestPerformanceSnapshot = snapshot;
  performanceStatusCard.dataset.state = "ready";
  performanceStatusCard.dataset.profile = String(snapshot.profile);
  performanceStatusCard.dataset.motionProfile = motionProfile;
  performanceStatusCard.dataset.streaming = String(snapshot.streaming);
  const changedMetrics: PerformanceMetricKey[] = [];
  const updateMetric = (metric: PerformanceMetricKey, element: HTMLElement, value: string): void => {
    if (element.textContent !== value) element.textContent = value;
    if (!previousValues || previousValues[metric] !== value) changedMetrics.push(metric);
  };
  updateMetric("profile", performanceProfileValue, nextValues.profile);
  updateMetric("messageCount", performanceMessageCount, nextValues.messageCount);
  updateMetric("collapsedCount", performanceCollapsedCount, nextValues.collapsedCount);
  updateMetric("observerCallbackCount", performanceObserverCount, nextValues.observerCallbackCount);
  updateMetric("lastReconcileMs", performanceReconcileMs, nextValues.lastReconcileMs);
  updateMetric("observerWorkTotalMs", performanceObserverWorkMs, nextValues.observerWorkTotalMs);
  updateMetric("streaming", performanceStreamingLabel, nextValues.streaming);
  updateMetric("updatedAt", performanceUpdatedAt, nextValues.updatedAt);
  const streamingAriaLabel = `回覆狀態：${nextValues.streaming}`;
  if (performanceStreamingState.getAttribute("aria-label") !== streamingAriaLabel) {
    performanceStreamingState.setAttribute("aria-label", streamingAriaLabel);
  }
  performanceMetricRows.get("streaming")?.classList.toggle("live", motionProfile === "responsive" && snapshot.streaming);
  // Keep the visible surface deterministic for capture-settle while retaining
  // the precise timestamp for accessibility/tooling consumers.
  if (performanceUpdatedAt.title !== nextValues.updatedAtLabel) performanceUpdatedAt.title = nextValues.updatedAtLabel;
  const updatedAtAriaLabel = `最後更新：${nextValues.updatedAtLabel}`;
  if (performanceUpdatedAt.getAttribute("aria-label") !== updatedAtAriaLabel) {
    performanceUpdatedAt.setAttribute("aria-label", updatedAtAriaLabel);
  }
  schedulePerformanceAnimation(motionProfile ?? "balanced", changedMetrics);
}

function render(): void {
  renderNodes();
  renderSettingsSurface();
  renderWorkflowCards();
}

function applySnapshot(snapshot: PanelSnapshot): boolean {
  if (context
    && snapshot.tabId === context.tabId
    && context.conversationKey
    && snapshot.conversationKey !== context.conversationKey) {
    return false;
  }
  setContext({
    tabId: snapshot.tabId,
    conversationKey: snapshot.conversationKey,
    supportedChatGptPage: snapshot.supportedChatGptPage,
    syncState: "ready",
    contentRuntimeId: snapshot.contentRuntimeId,
  });
  const result = applySnapshotEvent(state, { type: "FULL_SNAPSHOT", snapshot });
  if (!result.accepted) return false;
  state = result.state;
  render();
  return true;
}

function applyPanelAction(panelAction: unknown): void {
  if (panelAction !== "two-window-discussion" && panelAction !== "recent-discussions") return;
  initializeDiscussionControls();
  discussionControls?.scrollIntoView({ block: "start", behavior: "smooth" });
  if (panelAction === "recent-discussions") {
    discussionControls?.querySelector<HTMLSelectElement>("[data-discussion-recent]")?.focus();
  }
}

function applyPanelResponse(response: unknown): void {
  if (!response || typeof response !== "object") return;
  const result = response as { context?: PanelContext; snapshot?: PanelSnapshot };
  if (result.context && result.snapshot && result.context.tabId !== result.snapshot.tabId) return;
  if (result.context) setContext(result.context);
  if (result.snapshot) applySnapshot(result.snapshot);
  const performanceSnapshot = (result as { performanceSnapshot?: PerformanceSnapshot | null }).performanceSnapshot;
  if (performanceSnapshot) renderPerformanceSnapshot(performanceSnapshot);
  else if ("performanceSnapshot" in result) clearPerformanceState();
  const panelAction = (result as { panelAction?: unknown }).panelAction;
  applyPanelAction(panelAction);
}

function requestSnapshot(): void {
  const requestEpoch = contextEpoch;
  const requestedTabId = context?.tabId;
  void send({ type: "PANEL_REQUESTED_RESYNC", tabId: requestedTabId }).then(response => {
    if (contextEpoch !== requestEpoch) return;
    const result = response as { context?: PanelContext };
    if (typeof requestedTabId === "number" && result?.context && result.context.tabId !== requestedTabId) return;
    applyPanelResponse(response);
  });
}

function jumpTo(edge: "earliest" | "latest"): void {
  const nodes = state.snapshot?.nodes ?? [];
  const node = edge === "earliest" ? nodes[0] : nodes.at(-1);
  if (node) navigate(node.nodeKey);
}

function renderHandoffPreview(): void {
  handoffPreview.hidden = handoff === null;
  const hasHandoff = handoff !== null;
  exportHandoffMarkdownButton.disabled = !hasHandoff;
  exportHandoffJsonButton.disabled = !hasHandoff;
  clearHandoffButton.disabled = !hasHandoff;
  createWorkflowCardFromHandoffButton.disabled = !hasHandoff;
  if (!handoff) {
    handoffFields.title.value = "";
    handoffFields.goal.value = "";
    handoffFields.selectedContext.value = "";
    handoffFields.constraints.value = "";
    handoffFields.expectedResult.value = "";
    renderWorkflowCards();
    return;
  }
  handoffFields.title.value = handoff.title;
  handoffFields.goal.value = handoff.goal;
  handoffFields.selectedContext.value = handoff.selectedContext;
  handoffFields.constraints.value = handoff.constraints;
  handoffFields.expectedResult.value = handoff.expectedResult;
  renderWorkflowCards();
}

function updateHandoffField(field: HandoffEditableField, value: string): void {
  if (!handoff) return;
  try {
    handoff = normalizeHandoffDraft({ ...handoff, [field]: value });
  } catch (error) {
    handoffStatus.textContent = error instanceof Error ? error.message : "Handoff 預覽更新失敗。";
  }
}

async function captureHandoff(): Promise<void> {
  captureSelectedContextButton.disabled = true;
  handoffStatus.textContent = "正在讀取你目前選取的內容…";
  try {
    const response = await send({ type: "CAPTURE_SELECTED_CONTEXT_REQUEST" });
    if (!isSelectedContextCaptureResponse(response)) {
      handoffStatus.textContent = "目前無法讀取選取內容，請重新整理 ChatGPT 後再試一次。";
      return;
    }
    if (!response.ok) {
      handoffStatus.textContent = response.message;
      return;
    }
    handoff = normalizeHandoffDraft({
      selectedContext: response.text,
      goal: "請根據選取內容提供可執行的整理與下一步。",
    });
    renderHandoffPreview();
    handoffStatus.textContent = "已建立本機預覽；內容尚未儲存或上傳。";
    handoffFields.title.focus();
  } catch {
    handoffStatus.textContent = "目前無法讀取選取內容，請重新整理 ChatGPT 後再試一次。";
  } finally {
    captureSelectedContextButton.disabled = false;
  }
}

function downloadHandoff(format: "markdown" | "json"): void {
  if (!handoff) return;
  const content = format === "markdown" ? renderHandoffMarkdown(handoff) : serializeHandoffJson(handoff);
  const extension = format === "markdown" ? "md" : "json";
  const blob = new Blob([content], { type: format === "markdown" ? "text/markdown;charset=utf-8" : "application/json;charset=utf-8" });
  const objectUrl = URL.createObjectURL(blob);
  const anchor = document.createElement("a");
  anchor.href = objectUrl;
  anchor.download = handoffDownloadFileName(handoff, extension);
  anchor.click();
  anchor.remove();
  window.setTimeout(() => URL.revokeObjectURL(objectUrl), 0);
  handoffStatus.textContent = `已準備 ${format === "markdown" ? "Markdown" : "JSON"} 本機下載。`;
}

function formatWorkflowUpdatedAt(value: string): string {
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? "更新時間未知" : `更新：${new Intl.DateTimeFormat("zh-TW", { dateStyle: "short", timeStyle: "short" }).format(date)}`;
}

function renderWorkflowEditor(): void {
  workflowCardForm.hidden = workflowEditorMode === null;
  if (!workflowEditorMode) return;
  workflowCardFormHeading.textContent = workflowEditorMode === "edit" ? "編輯工作卡" : "建立工作卡";
  const blocked = workflowCardStatus.value === "BLOCKED";
  workflowCardBlockerField.hidden = !blocked;
  workflowCardBlocker.required = blocked;
}

function renderWorkflowCards(): void {
  workflowStatusCount.textContent = `${workflowCards.length} / ${MAX_WORKFLOW_STATUS_CARDS}`;
  workflowStatusEmpty.hidden = workflowCards.length > 0;
  clearWorkflowCardsButton.disabled = workflowCards.length === 0;
  createWorkflowCardFromHandoffPanelButton.disabled = handoff === null;
  createWorkflowCardFromHandoffButton.disabled = handoff === null;
  workflowStatusList.replaceChildren(...workflowCards.map(card => {
    const article = document.createElement("article");
    article.className = "workflow-status-card";
    article.dataset.workflowCardId = card.id;
    article.setAttribute("role", "listitem");

    const header = document.createElement("div");
    header.className = "workflow-status-card-header";
    const title = document.createElement("h3");
    title.textContent = card.title;
    const status = document.createElement("span");
    status.className = "count-badge";
    status.textContent = card.status;
    header.append(title, status);

    const meta = document.createElement("div");
    meta.className = "workflow-status-meta";
    const source = document.createElement("span");
    source.textContent = card.sourceKind === "HANDOFF_DRAFT" ? "來源：Handoff 草稿" : "來源：本機建立";
    const updated = document.createElement("span");
    updated.textContent = formatWorkflowUpdatedAt(card.updatedAt);
    meta.append(source, updated);

    const details = document.createElement("div");
    details.className = "workflow-status-detail";
    if (card.goal) {
      const goal = document.createElement("p");
      goal.textContent = `目標：${card.goal}`;
      details.append(goal);
    }
    if (card.nextAction) {
      const nextAction = document.createElement("p");
      nextAction.textContent = `下一步：${card.nextAction}`;
      details.append(nextAction);
    }
    if (card.blocker) {
      const blocker = document.createElement("p");
      blocker.className = "workflow-status-blocker";
      blocker.textContent = `阻塞：${card.blocker}`;
      details.append(blocker);
    }

    const actions = document.createElement("div");
    actions.className = "workflow-status-card-actions";
    const edit = document.createElement("button");
    edit.type = "button";
    edit.className = "secondary";
    edit.textContent = "編輯";
    edit.addEventListener("click", () => openWorkflowEditor("edit", card));
    const remove = document.createElement("button");
    remove.type = "button";
    remove.className = "secondary";
    remove.textContent = "刪除";
    remove.addEventListener("click", () => {
      if (!window.confirm(`確定刪除工作卡「${card.title}」嗎？`)) return;
      void deleteWorkflowCard(card.id);
    });
    actions.append(edit, remove);
    article.append(header, meta, details, actions);
    return article;
  }));
  renderWorkflowEditor();
}

function openWorkflowEditor(mode: "create" | "edit" | "handoff", card?: WorkflowStatusCard): void {
  if (mode === "handoff" && !handoff) {
    workflowStatusStatus.textContent = "請先建立 Handoff 預覽。";
    return;
  }
  workflowEditorMode = mode;
  workflowEditingCardId = mode === "edit" ? card?.id ?? null : null;
  if (mode === "edit" && card) {
    workflowCardTitle.value = card.title;
    workflowCardGoal.value = card.goal;
    workflowCardStatus.value = card.status;
    workflowCardBlocker.value = card.blocker;
    workflowCardNextAction.value = card.nextAction;
  } else if (mode === "handoff" && handoff) {
    workflowCardTitle.value = handoff.title;
    workflowCardGoal.value = [handoff.goal, handoff.expectedResult].filter(Boolean).join("\n\n");
    workflowCardStatus.value = "PLANNED";
    workflowCardBlocker.value = "";
    workflowCardNextAction.value = "";
  } else {
    workflowCardTitle.value = "";
    workflowCardGoal.value = "";
    workflowCardStatus.value = "PLANNED";
    workflowCardBlocker.value = "";
    workflowCardNextAction.value = "";
  }
  renderWorkflowEditor();
  workflowCardTitle.focus();
}

function closeWorkflowEditor(): void {
  workflowEditorMode = null;
  workflowEditingCardId = null;
  renderWorkflowEditor();
}

function applyWorkflowCards(next: WorkflowStatusCard[], message = ""): void {
  workflowCards = next;
  if (message) workflowStatusStatus.textContent = message;
  renderWorkflowCards();
}

async function loadWorkflowCards(): Promise<void> {
  const response = await send({ type: "WORKFLOW_STATUS_REQUEST_LIST" });
  if (!isWorkflowStatusStateMessage(response)) return;
  applyWorkflowCards(response.cards, response.invalidCount > 0 ? `已忽略 ${response.invalidCount} 筆無效工作卡資料；其他卡片保留。` : "");
}

async function saveWorkflowCard(event: SubmitEvent): Promise<void> {
  event.preventDefault();
  if (!workflowEditorMode) return;
  const status = workflowCardStatus.value as WorkflowStatus;
  const patch: WorkflowStatusCardPatch = {
    title: workflowCardTitle.value,
    goal: workflowCardGoal.value,
    nextAction: workflowCardNextAction.value,
    status,
    blocker: workflowCardBlocker.value,
  };
  try {
    const response = workflowEditorMode === "edit" && workflowEditingCardId
      ? await send({ type: "WORKFLOW_STATUS_UPDATE", cardId: workflowEditingCardId, patch })
      : workflowEditorMode === "handoff" && handoff
        ? await send({
            type: "WORKFLOW_STATUS_CREATE_FROM_HANDOFF",
            draft: { title: workflowCardTitle.value, goal: workflowCardGoal.value, expectedResult: "", nextAction: workflowCardNextAction.value },
          })
        : await send({
            type: "WORKFLOW_STATUS_CREATE",
            draft: {
              title: workflowCardTitle.value,
              goal: workflowCardGoal.value,
              nextAction: workflowCardNextAction.value,
              status,
              blocker: workflowCardBlocker.value,
            },
          });
    if (!isWorkflowStatusMutationResponse(response)) throw new Error("工作卡回應格式無效。");
    if (!response.ok) throw new Error(response.message);
    closeWorkflowEditor();
    applyWorkflowCards(response.cards, "工作卡已儲存；內容只保存在本機。");
  } catch (error) {
    workflowStatusStatus.textContent = error instanceof Error ? error.message : "工作卡儲存失敗。";
  }
}

async function deleteWorkflowCard(cardId: string): Promise<void> {
  const response = await send({ type: "WORKFLOW_STATUS_DELETE", cardId });
  if (!isWorkflowStatusMutationResponse(response)) {
    workflowStatusStatus.textContent = "工作卡刪除失敗，請稍後再試。";
    return;
  }
  if (!response.ok) {
    workflowStatusStatus.textContent = response.message;
    return;
  }
  if (workflowEditingCardId === cardId) closeWorkflowEditor();
  applyWorkflowCards(response.cards, "工作卡已刪除。");
}

async function clearWorkflowCards(): Promise<void> {
  if (workflowCards.length === 0 || !window.confirm("確定清除全部本機工作卡嗎？此動作無法復原。")) return;
  const response = await send({ type: "WORKFLOW_STATUS_CLEAR_ALL" });
  if (!isWorkflowStatusMutationResponse(response)) {
    workflowStatusStatus.textContent = "清除工作卡失敗，請稍後再試。";
    return;
  }
  if (!response.ok) {
    workflowStatusStatus.textContent = response.message;
    return;
  }
  closeWorkflowEditor();
  applyWorkflowCards(response.cards, "已清除全部本機工作卡。");
}

function setActivePanelTab(tab: PanelTab): void {
  const panels: Record<PanelTab, HTMLElement> = {
    conversation: conversationPanel,
    settings: settingsPanel,
    "quick-actions": quickActionsPanel,
    handoff: handoffPanel,
    "workflow-status": workflowStatusPanel,
  };
  for (const button of document.querySelectorAll<HTMLButtonElement>("[data-panel-tab]")) {
    const selected = button.dataset.panelTab === tab;
    button.setAttribute("aria-selected", String(selected));
    button.tabIndex = selected ? 0 : -1;
  }
  conversationPanel.hidden = tab !== "conversation";
  settingsForm.hidden = tab === "conversation" || tab === "handoff" || tab === "workflow-status";
  for (const [panelTab, panel] of Object.entries(panels) as [PanelTab, HTMLElement][]) {
    panel.hidden = panelTab !== tab;
  }
}

for (const button of document.querySelectorAll<HTMLButtonElement>("[data-panel-tab]")) {
  button.addEventListener("click", () => setActivePanelTab(button.dataset.panelTab as PanelTab));
  button.addEventListener("keydown", event => {
    if (!["ArrowLeft", "ArrowRight", "ArrowUp", "ArrowDown", "Home", "End"].includes(event.key)) return;
    event.preventDefault();
    const buttons = [...document.querySelectorAll<HTMLButtonElement>("[data-panel-tab]")];
    const current = buttons.indexOf(button);
    const next = event.key === "Home" ? 0
      : event.key === "End" ? buttons.length - 1
        : (current + (event.key === "ArrowLeft" || event.key === "ArrowUp" ? -1 : 1) + buttons.length) % buttons.length;
    const target = buttons[next];
    if (!target) return;
    setActivePanelTab(target.dataset.panelTab as PanelTab);
    target.focus();
  });
}
for (const button of document.querySelectorAll<HTMLButtonElement>("[data-panel-tab-target]")) {
  button.addEventListener("click", () => setActivePanelTab(button.dataset.panelTabTarget as PanelTab));
}
setActivePanelTab("conversation");
renderHandoffPreview();

async function copyQuickActionSettings(): Promise<void> {
  const actions = readQuickActionEditors(settingsForm);
  if (actions.length === 0) {
    settingsStatus.textContent = "目前沒有可複製的快速鈕設定。";
    return;
  }
  try {
    if (!navigator.clipboard?.writeText) throw new Error("Clipboard API unavailable");
    await navigator.clipboard.writeText(formatQuickActionsForClipboard(actions));
    settingsStatus.textContent = `已複製 ${actions.length} 顆快速鈕的名稱與指令內容。`;
  } catch {
    settingsStatus.textContent = "複製失敗，請檢查瀏覽器剪貼簿權限。";
  }
}

copyQuickActionsButton.addEventListener("click", () => { void copyQuickActionSettings(); });

document.querySelector<HTMLButtonElement>("#jump-earliest")!.addEventListener("click", () => jumpTo("earliest"));
document.querySelector<HTMLButtonElement>("#jump-latest")!.addEventListener("click", () => jumpTo("latest"));
document.querySelector<HTMLButtonElement>("#clear-pins")!.addEventListener("click", () => {
  void send({ type: "CLEAR_PINS" });
});
captureSelectedContextButton.addEventListener("click", () => { void captureHandoff(); });
clearHandoffButton.addEventListener("click", () => {
  handoff = null;
  handoffStatus.textContent = "已清除本機預覽。";
  renderHandoffPreview();
  captureSelectedContextButton.focus();
});
exportHandoffMarkdownButton.addEventListener("click", () => downloadHandoff("markdown"));
exportHandoffJsonButton.addEventListener("click", () => downloadHandoff("json"));
createWorkflowCardFromHandoffButton.addEventListener("click", () => {
  openWorkflowEditor("handoff");
  setActivePanelTab("workflow-status");
});
createWorkflowCardButton.addEventListener("click", () => openWorkflowEditor("create"));
createWorkflowCardFromHandoffPanelButton.addEventListener("click", () => {
  openWorkflowEditor("handoff");
  setActivePanelTab("workflow-status");
});
clearWorkflowCardsButton.addEventListener("click", () => { void clearWorkflowCards(); });
cancelWorkflowCardButton.addEventListener("click", closeWorkflowEditor);
workflowCardForm.addEventListener("submit", event => { void saveWorkflowCard(event); });
workflowCardStatus.addEventListener("change", renderWorkflowEditor);
for (const [field, element] of Object.entries(handoffFields) as [HandoffEditableField | "selectedContext", HTMLInputElement | HTMLTextAreaElement][]) {
  if (field === "selectedContext") continue;
  element.addEventListener("input", () => updateHandoffField(field, element.value));
}

function pauseAutoFollow(): void {
  autoFollow = false;
  if (autoFollowResumeHandle !== null) window.clearTimeout(autoFollowResumeHandle);
  autoFollowResumeHandle = window.setTimeout(() => {
    autoFollow = true;
    autoFollowResumeHandle = null;
  }, 2500);
}

conversationList.addEventListener("wheel", pauseAutoFollow, { passive: true });
conversationList.addEventListener("touchstart", pauseAutoFollow, { passive: true });
conversationList.addEventListener("pointerdown", pauseAutoFollow);

settingsForm.addEventListener("submit", event => {
  event.preventDefault();
  if (settingsSaveTimer !== null) {
    window.clearTimeout(settingsSaveTimer);
    settingsSaveTimer = null;
  }
  void flushQuickActionFieldSaves().then(ready => {
    if (ready) enqueueSettingsSave("設定已儲存。", true);
  });
});

for (const radio of settingsForm.querySelectorAll<HTMLInputElement>('input[name="performanceProfile"]')) {
  radio.addEventListener("change", () => {
    if (radio.value === "eco" || radio.value === "balanced" || radio.value === "responsive") {
      applyPerformanceProfileToForm(settingsForm, radio.value);
    }
  });
}
for (const input of [
  settingsForm.elements.namedItem("retainedMessages"),
  settingsForm.elements.namedItem("collapseThreshold"),
  settingsForm.elements.namedItem("mutationDebounceMs"),
  settingsForm.elements.namedItem("skipWhileStreaming"),
]) {
  if (input instanceof HTMLElement) input.addEventListener("input", () => {
    markPerformanceProfileCustom(settingsForm);
  });
}

function initializeTemplatePacks(): void {
  const select = document.querySelector<HTMLSelectElement>("#sidepanel-template-pack");
  if (!select) return;
  const orderedPacks = [
    ...QUICK_ACTION_TEMPLATE_PACKS.filter(pack => pack.id === DEFAULT_QUICK_ACTION_TEMPLATE_PACK_ID),
    ...QUICK_ACTION_TEMPLATE_PACKS.filter(pack => pack.id !== DEFAULT_QUICK_ACTION_TEMPLATE_PACK_ID),
  ];
  select.replaceChildren(...orderedPacks.map(pack => {
    const option = document.createElement("option");
    option.value = pack.id;
    option.textContent = pack.label;
    return option;
  }));
  select.value = DEFAULT_QUICK_ACTION_TEMPLATE_PACK_ID;
}

async function applyTemplatePack(mode: "replace" | "append"): Promise<void> {
  const select = document.querySelector<HTMLSelectElement>("#sidepanel-template-pack");
  const pack = select ? getQuickActionTemplatePack(select.value) : undefined;
  if (!pack) return;
  if (!await flushQuickActionFieldSaves()) return;
  const current = settings.quickActions;
  if (mode === "replace" && !window.confirm(`套用「${pack.label}」將取代目前 ${current.length} 顆快速鈕，是否繼續？`)) return;
  try {
    const next = applyQuickActionTemplatePack(current, pack.id, mode);
    if (mode === "append") {
      const additions = next.slice(current.length);
      if (additions.length === 0) {
        settingsStatus.textContent = "這組範本沒有新的快速鈕可加入。";
        return;
      }
      await mutateQuickActions({
        kind: "append-actions",
        actions: additions,
        expectedRevision: quickActionOrderRevision(current.map(action => action.id)),
      }, `已加入 ${additions.length} 顆範本快速鈕。`);
    } else {
      await mutateQuickActions({
        kind: "replace-actions",
        actions: next,
        expectedDataRevision: quickActionDataRevision(settings.quickActions),
        confirmed: true,
      }, `已套用「${pack.label}」範本。`);
    }
  } catch (error) {
    settingsStatus.textContent = error instanceof Error ? error.message : "套用範本失敗。";
  }
}

settingsForm.addEventListener("click", event => {
  const target = event.target as HTMLElement;
  const commandButton = target.closest<HTMLButtonElement>("button[data-quick-action-command]");
  if (commandButton) {
    const card = commandButton.closest<HTMLElement>(".quick-action-editor");
    if (!card) return;
    const command = commandButton.dataset.quickActionCommand;
    const actionId = card.dataset.actionId;
    if (!actionId) {
      settingsStatus.textContent = "快速鈕識別碼缺失；已拒絕操作並保留設定。";
      return;
    }
    if (command === "remove") {
      const action = settings.quickActions.find(candidate => candidate.id === actionId);
      if (!action || !window.confirm(`確定刪除「${action.label}」嗎？此操作會移除該項目的釘選與使用次數資料。`)) return;
      void flushQuickActionFieldSaves().then(ready => ready && mutateQuickActions({
        kind: "delete",
        actionId,
        expectedDataRevision: quickActionDataRevision(settings.quickActions),
        confirmed: true,
      }, "已刪除快速鈕。"));
      return;
    }
    if (command === "move-up" || command === "move-down") {
      const actionIds = settings.quickActions.map(candidate => candidate.id);
      const index = actionIds.indexOf(actionId);
      const targetIndex = command === "move-up" ? index - 1 : index + 1;
      if (index < 0 || targetIndex < 0 || targetIndex >= actionIds.length) return;
      [actionIds[index], actionIds[targetIndex]] = [actionIds[targetIndex]!, actionIds[index]!];
      void mutateQuickActions({
        kind: "reorder",
        actionIds,
        expectedRevision: quickActionOrderRevision(settings.quickActions.map(candidate => candidate.id)),
      }, "快速鈕順序已更新。");
    }
    return;
  }
  const action = target.closest<HTMLButtonElement>("button[data-sidepanel-action]")?.dataset.sidepanelAction;
  if (action === "add-quick-action") {
    const added = createQuickAction();
    void mutateQuickActions({ kind: "add", action: added }, "已新增快速鈕。").then(accepted => {
      if (accepted) settingsForm.querySelector<HTMLTextAreaElement>(`.quick-action-editor[data-action-id="${CSS.escape(added.id)}"] [data-field="prompt"]`)?.focus();
    });
  }
  if (action === "reset-quick-actions") {
    if (!window.confirm("確定以預設範本取代目前所有快速鈕嗎？此操作會改變既有提示詞。")) return;
    void flushQuickActionFieldSaves().then(ready => ready && mutateQuickActions({
      kind: "replace-actions",
      actions: [...DEFAULT_QUICK_ACTIONS],
      expectedDataRevision: quickActionDataRevision(settings.quickActions),
      confirmed: true,
    }, "已恢復預設快速鈕。"));
  }
  if (action === "reset-all") {
    if (!window.confirm("確定恢復全部 Extension 預設設定嗎？這會取代全部自訂設定與快速鈕範本。")) return;
    void flushQuickActionFieldSaves().then(ready => ready && mutateQuickActions({
      kind: "reset-all",
      expectedDataRevision: quickActionDataRevision(settings.quickActions),
      confirmed: true,
    }, "已恢復全部預設設定。"));
  }
  if (action === "template-replace") void applyTemplatePack("replace");
  if (action === "template-append") void applyTemplatePack("append");
});

function handleSettingsValueChange(event: Event): void {
  const target = event.target;
  if (quickActionControl(target)) {
    queueQuickActionFieldSave(target);
    return;
  }
  if (target instanceof document.defaultView!.HTMLInputElement && target.name === "composerToolbarCollapsed") {
    if (event.type === "change") {
      void mutateQuickActions({ kind: "set-toolbar-collapse", collapsed: target.checked }, "工具列顯示設定已儲存。");
    }
    return;
  }
  queueSettingsAutoSave();
}

settingsForm.addEventListener("input", handleSettingsValueChange);
settingsForm.addEventListener("change", handleSettingsValueChange);
settingsForm.addEventListener("compositionstart", event => {
  const control = quickActionControl(event.target);
  if (!control) return;
  composingQuickActionFields.add(control);
  try {
    const intent = readQuickActionEditIntent(settingsForm, control, settings.quickActions);
    if (intent) {
      const key = quickActionFieldKey(intent.actionId, intent.field);
      const timer = quickActionFieldTimers.get(key);
      if (timer !== undefined) window.clearTimeout(timer);
      quickActionFieldTimers.delete(key);
    }
  } catch { /* the following input event reports invalid editor identity */ }
});
settingsForm.addEventListener("compositionend", event => {
  const control = quickActionControl(event.target);
  if (!control) return;
  composingQuickActionFields.delete(control);
  queueQuickActionFieldSave(control);
});
settingsForm.addEventListener("focusout", () => {
  window.setTimeout(() => {
    if (!refreshSettingsAfterQuickActionBlur || hasFocusedQuickActionEditor()) return;
    refreshSettingsAfterQuickActionBlur = false;
    void refreshSettingsFromStorage();
  }, 0);
});

function handlePanelRuntimeMessage(message: RuntimeMessage): void {
  if (message.type === "PANEL_ACTION") {
    applyPanelAction(message.action);
    return;
  }
  if (message.type === "DISCUSSION_STATE_UPDATE") {
    if (!isDiscussionState(message.state)) return;
    const previousDiscussionState = discussionStateView;
    discussionStateView = message.state;
    renderDiscussionControls();
    if (message.state.b && isVerifiedDiscussionRoute(message.state.b.route)
      && (!previousDiscussionState?.b || previousDiscussionState.b.route !== message.state.b.route
        || previousDiscussionState.b.contentRuntimeId !== message.state.b.contentRuntimeId)) {
      const storage = {
        get: (keys: string[]) => chrome.storage.local.get(keys) as Promise<Record<string, unknown>>,
        set: (values: Record<string, unknown>) => chrome.storage.local.set(values),
      };
      void rememberDiscussionTemplate(storage, {
        id: `template-${message.state.b.contentRuntimeId}`,
        providerId: message.state.b.providerId ?? "chatgpt",
        ...(message.state.b.conversationIdentity ? { conversationIdentity: message.state.b.conversationIdentity } : {}),
        route: message.state.b.route,
        tabHint: message.state.b.tabId,
        updatedAt: Date.now(),
      }).catch(() => undefined);
    }
    return;
  }
  if (message.type === "PANEL_CONTEXT" || message.type === "PANEL_CONTEXT_CHANGED") {
    const changed = setContext(message.context);
    if (changed) {
      renderNodes();
      if (message.context.tabId >= 0 && message.context.supportedChatGptPage) {
        requestSnapshot();
      }
    }
    return;
  }
  if (message.type === "PANEL_SNAPSHOT") {
    applySnapshot(message.snapshot);
    return;
  }
  if (message.type === "FULL_SNAPSHOT") {
    if (context
      && (message.snapshot.tabId !== context.tabId
        || (context.conversationKey && message.snapshot.conversationKey !== context.conversationKey))) return;
    applySnapshot(message.snapshot);
    return;
  }
  if (message.type === "PERFORMANCE_SNAPSHOT") {
    renderPerformanceSnapshot(message.snapshot as PerformanceSnapshot);
    return;
  }
  if (message.type === "PERFORMANCE_SNAPSHOT_CLEARED") {
    if (!context || message.tabId === undefined || message.tabId === context.tabId) clearPerformanceState();
    return;
  }
  if (message.type === "ACTIVE_MESSAGE_CHANGED") {
    if (!context || message.tabId !== context.tabId) return;
    const previousKey = state.activeNodeKey;
    const result = applySnapshotEvent(state, message);
    if (result.requestFullResync) void send({ type: "PANEL_REQUESTED_RESYNC", tabId: context.tabId });
    if (result.accepted) {
      state = result.state;
      updateActiveNode(previousKey, state.activeNodeKey);
    }
    return;
  }
  if (message.type === "PIN_CHANGED") {
    state = { ...state, pinned: message.pinned };
    renderPinned();
    return;
  }
  if (isWorkflowStatusStateMessage(message)) {
    applyWorkflowCards(message.cards, message.invalidCount > 0 ? `已忽略 ${message.invalidCount} 筆無效工作卡資料；其他卡片保留。` : "");
  }
}

function renderDiscussionControls(): void {
  if (!discussionControls) return;
  const state = discussionStateView;
  const phase = discussionControls.querySelector<HTMLElement>("[data-discussion-phase]");
  const generations = discussionControls.querySelector<HTMLElement>("[data-discussion-generations]");
  const round = discussionControls.querySelector<HTMLElement>("[data-discussion-round]");
  const bindings = discussionControls.querySelector<HTMLElement>("[data-discussion-bindings]");
  const relay = discussionControls.querySelector<HTMLElement>("[data-discussion-relay]");
  const deadline = discussionControls.querySelector<HTMLElement>("[data-discussion-deadline]");
  const pause = discussionControls.querySelector<HTMLElement>("[data-discussion-pause]");
  const layout = discussionControls.querySelector<HTMLElement>("[data-discussion-layout]");
  const aRoute = discussionControls.querySelector<HTMLInputElement>("[data-discussion-a-route]");
  if (phase) phase.textContent = state?.phase ?? "尚未建立 session";
  if (generations) generations.textContent = state ? `session ${state.sessionGeneration} · A ${state.a?.bindingGeneration ?? "—"} · B ${state.b?.bindingGeneration ?? "—"}` : "—";
  if (round) round.textContent = state ? `${state.round}/${state.maxRounds}` : "—";
  if (bindings) bindings.textContent = state
    ? `A ${state.a?.route ?? "—"} · ${state.a?.contentRuntimeId ?? "—"} | B ${state.b?.route ?? "—"} · ${state.b?.contentRuntimeId ?? "—"}`
    : "—";
  if (relay) relay.textContent = state ? `${state.relayId ?? "—"} · ${state.submitCommit?.point ?? "—"}` : "—";
  if (deadline) deadline.textContent = state?.responseDeadlineAt ? new Date(state.responseDeadlineAt).toLocaleTimeString() : "—";
  if (pause) pause.textContent = state?.pauseReason ?? "—";
  if (layout) layout.textContent = state?.layoutSnapshot ? "snapshot ready" : "manual assist / no snapshot";
  if (aRoute) aRoute.value = state?.a?.route ?? context?.conversationKey ?? "";
  const sessionId = state?.sessionId;
  for (const button of discussionControls.querySelectorAll<HTMLButtonElement>("button[data-discussion-command]")) {
    const command = button.dataset.discussionCommand;
    button.disabled = command !== "new" && !sessionId;
  }
}

function initializeDiscussionControls(): void {
  if (discussionControls || !conversationPanel) return;
  const section = document.createElement("section");
  section.className = "discussion-panel-section";
  section.innerHTML = `
    <div class="section-heading"><h2>雙視窗自動討論</h2><span class="count-badge" data-discussion-phase>尚未建立 session</span></div>
    <p class="section-note">候選功能只在目前瀏覽器 session 執行；不會自動恢復或重送。</p>
    <div class="discussion-meta"><span>round <strong data-discussion-round>—</strong></span><span data-discussion-generations>—</span></div>
    <div class="discussion-runtime-status">bindings: <span data-discussion-bindings>—</span><br>relay: <span data-discussion-relay>—</span><br>deadline: <span data-discussion-deadline>—</span><br>pause: <span data-discussion-pause>—</span><br>layout: <span data-discussion-layout>—</span><br>formal release: 1.0.7 · candidate: isolated 1.1.0</div>
    <div class="discussion-fields">
      <label>A <input data-discussion-a-route readonly placeholder="目前對話"></label>
      <label>最近討論 <select data-discussion-recent><option value="">選擇已驗證對話…</option></select></label>
      <label>B tab ID <input data-discussion-b-tab type="number" min="0" inputmode="numeric"></label>
      <label>B route <input data-discussion-b-route placeholder="ChatGPT /c/... 或 Gemini /app/..."></label>
      <label>B runtime ID <input data-discussion-b-runtime placeholder="content runtime"></label>
      <label>max rounds <input data-discussion-rounds type="number" min="1" max="20" value="6"></label>
    </div>
    <div class="discussion-actions">
      <button type="button" class="secondary" data-discussion-command="new">建立 session</button>
      <button type="button" class="secondary" data-discussion-command="select-a">鎖定 A</button>
      <button type="button" class="secondary" data-discussion-command="select-b">鎖定 B</button>
      <button type="button" class="secondary" data-discussion-command="layout">配置視窗</button>
      <button type="button" data-discussion-command="start">START</button>
      <button type="button" class="secondary" data-discussion-command="pause">PAUSE</button>
      <button type="button" class="secondary" data-discussion-command="resume">RESUME</button>
      <button type="button" class="secondary" data-discussion-command="next-round">下一回合</button>
      <button type="button" class="secondary" data-discussion-command="stop">STOP</button>
      <button type="button" class="secondary" data-discussion-command="restore">還原 layout</button>
    </div>`;
  const aRoute = section.querySelector<HTMLInputElement>("[data-discussion-a-route]");
  const recentSelect = section.querySelector<HTMLSelectElement>("[data-discussion-recent]");
  const bRoute = section.querySelector<HTMLInputElement>("[data-discussion-b-route]");
  const bTab = section.querySelector<HTMLInputElement>("[data-discussion-b-tab]");
  void listRecentDiscussionTemplates({ get: keys => chrome.storage.local.get(keys) as Promise<Record<string, unknown>>, set: values => chrome.storage.local.set(values) }).then(templates => {
    if (!recentSelect) return;
    for (const template of templates) {
      const option = document.createElement("option");
      option.value = template.id;
      option.textContent = template.title ? `${template.title} · ${template.route}` : template.route;
      option.dataset.route = template.route;
      if (template.providerId) option.dataset.providerId = template.providerId;
      if (template.conversationIdentity) option.dataset.conversationIdentity = template.conversationIdentity;
      if (template.tabHint !== undefined) option.dataset.tabHint = String(template.tabHint);
      recentSelect.append(option);
    }
  }).catch(() => undefined);
  recentSelect?.addEventListener("change", () => {
    const option = recentSelect.selectedOptions[0];
    if (!option) return;
    if (bRoute && option.dataset.route) bRoute.value = option.dataset.route;
    if (bTab && option.dataset.tabHint) bTab.value = option.dataset.tabHint;
  });
  if (aRoute && context?.conversationKey) aRoute.value = context.conversationKey;
  section.addEventListener("click", event => {
    const button = (event.target as HTMLElement).closest<HTMLButtonElement>("button[data-discussion-command]");
    if (!button) return;
    const state = discussionStateView;
    const command = button.dataset.discussionCommand;
    if (command === "new") {
      void send({ type: "DISCUSSION_NEW_SESSION", maxRounds: Number(section.querySelector<HTMLInputElement>("[data-discussion-rounds]")?.value ?? 6) }).then(response => {
        if (isDiscussionOperationResult(response) && response.ok) { discussionStateView = response.state; renderDiscussionControls(); }
      });
      return;
    }
    if (!state) return;
    const common = { sessionId: state.sessionId, sessionGeneration: state.sessionGeneration } as const;
    if (command === "select-a" && context && context.tabId >= 0 && context.conversationKey) {
      if (!context.contentRuntimeId) return;
      void send({ ...common, type: "DISCUSSION_SELECT_A", operationId: createDiscussionId("operation"), binding: {
        tabId: context.tabId,
        ...(context.providerId ? { providerId: context.providerId } : {}),
        ...(context.conversationIdentity ? { conversationIdentity: context.conversationIdentity } : {}),
        route: context.conversationKey,
        contentRuntimeId: context.contentRuntimeId,
        bindingGeneration: 0,
      } });
    } else if (command === "select-b") {
      const tabId = Number(section.querySelector<HTMLInputElement>("[data-discussion-b-tab]")?.value);
      const route = section.querySelector<HTMLInputElement>("[data-discussion-b-route]")?.value.trim() ?? "";
      const runtimeId = section.querySelector<HTMLInputElement>("[data-discussion-b-runtime]")?.value.trim() ?? "";
      const selectedRecentOption = recentSelect?.selectedOptions[0];
      const providerId = (selectedRecentOption?.dataset.providerId as DiscussionProviderId | undefined) ?? discussionProviderForRoute(route) ?? undefined;
      const conversationIdentity = selectedRecentOption?.dataset.conversationIdentity ?? (isVerifiedDiscussionRoute(route) ? discussionConversationIdentity(route) : undefined);
      const operationId = createDiscussionId("operation");
      if (Number.isSafeInteger(tabId) && tabId >= 0 && runtimeId.length > 0) {
        void send({ ...common, type: "DISCUSSION_SELECT_B", operationId, binding: {
          tabId,
          ...(providerId ? { providerId } : {}),
          ...(conversationIdentity ? { conversationIdentity } : {}),
          route,
          contentRuntimeId: runtimeId,
          bindingGeneration: 0,
        } });
      } else if (isVerifiedDiscussionRoute(route)) {
        const tabHint = selectedRecentOption?.dataset.tabHint;
        const parsedTabHint = tabHint === undefined ? undefined : Number(tabHint);
        void send({
          ...common,
          type: "DISCUSSION_SELECT_B_ROUTE",
          operationId,
          route,
          ...(providerId ? { providerId } : {}),
          ...(conversationIdentity ? { conversationIdentity } : {}),
          ...(selectedRecentOption?.value ? { catalogId: selectedRecentOption.value } : {}),
          ...(typeof parsedTabHint === "number" && Number.isSafeInteger(parsedTabHint) && parsedTabHint >= 0 ? { tabHint: parsedTabHint } : {}),
        });
      }
    } else if (command === "layout" && state.a && (state.b || state.bRouteCandidate)) void send({ ...common, type: "DISCUSSION_LAYOUT_REQUEST", aBindingGeneration: state.a.bindingGeneration, bBindingGeneration: state.b?.bindingGeneration ?? 0 });
    else if (command === "start") void send({ ...common, type: "DISCUSSION_START" });
    else if (command === "pause") void send({ ...common, type: "DISCUSSION_PAUSE", reason: "user" });
    else if (command === "resume") void send({ ...common, type: "DISCUSSION_RESUME", operationId: createDiscussionId("operation") });
    else if (command === "next-round" && state.a && state.b) void send({ ...common, type: "DISCUSSION_NEXT_ROUND", aBindingGeneration: state.a.bindingGeneration, bBindingGeneration: state.b.bindingGeneration });
    else if (command === "stop") void send({ ...common, type: "DISCUSSION_STOP" });
    else if (command === "restore" && state.a && state.b) void send({ ...common, type: "DISCUSSION_RESTORE_ORIGINAL_LAYOUT", aBindingGeneration: state.a.bindingGeneration, bBindingGeneration: state.b.bindingGeneration });
  });
  conversationPanel.prepend(section);
  discussionControls = section;
  void send({ type: "DISCUSSION_STATE_REQUEST" }).then(response => {
    if (isDiscussionStateResponse(response)) { discussionStateView = response.state; renderDiscussionControls(); }
  });
  renderDiscussionControls();
}

function isDiscussionStateResponse(value: unknown): value is { type: "DISCUSSION_STATE_RESPONSE"; state: DiscussionState | null } {
  return Boolean(value && typeof value === "object" && (value as { type?: unknown }).type === "DISCUSSION_STATE_RESPONSE"
    && ((value as { state?: unknown }).state === null || isDiscussionState((value as { state?: unknown }).state)));
}

function isDiscussionOperationResult(value: unknown): value is { type: "DISCUSSION_OPERATION_RESULT"; ok: boolean; state: DiscussionState } {
  return Boolean(value && typeof value === "object" && (value as { type?: unknown }).type === "DISCUSSION_OPERATION_RESULT"
    && (value as { ok?: unknown }).ok === true && isDiscussionState((value as { state?: unknown }).state));
}

chrome.runtime.onMessage.addListener(message => {
  if (panelPort && panelReadyGeneration === panelConnectionGeneration) handlePanelRuntimeMessage(message);
});
connectPanelPort();
initializeDiscussionControls();
document.addEventListener("visibilitychange", () => {
  if (document.visibilityState === "visible") recoverPanelPortOnResume();
});
window.addEventListener("pageshow", recoverPanelPortOnResume);

if (chrome.storage?.onChanged) {
  chrome.storage.onChanged.addListener((changes, areaName) => {
    if (areaName !== "local") return;
    if (changes.pinnedAssistantMessages) {
      state = { ...state, pinned: normalizePinnedAssistantMessages(changes.pinnedAssistantMessages.newValue) };
      renderPinned();
    }
    const relevantSettingChanged = Object.keys(changes).some(key =>
      EXTENSION_SETTING_KEYS.includes(key as (typeof EXTENSION_SETTING_KEYS)[number]),
    );
    if (!relevantSettingChanged) return;
    void loadSharedSettingsResult(createChromeLocalSettingsStorage(), settings).then(result => {
      if (!acceptSettingsLoadResult(result)) return;
      if (changes.quickActions && quickActionFieldPending.size === 0 && quickActionFieldInFlight.size === 0) {
        quickActionFieldBaselines.clear();
      }
      if (hasFocusedQuickActionEditor()) refreshSettingsAfterQuickActionBlur = true;
      renderSettingsSurface();
    });
  });
}

void refreshSettingsFromStorage().then(() => {
  render();
  return send({ type: "PANEL_READY" });
}).then(response => {
  applyPanelResponse(response);
  void loadWorkflowCards();
});

void showOnboardingIfNeeded();
