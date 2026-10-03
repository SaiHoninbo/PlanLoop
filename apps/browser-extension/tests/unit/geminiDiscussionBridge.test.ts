import { afterEach, describe, expect, it, vi } from "vitest";
import { JSDOM } from "jsdom";
import { createGeminiDiscussionBridge } from "../../src/content/gemini/discussionBridge.js";
import { buildRelayEnvelope, sha256Hex } from "../../src/shared/discussionProtocol.js";

function page(body: string, route = "/app/conversation_123456"): Document {
  const dom = new JSDOM(`<!doctype html><main>${body}</main>`, { url: `https://gemini.google.com${route}` });
  for (const element of [...dom.window.document.querySelectorAll("*")]) {
    vi.spyOn(element, "getBoundingClientRect").mockReturnValue({
      x: 0, y: 0, top: 0, left: 0, right: 640, bottom: 36, width: 640, height: 36,
      toJSON: () => ({}),
    });
  }
  return dom.window.document;
}

function composerMarkup(): string {
  return `<form><rich-textarea><div contenteditable="true" role="textbox" aria-label="Gemini prompt"></div></rich-textarea><button aria-label="Send">Send</button></form>`;
}

function allowNativeInsertText(document: Document, onInsert?: (composer: HTMLElement) => void): void {
  Object.defineProperty(document, "execCommand", {
    configurable: true,
    value: vi.fn((command: string, _showUi: boolean, value: string) => {
      if (command !== "insertText") return false;
      const composer = document.querySelector<HTMLElement>("[contenteditable='true']");
      if (!composer) return false;
      composer.textContent = `${composer.textContent ?? ""}${value}`;
      onInsert?.(composer);
      return true;
    }),
  });
}

afterEach(() => vi.useRealTimers());

