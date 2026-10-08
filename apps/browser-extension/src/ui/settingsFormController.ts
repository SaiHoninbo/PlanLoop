import {
  createQuickActionId,
  normalizeQuickActionClickMode,
  normalizeQuickActions,
  QUICK_ACTION_DISPLAY_LABEL_MAX_LENGTH,
  type QuickAction,
} from "../shared/quickActions.js";
import type { ExtensionSettings } from "../shared/settingsSchema.js";
import { QUICK_ACTION_PROMPT_HELP } from "./quickActionEditor.js";
import {
  inferPerformanceProfile,
  PERFORMANCE_PROFILE_VALUES,
  type PerformanceProfile,
} from "../shared/performanceProfiles.js";

const numberFields = ["retainedMessages", "collapseThreshold", "mutationDebounceMs", "pinnedPreviewLength"] as const;
const booleanFields = ["skipWhileStreaming", "safeCollapseEnabled", "diagnosticsEnabled", "composerToolbarCollapsed"] as const;

function inputElement(value: Element | RadioNodeList | null): HTMLInputElement | null {
  return value && "tagName" in value && value.tagName === "INPUT" ? value as HTMLInputElement : null;
}

function editorList(form: HTMLFormElement): HTMLElement | null {
  return form.querySelector<HTMLElement>("#sidepanel-quick-actions-list");
}

function createEditor(action: QuickAction, index: number, ownerDocument: Document): HTMLElement {
  const card = ownerDocument.createElement("article");
  card.className = "quick-action-editor";
  card.dataset.actionId = action.id;
  card.dataset.clickMode = action.clickMode;

  const heading = ownerDocument.createElement("strong");
  heading.textContent = `快速鈕 ${index + 1}`;
  const order = ownerDocument.createElement("span");
  order.className = "quick-action-order";
  order.textContent = "⠿";
  const header = ownerDocument.createElement("div");
  header.className = "quick-action-editor-header";
  header.append(order, heading);
  for (const [label, command] of [["↑", "move-up"], ["↓", "move-down"], ["刪除", "remove"]] as const) {
    const button = ownerDocument.createElement("button");
    button.type = "button";
    button.className = "quick-action-editor-button";
    button.dataset.quickActionCommand = command;
    button.textContent = label;
    button.title = command === "remove" ? "刪除快速鈕" : command === "move-up" ? "上移" : "下移";
    header.append(button);
  }

  const displayLabel = ownerDocument.createElement("input");
  displayLabel.type = "text";
  displayLabel.maxLength = QUICK_ACTION_DISPLAY_LABEL_MAX_LENGTH;
  displayLabel.value = action.displayLabel?.trim() || action.label;
  displayLabel.dataset.field = "displayLabel";
  displayLabel.setAttribute("aria-label", "工具列顯示名稱");
  const displayLabelField = ownerDocument.createElement("label");
  displayLabelField.className = "quick-action-editor-field";
  const displayLabelHelp = ownerDocument.createElement("small");
  displayLabelHelp.textContent = "主列使用的短標籤；滑鼠提示和設定中會顯示完整名稱。";
  displayLabelField.append(
    Object.assign(ownerDocument.createElement("span"), { textContent: "工具列短標籤" }),
    displayLabel,
    displayLabelHelp,
  );

  const label = ownerDocument.createElement("input");
  label.type = "text";
  label.maxLength = 32;
  label.value = action.label;
  label.dataset.field = "label";
  label.setAttribute("aria-label", "快速鈕完整名稱");
  const labelField = ownerDocument.createElement("label");
  labelField.className = "quick-action-editor-field";
  const labelHelp = ownerDocument.createElement("small");
  labelHelp.textContent = "完整名稱會顯示在滑鼠提示；不會改變實際指令內容。";
  labelField.append(
    Object.assign(ownerDocument.createElement("span"), { textContent: "完整名稱" }),
    label,
    labelHelp,
  );

  const prompt = ownerDocument.createElement("textarea");
  prompt.rows = 3;
  prompt.maxLength = 4000;
  prompt.value = action.prompt;
  prompt.dataset.field = "prompt";
  prompt.setAttribute("aria-label", "指令內容");
  const promptField = ownerDocument.createElement("label");
  promptField.className = "quick-action-editor-field";
  const promptHelp = ownerDocument.createElement("small");
  promptHelp.textContent = QUICK_ACTION_PROMPT_HELP;
  promptField.append(Object.assign(ownerDocument.createElement("span"), { textContent: "指令內容" }), prompt, promptHelp);

  const enabledLabel = ownerDocument.createElement("label");
  enabledLabel.className = "check-label";
  const enabled = ownerDocument.createElement("input");
  enabled.type = "checkbox";
  enabled.checked = action.enabled;
  enabled.dataset.field = "enabled";
  enabledLabel.append(enabled, ownerDocument.createTextNode("啟用"));

  card.append(header, displayLabelField, labelField, promptField, enabledLabel);
  return card;
}

export function renderQuickActionEditors(form: HTMLFormElement, actions: readonly QuickAction[]): void {
  const list = editorList(form);
  if (!list) return;
  list.replaceChildren(...actions.map((action, index) => createEditor(action, index, list.ownerDocument)));
  const count = form.querySelector<HTMLElement>("#sidepanel-quick-action-count");
  if (count) count.textContent = `${actions.length} / 24`;
}

