import type { QuickAction, QuickActionClickMode } from "../../shared/quickActions.js";
import { SELECTORS } from "./selectorContract.js";

export const QUICK_ACTIONS_ATTRIBUTE = "data-planloop-quick-actions";
export const PIN_CONTROL_ATTRIBUTE = "data-planloop-pin-control";

type QuickActionToolbarLocation = "reply" | "composer";

export interface ComposerSelection {
  composer: HTMLElement;
  start?: number;
  end?: number;
  range?: Range;
}

export type QuickActionCommandResult = "FILLED" | "SENT" | "NOOP";

export interface QuickActionEdit {
  label: string;
  prompt: string;
}

export interface QuickActionUiHandle {
  dispose(): void;
  syncActionMode(actionId: string, clickMode: QuickActionClickMode): void;
}

export interface QuickActionUiCallbacks {
  onCommand(
    action: QuickAction,
    mode: QuickActionClickMode,
    selection: ComposerSelection | null,
  ): QuickActionCommandResult;
  onEditAction(actionId: string, patch: QuickActionEdit): Promise<boolean>;
  onReorder(actionIds: readonly string[]): Promise<boolean>;
  onToolbarCollapseChange(location: QuickActionToolbarLocation, collapsed: boolean): void;
  canPin(message: HTMLElement): boolean;
  isPinned(message: HTMLElement): boolean;
  onTogglePin(message: HTMLElement): void;
}

interface ToolbarCallbacks {
  getAction(actionId: string): QuickAction | undefined;
  onBeforeInteraction(): void;
  consumeSelection(): ComposerSelection | null;
  onCommand(action: QuickAction, mode: QuickActionClickMode, selection: ComposerSelection | null): QuickActionCommandResult;
  onEditAction(actionId: string, patch: QuickActionEdit): Promise<boolean>;
  onReorder(actionIds: readonly string[]): Promise<boolean>;
  onActionUpdated(actionId: string, patch: QuickActionEdit): void;
  onOrderUpdated(actionIds: readonly string[]): void;
  onCollapseChange(location: QuickActionToolbarLocation, collapsed: boolean): void;
}

function enabledActions(actions: readonly QuickAction[]): QuickAction[] {
  return actions.filter(action => action.enabled && action.label.trim() && action.prompt.trim());
}

function activeComposer(document: Document): HTMLElement | null {
  return document.querySelector<HTMLElement>(SELECTORS.composer);
}

function isTextComposer(composer: HTMLElement): composer is HTMLTextAreaElement | HTMLInputElement {
  return composer instanceof HTMLTextAreaElement || composer instanceof HTMLInputElement;
}

export function captureComposerSelection(document: Document): ComposerSelection | null {
  const composer = activeComposer(document);
  if (!composer || ("disabled" in composer && Boolean((composer as HTMLInputElement).disabled))) return null;

  if (isTextComposer(composer)) {
    if (document.activeElement !== composer) return null;
    const start = composer.selectionStart;
    const end = composer.selectionEnd;
    if (start === null || end === null) return null;
    return { composer, start, end };
  }

  if (!composer.isContentEditable) return null;
  const selection = document.getSelection();
  if (!selection || selection.rangeCount === 0) return null;
  const range = selection.getRangeAt(0);
  if (!composer.contains(range.commonAncestorContainer)) return null;
  return { composer, range: range.cloneRange() };
}

function setNativeValue(composer: HTMLTextAreaElement | HTMLInputElement, value: string): void {
  const setter = Object.getOwnPropertyDescriptor(Object.getPrototypeOf(composer), "value")?.set;
  if (setter) setter.call(composer, value);
  else composer.value = value;
}

function dispatchComposerInput(composer: HTMLElement, prompt: string): void {
  composer.dispatchEvent(new InputEvent("input", { bubbles: true, inputType: "insertText", data: prompt }));
}

