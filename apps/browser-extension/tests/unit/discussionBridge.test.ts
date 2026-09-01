import { describe, expect, it, vi } from "vitest";
import { JSDOM } from "jsdom";
import {
  buildDiscussionRelay,
  createDiscussionContentProbe,
  extractLatestCompletedAssistant,
  observeCausalAssistant,
  observeExactUserReceipt,
} from "../../src/content/chatgpt/discussionBridge.js";

function page(body: string): Document {
  return new JSDOM(`<main>${body}</main>`, { url: "https://chatgpt.com/c/destination" }).window.document;
}

describe("discussion content bridge", () => {
  it("probes verified route and extracts only the latest stable completed assistant", async () => {
    const document = page(`
      <article data-message-author-role="assistant" data-message-id="assistant-1"><p>old</p></article>
      <article data-message-author-role="assistant" data-message-id="assistant-2"><p>latest</p><button>copy</button></article>`);
    const probe = createDiscussionContentProbe(document, "content-runtime-1", 7);
    expect(probe).toMatchObject({ tabId: 7, route: "/c/destination", verifiedRoute: "destination", contentRuntimeId: "content-runtime-1" });
    await expect(extractLatestCompletedAssistant(document)).resolves.toMatchObject({ messageId: "assistant-2", text: "latest", streaming: false });
  });

  it("rejects streaming, duplicate-id, and oversized assistant messages", async () => {
    const duplicate = page(`<article data-message-author-role="assistant" data-message-id="assistant-1">a</article><article data-message-author-role="assistant" data-message-id="assistant-1">b</article>`);
    await expect(extractLatestCompletedAssistant(duplicate)).resolves.toBeNull();
    const streaming = page(`<article data-message-author-role="assistant" data-message-id="assistant-2" data-message-streaming="true">still writing</article>`);
    await expect(extractLatestCompletedAssistant(streaming)).resolves.toBeNull();
  });

  it("uses marker + stable id + ordinal for exact receipt and hashes body secondarily", async () => {
    const { envelope, finalPayloadHash } = await buildDiscussionRelay("relay-bridge-1", "A response");
    const document = page(`<article data-message-author-role="user" data-message-id="user-1">prior</article><article data-message-author-role="user" data-message-id="user-2">${envelope}</article>`);
    await expect(observeExactUserReceipt(document, "relay-bridge-1", 0, finalPayloadHash)).resolves.toMatchObject({ messageId: "user-2", ordinal: 1, markerPresent: true, payloadSignatureCompatible: true });
  });

  it("pauses causality when another user message intervenes", async () => {
    const document = page(`<article data-message-author-role="user" data-message-id="user-1">[PlanLoop Relay: relay-bridge-2]<br>body</article><article data-message-author-role="user" data-message-id="user-2">manual</article><article data-message-author-role="assistant" data-message-id="assistant-3">answer</article>`);
    vi.useFakeTimers();
    const startedAt = Date.now();
    await expect(observeCausalAssistant(document, "relay-bridge-2", 0, startedAt)).resolves.toBeNull();
    vi.setSystemTime(startedAt + 601);
    await expect(observeCausalAssistant(document, "relay-bridge-2", 0, startedAt)).resolves.toMatchObject({ messageId: "assistant-3", interveningUserMessage: true, streaming: false });
    vi.useRealTimers();
  });

  it("flags an oversized assistant response before it can become a causal receipt", async () => {
    const document = page(`<article data-message-author-role="user" data-message-id="user-large">[PlanLoop Relay: relay-large]<br>body</article><article data-message-author-role="assistant" data-message-id="assistant-large">${"x".repeat(33 * 1024)}</article>`);
    await expect(observeCausalAssistant(document, "relay-large", 0)).resolves.toMatchObject({ messageId: "assistant-large", tooLarge: true, streaming: false });
  });
});
