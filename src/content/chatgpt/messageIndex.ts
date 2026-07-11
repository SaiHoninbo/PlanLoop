import type { IndexedMessage } from "../../shared/chatgptTypes.js";

export const COLLAPSED_ATTRIBUTE = "data-planloop-companion-collapsed-v1";

export type MessageIndexResult =
  | { ok: true; messages: IndexedMessage[] }
  | { ok: false; reason: "MISSING_IDENTIFIER" | "DUPLICATE_IDENTIFIER" };

export function buildMessageIndex(elements: readonly HTMLElement[]): MessageIndexResult {
  const seen = new Set<string>();
  const messages: IndexedMessage[] = [];

  for (const [ordinal, element] of elements.entries()) {
    const id = element.dataset.messageId?.trim();
    if (!id) return { ok: false, reason: "MISSING_IDENTIFIER" };
    if (seen.has(id)) return { ok: false, reason: "DUPLICATE_IDENTIFIER" };
    seen.add(id);
    messages.push({
      id,
      element,
      ordinal,
      collapsed: element.getAttribute(COLLAPSED_ATTRIBUTE) === "true",
    });
  }

  return { ok: true, messages };
}

export function collapsibleMessages(messages: readonly IndexedMessage[], retained: number): IndexedMessage[] {
  const settled = messages.filter(message => message.element.dataset.messageStreaming !== "true");
  return settled.slice(0, Math.max(0, settled.length - Math.max(0, retained)));
}
