import { JSDOM } from "jsdom";
import { describe, expect, it, vi } from "vitest";
import {
  createContextCaptureController,
  type ContextCaptureSnapshot,
} from "../../src/content/chatgpt/contextCapture.js";
import { collapseMessages } from "../../src/content/chatgpt/safeCollapse.js";

function createDocument(markup = "<main><article data-message-author-role=\"user\" data-message-id=\"m1\">hello world</article><textarea aria-label=\"Message\"></textarea></main>") {
  const dom = new JSDOM(markup, {
    url: "https://chatgpt.com/c/fixture",
    pretendToBeVisual: true,
  });
  return dom;
}

function selectText(document: Document, element: Element, start = 0, end = element.textContent?.length ?? 0): Selection {
  const textNode = [...element.childNodes].find(node => node.nodeType === document.defaultView!.Node.TEXT_NODE) ?? element.firstChild;
  if (!textNode) throw new Error("selection target has no text node");
  const range = document.createRange();
  range.setStart(textNode, start);
  range.setEnd(textNode, end);
  const selection = document.defaultView!.getSelection()!;
  selection.removeAllRanges();
  selection.addRange(range);
  return selection;
}

function snapshot(controller: ReturnType<typeof createContextCaptureController>): ContextCaptureSnapshot {
  return controller.snapshot();
}

