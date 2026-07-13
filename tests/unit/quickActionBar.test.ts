import { afterEach, describe, expect, it, vi } from "vitest";
import { JSDOM } from "jsdom";
import {
  createQuickActionUi,
  fillComposer,
  isMessageOccluded,
  isPinEligible,
  type QuickActionCommandResult,
} from "../../src/content/chatgpt/quickActionBar.js";
import type { QuickAction } from "../../src/shared/quickActions.js";

const originalGlobals = {
  HTMLInputElement: globalThis.HTMLInputElement,
  HTMLTextAreaElement: globalThis.HTMLTextAreaElement,
  InputEvent: globalThis.InputEvent,
  Element: globalThis.Element,
  HTMLElement: globalThis.HTMLElement,
  Node: globalThis.Node,
  MutationObserver: globalThis.MutationObserver,
  window: globalThis.window,
};

function createDom(markup = `<main><textarea aria-label="Message"></textarea></main>`): JSDOM {
  const dom = new JSDOM(`<!doctype html><body>${markup}</body>`);
  Object.assign(globalThis, {
    HTMLInputElement: dom.window.HTMLInputElement,
    HTMLTextAreaElement: dom.window.HTMLTextAreaElement,
    InputEvent: dom.window.InputEvent,
    Element: dom.window.Element,
    HTMLElement: dom.window.HTMLElement,
    Node: dom.window.Node,
    MutationObserver: dom.window.MutationObserver,
    window: dom.window,
  });
  return dom;
}

afterEach(() => {
  Object.assign(globalThis, originalGlobals);
});

describe("quick action composer insertion", () => {
  it("inserts at the textarea caret and leaves the caret after the inserted prompt", () => {
    const dom = createDom();
    const composer = dom.window.document.querySelector<HTMLTextAreaElement>("textarea")!;
    composer.value = "原始草稿";
    composer.focus();
    composer.setSelectionRange(2, 2);

    expect(fillComposer(dom.window.document, "提示")).toBe(true);
    expect(composer.value).toBe("原始提示草稿");
    expect(composer.selectionStart).toBe(4);
    expect(composer.selectionEnd).toBe(4);
  });

  it("replaces a selected textarea range instead of overwriting the draft", () => {
    const dom = createDom();
    const composer = dom.window.document.querySelector<HTMLTextAreaElement>("textarea")!;
    composer.value = "abcdef";
    composer.focus();
    composer.setSelectionRange(2, 4);

    expect(fillComposer(dom.window.document, "X")).toBe(true);
    expect(composer.value).toBe("abXef");
    expect(composer.selectionStart).toBe(3);
    expect(composer.selectionEnd).toBe(3);
  });

  it("appends to the textarea when it is not the active composer", () => {
    const dom = createDom();
    const composer = dom.window.document.querySelector<HTMLTextAreaElement>("textarea")!;
    composer.value = "draft";
    composer.blur();

    expect(fillComposer(dom.window.document, "prompt")).toBe(true);
    expect(composer.value).toBe("draftprompt");
  });

  it("inserts into the selected contenteditable range", () => {
    const dom = createDom(`<main><div contenteditable="true" data-lexical-editor="true">hello</div></main>`);
    const composer = dom.window.document.querySelector<HTMLElement>("[contenteditable='true']")!;
    Object.defineProperty(composer, "isContentEditable", { value: true });
    const range = dom.window.document.createRange();
    range.setStart(composer.firstChild!, 2);
    range.setEnd(composer.firstChild!, 2);
    const selection = dom.window.getSelection()!;
    selection.removeAllRanges();
    selection.addRange(range);

    expect(fillComposer(dom.window.document, "X")).toBe(true);
    expect(composer.textContent).toBe("heXllo");
  });
});

describe("pin visibility", () => {
  it("requires a visible stable assistant message", () => {
    const dom = createDom(`<main><article data-message-author-role="assistant" data-message-id="m1">reply</article></main>`);
    const message = dom.window.document.querySelector<HTMLElement>("article")!;
    Object.defineProperty(dom.window, "innerWidth", { value: 1000, configurable: true });
    Object.defineProperty(dom.window, "innerHeight", { value: 800, configurable: true });
    Object.defineProperty(message, "getBoundingClientRect", { value: () => ({ top: 100, right: 700, bottom: 300, left: 100, width: 600, height: 200 }) });
    Object.defineProperty(dom.window.document, "elementsFromPoint", { value: () => [message] });

    expect(isPinEligible(message, dom.window.document)).toBe(true);
    message.dataset.messageAuthorRole = "user";
    expect(isPinEligible(message, dom.window.document)).toBe(false);
    message.dataset.messageAuthorRole = "assistant";
    delete message.dataset.messageId;
    expect(isPinEligible(message, dom.window.document)).toBe(false);
  });

  it("treats an overlay as occlusion but ignores the pin itself", () => {
    const dom = createDom(`<main><article data-message-author-role="assistant" data-message-id="m1">reply</article><button data-planloop-pin-control="true"></button><div id="overlay"></div></main>`);
    const message = dom.window.document.querySelector<HTMLElement>("article")!;
    const pin = dom.window.document.querySelector<HTMLElement>("[data-planloop-pin-control]")!;
    const overlay = dom.window.document.querySelector<HTMLElement>("#overlay")!;
    let hitChain: Element[] = [pin, message];
    Object.defineProperty(dom.window.document, "elementsFromPoint", { configurable: true, value: () => hitChain });
    expect(isMessageOccluded(message, 1, 1, dom.window.document)).toBe(false);
    hitChain = [overlay, message];
    expect(isMessageOccluded(message, 1, 1, dom.window.document)).toBe(true);
  });
});