export function fillComposer(document: Document, prompt: string, savedSelection?: ComposerSelection | null): boolean {
  const composer = activeComposer(document);
  if (!composer || ("disabled" in composer && Boolean((composer as HTMLInputElement).disabled))) return false;

  const selection = savedSelection?.composer === composer ? savedSelection : captureComposerSelection(document);
  if (isTextComposer(composer)) {
    const value = composer.value;
    const start = Math.max(0, Math.min(value.length, selection?.start ?? (
      document.activeElement === composer ? composer.selectionStart ?? value.length : value.length
    )));
    const end = Math.max(start, Math.min(value.length, selection?.end ?? (
      document.activeElement === composer ? composer.selectionEnd ?? start : start
    )));
    setNativeValue(composer, `${value.slice(0, start)}${prompt}${value.slice(end)}`);
    composer.focus();
    composer.setSelectionRange(start + prompt.length, start + prompt.length);
  } else if (composer.isContentEditable) {
    const range = selection?.range;
    let nextRange: Range;
    if (range && composer.contains(range.commonAncestorContainer)) {
      range.deleteContents();
      const textNode = document.createTextNode(prompt);
      range.insertNode(textNode);
      range.setStartAfter(textNode);
      range.collapse(true);
      nextRange = range;
    } else {
      const textNode = document.createTextNode(prompt);
      composer.append(textNode);
      const appendRange = document.createRange();
      appendRange.selectNodeContents(composer);
      appendRange.collapse(false);
      nextRange = appendRange;
    }
    composer.focus();
    const currentSelection = document.getSelection();
    currentSelection?.removeAllRanges();
    currentSelection?.addRange(nextRange);
  } else {
    return false;
  }

  dispatchComposerInput(composer, prompt);
  return true;
}

export function submitComposer(document: Document): boolean {
  const composer = activeComposer(document);
  if (!composer) return false;
  const form = composer.closest("form");
  if (form) {
    if (typeof form.requestSubmit === "function") form.requestSubmit();
    else form.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
    return true;
  }
  const button = document.querySelector<HTMLButtonElement>(
    "button[data-testid='send-button']:not([disabled]), button[aria-label*='Send']:not([disabled])",
  );
  if (!button) return false;
  button.click();
  return true;
}

function modeLabel(mode: QuickActionClickMode): string {
  return mode === "send" ? "插入後送出" : "插入游標";
}

function createModeButton(
  document: Document,
  action: QuickAction,
  mode: QuickActionClickMode,
  streaming: boolean,
  getAction: (actionId: string) => QuickAction | undefined,
  onBeforeInteraction: () => void,
  onCommand: (action: QuickAction, mode: QuickActionClickMode, selection: ComposerSelection | null) => QuickActionCommandResult,
  consumeSelection: () => ComposerSelection | null,
): HTMLButtonElement {
  const button = document.createElement("button");
  button.type = "button";
  button.className = "planloop-quick-action-mode";
  button.dataset.quickActionId = action.id;
  button.dataset.quickActionMode = mode;
  button.textContent = mode === "send" ? "↵" : "➤";
  button.setAttribute("aria-label", `${action.label}：${modeLabel(mode)}`);
  button.title = modeLabel(mode);
  button.setAttribute("aria-pressed", String(action.clickMode === mode));
  button.classList.toggle("is-active", action.clickMode === mode);
  if (mode === "send" && streaming) {
    button.disabled = true;
    button.setAttribute("aria-label", `${action.label}：等待目前回答完成`);
    button.title = "等待目前回答完成";
    button.dataset.disabledReason = "streaming";
  }
  button.addEventListener("pointerdown", onBeforeInteraction);
  button.addEventListener("click", () => {
    if (button.disabled) return;
    onCommand(getAction(action.id) ?? action, mode, consumeSelection());
  });
  return button;
}

function updateActionLabelElement(element: HTMLElement, action: QuickAction): void {
  element.textContent = action.label;
  element.dataset.quickActionPrompt = action.prompt;
  element.title = "點擊編輯名稱與提示詞";
  element.setAttribute("aria-label", `${action.label}（編輯快捷鈕）`);
}

