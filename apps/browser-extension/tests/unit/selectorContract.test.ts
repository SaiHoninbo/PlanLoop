import { JSDOM } from "jsdom";
import { describe, expect, it } from "vitest";
import {
  inspectChatGPTComposerIdentity,
  inspectSelectorHealth,
  verifiedConversationRoute,
} from "../../src/content/chatgpt/selectorContract.js";

describe("selectors", () => {
  it("fails open without root", () => {
    expect(inspectSelectorHealth(new JSDOM("<p>x</p>").window.document).health).toBe("UNHEALTHY");
  });

  it("excludes nested activity message nodes from the conversation index", () => {
    const document = new JSDOM(`<main><article data-message-author-role="assistant" data-message-id="answer-1"><p>answer</p><section aria-label="活動"><div data-message-author-role="assistant" data-message-id="activity-1">thinking detail</div></section></article><section aria-label="活動"><article data-message-author-role="assistant" data-message-id="activity-2">expanded detail</article></section><article data-message-author-role="user" data-message-id="prompt-2">prompt</article></main>`).window.document;
    const result = inspectSelectorHealth(document);
    expect(result.health).toBe("HEALTHY");
    expect(result.messages.map(message => message.dataset.messageId)).toEqual(["answer-1", "prompt-2"]);
  });

  it("trusts only verified conversation routes", () => {
    expect(verifiedConversationRoute("/c/abc-123")).toBe("abc-123");
    expect(verifiedConversationRoute("/new")).toBeNull();
    expect(verifiedConversationRoute("/auth/login")).toBeNull();
  });

  it("reports the exact native send-control readiness reason", () => {
    const documentFor = (buttons: string) => new JSDOM(
      `<main><form data-chatgpt-composer><textarea aria-label="Message"></textarea>${buttons}</form></main>`,
    ).window.document;
    const expected = (document: Document) => document.querySelector<HTMLElement>("textarea")!;

    const invalid = new JSDOM("<main></main>").window.document;
    expect(inspectChatGPTComposerIdentity(invalid).status).toBe("INVALID_COMPOSER");

    const replaced = documentFor(`<button data-testid="send-button">Send</button>`);
    const staleComposer = replaced.createElement("textarea");
    expect(inspectChatGPTComposerIdentity(replaced, staleComposer).status).toBe("COMPOSER_REPLACED");

    const missing = documentFor("");
    expect(inspectChatGPTComposerIdentity(missing, expected(missing)).status).toBe("BUTTON_NOT_FOUND");

    const disabled = documentFor(`<button data-testid="send-button" disabled>Send</button>`);
    expect(inspectChatGPTComposerIdentity(disabled, expected(disabled)).status).toBe("BUTTON_DISABLED");

    const hidden = documentFor(`<button data-testid="send-button" style="display:none">Send</button>`);
    expect(inspectChatGPTComposerIdentity(hidden, expected(hidden)).status).toBe("BUTTON_NOT_VISIBLE");

    const ambiguous = documentFor(`<button data-testid="send-button">One</button><button aria-label="Send message">Two</button>`);
    expect(inspectChatGPTComposerIdentity(ambiguous, expected(ambiguous)).status).toBe("BUTTON_AMBIGUOUS");

    const wrongOwner = new JSDOM(`<main><form data-chatgpt-composer><textarea aria-label="Message"></textarea></form><button data-testid="send-button">Portal</button></main>`).window.document;
    expect(inspectChatGPTComposerIdentity(wrongOwner, expected(wrongOwner)).status).toBe("BUTTON_OWNERSHIP_MISMATCH");

    const ready = documentFor(`<button data-testid="send-button">Send</button>`);
    const readyResult = inspectChatGPTComposerIdentity(ready, expected(ready));
    expect(readyResult.status).toBe("READY");
    expect(readyResult.identity?.sendButton?.dataset.testid).toBe("send-button");
  });
});