describe("Gemini discussion adapter", () => {
  it("captures only top-level provider messages with role and bounded identity", async () => {
    const document = page(`
      <aside><model-response data-message-id="sidebar-msg-123456"><message-content>not conversation content</message-content></model-response></aside>
      <div class="conversation-container">
        <user-query data-message-id="user-msg-123456"><div class="query-text">question</div></user-query>
        <model-response data-message-id="assistant-msg-123456"><message-content>answer <button>copy</button></message-content></model-response>
      </div>
      ${composerMarkup()}`);
    const bridge = createGeminiDiscussionBridge(document, "content-runtime-123");
    const probe = bridge.probe();
    expect(probe).toMatchObject({ providerId: "gemini", route: "/app/conversation_123456", conversationIdentity: "gemini:conversation_123456", verifiedRoute: "conversation_123456" });
    expect(bridge.snapshot()?.messages.map(row => [row.role, row.text, row.identityQuality])).toEqual([
      ["user", "question", "stable"],
      ["assistant", "answer", "stable"],
    ]);
    await expect(bridge.latestAssistant()).resolves.toMatchObject({ messageId: "gemini-assistant:assistant-msg-123456", text: "answer", streaming: false });
  });

  it("downgrades duplicate and missing message IDs and rejects an unverified route", () => {
    const duplicate = page(`<user-query data-message-id="message-duplicate-123"><span class="query-text">one</span></user-query><user-query data-message-id="message-duplicate-123"><span class="query-text">two</span></user-query>${composerMarkup()}`);
    const snapshot = createGeminiDiscussionBridge(duplicate, "content-runtime-123").snapshot();
    expect(snapshot?.messages.map(row => row.identityQuality)).toEqual(["ephemeral", "ephemeral"]);
    const unsupported = page(`<main>${composerMarkup()}</main>`, "/app");
    expect(createGeminiDiscussionBridge(unsupported, "content-runtime-123").probe().verifiedRoute).toBeNull();
  });

  it("reports streaming assistants without treating their text as completed relay content", async () => {
    const document = page(`<model-response data-message-id="assistant-stream-123456" data-streaming="true"><message-content>partial</message-content></model-response>${composerMarkup()}`);
    const bridge = createGeminiDiscussionBridge(document, "content-runtime-123");
    await expect(bridge.latestAssistant()).resolves.toMatchObject({ streaming: true });
  });

  it("fills once and clicks only a unique enabled send target", async () => {
    const document = page(`${composerMarkup()}`);
    allowNativeInsertText(document);
    const bridge = createGeminiDiscussionBridge(document, "content-runtime-123");
    const probe = bridge.probe();
    const click = vi.spyOn(document.querySelector("button[aria-label='Send']")!, "click");
    await expect(bridge.submit("[PlanLoop Relay: relay-one-123]\nhello", undefined, Date.now() + 1000)).resolves.toBe(true);
    expect(document.querySelector("[contenteditable='true']")?.textContent).toContain("hello");
    expect(document.execCommand).toHaveBeenCalledTimes(1);
    expect(click).toHaveBeenCalledTimes(1);
    expect(probe.conversationIdentity).toBe("gemini:conversation_123456");
  });

  it("proves relay user and completed assistant receipts by stable message identity", async () => {
    vi.useFakeTimers();
    const relayId = "relay-gemini-receipt-0001";
    const envelope = buildRelayEnvelope(relayId, "relay body");
    const document = page(`
      <user-query data-message-id="user-relay-gemini-123456"><div class="query-text">${envelope}</div></user-query>
      <model-response data-message-id="assistant-relay-gemini-123456"><message-content>answer</message-content></model-response>
      ${composerMarkup()}`);
    const bridge = createGeminiDiscussionBridge(document, "content-runtime-123");
    const payloadHash = await sha256Hex("relay body");
    await expect(bridge.observeUserReceipt(relayId, -1, payloadHash)).resolves.toMatchObject({
      messageId: "gemini-user:user-relay-gemini-123456",
      ordinal: 0,
      markerPresent: true,
      payloadSignatureCompatible: true,
    });
    const startedAt = Date.now();
    await expect(bridge.observeAssistantReceipt(relayId, 0, startedAt)).resolves.toBeNull();
    vi.advanceTimersByTime(601);
    const receipt = await bridge.observeAssistantReceipt(relayId, 0, startedAt);
    expect(receipt).toMatchObject({
      messageId: "gemini-assistant:assistant-relay-gemini-123456",
      ordinal: 1,
      streaming: false,
      interveningUserMessage: false,
    });
    expect(receipt?.quietWindowMs).toBeGreaterThanOrEqual(600);
  });

  it("fails closed when composer is replaced after it has been bound", async () => {
    const document = page(`${composerMarkup()}`);
    allowNativeInsertText(document);
    const bridge = createGeminiDiscussionBridge(document, "content-runtime-123");
    bridge.probe();
    const oldComposer = document.querySelector("[contenteditable='true']")!;
    oldComposer.replaceWith(document.createElement("div"));
    const click = vi.spyOn(document.querySelector("button[aria-label='Send']")!, "click");
    await expect(bridge.submit("[PlanLoop Relay: relay-two-123]\nhello", undefined, Date.now() + 1000)).resolves.toBe(false);
    expect(click).not.toHaveBeenCalled();
  });

  it("stops without clicking if the host rerenders the composer during fill", async () => {
    const document = page(`${composerMarkup()}`);
    allowNativeInsertText(document, composer => {
      const replacement = document.createElement("div");
      replacement.setAttribute("contenteditable", "true");
      replacement.setAttribute("role", "textbox");
      replacement.setAttribute("aria-label", "Gemini prompt");
      composer.replaceWith(replacement);
    });
    const bridge = createGeminiDiscussionBridge(document, "content-runtime-123");
    bridge.probe();
    const click = vi.spyOn(document.querySelector("button[aria-label='Send']")!, "click");
    await expect(bridge.submit("[PlanLoop Relay: relay-rerender-123]\nhello", undefined, Date.now() + 1000)).resolves.toBe(false);
    expect(click).not.toHaveBeenCalled();
    expect(document.querySelector("[contenteditable='true']")?.textContent).toBe("");
  });

  it("fails closed when send target is ambiguous or the conversation changes", async () => {
    const ambiguous = page(`<form><rich-textarea><div contenteditable="true" role="textbox" aria-label="Gemini prompt"></div></rich-textarea><button aria-label="Send">one</button><button aria-label="Send">two</button></form>`);
    allowNativeInsertText(ambiguous);
    const ambiguousBridge = createGeminiDiscussionBridge(ambiguous, "content-runtime-123");
    ambiguousBridge.probe();
    await expect(ambiguousBridge.submit("[PlanLoop Relay: relay-three-123]\nhello", undefined, Date.now() + 1000)).resolves.toBe(false);
    expect([...ambiguous.querySelectorAll("button")].every(button => !button.disabled)).toBe(true);

    const changed = page(`${composerMarkup()}`);
    allowNativeInsertText(changed);
    const changedBridge = createGeminiDiscussionBridge(changed, "content-runtime-123");
    changedBridge.probe();
    changed.defaultView?.history.pushState({}, "", "/app/other_conversation_123456");
    const click = vi.spyOn(changed.querySelector("button[aria-label='Send']")!, "click");
    await expect(changedBridge.submit("[PlanLoop Relay: relay-four-123]\nhello", undefined, Date.now() + 1000)).resolves.toBe(false);
    expect(click).not.toHaveBeenCalled();
  });

  it("bounds oversized canonical message payloads and retains attachment metadata", async () => {
    const image = page(`<model-response data-message-id="assistant-image-123456"><message-content>answer<img alt="diagram" src="data:image/png;base64,AA=="></message-content></model-response>${composerMarkup()}`);
    expect(createGeminiDiscussionBridge(image, "content-runtime-123").snapshot()?.messages[0]?.attachmentMetadata).toEqual([{ kind: "image", label: "diagram" }]);
    await expect(createGeminiDiscussionBridge(image, "content-runtime-123").latestAssistant()).resolves.toMatchObject({ unsupportedContent: true });
    const oversized = page(`<model-response data-message-id="assistant-large-123456"><message-content>${"界".repeat(12_000)}</message-content></model-response>${composerMarkup()}`);
    expect(createGeminiDiscussionBridge(oversized, "content-runtime-123").snapshot()).toBeNull();
  });
});