function createInlineEditor(
  document: Document,
  action: QuickAction,
  onSave: (patch: QuickActionEdit) => Promise<boolean>,
  onCancel: () => void,
): HTMLElement {
  const editor = document.createElement("span");
  editor.className = "planloop-quick-action-editor";
  editor.dataset.quickActionEditor = "true";

  const labelInput = document.createElement("input");
  labelInput.type = "text";
  labelInput.value = action.label;
  labelInput.maxLength = 32;
  labelInput.dataset.quickActionEditLabel = "true";
  labelInput.setAttribute("aria-label", "快捷鈕名稱");

  const promptInput = document.createElement("textarea");
  promptInput.value = action.prompt;
  promptInput.rows = 2;
  promptInput.maxLength = 4000;
  promptInput.dataset.quickActionEditPrompt = "true";
  promptInput.setAttribute("aria-label", "快捷鈕提示詞");

  const status = document.createElement("span");
  status.className = "planloop-quick-action-editor-status";
  status.setAttribute("aria-live", "polite");

  let saving = false;
  let closed = false;
  const save = async (): Promise<void> => {
    if (saving || closed) return;
    const patch = { label: labelInput.value.trim(), prompt: promptInput.value.trim() };
    if (!patch.label || !patch.prompt) {
      status.textContent = "名稱與提示詞不可空白";
      labelInput.setAttribute("aria-invalid", String(!patch.label));
      promptInput.setAttribute("aria-invalid", String(!patch.prompt));
      return;
    }
    saving = true;
    status.textContent = "儲存中…";
    if (await onSave(patch)) {
      closed = true;
      onCancel();
    } else {
      saving = false;
      status.textContent = "儲存失敗，請重試";
    }
  };

  const scheduleBlurSave = (event: FocusEvent): void => {
    const nextTarget = event.relatedTarget;
    if (nextTarget instanceof Node && editor.contains(nextTarget)) return;
    globalThis.setTimeout(() => {
      if (!closed && !editor.contains(document.activeElement)) void save();
    }, 0);
  };
  const onKeyDown = (event: KeyboardEvent): void => {
    if (event.key === "Escape") {
      event.preventDefault();
      closed = true;
      onCancel();
    } else if (event.key === "Enter") {
      event.preventDefault();
      void save();
    }
  };
  labelInput.addEventListener("keydown", onKeyDown);
  promptInput.addEventListener("keydown", onKeyDown);
  labelInput.addEventListener("focusout", scheduleBlurSave);
  promptInput.addEventListener("focusout", scheduleBlurSave);
  editor.append(labelInput, promptInput, status);
  globalThis.setTimeout(() => labelInput.focus(), 0);
  return editor;
}

