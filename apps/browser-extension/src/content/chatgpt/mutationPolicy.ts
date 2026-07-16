import { SELECTORS } from "./selectorContract.js";

export function shouldProcessStreamingMutation(record: MutationRecord, skipWhileStreaming: boolean): boolean {
  if (!skipWhileStreaming || (record.type !== "childList" && record.type !== "characterData")) return true;
  const target = record.target.nodeType === 1
    ? record.target as Element
    : record.target.parentElement;
  const message = target?.closest<HTMLElement>(SELECTORS.message);
  return message?.getAttribute("data-message-streaming") !== "true";
}
