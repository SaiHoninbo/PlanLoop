import { JSDOM } from "jsdom";
import { describe, expect, it } from "vitest";
import {
  shouldProcessStreamingMutation,
  shouldRefreshNavigationForMutation,
} from "../../src/content/chatgpt/mutationPolicy.js";

function mutation(
  target: Node,
  type: MutationRecord["type"],
  patch: Partial<MutationRecord> = {},
): MutationRecord {
  return {
    target,
    type,
    addedNodes: [],
    removedNodes: [],
    attributeName: null,
    attributeNamespace: null,
    nextSibling: null,
    previousSibling: null,
    ...patch,
  } as MutationRecord;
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

  it("refreshes navigation previews even while collapse scanning skips streaming text", () => {
    const document = new JSDOM('<main><article data-message-author-role="assistant" data-message-streaming="true"><span>token</span></article></main>').window.document;
    const message = document.querySelector("article")!;
    const text = document.querySelector("span")!.firstChild!;
    const addedText = document.createElement("span");
    addedText.textContent = "new token";

    expect(shouldProcessStreamingMutation(mutation(text, "characterData"), true)).toBe(false);
    expect(shouldRefreshNavigationForMutation(mutation(text, "characterData"))).toBe(true);
    expect(shouldRefreshNavigationForMutation(mutation(message, "childList", {
      addedNodes: [addedText] as unknown as NodeList,
    }))).toBe(true);
  });

  it("ignores extension-owned UI mutations when refreshing navigation", () => {
    const document = new JSDOM('<main><article data-message-author-role="assistant"><span data-planloop-owned="true">status</span></article></main>').window.document;
    const text = document.querySelector("span")!.firstChild!;

    expect(shouldRefreshNavigationForMutation(mutation(text, "characterData"))).toBe(false);
  });
});
