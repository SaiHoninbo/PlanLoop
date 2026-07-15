import "./options.css";
import {
  createQuickActionId,
  normalizeQuickActionClickMode,
  normalizeQuickActions,
  type QuickAction,
  type QuickActionClickMode,
} from "../shared/quickActions.js?options";
import { createSettingsDefaults, normalizeExtensionSettings } from "../shared/settingsNormalization.js";
import { createChromeLocalSettingsStorage, loadSharedSettings, saveSharedSettings } from "../shared/settingsStorage.js";
import type { ExtensionSettings } from "../shared/settingsSchema.js";
import {
  applyQuickActionTemplatePack,
  getQuickActionTemplatePack,
  QUICK_ACTION_TEMPLATE_PACKS,
  validateQuickActionTemplatePacks,
  type QuickActionTemplateApplyMode,
} from "../shared/quickActionTemplatePacks.js";

type OptionSettings = ExtensionSettings;

const DEFAULTS: OptionSettings = createSettingsDefaults({
  retainedMessages: __PLANLOOP_RETAINED_MESSAGES__,
  collapseThreshold: __PLANLOOP_COLLAPSE_THRESHOLD__,
  mutationDebounceMs: __PLANLOOP_MUTATION_DEBOUNCE_MS__,
  skipWhileStreaming: __PLANLOOP_SKIP_STREAMING__,
  safeCollapseEnabled: __PLANLOOP_ENABLE_SAFE_COLLAPSE__,
  diagnosticsEnabled: __PLANLOOP_DIAGNOSTICS__,
});

const PERFORMANCE_KEYS = [
  "retainedMessages",
  "collapseThreshold",
  "mutationDebounceMs",
  "skipWhileStreaming",
  "safeCollapseEnabled",
  "diagnosticsEnabled",
] as const;
const QUICK_ACTION_KEYS = ["quickActions", "quickActionClickMode"] as const;
const STORAGE_KEYS = [...PERFORMANCE_KEYS, ...QUICK_ACTION_KEYS, "pinnedAssistantMessages"] as const;

const form = document.querySelector<HTMLFormElement>("#settings-form")!;
const status = document.querySelector<HTMLElement>("#status")!;
const quickActionsList = document.querySelector<HTMLElement>("#quick-actions-list")!;
const quickActionCount = document.querySelector<HTMLElement>("#quick-action-count")!;
const pinnedCount = document.querySelector<HTMLElement>("#pinned-count")!;
const templatePackSelect = document.querySelector<HTMLSelectElement>("#quick-action-template-pack")!;
const templatePackDescription = document.querySelector<HTMLElement>("#quick-action-template-description")!;
const templatePackReplaceButton = document.querySelector<HTMLButtonElement>("#apply-quick-action-template-replace")!;
const templatePackAppendButton = document.querySelector<HTMLButtonElement>("#apply-quick-action-template-append")!;
let currentSettings = DEFAULTS;

function numberValue(id: "retainedMessages" | "collapseThreshold" | "mutationDebounceMs"): HTMLInputElement {
  return document.querySelector<HTMLInputElement>(`#${id}`)!;
}

function checkboxValue(id: "skipWhileStreaming" | "safeCollapseEnabled" | "diagnosticsEnabled"): HTMLInputElement {
  return document.querySelector<HTMLInputElement>(`#${id}`)!;
}

function showStatus(message: string): void {
  status.textContent = message;
  window.setTimeout(() => {
    if (status.textContent === message) status.textContent = "";
  }, 3000);
}

function templateModeLabel(mode: QuickActionClickMode): string {
  return mode === "send" ? "↵ 插入後送出" : "➤ 只插入游標";
}

function renderTemplatePackDetails(): void {
  const pack = getQuickActionTemplatePack(templatePackSelect.value);
  if (!pack) {
    templatePackDescription.textContent = "找不到所選範本。";
    return;
  }
  templatePackDescription.textContent = `${pack.description} 共 ${pack.actions.length} 顆，建議模式：${templateModeLabel(pack.recommendedClickMode)}。`;
}

