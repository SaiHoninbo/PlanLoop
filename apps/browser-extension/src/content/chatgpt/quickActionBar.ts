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

export type QuickActionCommandResult =
  | { status: "FILLED" }
  | { status: "SENT" }
  | {
      status: "BLOCKED";
      reason: "SELECTOR_UNHEALTHY" | "COMPOSER_UNAVAILABLE" | "STREAMING" | "SEND_UNAVAILABLE";
    };

export interface QuickActionUiHandle {
  dispose(): void;
}

export interface QuickActionUiCallbacks {
  onCommand(
    action: QuickAction,
    mode: QuickActionClickMode,
    selection: ComposerSelection | null,
  ): QuickActionCommandResult;
  onCommandFeedback?(result: QuickActionCommandResult): void;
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
  onCommandFeedback?(result: QuickActionCommandResult): void;
  onCollapseChange(location: QuickActionToolbarLocation, collapsed: boolean): void;
}

function enabledActions(actions: readonly QuickAction[]): QuickAction[] {
  return actions.filter(action => action.enabled && action.label.trim() && action.prompt.trim());
}

function isUsableComposer(composer: HTMLElement): boolean {
  if ("disabled" in composer && Boolean((composer as HTMLInputElement).disabled)) return false;
  const view = composer.ownerDocument.defaultView;
  if (!view) return true;
  const style = view.getComputedStyle(composer);
  return style.display !== "none" && style.visibility !== "hidden";
}

function activeComposer(document: Document): HTMLElement | null {
  const candidates = [...document.querySelectorAll<HTMLElement>(SELECTORS.composer)];
  return candidates.find(composer => composer === document.activeElement && isUsableComposer(composer))
    ?? candidates.find(isUsableComposer)
    ?? candidates.find(composer => !("disabled" in composer) || !Boolean((composer as HTMLInputElement).disabled))
    ?? null;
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
  const button = [...document.querySelectorAll<HTMLButtonElement>(
    "button[data-testid='send-button'], button[data-testid*='send'], button[aria-label*='Send' i], button[aria-label*='傳送'], button[aria-label*='送出'], button[title*='Send' i], button[title*='傳送'], button[title*='送出'], button[type='submit']",
  )].find(candidate =>
    !candidate.closest("[data-planloop-owned], [data-planloop-quick-actions='true']")
      && !candidate.disabled
      && candidate.getAttribute("aria-disabled") !== "true",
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
  onCommandFeedback?: (result: QuickActionCommandResult) => void,
): HTMLButtonElement {
  const button = document.createElement("button");
  button.type = "button";
  button.className = "planloop-quick-action-mode";
  button.dataset.quickActionId = action.id;
  button.dataset.quickActionMode = mode;
  button.textContent = mode === "send" ? "↵" : "➤";
  const onceLabel = `一次${modeLabel(mode)}`;
  button.setAttribute("aria-label", `${action.label}：${onceLabel}`);
  button.title = onceLabel;
  if (mode === "send" && streaming) {
    button.disabled = true;
    button.setAttribute("aria-label", `${action.label}：等待目前回答完成`);
    button.title = "等待目前回答完成";
    button.dataset.disabledReason = "streaming";
  }
  button.addEventListener("pointerdown", onBeforeInteraction);
  button.addEventListener("click", () => {
    if (button.disabled) return;
    const result = onCommand(getAction(action.id) ?? action, mode, consumeSelection());
    onCommandFeedback?.(result);
  });
  return button;
}

function updateActionLabelElement(element: HTMLElement, action: QuickAction): void {
  element.textContent = action.label;
  element.dataset.quickActionPrompt = action.prompt;
  element.title = "插入到游標；沒有游標時加到內容最後";
  element.setAttribute("aria-label", `${action.label}（插入到游標；沒有游標時加到內容最後）`);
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
    collapse.textContent = nextCollapsed ? "⌃" : "⌄";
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

    const label = document.createElement("button");
    label.type = "button";
    label.className = "planloop-quick-action-main";
    label.dataset.quickActionId = action.id;
    label.dataset.quickActionMain = "true";
    label.dataset.quickActionLabel = "true";
    updateActionLabelElement(label, action);

    label.addEventListener("pointerdown", callbacks.onBeforeInteraction);
    label.addEventListener("click", event => {
      event.stopPropagation();
      callbacks.onBeforeInteraction();
      const currentAction = callbacks.getAction(action.id) ?? action;
      const result = callbacks.onCommand(currentAction, "fill", callbacks.consumeSelection());
      callbacks.onCommandFeedback?.(result);
    });

    const sendButton = createModeButton(
      document,
      action,
      "send",
      streaming,
      callbacks.getAction,
      callbacks.onBeforeInteraction,
      callbacks.onCommand,
      callbacks.consumeSelection,
      callbacks.onCommandFeedback,
    );
    group.append(label, sendButton);
    content.append(group);
  }

  header.append(title);
  container.append(header, content, collapse);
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
  let composerToolbar: HTMLElement | null = null;
  let pinRecalculateRaf: number | null = null;

  const toolbarCallbacks: ToolbarCallbacks = {
    getAction: actionId => actions.find(action => action.id === actionId),
    onBeforeInteraction: rememberSelection,
    consumeSelection,
    onCommand: callbacks.onCommand,
    onCommandFeedback: callbacks.onCommandFeedback,
    onCollapseChange: callbacks.onToolbarCollapseChange,
  };

  const composer = activeComposer(document);
  const composerAnchor = composer?.closest("form") ?? composer;
  composerToolbar = composerAnchor
    ? createToolbar(
      document,
      composerAnchor,
      "before",
      "composer",
      actions,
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
  pin.setAttribute("aria-label", "收藏 GPT 回覆");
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
    dispose: () => {
      composerToolbar?.remove();
      pin.remove();
      root.removeEventListener("pointerover", onPointerOver, true);
      root.removeEventListener("pointerout", onPointerOut, true);
      root.removeEventListener("focusin", onFocusIn, true);
      root.removeEventListener("focusout", onFocusOut, true);
      window.removeEventListener("scroll", onScroll, true);
      window.removeEventListener("resize", onResize, true);
      document.removeEventListener("visibilitychange", onVisibilityChange, true);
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
    pin.textContent = id && callbacks.isPinned(message) ? "取消收藏" : "收藏";
    pin.title = id
      ? (callbacks.isPinned(message) ? "取消收藏此 GPT 回覆" : "收藏這則 GPT 回覆；之後可從 PlanLoop 面板查看")
      : "此回覆沒有穩定 ID，無法收藏";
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
  const onVisibilityChange = (): void => {
    if (document.hidden) hidePin();
  };

  root.addEventListener("pointerover", onPointerOver, true);
  root.addEventListener("pointerout", onPointerOut, true);
  root.addEventListener("focusin", onFocusIn, true);
  root.addEventListener("focusout", onFocusOut, true);
  window.addEventListener("scroll", onScroll, true);
  window.addEventListener("resize", onResize, true);
  document.addEventListener("visibilitychange", onVisibilityChange, true);
  pin.addEventListener("click", () => {
    if (activeMessage && !pin.disabled) callbacks.onTogglePin(activeMessage);
  });

  return handle;
}
