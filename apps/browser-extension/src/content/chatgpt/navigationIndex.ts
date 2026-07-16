import type { ConversationNode } from "../../shared/navigationTypes.js";

export type { ConversationNode } from "../../shared/navigationTypes.js";

export interface ConversationNavigationIndex {
  nodes: ConversationNode[];
  elements: Map<string, HTMLElement>;
}

function previewFor(element: HTMLElement): string {
  const text = (element.textContent ?? "").replace(/\s+/g, " ").trim().slice(0, 300);
  if (text) return text;
  return element.querySelector("img, video, audio, canvas, [aria-label*='圖片'], [data-testid*='file']")
    ? "非文字訊息"
    : "訊息載入中…";
}

export function buildConversationNavigationIndex(elements: readonly HTMLElement[]): ConversationNavigationIndex {
  const counts = new Map<string, number>();
  for (const element of elements) {
    const id = element.dataset.messageId?.trim();
    if (id) counts.set(id, (counts.get(id) ?? 0) + 1);
  }

  const result: ConversationNavigationIndex = { nodes: [], elements: new Map() };
  for (const [ordinal, element] of elements.entries()) {
    const messageId = element.dataset.messageId?.trim();
    const stable = Boolean(messageId && counts.get(messageId) === 1);
    const nodeKey = stable ? messageId! : `ephemeral-${ordinal}`;
    const role = element.dataset.messageAuthorRole === "assistant" ? "assistant" : "user";
    const node: ConversationNode = {
      nodeKey,
      ...(stable ? { messageId } : {}),
      role,
      preview: previewFor(element),
      ordinal,
      identityQuality: stable ? "stable" : "ephemeral",
      canScroll: true,
      canPin: stable && role === "assistant",
      canNavigateAcrossConversation: stable,
    };
    result.nodes.push(node);
    result.elements.set(nodeKey, element);
  }
  return result;
}