function createToolbar(
  document: Document,
  anchor: HTMLElement,
  placement: "before" | "after",
  location: QuickActionToolbarLocation,
  actions: readonly QuickAction[],
  collapsed: boolean,
  streaming: boolean,
  callbacks: ToolbarCallbacks,
): HTMLElement | null {
  const validActions = enabledActions(actions);
  if (validActions.length === 0) return null;

  const container = document.createElement("section");
  container.dataset.planloopOwned = "quick-actions";
  container.dataset.planloopQuickActions = "true";
  container.dataset.planloopQuickActionLocation = location;
  container.className = `planloop-quick-action-panel planloop-quick-action-panel-${location}`;

  const header = document.createElement("div");
  header.className = "planloop-quick-action-header";
  const title = document.createElement("span");
  title.className = "planloop-quick-action-title";
  title.textContent = location === "reply" ? "回覆快捷鈕" : "輸入快捷鈕";

  const collapse = document.createElement("button");
  collapse.type = "button";
  collapse.className = "planloop-quick-action-collapse";
  collapse.dataset.planloopQuickActionCollapse = location;
  collapse.setAttribute("aria-controls", `planloop-quick-actions-${location}-content`);

  const content = document.createElement("div");
  content.id = `planloop-quick-actions-${location}-content`;
  content.dataset.planloopQuickActionsContent = "true";
  content.className = "planloop-quick-action-content";
  content.setAttribute("role", "toolbar");
  content.setAttribute("aria-label", `${title.textContent}`);

  const updateCollapse = (nextCollapsed: boolean): void => {
    content.hidden = nextCollapsed;
    collapse.setAttribute("aria-expanded", String(!nextCollapsed));
    collapse.textContent = nextCollapsed ? "⌄" : "⌃";
    collapse.setAttribute("aria-label", nextCollapsed ? `展開${title.textContent}` : `收合${title.textContent}`);
    collapse.title = collapse.getAttribute("aria-label")!;
    container.dataset.planloopCollapsed = String(nextCollapsed);
  };

  collapse.addEventListener("click", () => {
    const nextCollapsed = !content.hidden;
    updateCollapse(nextCollapsed);
    callbacks.onCollapseChange(location, nextCollapsed);
  });

  for (const action of validActions) {
    const group = document.createElement("div");
    group.className = "planloop-quick-action-group";
    group.dataset.quickActionId = action.id;
    group.draggable = true;

    const label = document.createElement("button");
    label.type = "button";
    label.className = "planloop-quick-action-main";
    label.dataset.quickActionId = action.id;
    label.dataset.quickActionMain = "true";
    label.dataset.quickActionLabel = "true";
    updateActionLabelElement(label, action);

    const closeEditor = (editor: HTMLElement): void => {
      editor.replaceWith(label);
      delete group.dataset.editing;
    };
    label.addEventListener("click", event => {
      event.stopPropagation();
      if (group.dataset.editing === "true") return;
      group.dataset.editing = "true";
      const currentAction = callbacks.getAction(action.id) ?? action;
      const editor = createInlineEditor(
        document,
        currentAction,
        async patch => {
          const saved = await callbacks.onEditAction(action.id, patch);
          if (saved) {
            updateActionLabelElement(label, { ...action, ...patch });
            callbacks.onActionUpdated(action.id, patch);
          }
          return saved;
        },
        () => closeEditor(editor),
      );
      label.replaceWith(editor);
    });

    const fillButton = createModeButton(
      document,
      action,
      "fill",
      streaming,
      callbacks.getAction,
      callbacks.onBeforeInteraction,
      callbacks.onCommand,
      callbacks.consumeSelection,
    );
    const sendButton = createModeButton(
      document,
      action,
      "send",
      streaming,
      callbacks.getAction,
      callbacks.onBeforeInteraction,
      callbacks.onCommand,
      callbacks.consumeSelection,
    );
    group.append(fillButton, label, sendButton);
    content.append(group);
  }

  let draggingId: string | null = null;
  let dragOrderBefore: string[] | null = null;
  const groupForTarget = (target: EventTarget | null): HTMLElement | null => {
    if (!(target instanceof Element)) return null;
    const candidate = target.closest<HTMLElement>(".planloop-quick-action-group");
    return candidate && candidate.parentElement === content ? candidate : null;
  };
  const readOrder = (): string[] => [...content.querySelectorAll<HTMLElement>(":scope > .planloop-quick-action-group")]
    .map(element => element.dataset.quickActionId)
    .filter((id): id is string => Boolean(id));

  content.addEventListener("dragstart", event => {
    const groupTarget = groupForTarget(event.target);
    if (!groupTarget || groupTarget.dataset.editing === "true") {
      event.preventDefault();
      return;
    }
    if (event.target instanceof Element && event.target !== groupTarget && event.target.closest("input, textarea")) {
      event.preventDefault();
      return;
    }
    draggingId = groupTarget.dataset.quickActionId ?? null;
    dragOrderBefore = readOrder();
    groupTarget.classList.add("is-dragging");
    if (typeof DragEvent !== "undefined" && event instanceof DragEvent && event.dataTransfer) event.dataTransfer.effectAllowed = "move";
  });
  content.addEventListener("dragover", event => {
    if (!draggingId || !groupForTarget(event.target)) return;
    event.preventDefault();
  });
  content.addEventListener("drop", event => {
    const targetGroup = groupForTarget(event.target);
    if (!draggingId || !targetGroup || targetGroup.dataset.quickActionId === draggingId) return;
    event.preventDefault();
    const sourceGroup = [...content.querySelectorAll<HTMLElement>(":scope > .planloop-quick-action-group")]
      .find(group => group.dataset.quickActionId === draggingId);
    if (!sourceGroup) return;
    const targetRect = targetGroup.getBoundingClientRect();
    const clientX = "clientX" in event && typeof event.clientX === "number" ? event.clientX : 0;
    const placeAfter = clientX > targetRect.left + targetRect.width / 2;
    sourceGroup.remove();
    if (placeAfter) targetGroup.after(sourceGroup);
    else targetGroup.before(sourceGroup);
    const nextOrder = readOrder();
    void callbacks.onReorder(nextOrder).then(saved => {
      if (saved) callbacks.onOrderUpdated(nextOrder);
      else if (dragOrderBefore) callbacks.onOrderUpdated(dragOrderBefore);
    });
  });
  content.addEventListener("dragend", event => {
    const groupTarget = groupForTarget(event.target);
    groupTarget?.classList.remove("is-dragging");
    draggingId = null;
    dragOrderBefore = null;
  });

  header.append(title, collapse);
  container.append(header, content);
  updateCollapse(collapsed);
  if (placement === "before") anchor.before(container);
  else anchor.after(container);
  return container;
}

