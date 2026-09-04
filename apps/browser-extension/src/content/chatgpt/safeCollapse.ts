import type { IndexedMessage } from "../../shared/chatgptTypes.js";

export const COLLAPSED_ATTRIBUTE = "data-planloop-companion-collapsed-v1";

export type NavigationRevealResult = "REVEALED" | "NOT_FOUND" | "NOT_COLLAPSED";

export interface CollapseOptions {
  onRestored?: () => void;
  onCollapsedCountChanged?: (count: number) => void;
  focusTarget?: HTMLElement | null;
}

export interface CollapseSession {
  collapsed: IndexedMessage[];
  readonly collapsedCount: number;
  collapseDurationMs: number;
  restoreDurationMs: number;
  isActive(): boolean;
  restore(): void;
  revealMessageForNavigation(messageId: string): NavigationRevealResult;
  dispose(): void;
}

function canFocusTarget(document: Document, target: HTMLElement | null | undefined): target is HTMLElement {
  if (!target || target.ownerDocument !== document || !target.isConnected || !document.body?.contains(target)) return false;
  if (target.matches("button, input, select, textarea")) {
    return !(target as HTMLButtonElement | HTMLInputElement | HTMLSelectElement | HTMLTextAreaElement).disabled;
  }
  return target.getAttribute("aria-disabled") !== "true";
}

export function collapseMessages(
  document: Document,
  messages: readonly IndexedMessage[],
  options: CollapseOptions = {},
): CollapseSession | null {
  const collapseStart = performance.now();
  if (messages.length === 0) {
    let emptyRestored = false;
    return {
      collapsed: [],
      get collapsedCount() { return 0; },
      collapseDurationMs: performance.now() - collapseStart,
      restoreDurationMs: 0,
      isActive: () => !emptyRestored,
      restore: () => {
        if (emptyRestored) return;
        emptyRestored = true;
        options.onRestored?.();
      },
      revealMessageForNavigation: () => "NOT_FOUND",
      dispose: () => { emptyRestored = true; },
    };
  }

  let restored = false;
  let collapsedCount = messages.length;
  const revealTimers = new Map<string, number>();
  let result: CollapseSession;
  const notifyCount = (): void => options.onCollapsedCountChanged?.(collapsedCount);
  const clearRevealTimers = () => {
    for (const [id, timer] of revealTimers) {
      window.clearTimeout(timer);
      const message = messages.find(candidate => candidate.id === id);
      message?.element.removeAttribute(COLLAPSED_ATTRIBUTE);
      if (message) {
        message.element.setAttribute(COLLAPSED_ATTRIBUTE, "true");
        message.collapsed = true;
      }
    }
    revealTimers.clear();
    collapsedCount = messages.length;
    notifyCount();
  };
  const restore = () => {
    if (restored) return;
    const restoreStart = performance.now();
    restored = true;
    clearRevealTimers();
    const anchor = messages.at(-1)?.element.nextElementSibling as HTMLElement | null;
    const before = anchor?.getBoundingClientRect().top;
    for (const message of messages) {
      message.element.removeAttribute(COLLAPSED_ATTRIBUTE);
      message.collapsed = false;
    }
    collapsedCount = 0;
    notifyCount();
    if (anchor && before !== undefined) window.scrollBy(0, anchor.getBoundingClientRect().top - before);
    result.restoreDurationMs = performance.now() - restoreStart;
    options.onRestored?.();
  };

  const dispose = () => {
    if (restored) return;
    restored = true;
    clearRevealTimers();
    collapsedCount = 0;
    notifyCount();
  };

  const revealMessageForNavigation = (messageId: string): NavigationRevealResult => {
    if (restored || !messageId.trim()) return "NOT_FOUND";
    const message = messages.find(candidate => candidate.id === messageId);
    if (!message) return "NOT_FOUND";
    if (message.element.getAttribute(COLLAPSED_ATTRIBUTE) !== "true") return "NOT_COLLAPSED";

    const existingTimer = revealTimers.get(messageId);
    if (existingTimer !== undefined) window.clearTimeout(existingTimer);
    if (existingTimer === undefined) {
      collapsedCount = Math.max(0, collapsedCount - 1);
      notifyCount();
    }
    message.element.removeAttribute(COLLAPSED_ATTRIBUTE);
    message.collapsed = false;
    message.element.scrollIntoView?.({
      behavior: window.matchMedia?.("(prefers-reduced-motion: reduce)").matches ? "auto" : "smooth",
      block: "center",
    });
    const timer = window.setTimeout(() => {
      revealTimers.delete(messageId);
      if (restored) return;
      message.element.setAttribute(COLLAPSED_ATTRIBUTE, "true");
      message.collapsed = true;
      collapsedCount = Math.min(messages.length, collapsedCount + 1);
      notifyCount();
    }, 2500);
    revealTimers.set(messageId, timer);
    return "REVEALED";
  };

  const active = document.activeElement;
  const activeInside = Boolean(active && messages.some(message => message.element.contains(active)));
  if (activeInside) {
    const focus = options.focusTarget;
    if (!canFocusTarget(document, focus)) return null;
    try {
      focus.focus();
    } catch {
      return null;
    }
    if (document.activeElement !== focus && !focus.contains(document.activeElement)) return null;
  }
  const anchor = messages.at(-1)?.element.nextElementSibling as HTMLElement | null;
  const before = anchor?.getBoundingClientRect().top;
  for (const message of messages) {
    message.element.setAttribute(COLLAPSED_ATTRIBUTE, "true");
    message.collapsed = true;
  }
  if (anchor && before !== undefined) window.scrollBy(0, anchor.getBoundingClientRect().top - before);
  result = {
    collapsed: [...messages],
    get collapsedCount() { return collapsedCount; },
    collapseDurationMs: performance.now() - collapseStart,
    restoreDurationMs: 0,
    isActive: () => !restored,
    restore,
    revealMessageForNavigation,
    dispose,
  };
  return result;
}