describe("local-only context capture", () => {
  it("accepts selection inside a verified conversation message and rejects outside, composer, and cross-boundary selections", () => {
    const dom = createDocument("<main><article data-message-author-role=\"user\" data-message-id=\"m1\">inside</article><aside>outside</aside><div contenteditable=\"true\" data-lexical-editor=\"true\">composer</div></main>");
    const { document } = dom.window;
    const controller = createContextCaptureController(document);

    const message = document.querySelector("article")!;
    expect(controller.openFromSelection(selectText(document, message))).toBe(true);
    controller.cancel();

    const outside = document.querySelector("aside")!;
    expect(controller.openFromSelection(selectText(document, outside))).toBe(false);

    const composer = document.querySelector("[contenteditable]")!;
    expect(controller.openFromSelection(selectText(document, composer))).toBe(false);

    const second = document.createElement("article");
    second.dataset.messageAuthorRole = "assistant";
    second.dataset.messageId = "m2";
    second.textContent = "second";
    document.querySelector("main")!.append(second);
    const range = document.createRange();
    range.setStart(message.firstChild!, 0);
    range.setEnd(second.firstChild!, second.textContent!.length);
    const selection = document.defaultView!.getSelection()!;
    selection.removeAllRanges();
    selection.addRange(range);
    expect(controller.openFromSelection(selection)).toBe(false);

    controller.destroy();
  });

  it("preserves multiline and code text in an editable preview and retains only the confirmed in-memory value", () => {
    const dom = createDocument("<main><article data-message-author-role=\"assistant\" data-message-id=\"m1\"><pre><code>line one\nconst value = 1;</code></pre></article></main>");
    const { document } = dom.window;
    const controller = createContextCaptureController(document);
    const code = document.querySelector("code")!;

    expect(controller.openFromSelection(selectText(document, code))).toBe(true);
    const preview = document.querySelector<HTMLTextAreaElement>("[data-planloop-companion-context-capture-preview]")!;
    expect(preview.value).toBe("line one\nconst value = 1;");
    preview.value = "line one\nconst redacted = true;";
    preview.dispatchEvent(new dom.window.Event("input", { bubbles: true }));

    document.querySelector<HTMLButtonElement>("[data-planloop-companion-context-capture-confirm]")!.click();

    expect(document.defaultView!.getSelection()!.rangeCount).toBe(0);
    expect(snapshot(controller)).toEqual({
      phase: "CONFIRMED",
      previewText: null,
      confirmedRedactedText: "line one\nconst redacted = true;",
      rawSelectionRetained: false,
    });
    controller.clear();
    expect(snapshot(controller)).toEqual({
      phase: "IDLE",
      previewText: null,
      confirmedRedactedText: null,
      rawSelectionRetained: false,
    });
    controller.destroy();
  });

  it("cancels, clears on Escape, route change, and pagehide, without duplicate UI", () => {
    const dom = createDocument();
    const { document, window } = dom.window;
    const controller = createContextCaptureController(document);
    const trigger = document.createElement("button");
    trigger.textContent = "trigger";
    document.body.append(trigger);
    trigger.focus();

    const message = document.querySelector("article")!;
    expect(controller.openFromSelection(selectText(document, message))).toBe(true);
    expect(controller.openFromSelection(selectText(document, message))).toBe(false);
    expect(document.querySelectorAll("[data-planloop-companion-context-capture-v1]")).toHaveLength(1);
    expect(document.activeElement).toBe(document.querySelector("[data-planloop-companion-context-capture-preview]"));

    document.dispatchEvent(new window.KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
    expect(snapshot(controller).phase).toBe("IDLE");
    expect(document.activeElement).toBe(trigger);

    expect(controller.openFromSelection(selectText(document, message))).toBe(true);
    document.querySelector<HTMLButtonElement>("[data-planloop-companion-context-capture-cancel]")!.click();
    expect(snapshot(controller).phase).toBe("IDLE");

    expect(controller.openFromSelection(selectText(document, message))).toBe(true);
    window.dispatchEvent(new window.Event("popstate"));
    expect(snapshot(controller).phase).toBe("IDLE");

    expect(controller.openFromSelection(selectText(document, message))).toBe(true);
    window.history.pushState({}, "", "/c/push-state");
    expect(snapshot(controller).phase).toBe("IDLE");

    expect(controller.openFromSelection(selectText(document, message))).toBe(true);
    window.history.replaceState({}, "", "/c/replace-state");
    expect(snapshot(controller).phase).toBe("IDLE");

    expect(controller.openFromSelection(selectText(document, message))).toBe(true);
    window.dispatchEvent(new window.Event("pagehide"));
    expect(snapshot(controller).phase).toBe("IDLE");
    expect(document.querySelector("[data-planloop-companion-context-capture-v1]")).toBeNull();

    controller.destroy();
  });

  it("rejects messages without verified identity or with duplicate identity", () => {
    const missingId = createDocument("<main><article data-message-author-role=\"user\">missing id</article></main>");
    const missingIdController = createContextCaptureController(missingId.window.document);
    expect(missingIdController.openFromSelection(selectText(missingId.window.document, missingId.window.document.querySelector("article")!))).toBe(false);
    missingIdController.destroy();

    const duplicateId = createDocument("<main><article data-message-author-role=\"user\" data-message-id=\"same\">one</article><article data-message-author-role=\"assistant\" data-message-id=\"same\">two</article></main>");
    const duplicateIdController = createContextCaptureController(duplicateId.window.document);
    expect(duplicateIdController.openFromSelection(selectText(duplicateId.window.document, duplicateId.window.document.querySelector("article")!))).toBe(false);
    duplicateIdController.destroy();
  });

  it("keeps existing safe-collapse restore behavior available", () => {
    const dom = createDocument("<main><article data-message-author-role=\"user\" data-message-id=\"m1\">one</article><article data-message-author-role=\"assistant\" data-message-id=\"m2\">two</article></main>");
    const { document } = dom.window;
    const elements = [...document.querySelectorAll<HTMLElement>("article")];
    const session = collapseMessages(document, elements.map((element, ordinal) => ({ id: String(ordinal), element, ordinal, collapsed: false })));

    expect(session).not.toBeNull();
    expect(document.querySelectorAll('[data-planloop-companion-collapsed-v1="true"]')).toHaveLength(2);
    session!.restore();
    expect(document.querySelectorAll('[data-planloop-companion-collapsed-v1="true"]')).toHaveLength(0);
  });

  it("contains no persistence, clipboard, transport, or execution API references", async () => {
    const fs = await import("node:fs/promises");
    const source = await fs.readFile("src/content/chatgpt/contextCapture.ts", "utf8");
    expect(source).not.toMatch(/localStorage|sessionStorage|indexedDB|chrome\.storage|clipboard|fetch\s*\(|WebSocket|localhost|ExecutionRequest|Codex|MCP/);
  });
});