function assistantMessageFromTarget(target: EventTarget | null, root: HTMLElement): HTMLElement | null {
  if (!(target instanceof Element)) return null;
  const message = target.closest<HTMLElement>(`${SELECTORS.message}[data-message-author-role='assistant']`);
  return message && root.contains(message) ? message : null;
}

export function isRectInViewport(rect: Pick<DOMRect, "top" | "right" | "bottom" | "left">, viewportWidth: number, viewportHeight: number): boolean {
  return rect.right > 0 && rect.left < viewportWidth && rect.bottom > 0 && rect.top < viewportHeight;
}

export function isMessageOccluded(message: HTMLElement, anchorX: number, anchorY: number, document: Document): boolean {
  const hitChain = document.elementsFromPoint?.(anchorX, anchorY) ?? [];
  const meaningfulHit = hitChain.find(element => !element.closest?.("[data-planloop-owned], [data-planloop-pin-control]"));
  return Boolean(meaningfulHit && meaningfulHit !== message && !message.contains(meaningfulHit));
}

export function isPinEligible(message: HTMLElement, document: Document): boolean {
  const view = document.defaultView;
  if (!view || !message.isConnected || message.dataset.messageAuthorRole !== "assistant" || !message.dataset.messageId?.trim()) return false;
  const style = view.getComputedStyle(message);
  if (style.display === "none" || style.visibility === "hidden" || style.pointerEvents === "none") return false;
  const rect = message.getBoundingClientRect();
  if (!isRectInViewport(rect, view.innerWidth, view.innerHeight)) return false;
  const anchorX = Math.max(1, Math.min(view.innerWidth - 1, rect.right - 44));
  const anchorY = Math.max(1, Math.min(view.innerHeight - 1, rect.top + 8));
  return !isMessageOccluded(message, anchorX, anchorY, document);
}