export function readQuickActionEditors(form: HTMLFormElement): QuickAction[] {
  const list = editorList(form);
  if (!list) return [];
  const raw = [...list.querySelectorAll<HTMLElement>(".quick-action-editor")].map(card => ({
    id: card.dataset.actionId ?? createQuickActionId(),
    label: card.querySelector<HTMLInputElement>('[data-field="label"]')?.value ?? "",
    displayLabel: card.querySelector<HTMLInputElement>('[data-field="displayLabel"]')?.value ?? "",
    prompt: card.querySelector<HTMLTextAreaElement>('[data-field="prompt"]')?.value ?? "",
    enabled: card.querySelector<HTMLInputElement>('[data-field="enabled"]')?.checked === true,
    clickMode: normalizeQuickActionClickMode(card.dataset.clickMode),
  }));
  return normalizeQuickActions(raw, []);
}

export function renderSettingsDrawer(form: HTMLFormElement, settings: ExtensionSettings): void {
  for (const id of numberFields) {
    const input = form.elements.namedItem(id);
    const element = inputElement(input);
    if (element) element.value = String(settings[id]);
  }
  const values: Record<(typeof booleanFields)[number], boolean> = {
    skipWhileStreaming: settings.skipWhileStreaming,
    safeCollapseEnabled: settings.safeCollapseEnabled,
    diagnosticsEnabled: settings.diagnosticsEnabled,
    composerToolbarCollapsed: settings.quickActionToolbarCollapse.composer,
  };
  for (const id of booleanFields) {
    const input = form.elements.namedItem(id);
    const element = inputElement(input);
    if (element) element.checked = values[id];
  }
  const selectedProfile = form.querySelector<HTMLInputElement>(`input[name="performanceProfile"][value="${settings.performanceProfile}"]`);
  if (selectedProfile) selectedProfile.checked = true;
  const quickActions = settings.quickActions.map(action => ({ ...action }));
  renderQuickActionEditors(form, quickActions);
}

export function applyPerformanceProfileToForm(form: HTMLFormElement, profile: Exclude<PerformanceProfile, "custom">): void {
  const values = PERFORMANCE_PROFILE_VALUES[profile];
  for (const key of ["retainedMessages", "collapseThreshold", "mutationDebounceMs"] as const) {
    const element = inputElement(form.elements.namedItem(key));
    if (element) element.value = String(values[key]);
  }
  const streaming = inputElement(form.elements.namedItem("skipWhileStreaming"));
  if (streaming) streaming.checked = values.skipWhileStreaming;
}

export function markPerformanceProfileCustom(form: HTMLFormElement): void {
  const custom = form.querySelector<HTMLInputElement>('input[name="performanceProfile"][value="custom"]');
  if (custom) custom.checked = true;
}

export function readSettingsDrawer(form: HTMLFormElement, current: ExtensionSettings): Record<string, unknown> {
  const value = (id: string): string => {
    const input = form.elements.namedItem(id);
    const element = inputElement(input);
    return element ? element.value : "";
  };
  const checked = (id: string): boolean => {
    const input = form.elements.namedItem(id);
    const element = inputElement(input);
    return Boolean(element?.checked);
  };
  const retainedMessages = Number(value("retainedMessages"));
  const collapseThreshold = Number(value("collapseThreshold"));
  const mutationDebounceMs = Number(value("mutationDebounceMs"));
  const pinnedPreviewRaw = value("pinnedPreviewLength");
  const pinnedPreviewLength = pinnedPreviewRaw === "" ? current.pinnedPreviewLength : Number(pinnedPreviewRaw);
  if (![retainedMessages, collapseThreshold, mutationDebounceMs, pinnedPreviewLength].every(Number.isInteger)) {
    throw new Error("設定數值必須是整數。");
  }
  if (retainedMessages < 0 || retainedMessages > 200) throw new Error("保留訊息數必須介於 0 到 200。");
  if (collapseThreshold < 0 || collapseThreshold > 1000) throw new Error("折疊門檻必須介於 0 到 1000。");
  if (mutationDebounceMs < 0 || mutationDebounceMs > 5000) throw new Error("DOM 延遲必須介於 0 到 5000 毫秒。");
  if (pinnedPreviewLength < 40 || pinnedPreviewLength > 300) throw new Error("稍後查看預覽長度必須介於 40 到 300。");
  const selectedProfile = form.querySelector<HTMLInputElement>('input[name="performanceProfile"]:checked')?.value;
  const inferredProfile = inferPerformanceProfile({
    retainedMessages,
    collapseThreshold,
    mutationDebounceMs,
    skipWhileStreaming: checked("skipWhileStreaming"),
  });
  return {
    performanceProfile: selectedProfile === "custom" || inferredProfile === "custom" ? "custom" : inferredProfile,
    safeCollapseEnabled: checked("safeCollapseEnabled"),
    retainedMessages,
    collapseThreshold,
    mutationDebounceMs,
    skipWhileStreaming: checked("skipWhileStreaming"),
    diagnosticsEnabled: checked("diagnosticsEnabled"),
    quickActionToolbarCollapse: {
      ...current.quickActionToolbarCollapse,
      composer: checked("composerToolbarCollapsed"),
    },
    quickActions: readQuickActionEditors(form),
    pinnedPreviewLength,
  };
}
