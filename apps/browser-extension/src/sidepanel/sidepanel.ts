import "./sidepanel.css";
import { applySnapshotEvent, createEmptySnapshotState, type SnapshotState } from "../shared/snapshotProtocol.js";
import type { PanelContext, PanelSnapshot, PanelPortMessage, RuntimeMessage } from "../shared/panelProtocol.js";
import { createChromeLocalSettingsStorage, loadSharedSettings, saveSharedSettings } from "../shared/settingsStorage.js";
import { createSettingsDefaults } from "../shared/settingsDefaults.js";
import { renderSettingsDrawer, readSettingsDrawer } from "../ui/settingsFormController.js";
import { renderQuickActionEditors, readQuickActionEditors } from "../ui/settingsFormController.js";
import { applyQuickActionTemplatePack, getQuickActionTemplatePack, QUICK_ACTION_TEMPLATE_PACKS } from "../shared/quickActionTemplatePacks.js";
import { createQuickActionId } from "../shared/quickActions.js";
import { MAX_PINNED_MESSAGES, normalizePinnedAssistantMessages } from "../shared/quickActions.js";
import { EXTENSION_SETTING_KEYS } from "../shared/settingsSchema.js";
import type { ExtensionSettings } from "../shared/settingsSchema.js";
import {
  handoffDownloadFileName,
  normalizeHandoffDraft,
  renderHandoffMarkdown,
  serializeHandoffJson,
  type HandoffEditableField,
  type SelectedContextHandoff,
} from "../shared/handoffContract.js";
import { isSelectedContextCaptureResponse } from "../shared/panelProtocol.js";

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
const onboardingCard = document.querySelector<HTMLElement>("#onboarding-card")!;
const onboardingDismiss = document.querySelector<HTMLButtonElement>("#onboarding-dismiss")!;
const captureSelectedContextButton = document.querySelector<HTMLButtonElement>("#capture-selected-context")!;
const handoffStatus = document.querySelector<HTMLElement>("#handoff-status")!;
const handoffPreview = document.querySelector<HTMLElement>("#handoff-preview")!;
const clearHandoffButton = document.querySelector<HTMLButtonElement>("#clear-handoff")!;
const exportHandoffMarkdownButton = document.querySelector<HTMLButtonElement>("#export-handoff-markdown")!;
const exportHandoffJsonButton = document.querySelector<HTMLButtonElement>("#export-handoff-json")!;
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
let settings: ExtensionSettings = createSettingsDefaults();
let settingsFormDirty = false;
let handoff: SelectedContextHandoff | null = null;
const nodeButtons = new Map<string, HTMLButtonElement>();
const nodeByKey = new Map<string, PanelSnapshot["nodes"][number]>();
const DISTANCE_CLASSES = ["distance-0", "distance-1", "distance-2", "distance-3", "distance-4", "distance-5", "distance-6", "distance-7", "distance-far"] as const;
let autoFollow = true;
let autoFollowResumeHandle: number | null = null;
type PanelTab = "conversation" | "settings" | "quick-actions" | "handoff";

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

function send(message: RuntimeMessage): Promise<unknown> {
  return chrome.runtime.sendMessage(message).catch(() => undefined);
}

const panelPort = chrome.runtime.connect({ name: "planloop-sidepanel" });

function clearConversationState(): void {
  state = createEmptySnapshotState();
  nodeButtons.clear();
  nodeByKey.clear();
  conversationList.replaceChildren();
  nodeCount.textContent = "0";
}

function setContext(next: PanelContext): boolean {
  const changed = context?.tabId !== next.tabId
    || context?.conversationKey !== next.conversationKey
    || context?.supportedChatGptPage !== next.supportedChatGptPage
    || context?.syncState !== next.syncState
    || context?.contentRuntimeId !== next.contentRuntimeId;
  context = next;
  contextLabel.textContent = !next.supportedChatGptPage
    ? "目前分頁不是 ChatGPT"
    : next.syncState === "loading"
      ? "正在同步目前 ChatGPT 對話…"
      : "目前對話";
  if (changed) {
    clearConversationState();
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
    updateDistanceClass(button, node, state.activeNodeKey);
    return button;
  });
  conversationList.replaceChildren(...buttons);
}

function renderSettingsSurface(): void {
  renderPinned();
  quickActionsSummary.textContent = `目前共有 ${settings.quickActions.filter(action => action.enabled).length} / ${settings.quickActions.length} 顆啟用中的快速鈕。稍後查看最多保留 ${MAX_PINNED_MESSAGES} 則收藏。`;
  if (!settingsFormDirty) renderSettingsDrawer(settingsForm, settings);
}

function render(): void {
  renderNodes();
  renderSettingsSurface();
}

