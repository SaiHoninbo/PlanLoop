import {
  MAX_QUICK_ACTION_LABEL_LENGTH,
  MAX_QUICK_ACTION_PROMPT_LENGTH,
  normalizeQuickActions,
  QUICK_ACTION_DISPLAY_LABEL_MAX_LENGTH,
  quickActionCharacterCount,
  type QuickAction,
} from "../shared/quickActions.js";
import type { QuickActionEditableField } from "../shared/quickActionMutations.js";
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
  displayLabel.value = action.displayLabel ?? action.label;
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

export function renderQuickActionEditors(
  form: HTMLFormElement,
  actions: readonly QuickAction[],
  options: { preserveFields?: ReadonlySet<string> } = {},
): void {
  const list = editorList(form);
  if (!list) return;
  const previousCards = [...list.querySelectorAll<HTMLElement>(".quick-action-editor")];
  const cardsById = new Map<string, HTMLElement>();
  for (const card of previousCards) {
    const id = card.dataset.actionId;
    if (!id || cardsById.has(id)) throw new Error("快速鈕編輯器識別碼缺失或重複；已停止更新畫面。");
    cardsById.set(id, card);
  }
  const ids = new Set<string>();
  const active = list.ownerDocument.activeElement as HTMLInputElement | HTMLTextAreaElement | null;
  const activeCard = active?.closest<HTMLElement>(".quick-action-editor") ?? null;
  const activeId = activeCard?.dataset.actionId;
  const activeField = active?.dataset.field;
  const supportsSelection = active instanceof list.ownerDocument.defaultView!.HTMLTextAreaElement
    || (active instanceof list.ownerDocument.defaultView!.HTMLInputElement
      && ["text", "search", "url", "tel", "password"].includes(active.type));
  const selection = supportsSelection
    ? { start: active.selectionStart, end: active.selectionEnd, direction: active.selectionDirection }
    : null;
  actions.forEach((action, index) => {
    if (!action.id || ids.has(action.id)) throw new Error("快速鈕識別碼缺失或重複；已停止更新畫面。");
    ids.add(action.id);
    let card = cardsById.get(action.id);
    if (!card) card = createEditor(action, index, list.ownerDocument);
    card.dataset.clickMode = action.clickMode;
    const heading = card.querySelector<HTMLElement>(".quick-action-editor-header strong");
    if (heading) heading.textContent = `快速鈕 ${index + 1}`;
    const values: Record<string, string | boolean> = {
      displayLabel: action.displayLabel ?? action.label,
      label: action.label,
      prompt: action.prompt,
      enabled: action.enabled,
    };
    for (const [field, value] of Object.entries(values)) {
      const control = card.querySelector<HTMLInputElement | HTMLTextAreaElement>(`[data-field="${field}"]`);
      if (!control
        || (action.id === activeId && field === activeField)
        || options.preserveFields?.has(`${action.id}\u0000${field}`)) continue;
      if (field === "enabled" && control instanceof list.ownerDocument.defaultView!.HTMLInputElement) {
        control.checked = value === true;
      } else if (typeof value === "string" && control.value !== value) control.value = value;
    }
    const cardAtIndex = list.children.item(index);
    if (cardAtIndex !== card) list.insertBefore(card, cardAtIndex);
  });
  for (const card of previousCards) {
    if (!ids.has(card.dataset.actionId ?? "")) card.remove();
  }
  if (active && activeId && ids.has(activeId)) {
    const replacementCard = [...list.querySelectorAll<HTMLElement>(".quick-action-editor")]
      .find(card => card.dataset.actionId === activeId);
    const replacement = replacementCard?.querySelector<HTMLInputElement | HTMLTextAreaElement>(`[data-field="${activeField ?? ""}"]`);
    if (replacement && (replacement !== active || list.ownerDocument.activeElement !== replacement)) replacement.focus({ preventScroll: true });
    if (replacement && selection && "setSelectionRange" in replacement) {
      try { replacement.setSelectionRange(selection.start, selection.end, selection.direction ?? undefined); } catch { /* input types without selection ranges */ }
    }
  }
  const count = form.querySelector<HTMLElement>("#sidepanel-quick-action-count");
  if (count) count.textContent = `${actions.length} / 24`;
}

