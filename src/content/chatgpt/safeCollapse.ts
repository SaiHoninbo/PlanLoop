import type { IndexedMessage } from "../../shared/chatgptTypes.js";
import { createRestoreControl, type RestoreControl } from "./restoreControl.js";

export const COLLAPSED_ATTRIBUTE = "data-planloop-companion-collapsed-v1";

export type NavigationRevealResult = "REVEALED" | "NOT_FOUND" | "NOT_COLLAPSED";

export interface CollapseSession {
  collapsed: IndexedMessage[];
  controls: RestoreControl[];
  collapseDurationMs: number;
  restoreDurationMs: number;
  restore(): void;
  revealMessageForNavigation(messageId: string): NavigationRevealResult;
  dispose(): void;
}

export function collapseMessages(document: Document, messages: readonly IndexedMessage[], onRestored?: () => void): CollapseSession | null {
  const collapseStart = performance.now();
  if (messages.length === 0) {
    return {
      collapsed: [],
      controls: [],
      collapseDurationMs: performance.now() - collapseStart,
      restoreDurationMs: 0,
      restore: () => onRestored?.(),
      revealMessageForNavigation: () => "NOT_FOUND",
      dispose: () => undefined,
    };
  }

  let restored = false;
  const controls: RestoreControl[] = [];
  const revealTimers = new Map<string, number>();
  let result: CollapseSession;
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
    for (const control of controls) control.destroy();
    if (anchor && before !== undefined) window.scrollBy(0, anchor.getBoundingClientRect().top - before);
    result.restoreDurationMs = performance.now() - restoreStart;
    onRestored?.();
  };

  const dispose = () => {
    if (restored) return;
    restored = true;
    clearRevealTimers();
    for (const control of controls) control.destroy();
  };

  const revealMessageForNavigation = (messageId: string): NavigationRevealResult => {
    if (restored || !messageId.trim()) return "NOT_FOUND";
    const message = messages.find(candidate => candidate.id === messageId);
    if (!message) return "NOT_FOUND";
    if (message.element.getAttribute(COLLAPSED_ATTRIBUTE) !== "true") return "NOT_COLLAPSED";

    const existingTimer = revealTimers.get(messageId);
    if (existingTimer !== undefined) window.clearTimeout(existingTimer);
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
    }, 2500);
    revealTimers.set(messageId, timer);
    return "REVEALED";
  };

  const control = createRestoreControl(document, messages.length, restore);
  if (!control) return null;
  controls.push(control);
  const active = document.activeElement;
  const activeInside = Boolean(active && messages.some(message => message.element.contains(active)));
  const focus = activeInside ? control.button : null;
  if (activeInside && !focus) {
    control.destroy();
    return null;
  }
  focus?.focus();
  const anchor = messages.at(-1)?.element.nextElementSibling as HTMLElement | null;
  const before = anchor?.getBoundingClientRect().top;
  for (const message of messages) {
    message.element.setAttribute(COLLAPSED_ATTRIBUTE, "true");
    message.collapsed = true;
  }
  if (anchor && before !== undefined) window.scrollBy(0, anchor.getBoundingClientRect().top - before);
  result = {
    collapsed: [...messages],
    controls,
    collapseDurationMs: performance.now() - collapseStart,
    restoreDurationMs: 0,
    restore,
    revealMessageForNavigation,
    dispose,
  };
  return result;
}
