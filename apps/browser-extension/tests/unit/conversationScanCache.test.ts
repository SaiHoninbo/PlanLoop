import { describe, expect, it } from "vitest";
import { JSDOM } from "jsdom";
import { ConversationScanCache, streamingSignature } from "../../src/content/chatgpt/conversationScanCache.js";

function messages(dom: JSDOM): HTMLElement[] {
  return [...dom.window.document.querySelectorAll<HTMLElement>("[data-message-id]")];
}

describe("conversation scan cache", () => {
  it("reuses the index for text-only changes", () => {
    const dom = new JSDOM(`<main><article data-message-id="m1">one</article><article data-message-id="m2">two</article></main>`);
    const root = dom.window.document.querySelector("main") as HTMLElement;
    const elements = messages(dom);
    const cache = new ConversationScanCache();
    const first = cache.get(root, elements);
    const version = cache.getEntry()?.structureVersion;
    elements[0]!.textContent = "updated";
    const second = cache.get(root);
    expect(second).toBe(first);
    expect(cache.getEntry()?.structureVersion).toBe(version);
  });

  it("invalidates when the message list or identifier changes", () => {
    const dom = new JSDOM(`<main><article data-message-id="m1">one</article></main>`);
    const root = dom.window.document.querySelector("main") as HTMLElement;
    const cache = new ConversationScanCache();
    cache.get(root, messages(dom));
    const version = cache.getEntry()?.structureVersion ?? 0;
    const next = dom.window.document.createElement("article");
    next.dataset.messageId = "m2";
    root.append(next);
    cache.get(root, messages(dom));
    expect(cache.getEntry()?.structureVersion).toBe(version + 1);
    next.dataset.messageId = "m3";
    cache.get(root, messages(dom));
    expect(cache.getEntry()?.structureVersion).toBe(version + 2);
  });

  it("tracks streaming as derived state", () => {
    const dom = new JSDOM(`<main><article data-message-id="m1" data-message-streaming="true"></article><article data-message-id="m2"></article></main>`);
    expect(streamingSignature(messages(dom))).toBe("10");
  });

  it("uses the stable-structure fast path after warm-up", () => {
    const dom = new JSDOM(`<main><article data-message-id="m1">one</article></main>`);
    const root = dom.window.document.querySelector("main") as HTMLElement;
    const elements = messages(dom);
    const cache = new ConversationScanCache();
    const first = cache.get(root, elements, { assumeCurrentStructure: true });
    cache.get(root, elements, { assumeCurrentStructure: true });
    cache.get(root, elements, { assumeCurrentStructure: true });
    const entry = cache.getEntry();
    expect(entry?.structureStableChecks).toBe(2);
    expect(cache.get(root, [], { assumeCurrentStructure: true })).toBe(first);
  });
});
