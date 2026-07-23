import { SELECTORS } from "./selectorContract.js";

const EXTENSION_OWNED_SELECTOR = "[data-planloop-owned], [data-planloop-companion-marker]";
const PREVIEW_MEDIA_SELECTOR = "img, video, audio, canvas, [aria-label*='圖片'], [data-testid*='file']";

function mutationTargetElement(record: MutationRecord): Element | null {
  return record.target.nodeType === 1
    ? record.target as Element
    : record.target.parentElement;
}

function isExtensionOwned(node: Element | null): boolean {
  return Boolean(node?.closest?.(EXTENSION_OWNED_SELECTOR));
}

function containsPreviewContent(node: Node): boolean {
  const element = node.nodeType === 1 ? node as Element : node.parentElement;
  if (isExtensionOwned(element)) return false;
  if (node.textContent?.replace(/\s+/g, " ").trim()) return true;
  if (node.nodeType !== 1) return false;
  return (node as Element).matches(PREVIEW_MEDIA_SELECTOR)
    || Boolean((node as Element).querySelector(PREVIEW_MEDIA_SELECTOR));
}

function containsConversationBoundary(node: Node): boolean {
  if (node.nodeType !== 1) return false;
  const element = node as Element;
  return element.matches(`main, ${SELECTORS.message}`) || Boolean(
    element.querySelector(`main, ${SELECTORS.message}`),
  );
}

export function shouldRefreshNavigationForMutation(record: MutationRecord): boolean {
  const target = mutationTargetElement(record);
  if (isExtensionOwned(target)) return false;

  if (record.type === "attributes") {
    return Boolean(
      target?.closest(SELECTORS.message)
      && (record.attributeName === "data-message-id" || record.attributeName === "data-message-streaming"),
    );
  }

  if (target?.closest(SELECTORS.message)) {
    if (record.type === "characterData") return true;
    return [...record.addedNodes, ...record.removedNodes].some(containsPreviewContent);
  }
  return [...record.addedNodes, ...record.removedNodes].some(containsConversationBoundary);
}

export function shouldProcessStreamingMutation(record: MutationRecord, skipWhileStreaming: boolean): boolean {
  if (!skipWhileStreaming || (record.type !== "childList" && record.type !== "characterData")) return true;
  const target = mutationTargetElement(record);
  const message = target?.closest<HTMLElement>(SELECTORS.message);
  return message?.getAttribute("data-message-streaming") !== "true";
}
