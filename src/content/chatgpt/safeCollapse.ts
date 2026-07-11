import type { IndexedMessage } from "../../shared/chatgptTypes.js";
import { createRestoreControl, type RestoreControl } from "./restoreControl.js";

export const COLLAPSED_ATTRIBUTE = "data-planloop-companion-collapsed-v1";

export interface CollapseSession {
  collapsed: IndexedMessage[];
  controls: RestoreControl[];
  collapseDurationMs: number;
  restoreDurationMs: number;
  restore(): void;
}

export function collapseMessages(document: Document, messages: readonly IndexedMessage[], onRestored?: () => void): CollapseSession | null {
  const collapseStart = performance.now();
  if (messages.length === 0) {
    return { collapsed: [], controls: [], collapseDurationMs: performance.now() - collapseStart, restoreDurationMs: 0, restore: () => onRestored?.() };
  }

  let restored = false;
  const controls: RestoreControl[] = [];
  let result: CollapseSession;
  const restore = () => {
    if (restored) return;
    const restoreStart = performance.now();
    restored = true;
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
  result = { collapsed: [...messages], controls, collapseDurationMs: performance.now() - collapseStart, restoreDurationMs: 0, restore };
  return result;
}