function initializeTemplatePacks(): void {
  const validationErrors = validateQuickActionTemplatePacks();
  templatePackSelect.replaceChildren(...QUICK_ACTION_TEMPLATE_PACKS.map(pack => {
    const option = document.createElement("option");
    option.value = pack.id;
    option.textContent = pack.label;
    return option;
  }));
  templatePackSelect.value = QUICK_ACTION_TEMPLATE_PACKS[0]?.id ?? "";
  templatePackSelect.disabled = validationErrors.length > 0;
  templatePackReplaceButton.disabled = validationErrors.length > 0;
  templatePackAppendButton.disabled = validationErrors.length > 0;
  if (validationErrors.length > 0) {
    templatePackDescription.textContent = `範本驗證失敗：${validationErrors.join("；")}`;
    return;
  }
  renderTemplatePackDetails();
}

function normalizeOptionSettings(input: Record<string, unknown>): OptionSettings {
  return normalizeExtensionSettings(input, DEFAULTS);
}

function makeButton(label: string, action: string, title: string): HTMLButtonElement {
  const button = document.createElement("button");
  button.type = "button";
  button.className = "icon-button";
  button.dataset.action = action;
  button.title = title;
  button.textContent = label;
  return button;
}

function createQuickActionEditor(action: QuickAction, index: number): HTMLElement {
  const card = document.createElement("article");
  card.className = "quick-action-editor";
  card.draggable = true;
  card.dataset.actionId = action.id;
  card.dataset.clickMode = action.clickMode;

  const header = document.createElement("div");
  header.className = "quick-action-editor-header";
  const position = document.createElement("span");
  position.className = "drag-handle";
  position.textContent = "⠿";
  position.title = "拖曳排序";
  const title = document.createElement("strong");
  title.textContent = `快速鈕 ${index + 1}`;
  const headerActions = document.createElement("div");
  headerActions.className = "editor-actions";
  headerActions.append(
    makeButton("↑", "move-up", "上移"),
    makeButton("↓", "move-down", "下移"),
    makeButton("刪除", "remove", "刪除快速鈕"),
  );
  header.append(position, title, headerActions);

  const label = document.createElement("input");
  label.type = "text";
  label.maxLength = 32;
  label.value = action.label;
  label.dataset.field = "label";
  label.setAttribute("aria-label", "快速鈕名稱");

  const prompt = document.createElement("textarea");
  prompt.rows = 3;
  prompt.maxLength = 4000;
  prompt.value = action.prompt;
  prompt.dataset.field = "prompt";
  prompt.setAttribute("aria-label", "快速鈕提示詞");

  const enabledLabel = document.createElement("label");
  enabledLabel.className = "editor-enabled";
  const enabled = document.createElement("input");
  enabled.type = "checkbox";
  enabled.checked = action.enabled;
  enabled.dataset.field = "enabled";
  enabledLabel.append(enabled, document.createTextNode("顯示在 ChatGPT 對話中"));

  const modeHint = document.createElement("small");
  modeHint.className = "quick-action-mode-hint";
  modeHint.textContent = action.clickMode === "send"
    ? "預設高亮：↵ 插入後送出（ChatGPT 頁面可直接按左右按鈕）"
    : "預設高亮：➤ 只插入游標（ChatGPT 頁面可直接按左右按鈕）";

  card.append(header, label, prompt, enabledLabel, modeHint);
  return card;
}

function renderQuickActions(actions: readonly QuickAction[]): void {
  quickActionsList.replaceChildren(...actions.map(createQuickActionEditor));
  quickActionCount.textContent = `${actions.length} / 24`;
}

function readQuickActions(): QuickAction[] {
  const raw = [...quickActionsList.querySelectorAll<HTMLElement>(".quick-action-editor")].map(card => ({
    id: card.dataset.actionId,
    label: card.querySelector<HTMLInputElement>('[data-field="label"]')?.value,
    prompt: card.querySelector<HTMLTextAreaElement>('[data-field="prompt"]')?.value,
    enabled: card.querySelector<HTMLInputElement>('[data-field="enabled"]')?.checked === true,
    clickMode: normalizeQuickActionClickMode(card.dataset.clickMode),
  }));
  return normalizeQuickActions(raw, []);
}