describe("direct quick-action toolbar", () => {
  const action = (id: string, label: string, prompt: string, clickMode: "fill" | "send" = "fill"): QuickAction => ({
    id,
    label,
    prompt,
    enabled: true,
    clickMode,
  });

  function createToolbarTest(streaming = false, actions = [action("summary", "總結", "請整理"), action("note", "記事", "請記錄")]) {
    const dom = createDom(`
      <main>
        <article data-message-author-role="assistant" data-message-id="assistant-1">reply</article>
        <form><textarea aria-label="Message"></textarea></form>
      </main>
    `);
    const root = dom.window.document.querySelector("main") as HTMLElement;
    const assistant = root.querySelector("article") as HTMLElement;
    const commands: Array<{ actionId: string; mode: "fill" | "send" }> = [];
    const edit = vi.fn(async () => true);
    const reorder = vi.fn(async () => true);
    const results: QuickActionCommandResult[] = [];
    const handle = createQuickActionUi(
      dom.window.document,
      root,
      assistant,
      actions,
      { reply: false, composer: false },
      streaming,
      {
        onCommand: (nextAction, mode) => {
          commands.push({ actionId: nextAction.id, mode });
          const result: QuickActionCommandResult = mode === "send" ? "SENT" : "FILLED";
          results.push(result);
          return result;
        },
        onEditAction: edit,
        onReorder: reorder,
        onToolbarCollapseChange: vi.fn(),
        canPin: () => false,
        isPinned: () => false,
        onTogglePin: vi.fn(),
      },
    );
    return { dom, root, handle, commands, edit, reorder, results };
  }

  it("renders each group in direct ↵ label ➤ order and executes the clicked command", () => {
    const { dom, root, handle, commands } = createToolbarTest();
    const group = root.querySelector<HTMLElement>("[data-planloop-quick-action-location='composer'] .planloop-quick-action-group")!;
    expect([...group.children].map(child => child.getAttribute("data-quick-action-mode") ?? ((child as HTMLElement).dataset.quickActionMain === "true" ? "label" : "unknown"))).toEqual([
      "fill",
      "label",
      "send",
    ]);
    expect([...group.querySelectorAll<HTMLButtonElement>("button")].map(button => button.textContent)).toEqual(["➤", "總結", "↵"]);

    group.querySelector<HTMLButtonElement>("[data-quick-action-mode='fill']")!.click();
    group.querySelector<HTMLButtonElement>("[data-quick-action-mode='send']")!.click();
    expect(commands).toEqual([
      { actionId: "summary", mode: "fill" },
      { actionId: "summary", mode: "send" },
    ]);
    handle.dispose();
    dom.window.close();
  });

  it("keeps fill enabled while streaming and disables send with an explicit hint", () => {
    const { dom, root, handle } = createToolbarTest(true);
    const panel = root.querySelector<HTMLElement>("[data-planloop-quick-action-location='composer']")!;
    expect(panel.querySelector<HTMLButtonElement>("[data-quick-action-mode='fill']")!.disabled).toBe(false);
    const send = panel.querySelector<HTMLButtonElement>("[data-quick-action-mode='send']")!;
    expect(send.disabled).toBe(true);
    expect(send.title).toContain("等待目前回答完成");
    handle.dispose();
    dom.window.close();
  });

  it("opens an inline label/prompt editor and saves on Enter", async () => {
    const { dom, root, handle, edit } = createToolbarTest();
    const label = root.querySelector<HTMLButtonElement>("[data-planloop-quick-action-location='composer'] [data-quick-action-main='true']")!;
    label.click();
    const editor = root.querySelector<HTMLElement>("[data-quick-action-editor='true']")!;
    editor.querySelector<HTMLInputElement>("[data-quick-action-edit-label='true']")!.value = "新名稱";
    editor.querySelector<HTMLTextAreaElement>("[data-quick-action-edit-prompt='true']")!.value = "新提示";
    editor.querySelector<HTMLTextAreaElement>("[data-quick-action-edit-prompt='true']")!.dispatchEvent(new dom.window.KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
    await new Promise(resolve => setTimeout(resolve, 0));
    expect(edit).toHaveBeenCalledWith("summary", { label: "新名稱", prompt: "新提示" });
    expect(root.querySelector<HTMLElement>("[data-planloop-quick-action-location='composer'] [data-quick-action-main='true']")?.textContent).toBe("新名稱");
    handle.dispose();
    dom.window.close();
  });

  it("persists a whole-group drag reorder through the callback", async () => {
    const { dom, root, handle, reorder } = createToolbarTest();
    const content = root.querySelector<HTMLElement>("[data-planloop-quick-action-location='composer'] [data-planloop-quick-actions-content]")!;
    const groups = [...content.querySelectorAll<HTMLElement>(":scope > .planloop-quick-action-group")];
    const dragStart = new dom.window.Event("dragstart", { bubbles: true });
    Object.defineProperty(dragStart, "dataTransfer", { value: { effectAllowed: "move", setData: vi.fn() } });
    groups[1].dispatchEvent(dragStart);
    groups[0].dispatchEvent(new dom.window.Event("dragover", { bubbles: true, cancelable: true }));
    groups[0].dispatchEvent(new dom.window.Event("drop", { bubbles: true, cancelable: true }));
    await new Promise(resolve => setTimeout(resolve, 0));
    expect(reorder).toHaveBeenCalledWith(["note", "summary"]);
    handle.dispose();
    dom.window.close();
  });
});
