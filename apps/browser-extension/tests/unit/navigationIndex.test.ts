import { describe, expect, it } from "vitest";
import { JSDOM } from "jsdom";
import { buildConversationNavigationIndex } from "../../src/content/chatgpt/navigationIndex.js";

describe("tolerant conversation navigation index", () => {
  it("keeps user and assistant nodes visible while only stable assistant IDs are pinnable", () => {
    const document = new JSDOM().window.document;
    document.body.innerHTML =
      `<main>
        <article data-message-author-role="user" data-message-id="u1">  問題  一 </article>
        <article data-message-author-role="assistant" data-message-id="a1">回答 一</article>
        <article data-message-author-role="assistant">回答 二（沒有 ID）</article>
      </main>`;

    const result = buildConversationNavigationIndex([
      ...document.querySelectorAll<HTMLElement>("[data-message-author-role]"),
    ]);

    expect(result.nodes).toHaveLength(3);
    expect(result.nodes[0]).toMatchObject({
      role: "user",
      messageId: "u1",
      identityQuality: "stable",
      canPin: false,
      canNavigateAcrossConversation: true,
    });
    expect(result.nodes[1]).toMatchObject({
      role: "assistant",
      messageId: "a1",
      identityQuality: "stable",
      canPin: true,
      canNavigateAcrossConversation: true,
    });
    expect(result.nodes[2]).toMatchObject({
      role: "assistant",
      identityQuality: "ephemeral",
      canPin: false,
      canNavigateAcrossConversation: false,
    });
    expect(result.nodes[0]?.preview).toBe("問題 一");
  });

  it("fails closed for duplicate persistent IDs without hiding the nodes", () => {
    const document = new JSDOM().window.document;
    document.body.innerHTML =
      `<main>
        <article data-message-author-role="assistant" data-message-id="same">第一</article>
        <article data-message-author-role="assistant" data-message-id="same">第二</article>
      </main>`;

    const result = buildConversationNavigationIndex([
      ...document.querySelectorAll<HTMLElement>("[data-message-author-role]"),
    ]);

    expect(result.nodes.map(node => node.identityQuality)).toEqual(["ephemeral", "ephemeral"]);
    expect(result.nodes.every(node => !node.canPin && !node.canNavigateAcrossConversation)).toBe(true);
    expect(result.nodes.map(node => node.nodeKey)).toEqual(["ephemeral-0", "ephemeral-1"]);
  });

  it("can refresh a preview after ChatGPT fills an initially empty message shell", () => {
    const document = new JSDOM().window.document;
    const message = document.createElement("article");
    message.dataset.messageAuthorRole = "user";
    message.dataset.messageId = "u1";
    document.body.append(message);

    expect(buildConversationNavigationIndex([message]).nodes[0]?.preview).toBe("訊息載入中…");
    message.textContent = "稍後才載入的使用者訊息";
    expect(buildConversationNavigationIndex([message]).nodes[0]?.preview).toBe("稍後才載入的使用者訊息");
  });

  it("labels a stable message with only media as a non-text message", () => {
    const document = new JSDOM().window.document;
    const message = document.createElement("article");
    message.dataset.messageAuthorRole = "user";
    message.dataset.messageId = "u-media";
    message.append(document.createElement("img"));

    expect(buildConversationNavigationIndex([message]).nodes[0]?.preview).toBe("非文字訊息");
  });
});