function applyTemplatePack(mode: QuickActionTemplateApplyMode): void {
  const pack = getQuickActionTemplatePack(templatePackSelect.value);
  if (!pack) {
    showStatus("找不到所選部門範本。");
    return;
  }

  const currentActions = readQuickActions();
  if (mode === "replace" && !window.confirm(`套用「${pack.label}」將取代目前 ${currentActions.length} 顆快捷鈕，是否繼續？`)) return;

  try {
    const nextActions = applyQuickActionTemplatePack(currentActions, pack.id, mode);
    renderQuickActions(nextActions);
    setTab("quick-actions");
    if (mode === "append") {
      showStatus(`已附加 ${nextActions.length - currentActions.length} 顆「${pack.label}」範本按鈕，目前 ${nextActions.length} / 24。請按儲存設定寫入。`);
    } else {
      showStatus(`已載入 ${nextActions.length} 顆「${pack.label}」範本按鈕。請按儲存設定寫入。`);
    }
  } catch (error) {
    showStatus(error instanceof Error ? error.message : "套用部門範本失敗。");
  }
}

function render(settings: OptionSettings): void {
  currentSettings = settings;
  numberValue("retainedMessages").value = String(settings.retainedMessages);
  numberValue("collapseThreshold").value = String(settings.collapseThreshold);
  numberValue("mutationDebounceMs").value = String(settings.mutationDebounceMs);
  checkboxValue("skipWhileStreaming").checked = settings.skipWhileStreaming;
  checkboxValue("safeCollapseEnabled").checked = settings.safeCollapseEnabled;
  checkboxValue("diagnosticsEnabled").checked = settings.diagnosticsEnabled;
  renderQuickActions(settings.quickActions);
  pinnedCount.textContent = `目前 ${settings.pinnedAssistantMessages.length} / 5`;
}

async function load(): Promise<void> {
  const settings = await loadSharedSettings(createChromeLocalSettingsStorage(), DEFAULTS);
  render(settings);
}

function read(): Partial<OptionSettings> {
  const retainedMessages = Number(numberValue("retainedMessages").value);
  const collapseThreshold = Number(numberValue("collapseThreshold").value);
  const mutationDebounceMs = Number(numberValue("mutationDebounceMs").value);
  if (!Number.isInteger(retainedMessages) || retainedMessages < 0 || retainedMessages > 200) throw new Error("保留訊息數必須介於 0 到 200。");
  if (!Number.isInteger(collapseThreshold) || collapseThreshold < 0 || collapseThreshold > 1000) throw new Error("折疊門檻必須介於 0 到 1000。");
  if (!Number.isInteger(mutationDebounceMs) || mutationDebounceMs < 0 || mutationDebounceMs > 5000) throw new Error("DOM 延遲必須介於 0 到 5000 毫秒。");
  return {
    retainedMessages,
    collapseThreshold,
    mutationDebounceMs,
    skipWhileStreaming: checkboxValue("skipWhileStreaming").checked,
    safeCollapseEnabled: checkboxValue("safeCollapseEnabled").checked,
    diagnosticsEnabled: checkboxValue("diagnosticsEnabled").checked,
    quickActions: readQuickActions(),
    quickActionClickMode: currentSettings.quickActionClickMode,
  };
}

function setTab(tab: "performance" | "quick-actions"): void {
  const performance = tab === "performance";
  document.querySelector<HTMLButtonElement>("#performance-tab")!.classList.toggle("active", performance);
  document.querySelector<HTMLButtonElement>("#quick-actions-tab")!.classList.toggle("active", !performance);
  document.querySelector<HTMLButtonElement>("#performance-tab")!.setAttribute("aria-selected", String(performance));
  document.querySelector<HTMLButtonElement>("#quick-actions-tab")!.setAttribute("aria-selected", String(!performance));
  document.querySelector<HTMLElement>("#performance-panel")!.hidden = !performance;
  document.querySelector<HTMLElement>("#quick-actions-panel")!.hidden = performance;
}

const tabButtons = [
  document.querySelector<HTMLButtonElement>("#performance-tab")!,
  document.querySelector<HTMLButtonElement>("#quick-actions-tab")!,
];

