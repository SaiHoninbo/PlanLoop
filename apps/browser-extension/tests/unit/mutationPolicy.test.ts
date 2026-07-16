import { JSDOM } from "jsdom";
import { describe, expect, it } from "vitest";
import { shouldProcessStreamingMutation } from "../../src/content/chatgpt/mutationPolicy.js";

function mutation(target: Node, type: MutationRecord["type"]): MutationRecord {
  return { target, type, addedNodes: [], removedNodes: [], attributeName: null, attributeNamespace: null, nextSibling: null, previousSibling: null } as MutationRecord;
}

describe("streaming mutation policy", () => {
  it("ignores text mutations inside an actively streaming message", () => {
    const document = new JSDOM('<main><article data-message-author-role="assistant" data-message-streaming="true"><span>token</span></article></main>').window.document;
    const text = document.querySelector("span")!.firstChild!;

    expect(shouldProcessStreamingMutation(mutation(text, "characterData"), true)).toBe(false);
    expect(shouldProcessStreamingMutation(mutation(text.parentElement!, "childList"), true)).toBe(false);
  });

  it("keeps the final mutation when streaming ends in the same observer batch", () => {
    const document = new JSDOM('<main><article data-message-author-role="assistant"><span>final</span></article></main>').window.document;
    const message = document.querySelector("article")!;
    const attributeRecord = mutation(message, "attributes");
    attributeRecord.attributeName = "data-message-streaming";

    expect(shouldProcessStreamingMutation(attributeRecord, true)).toBe(true);
  });

  it("does not filter settled messages or opt-out mode", () => {
    const document = new JSDOM('<main><article data-message-author-role="assistant"><span>settled</span></article></main>').window.document;
    const text = document.querySelector("span")!.firstChild!;

    expect(shouldProcessStreamingMutation(mutation(text, "characterData"), true)).toBe(true);
    expect(shouldProcessStreamingMutation(mutation(text, "characterData"), false)).toBe(true);
  });
});
