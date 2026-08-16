import { buildMessageIndex, type MessageIndexResult } from "./messageIndex.js";
import type { IndexedMessage } from "../../shared/chatgptTypes.js";

export interface ConversationScanCacheEntry {
  root: HTMLElement;
  elements: HTMLElement[];
  messageIds: string[];
  index: MessageIndexResult;
  idMap: Map<string, IndexedMessage>;
  streamingSignature: string;
  structureVersion: number;
  structureStableChecks: number;
}

function defaultElements(root: HTMLElement): HTMLElement[] {
  const seen = new Set<HTMLElement>();
  for (const element of root.querySelectorAll<HTMLElement>("[data-message-author-role], [data-message-id]")) {
    if (!seen.has(element)) seen.add(element);
  }
  return [...seen];
}

export class ConversationScanCache {
  private entry: ConversationScanCacheEntry | null = null;

  get(
    root: HTMLElement,
    elements: readonly HTMLElement[] = defaultElements(root),
    options: { assumeCurrentStructure?: boolean } = {},
  ): MessageIndexResult {
    const current = this.entry;
    const canAssumeStable = current?.root === root
      && options.assumeCurrentStructure === true
      && current.structureStableChecks >= 2;
    if (canAssumeStable && current) {
      if (current.streamingSignature === "") current.streamingSignature = streamingSignature(elements);
      return current.index;
    }
    const messageIds = elements.map(element => element.dataset.messageId ?? "");
    const sameStructure = current?.root === root
      && current.elements.length === elements.length
      && current.elements.every((element, index) => element === elements[index])
      && current.messageIds.every((messageId, index) => messageId === messageIds[index]);
    if (sameStructure && current) {
      if (current.structureStableChecks < 2) current.structureStableChecks += 1;
      current.streamingSignature = streamingSignature(elements);
      return current.index;
    }

    const index = buildMessageIndex(elements);
    const idMap = new Map<string, IndexedMessage>();
    if (index.ok) for (const message of index.messages) idMap.set(message.id, message);
    this.entry = {
      root,
      elements: [...elements],
      messageIds,
      index,
      idMap,
      streamingSignature: streamingSignature(elements),
      structureVersion: (current?.structureVersion ?? 0) + 1,
      structureStableChecks: 0,
    };
    return index;
  }

  getEntry(): ConversationScanCacheEntry | null {
    return this.entry;
  }

  invalidateAll(): void {
    this.entry = null;
  }

  invalidateDerived(): void {
    if (!this.entry) return;
    this.entry.streamingSignature = "";
  }
}

export function streamingSignature(elements: readonly HTMLElement[]): string {
  return elements.map(element => element.dataset.messageStreaming === "true" ? "1" : "0").join("");
}
