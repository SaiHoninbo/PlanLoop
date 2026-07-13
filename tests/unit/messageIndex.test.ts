import { JSDOM } from "jsdom";
import { describe, expect, it } from "vitest";
import { buildMessageIndex, collapsibleMessages } from "../../src/content/chatgpt/messageIndex.js";

describe("message index", () => {
  it("rejects duplicate identity", () => {
    const document = new JSDOM('<i data-message-id="x"></i><i data-message-id="x"></i>').window.document;

    expect(buildMessageIndex([...document.querySelectorAll<HTMLElement>("i")])).toMatchObject({ ok: false, reason: "DUPLICATE_IDENTIFIER" });
  });

  it("recognizes only the extension data marker as an existing collapsed state", () => {
    const document = new JSDOM('<i data-message-id="1" class="unrelated-host-style"></i><i data-message-id="2" data-planloop-companion-collapsed-v1="true"></i>').window.document;
    const result = buildMessageIndex([...document.querySelectorAll<HTMLElement>("i")]);

    if (!result.ok) throw Error("expected indexed messages");
    expect(result.messages.map(message => message.collapsed)).toEqual([false, true]);
  });

  it("retains newest settled messages and never collapses streaming", () => {
    const document = new JSDOM('<i data-message-id="1"></i><i data-message-id="2"></i><i data-message-id="3" data-message-streaming="true"></i>').window.document;
    const result = buildMessageIndex([...document.querySelectorAll<HTMLElement>("i")]);

    if (!result.ok) throw Error("expected indexed messages");
    expect(collapsibleMessages(result.messages, 1).map(message => message.id)).toEqual(["1"]);
  });

  it("does not collapse below the configured threshold", () => {
    const document = new JSDOM('<i data-message-id="1"></i><i data-message-id="2"></i>').window.document;
    const result = buildMessageIndex([...document.querySelectorAll<HTMLElement>("i")]);

    if (!result.ok) throw Error("expected indexed messages");
    expect(collapsibleMessages(result.messages, 1, 3)).toEqual([]);
    expect(collapsibleMessages(result.messages, 1, 2).map(message => message.id)).toEqual(["1"]);
  });

  it("keeps pinned messages visible while selecting collapse targets", () => {
    const document = new JSDOM('<i data-message-id="1"></i><i data-message-id="2"></i><i data-message-id="3"></i><i data-message-id="4"></i>').window.document;
    const result = buildMessageIndex([...document.querySelectorAll<HTMLElement>("i")]);

    if (!result.ok) throw Error("expected indexed messages");
    expect(collapsibleMessages(result.messages, 1, 2, new Set(["1"])).map(message => message.id)).toEqual(["2", "3"]);
  });
});