export function createQuickActionUi(
  document: Document,
  root: HTMLElement,
  latestAssistant: HTMLElement | null,
  actions: readonly QuickAction[],
  collapseState: { reply: boolean; composer: boolean },
  streaming: boolean,
  callbacks: QuickActionUiCallbacks,
): QuickActionUiHandle {
  const actionState = new Map(actions.map(action => [action.id, { ...action }]));
  let actionOrder = actions.map(action => action.id);
  let pendingSelection: ComposerSelection | null = null;
  const rememberSelection = (): void => {
    const selection = captureComposerSelection(document);
    if (selection) pendingSelection = selection;
  };
  const consumeSelection = (): ComposerSelection | null => {
    const selection = pendingSelection;
    pendingSelection = null;
    return selection;
  };
  let replyToolbar: HTMLElement | null = null;
  let composerToolbar: HTMLElement | null = null;
  let pinVisibilityObserver: MutationObserver | null = null;
  let pinRecalculateRaf: number | null = null;
  const orderedActions = (): QuickAction[] => actionOrder
    .map(actionId => actionState.get(actionId))
    .filter((action): action is QuickAction => Boolean(action));

  const syncActionDefinition = (actionId: string): void => {
    const action = actionState.get(actionId);
    if (!action) return;
    for (const toolbar of [replyToolbar, composerToolbar]) {
      if (!toolbar) continue;
      for (const label of toolbar.querySelectorAll<HTMLElement>("[data-quick-action-label='true']")) {
        if (label.dataset.quickActionId === actionId) updateActionLabelElement(label, action);
      }
      for (const button of toolbar.querySelectorAll<HTMLButtonElement>("[data-quick-action-mode]")) {
        if (button.dataset.quickActionId !== actionId) continue;
        button.setAttribute("aria-label", `${action.label}：${button.dataset.quickActionMode === "send" ? modeLabel("send") : modeLabel("fill")}`);
      }
    }
  };

  const syncActionOrder = (): void => {
    for (const toolbar of [replyToolbar, composerToolbar]) {
      const content = toolbar?.querySelector<HTMLElement>("[data-planloop-quick-actions-content]");
      if (!content) continue;
      const groups = new Map(
        [...content.querySelectorAll<HTMLElement>(":scope > .planloop-quick-action-group")]
          .map(group => [group.dataset.quickActionId, group] as const),
      );
      for (const actionId of actionOrder) {
        const group = groups.get(actionId);
        if (group) content.append(group);
      }
    }
  };

  const toolbarCallbacks: ToolbarCallbacks = {
    getAction: actionId => actionState.get(actionId),
    onBeforeInteraction: rememberSelection,
    consumeSelection,
    onCommand: callbacks.onCommand,
    onEditAction: callbacks.onEditAction,
    onReorder: callbacks.onReorder,
    onActionUpdated: (actionId, patch) => {
      const action = actionState.get(actionId);
      if (!action) return;
      actionState.set(actionId, { ...action, ...patch });
      syncActionDefinition(actionId);
    },
    onOrderUpdated: nextOrder => {
      actionOrder = [...nextOrder];
      syncActionOrder();
    },
    onCollapseChange: callbacks.onToolbarCollapseChange,
  };

  const syncActionMode = (actionId: string, clickMode: QuickActionClickMode): void => {
    for (const toolbar of [replyToolbar, composerToolbar]) {
      if (!toolbar) continue;
      for (const button of toolbar.querySelectorAll<HTMLButtonElement>("[data-quick-action-mode]")) {
        if (button.dataset.quickActionId !== actionId) continue;
        const active = button.dataset.quickActionMode === clickMode;
        button.setAttribute("aria-pressed", String(active));
        button.classList.toggle("is-active", active);
      }
    }
  };

  replyToolbar = latestAssistant
    ? createToolbar(
      document,
      latestAssistant,
      "after",
      "reply",
      orderedActions(),
      collapseState.reply,
      streaming,
      toolbarCallbacks,
    )
    : null;

  const composer = activeComposer(document);
  const composerAnchor = composer?.closest("form") ?? composer;
  composerToolbar = composerAnchor
    ? createToolbar(
      document,
      composerAnchor,
      "before",
      "composer",
      orderedActions(),
      collapseState.composer,
      streaming,
      toolbarCallbacks,
    )
    : null;

  const pin = document.createElement("button");
  pin.type = "button";
  pin.dataset.planloopOwned = "quick-actions";
  pin.dataset.planloopPinControl = "true";
  pin.hidden = true;
  pin.className = "planloop-pin-control";
  pin.setAttribute("aria-label", "釘選回覆");
  document.body.append(pin);

  let activeMessage: HTMLElement | null = null;
  let hidden = false;
  const isInsidePin = (target: EventTarget | null): boolean => target instanceof Node && (target === pin || pin.contains(target));

  const hidePin = (): void => {
    activeMessage = null;
    pin.hidden = true;
    hidden = true;
  };

  const recalculatePin = (): void => {
    if (pinRecalculateRaf !== null) return;
    const view = document.defaultView;
    const callback = (() => {
      pinRecalculateRaf = null;
      if (!activeMessage || !callbacks.canPin(activeMessage) || !isPinEligible(activeMessage, document)) {
        hidePin();
        return;
      }
      const rect = activeMessage.getBoundingClientRect();
      pin.disabled = false;
      pin.style.left = `${Math.max(8, Math.min((document.defaultView?.innerWidth ?? window.innerWidth) - 100, rect.right - 88))}px`;
      pin.style.top = `${Math.max(8, rect.top + 8)}px`;
      pin.hidden = false;
      hidden = false;
    }) as FrameRequestCallback;
    pinRecalculateRaf = view ? view.requestAnimationFrame(callback) : window.setTimeout(callback, 0);
  };

  const handle: QuickActionUiHandle = {
    syncActionMode,
    dispose: () => {
      replyToolbar?.remove();
      composerToolbar?.remove();
      pin.remove();
      root.removeEventListener("pointerover", onPointerOver, true);
      root.removeEventListener("pointerout", onPointerOut, true);
      root.removeEventListener("focusin", onFocusIn, true);
      root.removeEventListener("focusout", onFocusOut, true);
      window.removeEventListener("scroll", onScroll, true);
      window.removeEventListener("resize", onResize, true);
      pinVisibilityObserver?.disconnect();
      pinVisibilityObserver = null;
      if (pinRecalculateRaf !== null) {
        (document.defaultView?.cancelAnimationFrame ?? window.clearTimeout)(pinRecalculateRaf);
        pinRecalculateRaf = null;
      }
      activeMessage = null;
      hidden = true;
    },
  };

  const updatePin = (message: HTMLElement): void => {
    if (!callbacks.canPin(message) || !isPinEligible(message, document)) {
      hidePin();
      return;
    }
    activeMessage = message;
    const id = message.dataset.messageId?.trim();
    pin.disabled = false;
    pin.textContent = id && callbacks.isPinned(message) ? "取消釘選" : "釘選";
    pin.title = id ? (callbacks.isPinned(message) ? "取消釘選此回覆" : "釘選此回覆") : "此回覆沒有穩定 ID，無法釘選";
    recalculatePin();
  };

  const onPointerOver = (event: PointerEvent): void => {
    const message = assistantMessageFromTarget(event.target, root);
    if (message) updatePin(message);
    else hidePin();
  };
  const onPointerOut = (event: PointerEvent): void => {
    const message = assistantMessageFromTarget(event.target, root);
    const nextTarget = event.relatedTarget;
    if (message && !(nextTarget instanceof Node && message.contains(nextTarget)) && !isInsidePin(nextTarget)) hidePin();
  };
  const onFocusIn = (event: FocusEvent): void => {
    const message = assistantMessageFromTarget(event.target, root);
    if (message) updatePin(message);
    else hidePin();
  };
  const onFocusOut = (event: FocusEvent): void => {
    const message = assistantMessageFromTarget(event.target, root);
    const nextTarget = event.relatedTarget;
    if (message && !(nextTarget instanceof Node && message.contains(nextTarget)) && !isInsidePin(nextTarget)) hidePin();
  };
  const onScroll = (): void => {
    if (activeMessage && !hidden) recalculatePin();
  };
  const onResize = (): void => {
    if (activeMessage && !hidden) recalculatePin();
  };

  root.addEventListener("pointerover", onPointerOver, true);
  root.addEventListener("pointerout", onPointerOut, true);
  root.addEventListener("focusin", onFocusIn, true);
  root.addEventListener("focusout", onFocusOut, true);
  window.addEventListener("scroll", onScroll, true);
  window.addEventListener("resize", onResize, true);
  const overlaySelector = "aside, [role='dialog'], [aria-modal='true'], [aria-label*='activity' i], [aria-label*='活動'], [aria-label*='files' i], [aria-label*='檔案']";
  const Observer = document.defaultView?.MutationObserver
    ?? (typeof MutationObserver !== "undefined" ? MutationObserver : undefined);
  if (Observer && document.body) {
    pinVisibilityObserver = new Observer(records => {
      if (records.some(record => [...record.addedNodes, ...record.removedNodes].some(node => node instanceof Element && (node.matches(overlaySelector) || Boolean(node.querySelector(overlaySelector)))))) recalculatePin();
    });
    pinVisibilityObserver.observe(document.body, { childList: true, subtree: true });
  }
  pin.addEventListener("click", () => {
    if (activeMessage && !pin.disabled) callbacks.onTogglePin(activeMessage);
  });

  return handle;
}