function applySnapshot(snapshot: PanelSnapshot): boolean {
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

function applyPanelResponse(response: unknown): void {
  if (!response || typeof response !== "object") return;
  const result = response as { context?: PanelContext; snapshot?: PanelSnapshot };
  if (result.context) setContext(result.context);
  if (result.snapshot) applySnapshot(result.snapshot);
}

function requestSnapshot(): void {
  void send({ type: "PANEL_REQUESTED_RESYNC" }).then(applyPanelResponse);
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
  if (!handoff) {
    handoffFields.title.value = "";
    handoffFields.goal.value = "";
    handoffFields.selectedContext.value = "";
    handoffFields.constraints.value = "";
    handoffFields.expectedResult.value = "";
    return;
  }
  handoffFields.title.value = handoff.title;
  handoffFields.goal.value = handoff.goal;
  handoffFields.selectedContext.value = handoff.selectedContext;
  handoffFields.constraints.value = handoff.constraints;
  handoffFields.expectedResult.value = handoff.expectedResult;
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

function setActivePanelTab(tab: PanelTab): void {
  const panels: Record<PanelTab, HTMLElement> = {
    conversation: conversationPanel,
    settings: settingsPanel,
    "quick-actions": quickActionsPanel,
    handoff: handoffPanel,
  };
  for (const button of document.querySelectorAll<HTMLButtonElement>("[data-panel-tab]")) {
    const selected = button.dataset.panelTab === tab;
    button.setAttribute("aria-selected", String(selected));
    button.tabIndex = selected ? 0 : -1;
  }
  conversationPanel.hidden = tab !== "conversation";
  settingsForm.hidden = tab === "conversation" || tab === "handoff";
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
  try {
    const values = readSettingsDrawer(settingsForm, settings);
    void saveSharedSettings(createChromeLocalSettingsStorage(), values).then(async () => {
      settings = await loadSharedSettings(createChromeLocalSettingsStorage(), settings);
      settingsFormDirty = false;
      settingsStatus.textContent = "設定已儲存。";
      render();
    });
  } catch (error) {
    settingsStatus.textContent = error instanceof Error ? error.message : "設定儲存失敗。";
  }
});

function initializeTemplatePacks(): void {
  const select = document.querySelector<HTMLSelectElement>("#sidepanel-template-pack");
  if (!select) return;
  select.replaceChildren(...QUICK_ACTION_TEMPLATE_PACKS.map(pack => {
    const option = document.createElement("option");
    option.value = pack.id;
    option.textContent = pack.label;
    return option;
  }));
}

function applyTemplatePack(mode: "replace" | "append"): void {
  const select = document.querySelector<HTMLSelectElement>("#sidepanel-template-pack");
  const pack = select ? getQuickActionTemplatePack(select.value) : undefined;
  if (!pack) return;
  const current = readQuickActionEditors(settingsForm);
  if (mode === "replace" && !window.confirm(`套用「${pack.label}」將取代目前 ${current.length} 顆快速鈕，是否繼續？`)) return;
  try {
    const next = applyQuickActionTemplatePack(current, pack.id, mode);
    renderQuickActionEditors(settingsForm, next);
    settingsStatus.textContent = `已載入 ${next.length} 顆快速鈕，請按儲存設定。`;
  } catch (error) {
    settingsStatus.textContent = error instanceof Error ? error.message : "套用範本失敗。";
  }
}

settingsForm.addEventListener("click", event => {
  const target = event.target as HTMLElement;
  const commandButton = target.closest<HTMLButtonElement>("button[data-quick-action-command]");
  if (commandButton) {
    settingsFormDirty = true;
    const card = commandButton.closest<HTMLElement>(".quick-action-editor");
    if (!card) return;
    const command = commandButton.dataset.quickActionCommand;
    if (command === "remove") card.remove();
    if (command === "move-up" && card.previousElementSibling) card.parentElement?.insertBefore(card, card.previousElementSibling);
    if (command === "move-down" && card.nextElementSibling) card.parentElement?.insertBefore(card.nextElementSibling, card);
    renderQuickActionEditors(settingsForm, readQuickActionEditors(settingsForm));
    return;
  }
  const action = target.closest<HTMLButtonElement>("button[data-sidepanel-action]")?.dataset.sidepanelAction;
  if (action === "add-quick-action") {
    settingsFormDirty = true;
    const next = [...readQuickActionEditors(settingsForm), {
      id: createQuickActionId(),
      label: "新快速鈕",
      prompt: "",
      enabled: false,
      clickMode: "fill" as const,
    }];
    renderQuickActionEditors(settingsForm, next);
  }
  if (action === "reset-quick-actions") {
    settingsFormDirty = true;
    renderQuickActionEditors(settingsForm, createSettingsDefaults().quickActions);
  }
  if (action === "reset-all") {
    settings = createSettingsDefaults();
    settingsFormDirty = false;
    render();
    settingsFormDirty = true;
    settingsStatus.textContent = "已恢復全部預設，請按儲存設定。";
  }
  if (action === "template-replace") { settingsFormDirty = true; applyTemplatePack("replace"); }
  if (action === "template-append") { settingsFormDirty = true; applyTemplatePack("append"); }
});

settingsForm.addEventListener("input", () => {
  settingsFormDirty = true;
});
settingsForm.addEventListener("change", () => {
  settingsFormDirty = true;
});

function handlePanelRuntimeMessage(message: RuntimeMessage): void {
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
    if (context && message.snapshot.tabId !== context.tabId) return;
    applySnapshot(message.snapshot);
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
  }
}

chrome.runtime.onMessage.addListener(handlePanelRuntimeMessage);
panelPort.onMessage.addListener((message: PanelPortMessage) => {
  if (message.type !== "PANEL_PORT_READY") handlePanelRuntimeMessage(message);
});

panelPort.postMessage({ type: "PANEL_PORT_READY" });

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
    void loadSharedSettings(createChromeLocalSettingsStorage(), settings).then(next => {
      settings = next;
      renderSettingsSurface();
    });
  });
}

void loadSharedSettings(createChromeLocalSettingsStorage()).then(next => {
  settings = next;
  initializeTemplatePacks();
  render();
  return send({ type: "PANEL_READY" });
}).then(response => {
  applyPanelResponse(response);
});

void showOnboardingIfNeeded();