export function readQuickActionEditors(form: HTMLFormElement): QuickAction[] {
  const list = editorList(form);
  if (!list) return [];
  const cards = [...list.querySelectorAll<HTMLElement>(".quick-action-editor")];
  const ids = cards.map(card => card.dataset.actionId);
  if (ids.some(id => !id) || new Set(ids).size !== ids.length) {
    throw new Error("快速鈕識別碼缺失或重複；已拒絕儲存。");
  }
  const raw = cards.map(card => {
    const label = card.querySelector<HTMLInputElement>('[data-field="label"]');
    const displayLabel = card.querySelector<HTMLInputElement>('[data-field="displayLabel"]');
    const prompt = card.querySelector<HTMLTextAreaElement>('[data-field="prompt"]');
    const enabled = card.querySelector<HTMLInputElement>('[data-field="enabled"]');
    const clickMode = card.dataset.clickMode;
    if (!label || !displayLabel || !prompt || !enabled || (clickMode !== "fill" && clickMode !== "send")) {
      throw new Error("快速鈕編輯器資料不完整；已拒絕儲存。");
    }
    return {
      id: card.dataset.actionId!,
      label: label.value,
      displayLabel: displayLabel.value,
      prompt: prompt.value,
      enabled: enabled.checked,
      clickMode,
    };
  });
  return normalizeQuickActions(raw, []);
}

export interface QuickActionEditIntent {
  actionId: string;
  field: QuickActionEditableField;
  value: string | boolean;
  expectedValue: string | boolean | undefined;
  baselineLength: number;
}

export function readQuickActionEditIntent(
  form: HTMLFormElement,
  target: EventTarget | null,
  actions: readonly QuickAction[],
): QuickActionEditIntent | null {
  if (!(target instanceof form.ownerDocument.defaultView!.Element)) return null;
  const control = target.closest<HTMLInputElement | HTMLTextAreaElement>("[data-field]");
  const card = control?.closest<HTMLElement>(".quick-action-editor");
  if (!control || !card) return null;
  const actionId = card.dataset.actionId;
  const field = control.dataset.field as QuickActionEditableField | undefined;
  if (!actionId || !field || !["label", "displayLabel", "prompt", "enabled", "clickMode"].includes(field)) {
    throw new Error("快速鈕識別碼或欄位資訊缺失；已拒絕儲存。");
  }
  const matches = actions.filter(action => action.id === actionId);
  if (matches.length !== 1) throw new Error("快速鈕識別碼未知或重複；已拒絕儲存。");
  const action = matches[0]!;
  const expectedValue = action[field];
  const value = field === "enabled" && control instanceof form.ownerDocument.defaultView!.HTMLInputElement
    ? control.checked
    : control.value;
  const baseline = typeof expectedValue === "string" ? expectedValue : "";
  if (typeof value === "string" && field !== "clickMode") {
    const standardLimit = field === "label"
      ? MAX_QUICK_ACTION_LABEL_LENGTH
      : field === "displayLabel"
        ? QUICK_ACTION_DISPLAY_LABEL_MAX_LENGTH
        : MAX_QUICK_ACTION_PROMPT_LENGTH;
    const allowedLength = Math.max(standardLimit, quickActionCharacterCount(baseline));
    if (quickActionCharacterCount(value) > allowedLength) {
      throw new Error(`欄位最多可輸入 ${allowedLength} 個字元；內容未截斷或儲存。`);
    }
  }
  return {
    actionId,
    field,
    value,
    expectedValue,
    baselineLength: quickActionCharacterCount(baseline),
  };
}

export function renderSettingsDrawer(
  form: HTMLFormElement,
  settings: ExtensionSettings,
  options: { preserveQuickActionEditors?: boolean; preserveQuickActionFields?: ReadonlySet<string> } = {},
): void {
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
  if (!options.preserveQuickActionEditors) {
    const quickActions = settings.quickActions.map(action => ({ ...action }));
    renderQuickActionEditors(form, quickActions, { preserveFields: options.preserveQuickActionFields });
  }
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
    pinnedPreviewLength,
  };
}