tabButtons.forEach((button, index) => {
  button.addEventListener("keydown", event => {
    if (!["ArrowLeft", "ArrowRight", "Home", "End"].includes(event.key)) return;
    event.preventDefault();
    const nextIndex = event.key === "Home"
      ? 0
      : event.key === "End"
        ? tabButtons.length - 1
        : (index + (event.key === "ArrowRight" ? 1 : -1) + tabButtons.length) % tabButtons.length;
    const nextTab = nextIndex === 0 ? "performance" : "quick-actions";
    setTab(nextTab);
    tabButtons[nextIndex]?.focus();
  });
});

quickActionsList.addEventListener("click", event => {
  const button = (event.target as HTMLElement).closest<HTMLButtonElement>("button[data-action]");
  const card = button?.closest<HTMLElement>(".quick-action-editor");
  if (!button || !card) return;
  const action = button.dataset.action;
  if (action === "remove") card.remove();
  if (action === "move-up" && card.previousElementSibling) card.parentElement!.insertBefore(card, card.previousElementSibling);
  if (action === "move-down" && card.nextElementSibling) card.parentElement!.insertBefore(card.nextElementSibling, card);
  renderQuickActions(readQuickActions());
});

let draggedCard: HTMLElement | null = null;
quickActionsList.addEventListener("dragstart", event => {
  draggedCard = (event.target as HTMLElement).closest<HTMLElement>(".quick-action-editor");
  draggedCard?.classList.add("dragging");
});
quickActionsList.addEventListener("dragend", () => {
  draggedCard?.classList.remove("dragging");
  draggedCard = null;
});
quickActionsList.addEventListener("dragover", event => event.preventDefault());
quickActionsList.addEventListener("drop", event => {
  event.preventDefault();
  const target = (event.target as HTMLElement).closest<HTMLElement>(".quick-action-editor");
  if (!draggedCard || !target || draggedCard === target) return;
  const rect = target.getBoundingClientRect();
  target.parentElement!.insertBefore(draggedCard, event.clientY < rect.top + rect.height / 2 ? target : target.nextElementSibling);
  renderQuickActions(readQuickActions());
});

templatePackSelect.addEventListener("change", renderTemplatePackDetails);
templatePackReplaceButton.addEventListener("click", () => applyTemplatePack("replace"));
templatePackAppendButton.addEventListener("click", () => applyTemplatePack("append"));

tabButtons[0]!.addEventListener("click", () => setTab("performance"));
tabButtons[1]!.addEventListener("click", () => setTab("quick-actions"));
document.querySelector<HTMLButtonElement>("#add-quick-action")!.addEventListener("click", () => {
  const actions = readQuickActions();
  if (actions.length >= 24) return showStatus("最多只能建立 24 個快速鈕。");
  actions.push({ id: createQuickActionId(), label: "新快速鈕", prompt: "", enabled: false, clickMode: "fill" });
  renderQuickActions(actions);
  setTab("quick-actions");
});

form.addEventListener("submit", async event => {
  event.preventDefault();
  try {
    await saveSharedSettings(createChromeLocalSettingsStorage(), read());
    await load();
    showStatus("已儲存。請重新整理 ChatGPT 分頁後生效。");
  } catch (error) {
    showStatus(error instanceof Error ? error.message : "儲存設定失敗。");
  }
});

document.querySelector<HTMLButtonElement>("#reset-performance-button")!.addEventListener("click", async () => {
  await createChromeLocalSettingsStorage()?.remove([...PERFORMANCE_KEYS]);
  await load();
  showStatus("已恢復效能預設設定。");
});

document.querySelector<HTMLButtonElement>("#reset-quick-actions-button")!.addEventListener("click", async () => {
  await createChromeLocalSettingsStorage()?.remove([...QUICK_ACTION_KEYS]);
  await load();
  showStatus("已恢復快速鈕預設，釘選回覆未清除。");
});

document.querySelector<HTMLButtonElement>("#clear-pinned-button")!.addEventListener("click", async () => {
  await chrome.runtime.sendMessage({ type: "CLEAR_PINS" }).catch(() => undefined);
  await load();
  showStatus("已清除所有釘選回覆。");
});

initializeTemplatePacks();
void load().catch(() => showStatus("讀取設定失敗，已使用預設值。"));
