import { afterEach, describe, expect, it, vi } from "vitest";
import { JSDOM } from "jsdom";
import {
  activeComposerMount,
  captureComposerSelection,
  createQuickActionUi,
  fillAndSendQuickActionComposerWithResult,
  fillComposer,
  fillComposerWithResult,
  fillQuickActionComposerWithResult,
  isMessageOccluded,
  isPinEligible,
  onStableDocumentRoute,
  pasteComposer,
  pasteComposerWithReceipt,
  isComposerSendReady,
  isNativeComposerSendReady,
  submitNativeComposerTarget,
  submitComposer,
  waitForNativeComposerSendTarget,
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

function createDom(
  markup = `<main><textarea aria-label="Message"></textarea></main>`,
  url = "https://chatgpt.com/c/A",
): JSDOM {
  const dom = new JSDOM(`<!doctype html><body>${markup}</body>`, { url });
  const document = dom.window.document;
  let main = document.querySelector<HTMLElement>("main");
  if (!main) {
    main = document.createElement("main");
    while (document.body.firstChild) main.append(document.body.firstChild);
    document.body.append(main);
  }
  if (!document.querySelector("main form[data-chatgpt-composer]")) {
    const editors = [...main.querySelectorAll<HTMLElement>("textarea, [contenteditable='true']")]
      .filter(editor => !editor.closest("[data-message-author-role]"))
      .filter(editor => {
        for (let current: HTMLElement | null = editor; current; current = current.parentElement) {
          const style = dom.window.getComputedStyle(current);
          if (style.display === "none" || style.visibility === "hidden") return false;
        }
        return true;
      });
    const preferred = editors.filter(editor => editor.id === "prompt-textarea");
    const editor = preferred.length === 1 ? preferred[0] : editors.length === 1 ? editors[0] : undefined;
    if (editor) {
      let form = editor.closest("form");
      if (!form) {
        form = document.createElement("form");
        editor.parentNode?.insertBefore(form, editor);
        form.append(editor);
      }
      form.dataset.chatgptComposer = "";
      form.dataset.composerPlacement = "conversation";
      if (editor.matches("[contenteditable='true']") && !editor.hasAttribute("role")) editor.setAttribute("role", "textbox");
    }
  }
  // Existing canonical fixtures may declare the form explicitly while omitting
  // the host textbox role. Keep the test DOM aligned with ChatGPT's current
  // composer contract in either case.
  for (const editor of document.querySelectorAll<HTMLElement>("main form[data-chatgpt-composer] [contenteditable='true']")) {
    if (!editor.hasAttribute("role")) editor.setAttribute("role", "textbox");
  }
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
  [...document.querySelectorAll<HTMLElement>("textarea, [contenteditable='true']")]
    .forEach((composer, index) => {
      Object.defineProperty(composer, "getBoundingClientRect", {
        configurable: true,
        value: () => new dom.window.DOMRect(0, 100 + index * 80, 240, 32),
      });
    });
  [...document.querySelectorAll<HTMLButtonElement>("button")].forEach(button => markRendered(button));
  return dom;
}

afterEach(() => {
  vi.useRealTimers();
  Object.assign(globalThis, originalGlobals);
});

describe("active composer resolution", () => {
  it("fails closed when one ChatGPT form exposes two visible editors", () => {
    const dom = createDom(`
      <main>
        <form id="shared-composer-form" data-chatgpt-composer>
          <textarea id="upper-composer" aria-label="Message"></textarea>
          <textarea id="lower-composer" aria-label="Message"></textarea>
          <button id="shared-submit" type="button">Send</button>
        </form>
      </main>
    `);
    const upper = dom.window.document.querySelector<HTMLTextAreaElement>("#upper-composer")!;
    const lower = dom.window.document.querySelector<HTMLTextAreaElement>("#lower-composer")!;
    Object.defineProperty(upper, "getBoundingClientRect", {
      value: () => new dom.window.DOMRect(0, 100, 240, 32),
    });
    Object.defineProperty(lower, "getBoundingClientRect", {
      value: () => new dom.window.DOMRect(0, 300, 240, 32),
    });
    lower.focus();

    expect(activeComposerMount(dom.window.document)).toBeNull();
    dom.window.close();
  });

  it("keeps the verified chat composer when a Writing Block is focused", () => {
    const dom = createDom(`
      <main>
        <section aria-label="Writing Block">
          <div id="writing-block" role="textbox" contenteditable="true">draft</div>
        </section>
        <form id="chat-composer" data-chatgpt-composer data-composer-placement="conversation">
          <textarea id="chat-input" aria-label="Ask ChatGPT"></textarea>
        </form>
      </main>
    `);
    const writingBlock = dom.window.document.querySelector<HTMLElement>("#writing-block")!;
    const chatInput = dom.window.document.querySelector<HTMLTextAreaElement>("#chat-input")!;
    writingBlock.focus();

    const mount = activeComposerMount(dom.window.document);
    expect(mount?.composer).toBe(chatInput);
    expect(mount?.anchor).toBe(dom.window.document.querySelector("#chat-composer"));
    expect(captureComposerSelection(dom.window.document)).toBeNull();

    const result = fillComposerWithResult(dom.window.document, "Only the chat input", null, chatInput);
    expect(result.status).toBe("FILLED");
    expect(chatInput.value).toBe("Only the chat input");
    expect(writingBlock.textContent).toBe("draft");
    dom.window.close();
  });

  it("resolves a thread composer inside a pointer-events-none wrapper", () => {
    const dom = createDom(`
      <main>
        <div id="overlay-shell" style="pointer-events: none">
          <form id="thread-composer" data-chatgpt-composer data-composer-placement="thread" style="pointer-events: auto">
            <div id="thread-editor" role="textbox" contenteditable="true" style="pointer-events: auto"></div>
          </form>
        </div>
      </main>
    `);
    const editor = dom.window.document.querySelector<HTMLElement>("#thread-editor")!;
    const form = dom.window.document.querySelector<HTMLElement>("#thread-composer")!;

    const mount = activeComposerMount(dom.window.document);

    expect(mount?.composer).toBe(editor);
    expect(mount?.anchor).toBe(form);
    dom.window.close();
  });

  it("does not infer the chat composer from a standalone textarea", () => {
    const dom = createDom(`<main><textarea id="message" aria-label="Message"></textarea><textarea id="other"></textarea></main>`);
    expect(activeComposerMount(dom.window.document)).toBeNull();
    expect(fillComposer(dom.window.document, "must not be guessed")).toBe(false);
    dom.window.close();
  });
});

function markRendered(button: HTMLButtonElement): void {
  Object.defineProperty(button, "getClientRects", {
    configurable: true,
    value: () => [{ width: 32, height: 32 }],
  });
}

function captureQuickActionSendDiagnostics(document: Document): Array<{ phase: string; result_code: string }> {
  const diagnostics: Array<{ phase: string; result_code: string }> = [];
  const performance = document.defaultView?.performance;
  if (!performance) return diagnostics;
  Object.defineProperty(performance, "measure", {
    configurable: true,
    value: (name: string, options?: PerformanceMeasureOptions) => {
      if (!name.startsWith("planloop.quick-action-send.")) return;
      const detail = options?.detail as { phase?: unknown; result_code?: unknown } | undefined;
      if (typeof detail?.phase === "string" && typeof detail.result_code === "string") {
        diagnostics.push({ phase: detail.phase, result_code: detail.result_code });
      }
    },
  });
  return diagnostics;
}

function installNativeContenteditableEditor(
  dom: JSDOM,
  composer: HTMLElement,
  options: { lineBreak?: boolean; lineBreakAsSpaces?: boolean; lineBreakHtml?: boolean; multilineHtml?: boolean } = {},
) {
  const insertBreak = (selection: Selection, range: Range): void => {
    const breakNode = dom.window.document.createElement("br");
    range.deleteContents();
    range.insertNode(breakNode);
    const caret = dom.window.document.createRange();
    caret.setStartAfter(breakNode);
    caret.collapse(true);
    selection.removeAllRanges();
    selection.addRange(caret);
  };
  const execCommand = vi.fn((command: string, _showUi?: boolean, value?: string) => {
    const selection = dom.window.document.getSelection();
    if (!selection || selection.rangeCount === 0) return false;
    const range = selection.getRangeAt(0);
    if (command === "insertText" && typeof value === "string") {
      range.deleteContents();
      const textNode = dom.window.document.createTextNode(value);
      range.insertNode(textNode);
      const caret = dom.window.document.createRange();
      caret.setStartAfter(textNode);
      caret.collapse(true);
      selection.removeAllRanges();
      selection.addRange(caret);
      return true;
    }
    if (command === "insertLineBreak") {
      if (options.lineBreak === false) return false;
      if (options.lineBreakAsSpaces) {
        const spaces = dom.window.document.createTextNode("  ");
        range.insertNode(spaces);
        const caret = dom.window.document.createRange();
        caret.setStartAfter(spaces);
        caret.collapse(true);
        selection.removeAllRanges();
        selection.addRange(caret);
        return true;
      }
      insertBreak(selection, range);
      return true;
    }
    if (command === "insertHTML" && typeof value === "string") {
      if (value === "<br>") {
        if (options.lineBreakHtml === false) return false;
        insertBreak(selection, range);
        return true;
      }
      if (options.multilineHtml === false) return false;
      const template = dom.window.document.createElement("template");
      template.innerHTML = value;
      const fragment = template.content;
      const lastNode = fragment.lastChild;
      if (!lastNode) return false;
      range.deleteContents();
      range.insertNode(fragment);
      const caret = dom.window.document.createRange();
      caret.setStartAfter(lastNode);
      caret.collapse(true);
      selection.removeAllRanges();
      selection.addRange(caret);
      return true;
    }
    return false;
  });
  Object.defineProperty(dom.window.document, "execCommand", { configurable: true, value: execCommand });
  return execCommand;
}

function replaceContentEditableComposer(
  dom: JSDOM,
  composer: HTMLElement,
  parent = composer.parentElement!,
): HTMLElement {
  const replacement = dom.window.document.createElement("div");
  replacement.id = composer.id;
  replacement.setAttribute("contenteditable", "true");
  if (composer.hasAttribute("role")) replacement.setAttribute("role", composer.getAttribute("role")!);
  replacement.innerHTML = composer.innerHTML;
  Object.defineProperty(replacement, "isContentEditable", { value: true });
  Object.defineProperty(replacement, "getBoundingClientRect", {
    configurable: true,
    value: () => new dom.window.DOMRect(0, 100, 240, 32),
  });
  if (parent === composer.parentElement) composer.replaceWith(replacement);
  else {
    parent.append(replacement);
    composer.remove();
  }

  replacement.focus();
  const range = dom.window.document.createRange();
  range.selectNodeContents(replacement);
  range.collapse(false);
  const selection = dom.window.document.getSelection();
  selection?.removeAllRanges();
  selection?.addRange(range);
  return replacement;
}

function flushQuickActionCaretFrame(dom: JSDOM): Promise<void> {
  return new Promise(resolve => dom.window.setTimeout(resolve, 20));
}

describe("quick action composer insertion", () => {
  it("pastes textarea content with native newlines and insertFromPaste events", () => {
    const dom = createDom();
    const composer = dom.window.document.querySelector<HTMLTextAreaElement>("textarea")!;
    const inputTypes: string[] = [];
    composer.addEventListener("beforeinput", event => inputTypes.push((event as InputEvent).inputType));
    composer.value = "前文";
    composer.focus();
    composer.setSelectionRange(2, 2);

    expect(pasteComposer(dom.window.document, "第一行\n第二行")).toBe(true);
    expect(composer.value).toBe("前文第一行\n第二行");
    expect(inputTypes).toEqual(["insertFromPaste"]);
  });

  it("pastes contenteditable text as visible line breaks", () => {
    const dom = createDom(`<main><div id="prompt-textarea" contenteditable="true">原文</div></main>`);
    const composer = dom.window.document.querySelector<HTMLElement>("#prompt-textarea")!;
    Object.defineProperty(composer, "isContentEditable", { value: true });
    composer.focus();

    expect(pasteComposer(dom.window.document, "第一行\n第二行")).toBe(true);
    expect(composer.innerHTML).toContain("<br>");
    expect(composer.textContent).toContain("第一行");
    expect(composer.textContent).toContain("第二行");
  });

  it("fills contenteditable quick-action prompts with visible line breaks", () => {
    const dom = createDom(`<main><div id="prompt-textarea" contenteditable="true"></div></main>`);
    const composer = dom.window.document.querySelector<HTMLElement>("#prompt-textarea")!;
    Object.defineProperty(composer, "isContentEditable", { value: true });
    composer.focus();

    const prompt = "第一段\n\n**第二段**：\n1. 第一項\n2. 第二項";
    expect(fillComposer(dom.window.document, prompt)).toBe(true);
    expect(composer.innerHTML).toBe("第一段<br><br>**第二段**：<br>1. 第一項<br>2. 第二項");
    expect(composer.textContent).toContain("**第二段**：");
    expect(composer.textContent).toContain("1. 第一項");
    expect(composer.textContent).toContain("2. 第二項");

    const selection = dom.window.document.getSelection();
    expect(selection?.rangeCount).toBe(1);
    expect(selection?.anchorNode).toBe(composer);
    expect(selection?.anchorOffset).toBe(composer.childNodes.length);
  });

  it("fills a Quick Action composer without a delayed caret edit", async () => {
    const dom = createDom(`<main><div id="prompt-textarea" contenteditable="true"></div></main>`);
    const composer = dom.window.document.querySelector<HTMLElement>("#prompt-textarea")!;
    Object.defineProperty(composer, "isContentEditable", { value: true });
    composer.focus();
    const execCommand = installNativeContenteditableEditor(dom, composer);
    const prompt = "這改動的效果是？";

    await expect(fillQuickActionComposerWithResult(dom.window.document, prompt, null, composer)).resolves.toEqual({ status: "FILLED" });
    expect(execCommand.mock.calls).toEqual([["insertText", false, prompt]]);
    await flushQuickActionCaretFrame(dom);
    expect(execCommand.mock.calls).toEqual([["insertText", false, prompt]]);
    expect(composer.innerHTML).toBe(prompt);
    const selection = dom.window.document.getSelection();
    expect(selection?.isCollapsed).toBe(true);
    expect(selection?.anchorNode).toBe(composer);
    expect(selection?.anchorOffset).toBe(composer.childNodes.length);
    dom.window.close();
  });

  it("does not edit a React-replaced composer after the host update", async () => {
    const dom = createDom(`<main><form id="composer-form"><div id="prompt-textarea" contenteditable="true"></div></form></main>`);
    const composer = dom.window.document.querySelector<HTMLElement>("#prompt-textarea")!;
    Object.defineProperty(composer, "isContentEditable", { value: true });
    composer.focus();
    const execCommand = installNativeContenteditableEditor(dom, composer);
    const prompt = "React 更新後仍保留的提示詞";
    let replacement: HTMLElement | null = null;
    Object.defineProperty(dom.window.performance, "measure", {
      configurable: true,
      value: vi.fn(() => {
        replacement = replaceContentEditableComposer(dom, composer);
      }),
    });

    await expect(fillQuickActionComposerWithResult(dom.window.document, prompt, null, composer)).resolves.toEqual({ status: "FILLED" });
    expect(composer.isConnected).toBe(false);
    expect(replacement).not.toBeNull();
    expect(execCommand.mock.calls).toEqual([["insertText", false, prompt]]);
    await flushQuickActionCaretFrame(dom);
    expect(execCommand.mock.calls).toEqual([["insertText", false, prompt]]);
    expect(replacement?.textContent).toBe(prompt);
    expect(replacement?.innerHTML).toBe(prompt);
    dom.window.close();
  });

  it("does not accept a replacement composer in another form", async () => {
    const dom = createDom(`
      <main>
        <form id="original-form"><div id="prompt-textarea" contenteditable="true"></div></form>
        <form id="other-form"></form>
      </main>
    `);
    const composer = dom.window.document.querySelector<HTMLElement>("#prompt-textarea")!;
    const otherForm = dom.window.document.querySelector<HTMLElement>("#other-form")!;
    Object.defineProperty(composer, "isContentEditable", { value: true });
    composer.focus();
    const execCommand = installNativeContenteditableEditor(dom, composer);
    const prompt = "只應留在原 composer 的提示詞";
    Object.defineProperty(dom.window.performance, "measure", {
      configurable: true,
      value: vi.fn(() => replaceContentEditableComposer(dom, composer, otherForm)),
    });

    await expect(fillQuickActionComposerWithResult(dom.window.document, prompt, null, composer))
      .resolves.toEqual({ status: "BLOCKED", reason: "COMPOSER_REPLACED" });
    await flushQuickActionCaretFrame(dom);
    expect(execCommand.mock.calls).toEqual([["insertText", false, prompt]]);
    expect(otherForm.querySelector("#prompt-textarea")?.textContent).toBe(prompt);
    dom.window.close();
  });

  it("does not perform a delayed composer edit after the conversation route changes", async () => {
    const dom = createDom(`<main><div id="prompt-textarea" contenteditable="true"></div></main>`);
    const composer = dom.window.document.querySelector<HTMLElement>("#prompt-textarea")!;
    Object.defineProperty(composer, "isContentEditable", { value: true });
    composer.focus();
    const execCommand = installNativeContenteditableEditor(dom, composer);
    const prompt = "不可跨對話執行的便利換行";
    Object.defineProperty(dom.window.performance, "measure", {
      configurable: true,
      value: vi.fn(() => dom.window.history.pushState({}, "", "/c/B")),
    });

    await expect(fillQuickActionComposerWithResult(dom.window.document, prompt, null, composer)).resolves.toEqual({ status: "FILLED" });
    await flushQuickActionCaretFrame(dom);
    expect(execCommand.mock.calls).toEqual([["insertText", false, prompt]]);
    expect(composer.textContent).toBe(prompt);
    dom.window.close();
  });

  it("does not steal focus after the user moves to another composer following fill", async () => {
    const dom = createDom(`
      <main>
        <form id="quick-action-form"><div id="prompt-textarea" contenteditable="true"></div></form>
        <form><textarea aria-label="Another composer"></textarea></form>
      </main>
    `);
    const composer = dom.window.document.querySelector<HTMLElement>("#prompt-textarea")!;
    const otherComposer = dom.window.document.querySelector<HTMLTextAreaElement>('textarea[aria-label="Another composer"]')!;
    Object.defineProperty(composer, "isContentEditable", { value: true });
    composer.focus();
    const execCommand = installNativeContenteditableEditor(dom, composer);
    const prompt = "保持使用者目前焦點的提示詞";

    await expect(fillQuickActionComposerWithResult(dom.window.document, prompt, null, composer)).resolves.toEqual({ status: "FILLED" });
    otherComposer.focus();
    await flushQuickActionCaretFrame(dom);

    expect(execCommand.mock.calls).toEqual([["insertText", false, prompt]]);
    expect(dom.window.document.activeElement).toBe(otherComposer);
    dom.window.close();
  });

  it("recovers an empty-composer native rollback once and reports filled only after the host render keeps the prompt", async () => {
    const dom = createDom(`<main><form id="composer-form"><div id="prompt-textarea" contenteditable="true"></div></form></main>`);
    const form = dom.window.document.querySelector<HTMLElement>("#composer-form")!;
    const composer = dom.window.document.querySelector<HTMLElement>("#prompt-textarea")!;
    Object.defineProperty(composer, "isContentEditable", { value: true });
    composer.focus();
    const execCommand = installNativeContenteditableEditor(dom, composer);
    const nativeImplementation = execCommand.getMockImplementation()!;
    let currentComposer = composer;
    const prompt = "經過宿主回繪後保留的提示詞";
    execCommand.mockImplementation((command, showUi, value) => {
      const result = nativeImplementation(command, showUi, value);
      if (command === "insertText") {
        dom.window.setTimeout(() => {
          currentComposer = replaceContentEditableComposer(dom, currentComposer, form);
          currentComposer.innerHTML = "<p data-empty-paragraph=\"true\"><br></p>";
        }, 0);
      }
      return result;
    });

    await expect(fillQuickActionComposerWithResult(dom.window.document, prompt, null, composer))
      .resolves.toEqual({ status: "FILLED" });
    expect(currentComposer.textContent).toBe(prompt);
    expect(execCommand.mock.calls).toEqual([["insertText", false, prompt]]);
    await flushQuickActionCaretFrame(dom);
    expect(currentComposer.innerHTML).toBe(prompt);
    dom.window.close();
  });

  it("notifies the host editor when execCommand mutates content without emitting an input event", async () => {
    const dom = createDom(`<main><form id="composer-form"><div id="prompt-textarea" contenteditable="true"></div></form></main>`);
    const composer = dom.window.document.querySelector<HTMLElement>("#prompt-textarea")!;
    Object.defineProperty(composer, "isContentEditable", { value: true });
    composer.focus();
    installNativeContenteditableEditor(dom, composer);
    const prompt = "宿主收到輸入事件後保留這段文字";
    let hostOwnedText = "";
    composer.addEventListener("input", event => {
      const input = event as InputEvent;
      if (!input.isTrusted && input.inputType === "insertText" && input.data === prompt) {
        hostOwnedText = composer.textContent ?? "";
        dom.window.setTimeout(() => {
          if (composer.isConnected && hostOwnedText === prompt) {
            composer.innerHTML = `<p>${hostOwnedText}</p>`;
          }
        }, 0);
      }
    });

    await expect(fillQuickActionComposerWithResult(dom.window.document, prompt, null, composer))
      .resolves.toEqual({ status: "FILLED" });
    expect(hostOwnedText).toBe(prompt);
    expect(composer.innerHTML).toBe(`<p>${prompt}</p>`);
    dom.window.close();
  });

  it("does not report FILLED when the host re-renders and rolls back both bounded insertion attempts", async () => {
    const dom = createDom(`<main><form id="composer-form"><div id="prompt-textarea" contenteditable="true"></div></form></main>`);
    const form = dom.window.document.querySelector<HTMLElement>("#composer-form")!;
    const composer = dom.window.document.querySelector<HTMLElement>("#prompt-textarea")!;
    Object.defineProperty(composer, "isContentEditable", { value: true });
    composer.focus();
    const execCommand = installNativeContenteditableEditor(dom, composer);
    const nativeImplementation = execCommand.getMockImplementation()!;
    let currentComposer = composer;
    const resetToHostEmptyState = (editedComposer: HTMLElement): void => {
      if (!editedComposer.isConnected) return;
      currentComposer = replaceContentEditableComposer(dom, editedComposer, form);
      currentComposer.innerHTML = "<p data-empty-paragraph=\"true\"><br></p>";
    };
    execCommand.mockImplementation((command, showUi, value) => {
      const result = nativeImplementation(command, showUi, value);
      if (command === "insertText") dom.window.setTimeout(() => resetToHostEmptyState(currentComposer), 0);
      return result;
    });
    form.addEventListener("input", event => {
      const target = event.target;
      if (target instanceof dom.window.HTMLElement && target.isContentEditable) {
        dom.window.setTimeout(() => resetToHostEmptyState(target), 0);
      }
    }, true);
    const prompt = "不得將同步 DOM 插入誤報為已填入";

    await expect(fillQuickActionComposerWithResult(dom.window.document, prompt, null, composer))
      .resolves.toEqual({ status: "BLOCKED", reason: "HOST_COMMIT_NOT_PERSISTED" });
    expect(currentComposer.textContent).toBe("");
    expect(currentComposer.textContent).not.toContain(prompt);
    dom.window.close();
  });

  it("keeps a prompt-provided trailing newline without a follow-up edit", async () => {
    const dom = createDom(`<main><div id="prompt-textarea" contenteditable="true"></div></main>`);
    const composer = dom.window.document.querySelector<HTMLElement>("#prompt-textarea")!;
    Object.defineProperty(composer, "isContentEditable", { value: true });
    composer.focus();
    const execCommand = installNativeContenteditableEditor(dom, composer);

    await expect(fillQuickActionComposerWithResult(dom.window.document, "第一行\n", null, composer)).resolves.toEqual({ status: "FILLED" });
    expect(execCommand.mock.calls).toEqual([[
      "insertHTML",
      false,
      "第一行<br>",
    ]]);
    expect(composer.innerHTML).toBe("第一行<br>");
    dom.window.close();
  });

  it("inserts a multiline quick-action prompt in one safe native HTML transaction", () => {
    const dom = createDom(`<main><div id="prompt-textarea" contenteditable="true"></div></main>`);
    const composer = dom.window.document.querySelector<HTMLElement>("#prompt-textarea")!;
    Object.defineProperty(composer, "isContentEditable", { value: true });
    composer.focus();
    const beforeInput = vi.fn();
    const input = vi.fn();
    composer.addEventListener("beforeinput", beforeInput);
    composer.addEventListener("input", input);
    const execCommand = installNativeContenteditableEditor(dom, composer);

    const prompt = "第一段\n\n**第二段**：\n1. 第一項\n2. 第二項";
    expect(fillComposer(dom.window.document, prompt)).toBe(true);
    expect(execCommand.mock.calls).toEqual([[
      "insertHTML",
      false,
      "第一段<br><br>**第二段**：<br>1. 第一項<br>2. 第二項",
    ]]);
    expect(composer.innerHTML).toBe("第一段<br><br>**第二段**：<br>1. 第一項<br>2. 第二項");
    expect(composer.textContent).toBe("第一段**第二段**：1. 第一項2. 第二項");
    expect(composer.querySelectorAll("br")).toHaveLength(4);
    expect(beforeInput).not.toHaveBeenCalled();
    expect(input).not.toHaveBeenCalled();
    const selection = dom.window.document.getSelection();
    expect(selection?.rangeCount).toBe(1);
    expect(selection?.isCollapsed).toBe(true);
    expect(composer.contains(selection?.anchorNode ?? null)).toBe(true);
    expect(selection?.anchorNode).toBe(composer);
    expect(selection?.anchorOffset).toBe(composer.childNodes.length);
  });

  it("falls back to native line-break commands when the multiline HTML command is cleanly rejected", () => {
    const dom = createDom(`<main><div id="prompt-textarea" contenteditable="true"></div></main>`);
    const composer = dom.window.document.querySelector<HTMLElement>("#prompt-textarea")!;
    Object.defineProperty(composer, "isContentEditable", { value: true });
    composer.focus();
    const beforeInput = vi.fn();
    const input = vi.fn();
    composer.addEventListener("beforeinput", beforeInput);
    composer.addEventListener("input", input);
    const execCommand = installNativeContenteditableEditor(dom, composer, {
      lineBreak: false,
      multilineHtml: false,
    });

    expect(fillComposer(dom.window.document, "第一行\n第二行")).toBe(true);
    expect(execCommand.mock.calls).toEqual([
      ["insertHTML", false, "第一行<br>第二行"],
      ["insertText", false, "第一行"],
      ["insertLineBreak", false],
      ["insertHTML", false, "<br>"],
      ["insertText", false, "第二行"],
    ]);
    expect(composer.innerHTML).toBe("第一行<br>第二行");
    expect(beforeInput).not.toHaveBeenCalled();
    expect(input).not.toHaveBeenCalled();
  });

  it("normalizes CRLF and escapes HTML-like prompt text in the fast transaction", () => {
    const dom = createDom(`<main><div id="prompt-textarea" contenteditable="true"></div></main>`);
    const composer = dom.window.document.querySelector<HTMLElement>("#prompt-textarea")!;
    Object.defineProperty(composer, "isContentEditable", { value: true });
    composer.focus();
    const execCommand = installNativeContenteditableEditor(dom, composer);

    const prompt = "<b>literal</b>\r\n\r\n**Markdown**";
    expect(fillComposer(dom.window.document, prompt)).toBe(true);
    expect(execCommand.mock.calls).toEqual([
      ["insertHTML", false, "&lt;b&gt;literal&lt;/b&gt;<br><br>**Markdown**"],
    ]);
    expect(composer.innerHTML).toBe("&lt;b&gt;literal&lt;/b&gt;<br><br>**Markdown**");
    expect(composer.querySelector("b")).toBeNull();
    expect(composer.textContent).toBe("<b>literal</b>**Markdown**");
  });

  it("falls back safely when the host-native editing transaction throws", () => {
    const dom = createDom(`<main><div id="prompt-textarea" contenteditable="true"></div></main>`);
    const composer = dom.window.document.querySelector<HTMLElement>("#prompt-textarea")!;
    Object.defineProperty(composer, "isContentEditable", { value: true });
    composer.focus();
    const beforeInput = vi.fn();
    composer.addEventListener("beforeinput", beforeInput);
    const execCommand = vi.fn(() => { throw new Error("unsupported editing command"); });
    Object.defineProperty(dom.window.document, "execCommand", { configurable: true, value: execCommand });

    expect(fillComposer(dom.window.document, "第一行\n第二行")).toBe(true);
    expect(execCommand.mock.calls).toEqual([
      ["insertHTML", false, "第一行<br>第二行"],
      ["insertText", false, "第一行"],
    ]);
    expect(beforeInput).toHaveBeenCalledTimes(1);
    expect(composer.innerHTML).toBe("第一行<br>第二行");
  });

  it("falls back when a native command reports success without changing the composer", () => {
    const dom = createDom(`<main><div id="prompt-textarea" contenteditable="true"></div></main>`);
    const composer = dom.window.document.querySelector<HTMLElement>("#prompt-textarea")!;
    Object.defineProperty(composer, "isContentEditable", { value: true });
    composer.focus();
    const beforeInput = vi.fn();
    composer.addEventListener("beforeinput", beforeInput);
    const execCommand = vi.fn(() => true);
    Object.defineProperty(dom.window.document, "execCommand", { configurable: true, value: execCommand });

    expect(fillComposer(dom.window.document, "第一行\n第二行")).toBe(true);
    expect(execCommand).toHaveBeenCalledWith("insertHTML", false, "第一行<br>第二行");
    expect(execCommand).toHaveBeenCalledWith("insertText", false, "第一行");
    expect(beforeInput).toHaveBeenCalledTimes(1);
    expect(composer.innerHTML).toBe("第一行<br>第二行");
  });

  it("does not trust a ProseMirror no-op command without native input evidence", () => {
    const dom = createDom(`<main><div id="prompt-textarea" class="ProseMirror" data-virtualkeyboard="true" contenteditable="true"></div></main>`);
    const composer = dom.window.document.querySelector<HTMLElement>("#prompt-textarea")!;
    Object.defineProperty(composer, "isContentEditable", { value: true });
    composer.focus();
    const beforeInput = vi.fn();
    composer.addEventListener("beforeinput", beforeInput);
    const execCommand = vi.fn(() => false);
    Object.defineProperty(dom.window.document, "execCommand", { configurable: true, value: execCommand });

    expect(fillComposer(dom.window.document, "第一行\n第二行")).toBe(true);
    expect(execCommand).toHaveBeenCalledWith("insertHTML", false, "第一行<br>第二行");
    expect(execCommand).toHaveBeenCalledWith("insertText", false, "第一行");
    expect(beforeInput).toHaveBeenCalledTimes(1);
    expect(composer.innerHTML).toBe("第一行<br>第二行");
  });

  it("keeps HTML-like multiline prompt text literal and inert on the fast path", () => {
    const dom = createDom(`<main><div id="prompt-textarea" contenteditable="true"></div></main>`);
    const composer = dom.window.document.querySelector<HTMLElement>("#prompt-textarea")!;
    Object.defineProperty(composer, "isContentEditable", { value: true });
    composer.focus();

    const prompt = "<script>alert(1)</script>\n<img src=x onerror=alert(2)>";
    const execCommand = installNativeContenteditableEditor(dom, composer);
    expect(fillComposer(dom.window.document, prompt)).toBe(true);
    expect(execCommand).toHaveBeenCalledWith(
      "insertHTML",
      false,
      "&lt;script&gt;alert(1)&lt;/script&gt;<br>&lt;img src=x onerror=alert(2)&gt;",
    );
    expect(composer.innerHTML).toBe("&lt;script&gt;alert(1)&lt;/script&gt;<br>&lt;img src=x onerror=alert(2)&gt;");
    expect(composer.querySelector("script, img")).toBeNull();
    expect(composer.textContent).toContain("<script>alert(1)</script>");
    expect(composer.textContent).toContain("<img src=x onerror=alert(2)>");
  });

  it("fails closed after a partial native mutation instead of duplicating through fallback", () => {
    const dom = createDom(`<main><div id="prompt-textarea" contenteditable="true"></div></main>`);
    const composer = dom.window.document.querySelector<HTMLElement>("#prompt-textarea")!;
    Object.defineProperty(composer, "isContentEditable", { value: true });
    composer.focus();
    const beforeInput = vi.fn();
    composer.addEventListener("beforeinput", beforeInput);
    const execCommand = vi.fn((command: string, _showUi?: boolean, value?: string) => {
      if (command === "insertText" && value === "第一行") {
        const selection = dom.window.document.getSelection()!;
        const range = selection.getRangeAt(0);
        const textNode = dom.window.document.createTextNode(value);
        range.insertNode(textNode);
        const caret = dom.window.document.createRange();
        caret.setStartAfter(textNode);
        caret.collapse(true);
        selection.removeAllRanges();
        selection.addRange(caret);
        return true;
      }
      return false;
    });
    Object.defineProperty(dom.window.document, "execCommand", { configurable: true, value: execCommand });

    expect(fillComposer(dom.window.document, "第一行\n第二行")).toBe(false);
    expect(execCommand.mock.calls).toEqual([
      ["insertHTML", false, "第一行<br>第二行"],
      ["insertText", false, "第一行"],
      ["insertLineBreak", false],
      ["insertHTML", false, "<br>"],
    ]);
    expect(composer.innerHTML).toBe("第一行");
    expect(beforeInput).not.toHaveBeenCalled();
  });

  it("treats a false command result with a synchronous mutation as partial", () => {
    const dom = createDom(`<main><div id="prompt-textarea" contenteditable="true"></div></main>`);
    const composer = dom.window.document.querySelector<HTMLElement>("#prompt-textarea")!;
    Object.defineProperty(composer, "isContentEditable", { value: true });
    composer.focus();
    const beforeInput = vi.fn();
    composer.addEventListener("beforeinput", beforeInput);
    const execCommand = vi.fn((command: string, _showUi?: boolean, value?: string) => {
      if (command !== "insertText" || typeof value !== "string") return false;
      composer.textContent = value;
      return false;
    });
    Object.defineProperty(dom.window.document, "execCommand", { configurable: true, value: execCommand });

    expect(fillComposer(dom.window.document, "第一行\n第二行")).toBe(false);
    expect(execCommand).toHaveBeenCalledWith("insertHTML", false, "第一行<br>第二行");
    expect(execCommand).toHaveBeenCalledWith("insertText", false, "第一行");
    expect(execCommand).not.toHaveBeenCalledWith("insertHTML", false, "<br>");
    expect(composer.textContent).toBe("第一行");
    expect(beforeInput).not.toHaveBeenCalled();
  });

  it("accepts a host commit when the final native command reports false after the complete edit", () => {
    const dom = createDom(`<main><div id="prompt-textarea" contenteditable="true"></div></main>`);
    const composer = dom.window.document.querySelector<HTMLElement>("#prompt-textarea")!;
    Object.defineProperty(composer, "isContentEditable", { value: true });
    Object.defineProperty(composer, "innerText", {
      configurable: true,
      get: () => composer.innerHTML.replace(/<br>/g, "\n"),
    });
    composer.focus();
    const insertBreak = (selection: Selection, range: Range): void => {
      const br = dom.window.document.createElement("br");
      range.insertNode(br);
      const caret = dom.window.document.createRange();
      caret.setStartAfter(br);
      caret.collapse(true);
      selection.removeAllRanges();
      selection.addRange(caret);
    };
    const execCommand = vi.fn((command: string, _showUi?: boolean, value?: string) => {
      const selection = dom.window.document.getSelection()!;
      const range = selection.getRangeAt(0);
      if (command === "insertText" && typeof value === "string") {
        const node = dom.window.document.createTextNode(value);
        range.insertNode(node);
        const caret = dom.window.document.createRange();
        caret.setStartAfter(node);
        caret.collapse(true);
        selection.removeAllRanges();
        selection.addRange(caret);
        const isFinal = value === "第二行";
        return !isFinal;
      }
      if (command === "insertLineBreak") {
        insertBreak(selection, range);
        return true;
      }
      return false;
    });
    Object.defineProperty(dom.window.document, "execCommand", { configurable: true, value: execCommand });

    expect(fillComposer(dom.window.document, "第一行\n第二行")).toBe(true);
    expect(composer.innerHTML).toBe("第一行<br>第二行");
    expect(execCommand).toHaveBeenCalledWith("insertHTML", false, "第一行<br>第二行");
    expect(execCommand).toHaveBeenCalledWith("insertText", false, "第二行");
  });

  it("accepts a complete native replacement when the selected range is shorter than the prompt", () => {
    const dom = createDom(`<main><div id="prompt-textarea" contenteditable="true">舊文字</div></main>`);
    const composer = dom.window.document.querySelector<HTMLElement>("#prompt-textarea")!;
    Object.defineProperty(composer, "isContentEditable", { value: true });
    Object.defineProperty(composer, "innerText", {
      configurable: true,
      get: () => composer.innerHTML.replace(/<br>/g, "\n"),
    });
    composer.focus();
    const initialRange = dom.window.document.createRange();
    initialRange.setStart(composer.firstChild!, 0);
    initialRange.setEnd(composer.firstChild!, 3);
    const initialSelection = dom.window.document.getSelection()!;
    initialSelection.removeAllRanges();
    initialSelection.addRange(initialRange);
    const savedSelection = { composer, range: initialRange.cloneRange() };
    const execCommand = vi.fn((command: string, _showUi?: boolean, value?: string) => {
      const selection = dom.window.document.getSelection()!;
      const range = selection.getRangeAt(0);
      if (command === "insertText" && typeof value === "string") {
        range.deleteContents();
        const node = dom.window.document.createTextNode(value);
        range.insertNode(node);
        const caret = dom.window.document.createRange();
        caret.setStartAfter(node);
        caret.collapse(true);
        selection.removeAllRanges();
        selection.addRange(caret);
        return value !== "第二行";
      }
      if (command === "insertLineBreak") {
        const br = dom.window.document.createElement("br");
        range.insertNode(br);
        const caret = dom.window.document.createRange();
        caret.setStartAfter(br);
        caret.collapse(true);
        selection.removeAllRanges();
        selection.addRange(caret);
        return true;
      }
      return false;
    });
    Object.defineProperty(dom.window.document, "execCommand", { configurable: true, value: execCommand });

    expect(fillComposer(dom.window.document, "第一行\n第二行", savedSelection, composer)).toBe(true);
    expect(composer.innerHTML).toBe("第一行<br>第二行");
    expect(execCommand).toHaveBeenCalledWith("insertHTML", false, "第一行<br>第二行");
  });

  it("records numeric-only quick-action fill measurements", () => {
    const dom = createDom(`<main><div id="prompt-textarea" contenteditable="true"></div></main>`);
    const composer = dom.window.document.querySelector<HTMLElement>("#prompt-textarea")!;
    Object.defineProperty(composer, "isContentEditable", { value: true });
    composer.focus();
    const records: Array<{ name: string; options: { detail?: unknown } }> = [];
    Object.defineProperty(dom.window.performance, "measure", {
      configurable: true,
      value: (name: string, options: { detail?: unknown }) => records.push({ name, options }),
    });
    installNativeContenteditableEditor(dom, composer);
    const prompt = "長文<&\n第二行";

    expect(fillComposer(dom.window.document, prompt)).toBe(true);
    expect(records).toHaveLength(1);
    expect(records[0]?.name).toMatch(/^planloop\.quick-action-fill\.\d+$/);
    expect(records[0]?.options.detail).toEqual(expect.objectContaining({
      quick_action_chars: 8,
      quick_action_lines: 2,
      native_transaction_count: 1,
    }));
    expect(Object.values(records[0]?.options.detail as Record<string, unknown>)
      .every(value => typeof value === "number")).toBe(true);
    expect(JSON.stringify(records[0]?.options.detail)).not.toContain(prompt);
  });

  it("uses the host editing transaction when execCommand is available", () => {
    const dom = createDom(`<main><div id="prompt-textarea" contenteditable="true">原文</div></main>`);
    const composer = dom.window.document.querySelector<HTMLElement>("#prompt-textarea")!;
    Object.defineProperty(composer, "isContentEditable", { value: true });
    composer.focus();
    const execCommand = vi.fn((command: string, _showUi?: boolean, value?: string) => {
      if (command !== "insertText" || typeof value !== "string") return false;
      composer.textContent = `${composer.textContent ?? ""}${value}`;
      return true;
    });
    Object.defineProperty(dom.window.document, "execCommand", { configurable: true, value: execCommand });

    expect(pasteComposer(dom.window.document, " host text")).toBe(true);
    expect(execCommand).toHaveBeenCalledWith("insertText", false, " host text");
    expect(composer.textContent).toBe("原文 host text");
  });

  it("preserves safe clipboard HTML such as YAML code blocks in a contenteditable", () => {
    const dom = createDom(`<main><div id="prompt-textarea" contenteditable="true"></div></main>`);
    const composer = dom.window.document.querySelector<HTMLElement>("#prompt-textarea")!;
    Object.defineProperty(composer, "isContentEditable", { value: true });
    composer.focus();

    expect(pasteComposer(
      dom.window.document,
      "result: READY_FOR_PM_READONLY_ACCEPTANCE",
      null,
      `<pre><code class="language-yaml">result: READY_FOR_PM_READONLY_ACCEPTANCE</code></pre><script>document.body.dataset.xss = 'true'</script>`,
    )).toBe(true);
    expect(composer.querySelector("pre > code")?.textContent).toContain("READY_FOR_PM_READONLY_ACCEPTANCE");
    expect(composer.querySelector("pre > code")?.className).toBe("language-yaml");
    expect(composer.querySelector("script")).toBeNull();
  });

  it("honors a canceled beforeinput before mutating a textarea", () => {
    const dom = createDom();
    const composer = dom.window.document.querySelector<HTMLTextAreaElement>("textarea")!;
    const beforeValues: string[] = [];
    let inputEvents = 0;
    composer.addEventListener("beforeinput", event => {
      beforeValues.push(composer.value);
      event.preventDefault();
    });
    composer.addEventListener("input", () => { inputEvents += 1; });
    composer.value = "existing";
    composer.focus();
    composer.setSelectionRange(composer.value.length, composer.value.length);

    expect(pasteComposer(dom.window.document, "new clipboard text")).toBe(false);
    expect(beforeValues).toEqual(["existing"]);
    expect(composer.value).toBe("existing");
    expect(inputEvents).toBe(0);
  });

  it("honors a canceled beforeinput before mutating contenteditable HTML", () => {
    const dom = createDom('<main><div id="prompt-textarea" contenteditable="true"><p>existing</p></div></main>');
    const composer = dom.window.document.querySelector<HTMLElement>("#prompt-textarea")!;
    Object.defineProperty(composer, "isContentEditable", { value: true });
    const beforeHtml: string[] = [];
    let inputEvents = 0;
    composer.addEventListener("beforeinput", event => {
      beforeHtml.push(composer.innerHTML);
      event.preventDefault();
    });
    composer.addEventListener("input", () => { inputEvents += 1; });
    const originalHtml = composer.innerHTML;

    expect(pasteComposer(dom.window.document, "new clipboard text", null, "<strong>new clipboard text</strong>")).toBe(false);
    expect(beforeHtml).toEqual([originalHtml]);
    expect(composer.innerHTML).toBe(originalHtml);
    expect(inputEvents).toBe(0);
  });

  it("honors a canceled beforeinput when filling a textarea", () => {
    const dom = createDom();
    const composer = dom.window.document.querySelector<HTMLTextAreaElement>("textarea")!;
    const beforeValues: string[] = [];
    let inputEvents = 0;
    composer.addEventListener("beforeinput", event => {
      beforeValues.push(composer.value);
      event.preventDefault();
    });
    composer.addEventListener("input", () => { inputEvents += 1; });
    composer.value = "existing";
    composer.focus();
    composer.setSelectionRange(composer.value.length, composer.value.length);

    expect(fillComposer(dom.window.document, "new prompt")).toBe(false);
    expect(beforeValues).toEqual(["existing"]);
    expect(composer.value).toBe("existing");
    expect(inputEvents).toBe(0);
  });

  it("honors a canceled beforeinput when filling contenteditable", () => {
    const dom = createDom('<main><div id="prompt-textarea" contenteditable="true"><p>existing</p></div></main>');
    const composer = dom.window.document.querySelector<HTMLElement>("#prompt-textarea")!;
    Object.defineProperty(composer, "isContentEditable", { value: true });
    const beforeHtml: string[] = [];
    let inputEvents = 0;
    composer.addEventListener("beforeinput", event => {
      beforeHtml.push(composer.innerHTML);
      event.preventDefault();
    });
    composer.addEventListener("input", () => { inputEvents += 1; });
    const originalHtml = composer.innerHTML;

    expect(fillComposer(dom.window.document, "new prompt")).toBe(false);
    expect(beforeHtml).toEqual([originalHtml]);
    expect(composer.innerHTML).toBe(originalHtml);
    expect(inputEvents).toBe(0);
  });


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

  it("inserts into the current ChatGPT prompt contenteditable without a Lexical marker", () => {
    const dom = createDom(`<main><div id="prompt-textarea" contenteditable="true">hello</div></main>`);
    const composer = dom.window.document.querySelector<HTMLElement>("#prompt-textarea")!;
    Object.defineProperty(composer, "isContentEditable", { value: true });
    composer.focus();
    const range = dom.window.document.createRange();
    range.setStart(composer.firstChild!, 2);
    range.setEnd(composer.firstChild!, 2);
    const selection = dom.window.getSelection()!;
    selection.removeAllRanges();
    selection.addRange(range);

    expect(fillComposer(dom.window.document, "X")).toBe(true);
    expect(composer.textContent).toBe("heXllo");
  });

  it("uses the visible contenteditable when an old hidden textarea remains in the DOM", () => {
    const dom = createDom(`
      <main>
        <textarea aria-label="Message" style="display:none"></textarea>
        <div contenteditable="true" data-lexical-editor="true"></div>
      </main>
    `);
    const composer = dom.window.document.querySelector<HTMLElement>("[contenteditable='true']")!;
    Object.defineProperty(composer, "isContentEditable", { value: true });

    expect(fillComposer(dom.window.document, "提示")).toBe(true);
    expect(composer.textContent).toBe("提示");
    expect(dom.window.document.querySelector("textarea")?.value).toBe("");
  });

  it("submits a contenteditable composer through a localized send button", () => {
    const dom = createDom(`
      <main>
        <form data-chatgpt-composer>
          <div id="prompt-textarea" role="textbox" contenteditable="true">草稿</div>
          <section data-planloop-owned="quick-actions">
            <button aria-label="記事：一次插入後送出" type="button">↵</button>
          </section>
          <button aria-label="傳送訊息" type="button">送出</button>
        </form>
      </main>
    `);
    const composer = dom.window.document.querySelector<HTMLElement>("#prompt-textarea")!;
    Object.defineProperty(composer, "isContentEditable", { value: true });
    const send = dom.window.document.querySelector<HTMLButtonElement>("button[aria-label='傳送訊息']")!;
    let clicked = false;
    send.addEventListener("click", () => { clicked = true; });

    expect(submitComposer(dom.window.document)).toBe(true);
    expect(clicked).toBe(true);
  });

  it("ignores hidden and extension-owned duplicates when resolving the host send control", () => {
    const dom = createDom(`
      <form data-testid="composer">
        <div id="prompt-textarea" contenteditable="true">草稿</div>
        <button aria-label="傳送訊息" style="display:none">hidden</button>
        <button aria-label="傳送訊息">送出</button>
        <div data-planloop-owned="quick-actions"><button aria-label="傳送訊息">↵</button></div>
      </form>
    `);
    const composer = dom.window.document.querySelector<HTMLElement>("#prompt-textarea")!;
    Object.defineProperty(composer, "isContentEditable", { value: true });
    const send = dom.window.document.querySelector<HTMLButtonElement>("form > button[aria-label='傳送訊息']:not([style])")!;
    let clicked = 0;
    send.addEventListener("click", () => { clicked += 1; });

    expect(isComposerSendReady(dom.window.document)).toBe(true);
    expect(submitComposer(dom.window.document)).toBe(true);
    expect(clicked).toBe(1);
  });

  it("resolves a visible send button outside the composer shell when it owns the same form", () => {
    const dom = createDom(`
      <form id="composer-form">
        <div data-testid="composer-shell"><textarea aria-label="Message"></textarea></div>
      </form>
      <button type="submit" form="composer-form" aria-label="傳送訊息">送出</button>
    `);
    const send = dom.window.document.querySelector<HTMLButtonElement>("button[form='composer-form']")!;
    let clicked = 0;
    send.addEventListener("click", () => { clicked += 1; });

    expect(isComposerSendReady(dom.window.document)).toBe(true);
    expect(submitComposer(dom.window.document)).toBe(true);
    expect(clicked).toBe(1);
  });

  it("fails closed when a composer exposes multiple native send controls", () => {
    const dom = createDom(`
      <form id="composer-form">
        <textarea aria-label="Message"></textarea>
        <button type="button" aria-label="傳送訊息">generic</button>
      </form>
      <button type="submit" form="composer-form" data-testid="send-button">exact</button>
    `);
    const exact = dom.window.document.querySelector<HTMLButtonElement>("[data-testid='send-button']")!;
    const generic = dom.window.document.querySelector<HTMLButtonElement>("button[aria-label='傳送訊息']")!;
    let exactClicks = 0;
    let genericClicks = 0;
    exact.addEventListener("click", () => { exactClicks += 1; });
    generic.addEventListener("click", () => { genericClicks += 1; });

    expect(isComposerSendReady(dom.window.document)).toBe(false);
    expect(submitComposer(dom.window.document)).toBe(false);
    expect(exactClicks).toBe(0);
    expect(genericClicks).toBe(0);
  });

  it("fails closed when multiple visible host send controls are equivalent", () => {
    const dom = createDom(`
      <form><textarea aria-label="Message"></textarea>
        <button aria-label="傳送訊息">一</button>
        <button aria-label="傳送訊息">二</button>
      </form>
    `);
    const buttons = [...dom.window.document.querySelectorAll<HTMLButtonElement>("button")];
    let clicks = 0;
    buttons.forEach(button => button.addEventListener("click", () => { clicks += 1; }));

    expect(isComposerSendReady(dom.window.document)).toBe(false);
    expect(submitComposer(dom.window.document)).toBe(false);
    expect(clicks).toBe(0);
  });

  it("rejects disabled, aria-hidden, and PlanLoop-owned host lookalikes", () => {
    const dom = createDom(`
      <form><textarea aria-label="Message"></textarea>
        <button aria-label="傳送訊息" disabled>disabled</button>
        <button aria-label="傳送訊息" aria-hidden="true">hidden</button>
        <button data-planloop-owned="floating-logo" aria-label="傳送訊息">owned</button>
      </form>
    `);
    expect(isComposerSendReady(dom.window.document)).toBe(false);
    expect(submitComposer(dom.window.document)).toBe(false);
  });

  it("does not treat a bare composer form as native clipboard-send readiness", async () => {
    vi.useFakeTimers();
    const dom = createDom(`<form><textarea aria-label="Message">已貼入</textarea></form>`);
    const form = dom.window.document.querySelector("form")!;
    let submitted = 0;
    form.addEventListener("submit", event => {
      event.preventDefault();
      submitted += 1;
    });

    expect(isComposerSendReady(dom.window.document)).toBe(false);
    expect(isNativeComposerSendReady(dom.window.document)).toBe(false);
    const composer = dom.window.document.querySelector<HTMLTextAreaElement>("textarea")!;
    const pending = waitForNativeComposerSendTarget(dom.window.document, composer, 100);
    await vi.advanceTimersByTimeAsync(101);

    expect(await pending).toBeNull();
    expect(submitted).toBe(0);
    dom.window.close();
  });

  it("reports a button failure separately from a real wait timeout", async () => {
    vi.useFakeTimers();
    const dom = createDom(`
      <main>
        <form data-chatgpt-composer>
          <textarea aria-label="Message"></textarea>
          <button type="button" data-testid="send-button" disabled>送出</button>
        </form>
      </main>
    `);
    const composer = dom.window.document.querySelector<HTMLTextAreaElement>("textarea")!;
    const statuses: string[] = [];
    const pending = waitForNativeComposerSendTarget(dom.window.document, composer, 80, {
      onStatus: status => statuses.push(status),
    });
    await vi.advanceTimersByTimeAsync(81);

    expect(await pending).toBeNull();
    expect(statuses).toEqual(["BUTTON_DISABLED", "TIMEOUT"]);
    dom.window.close();
  });

  it("reports an invalid composer without classifying it as a timeout", async () => {
    const dom = createDom(`<main><p>no composer</p></main>`);
    const invalidComposer = dom.window.document.createElement("textarea");
    dom.window.document.body.append(invalidComposer);
    const statuses: string[] = [];

    await expect(waitForNativeComposerSendTarget(dom.window.document, invalidComposer, 80, {
      onStatus: status => statuses.push(status),
    })).resolves.toBeNull();

    expect(statuses).toEqual(["INVALID_COMPOSER"]);
    dom.window.close();
  });

  it("reports a detached composer as replaced without waiting", async () => {
    const dom = createDom();
    const detachedComposer = dom.window.document.createElement("textarea");
    const statuses: string[] = [];

    await expect(waitForNativeComposerSendTarget(dom.window.document, detachedComposer, 80, {
      onStatus: status => statuses.push(status),
    })).resolves.toBeNull();

    expect(statuses).toEqual(["COMPOSER_REPLACED"]);
    dom.window.close();
  });

  it("reports a disabled composer as invalid rather than replaced", async () => {
    const dom = createDom();
    const composer = dom.window.document.querySelector<HTMLTextAreaElement>("textarea")!;
    composer.disabled = true;
    const statuses: string[] = [];

    await expect(waitForNativeComposerSendTarget(dom.window.document, composer, 80, {
      onStatus: status => statuses.push(status),
    })).resolves.toBeNull();

    expect(statuses).toEqual(["INVALID_COMPOSER"]);
    dom.window.close();
  });

  it("waits through a transient invalid composer render before resolving the same send target", async () => {
    vi.useFakeTimers();
    const dom = createDom(`
      <main>
        <form id="active-composer" data-chatgpt-composer data-composer-placement="conversation">
          <textarea aria-label="Message"></textarea>
          <button type="button" data-testid="send-button" disabled>送出</button>
        </form>
      </main>
    `);
    const document = dom.window.document;
    const composer = document.querySelector<HTMLTextAreaElement>("#active-composer textarea")!;
    const send = document.querySelector<HTMLButtonElement>("#active-composer [data-testid='send-button']")!;
    const transientForm = document.createElement("form");
    transientForm.dataset.chatgptComposer = "";
    transientForm.dataset.composerPlacement = "conversation";
    const transientComposer = document.createElement("textarea");
    Object.defineProperty(transientForm, "getClientRects", {
      configurable: true,
      value: () => [{ width: 240, height: 48 }],
    });
    Object.defineProperty(transientComposer, "getClientRects", {
      configurable: true,
      value: () => [{ width: 240, height: 32 }],
    });
    transientForm.append(transientComposer);
    document.querySelector("main")!.append(transientForm);
    const statuses: string[] = [];
    const clicks = vi.fn();
    send.addEventListener("click", clicks);

    const pending = waitForNativeComposerSendTarget(document, composer, 500, {
      onStatus: status => statuses.push(status),
    });
    dom.window.setTimeout(() => {
      transientForm.remove();
      send.disabled = false;
    }, 48);
    await vi.advanceTimersByTimeAsync(120);

    const target = await pending;
    expect(target?.composer).toBe(composer);
    expect(target?.button).toBe(send);
    expect(statuses).toEqual(["INVALID_COMPOSER", "READY"]);
    expect(submitNativeComposerTarget(document, target!)).toBe(true);
    expect(clicks).toHaveBeenCalledTimes(1);
    dom.window.close();
  });

  it("waits beyond the old 500ms window for one stable native send target", async () => {
    vi.useFakeTimers();
    const dom = createDom(`<form><textarea aria-label="Message">已貼入</textarea></form>`);
    const form = dom.window.document.querySelector("form")!;
    let nativeClicks = 0;
    let formSubmits = 0;
    form.addEventListener("submit", event => {
      event.preventDefault();
      formSubmits += 1;
    });
    dom.window.setTimeout(() => {
      const send = dom.window.document.createElement("button");
      send.type = "button";
      send.dataset.testid = "send-button";
      markRendered(send);
      send.addEventListener("click", () => { nativeClicks += 1; });
      form.append(send);
    }, 650);

    const composer = dom.window.document.querySelector<HTMLTextAreaElement>("textarea")!;
    const pending = waitForNativeComposerSendTarget(dom.window.document, composer, 1200);
    await vi.advanceTimersByTimeAsync(750);
    const target = await pending;

    expect(target).not.toBeNull();
    expect(target && submitNativeComposerTarget(dom.window.document, target)).toBe(true);
    expect(nativeClicks).toBe(1);
    expect(formSubmits).toBe(0);
    dom.window.close();
  });

  it("waits for the filled prompt and native send readiness, then confirms one host message", async () => {
    vi.useFakeTimers();
    const dom = createDom(`
      <main>
        <form data-chatgpt-composer data-composer-placement="conversation">
          <textarea id="prompt-textarea" aria-label="Message"></textarea>
          <button type="button" data-testid="send-button" disabled>送出</button>
        </form>
      </main>
    `);
    const document = dom.window.document;
    const composer = document.querySelector<HTMLTextAreaElement>("#prompt-textarea")!;
    const send = document.querySelector<HTMLButtonElement>("[data-testid='send-button']")!;
    const sendDiagnostics = captureQuickActionSendDiagnostics(document);
    let clicks = 0;
    composer.addEventListener("input", () => {
      dom.window.setTimeout(() => { send.disabled = false; }, 1_350);
    }, { once: true });
    send.addEventListener("click", () => {
      clicks += 1;
      const message = document.createElement("article");
      message.dataset.messageAuthorRole = "user";
      message.dataset.messageId = "synthetic-user-message-1";
      message.textContent = "合成已接受訊息";
      document.querySelector("main")!.append(message);
    });

    const pending = fillAndSendQuickActionComposerWithResult(
      document,
      "合成快捷提示詞",
      null,
      composer,
      { sendReadyTimeoutMs: 1_000, hostAcceptanceTimeoutMs: 200 },
    );
    await vi.advanceTimersByTimeAsync(1_700);

    await expect(pending).resolves.toEqual({ status: "SENT" });
    expect(composer.value).toBe("合成快捷提示詞");
    expect(clicks).toBe(1);
    expect(sendDiagnostics.map(entry => `${entry.phase}:${entry.result_code}`)).toEqual([
      "native_send_ready:WAIT_START",
      "native_send_ready:BUTTON_DISABLED",
      "native_send_ready:READY",
      "submit:BUTTON_CLICK_DISPATCHED",
      "host_acceptance:ACCEPTED",
    ]);
    expect(JSON.stringify(sendDiagnostics)).not.toContain("合成快捷提示詞");
    dom.window.close();
  });

  it("keeps the prompt without clicking when the native send control never becomes ready", async () => {
    vi.useFakeTimers();
    const dom = createDom(`
      <main>
        <form data-chatgpt-composer data-composer-placement="conversation">
          <textarea id="prompt-textarea" aria-label="Message"></textarea>
          <button type="button" data-testid="send-button" disabled>送出</button>
        </form>
      </main>
    `);
    const document = dom.window.document;
    const composer = document.querySelector<HTMLTextAreaElement>("#prompt-textarea")!;
    const send = document.querySelector<HTMLButtonElement>("[data-testid='send-button']")!;
    const sendDiagnostics = captureQuickActionSendDiagnostics(document);
    const clicked = vi.fn();
    send.addEventListener("click", clicked);

    const pending = fillAndSendQuickActionComposerWithResult(
      document,
      "保留為草稿",
      null,
      composer,
      { sendReadyTimeoutMs: 80, hostAcceptanceTimeoutMs: 80 },
    );
    await vi.advanceTimersByTimeAsync(1_500);

    await expect(pending).resolves.toEqual({ status: "BLOCKED", reason: "SEND_UNAVAILABLE" });
    expect(composer.value).toBe("保留為草稿");
    expect(clicked).not.toHaveBeenCalled();
    expect(sendDiagnostics.map(entry => `${entry.phase}:${entry.result_code}`)).toContain("native_send_ready:BUTTON_DISABLED");
    expect(sendDiagnostics.map(entry => `${entry.phase}:${entry.result_code}`)).toContain("native_send_ready:TIMEOUT");
    expect(JSON.stringify(sendDiagnostics)).not.toContain("保留為草稿");
    dom.window.close();
  });

  it("reports an unconfirmed host result after one click and never retries", async () => {
    vi.useFakeTimers();
    const dom = createDom(`
      <main>
        <form data-chatgpt-composer data-composer-placement="conversation">
          <textarea id="prompt-textarea" aria-label="Message"></textarea>
          <button type="button" data-testid="send-button">送出</button>
        </form>
      </main>
    `);
    const document = dom.window.document;
    const composer = document.querySelector<HTMLTextAreaElement>("#prompt-textarea")!;
    const send = document.querySelector<HTMLButtonElement>("[data-testid='send-button']")!;
    const clicked = vi.fn();
    send.addEventListener("click", clicked);

    const pending = fillAndSendQuickActionComposerWithResult(
      document,
      "等待主機接受",
      null,
      composer,
      { sendReadyTimeoutMs: 200, hostAcceptanceTimeoutMs: 80 },
    );
    await vi.advanceTimersByTimeAsync(1_500);

    await expect(pending).resolves.toEqual({ status: "BLOCKED", reason: "HOST_SEND_NOT_CONFIRMED" });
    expect(clicked).toHaveBeenCalledTimes(1);
    dom.window.close();
  });

  it("does not submit if a response becomes active while waiting for native readiness", async () => {
    vi.useFakeTimers();
    const dom = createDom(`
      <main>
        <form data-chatgpt-composer data-composer-placement="conversation">
          <textarea id="prompt-textarea" aria-label="Message"></textarea>
          <button type="button" data-testid="send-button" disabled>送出</button>
        </form>
      </main>
    `);
    const document = dom.window.document;
    const composer = document.querySelector<HTMLTextAreaElement>("#prompt-textarea")!;
    const send = document.querySelector<HTMLButtonElement>("[data-testid='send-button']")!;
    const clicked = vi.fn();
    send.addEventListener("click", clicked);
    composer.addEventListener("input", () => {
      dom.window.setTimeout(() => {
        const assistant = document.createElement("article");
        assistant.dataset.messageAuthorRole = "assistant";
        assistant.dataset.messageStreaming = "true";
        assistant.textContent = "正在生成";
        document.querySelector("main")!.append(assistant);
      }, 900);
      dom.window.setTimeout(() => { send.disabled = false; }, 1_400);
    }, { once: true });

    const pending = fillAndSendQuickActionComposerWithResult(
      document,
      "保留草稿，不在回答期間送出",
      null,
      composer,
      { sendReadyTimeoutMs: 200, hostAcceptanceTimeoutMs: 80 },
    );
    await vi.advanceTimersByTimeAsync(1_500);

    await expect(pending).resolves.toEqual({ status: "BLOCKED", reason: "STREAMING" });
    expect(composer.value).toBe("保留草稿，不在回答期間送出");
    expect(clicked).not.toHaveBeenCalled();
    dom.window.close();
  });

  it("fails closed when the native send target is replaced before invocation", async () => {
    vi.useFakeTimers();
    const dom = createDom(`
      <form>
        <textarea aria-label="Message">已貼入</textarea>
        <button type="button" data-testid="send-button">送出</button>
      </form>
    `);
    const original = dom.window.document.querySelector<HTMLButtonElement>("[data-testid='send-button']")!;
    markRendered(original);
    let clicks = 0;
    original.addEventListener("click", () => { clicks += 1; });

    const composer = dom.window.document.querySelector<HTMLTextAreaElement>("textarea")!;
    const pending = waitForNativeComposerSendTarget(dom.window.document, composer, 500);
    await vi.advanceTimersByTimeAsync(20);
    const target = await pending;
    const replacement = original.cloneNode(true) as HTMLButtonElement;
    markRendered(replacement);
    replacement.addEventListener("click", () => { clicks += 1; });
    original.replaceWith(replacement);

    expect(target).not.toBeNull();
    expect(target && submitNativeComposerTarget(dom.window.document, target)).toBe(false);
    expect(clicks).toBe(0);
    dom.window.close();
  });

  it("rejects a native send control that is not associated with the verified composer", async () => {
    vi.useFakeTimers();
    const dom = createDom(`
      <form id="composer-form">
        <textarea aria-label="Message"></textarea>
        <button type="button" data-testid="send-button" disabled>stale scoped button</button>
      </form>
      <button type="button" data-testid="send-button">portal send</button>
    `);
    const composer = dom.window.document.querySelector<HTMLTextAreaElement>("textarea")!;
    composer.focus();
    const portalSend = [...dom.window.document.querySelectorAll<HTMLButtonElement>("[data-testid='send-button']")][1]!;
    markRendered(portalSend);
    const clicked = vi.fn();
    portalSend.addEventListener("click", clicked);
    const options = { allowButtonReplacement: true };

    expect(isNativeComposerSendReady(dom.window.document)).toBe(false);
    const pending = waitForNativeComposerSendTarget(dom.window.document, composer, 200, options);
    await vi.advanceTimersByTimeAsync(201);
    const target = await pending;

    expect(target).toBeNull();
    expect(submitComposer(dom.window.document, composer)).toBe(false);
    expect(clicked).not.toHaveBeenCalled();
    dom.window.close();
  });

  it("still rejects ambiguous unscoped native send controls", async () => {
    vi.useFakeTimers();
    const dom = createDom(`
      <form><textarea aria-label="Message"></textarea></form>
      <button type="button" data-testid="send-button">portal one</button>
      <button type="button" aria-label="Send message">portal two</button>
    `);
    const composer = dom.window.document.querySelector<HTMLTextAreaElement>("textarea")!;
    composer.focus();
    [...dom.window.document.querySelectorAll<HTMLButtonElement>("button")]
      .filter(button => button.textContent?.startsWith("portal"))
      .forEach(markRendered);

    const pending = waitForNativeComposerSendTarget(dom.window.document, composer, 80);
    await vi.advanceTimersByTimeAsync(81);

    expect(await pending).toBeNull();
    dom.window.close();
  });

  it("can invoke the current native send button after a host React replacement", async () => {
    vi.useFakeTimers();
    const dom = createDom(`
      <form>
        <textarea aria-label="Message"></textarea>
        <button type="button" data-testid="send-button">original</button>
      </form>
    `);
    const composer = dom.window.document.querySelector<HTMLTextAreaElement>("textarea")!;
    const original = dom.window.document.querySelector<HTMLButtonElement>("[data-testid='send-button']")!;
    markRendered(original);
    const pending = waitForNativeComposerSendTarget(dom.window.document, composer, 200);
    await vi.advanceTimersByTimeAsync(40);
    const target = await pending;
    expect(target).not.toBeNull();

    const replacement = original.cloneNode(true) as HTMLButtonElement;
    markRendered(replacement);
    const clicked = vi.fn();
    replacement.addEventListener("click", clicked);
    original.replaceWith(replacement);

    expect(target && submitNativeComposerTarget(dom.window.document, target, { allowButtonReplacement: true })).toBe(true);
    expect(clicked).toHaveBeenCalledTimes(1);
    dom.window.close();
  });

  it("accepts a React-replaced host send button during attachment readiness", async () => {
    vi.useFakeTimers();
    const dom = createDom(`
      <form>
        <textarea aria-label="Message"></textarea>
        <button type="button" data-testid="send-button">original</button>
      </form>
    `);
    const composer = dom.window.document.querySelector<HTMLTextAreaElement>("textarea")!;
    const original = dom.window.document.querySelector<HTMLButtonElement>("[data-testid='send-button']")!;
    markRendered(original);
    const options = { allowButtonReplacement: true };
    const pending = waitForNativeComposerSendTarget(dom.window.document, composer, 200, options);

    const replacement = original.cloneNode(true) as HTMLButtonElement;
    markRendered(replacement);
    const clicked = vi.fn();
    replacement.addEventListener("click", clicked);
    original.replaceWith(replacement);

    const target = await pending;
    expect(target?.button).toBe(original);
    expect(submitNativeComposerTarget(dom.window.document, target!, options)).toBe(true);
    expect(clicked).toHaveBeenCalledTimes(1);
    dom.window.close();
  });

  it("abandons a connected composer when a replacement becomes authoritative", async () => {
    vi.useFakeTimers();
    const dom = createDom(`
      <main>
        <form id="old-form">
          <textarea aria-label="Message">舊草稿</textarea>
          <button type="button" data-testid="send-button">舊送出</button>
        </form>
      </main>
    `);
    const main = dom.window.document.querySelector("main")!;
    const oldForm = dom.window.document.querySelector<HTMLFormElement>("#old-form")!;
    const oldButton = oldForm.querySelector<HTMLButtonElement>("[data-testid='send-button']")!;
    markRendered(oldButton);
    let oldClicks = 0;
    oldButton.addEventListener("click", () => { oldClicks += 1; });

    const oldComposer = oldForm.querySelector<HTMLTextAreaElement>("textarea")!;
    const pending = waitForNativeComposerSendTarget(dom.window.document, oldComposer, 500);
    oldForm.style.display = "none";
    const replacement = dom.window.document.createElement("form");
    replacement.innerHTML = `
      <textarea aria-label="Message">新草稿</textarea>
      <button type="button" data-testid="send-button">新送出</button>
    `;
    const replacementButton = replacement.querySelector<HTMLButtonElement>("[data-testid='send-button']")!;
    markRendered(replacementButton);
    main.prepend(replacement);
    await vi.advanceTimersByTimeAsync(501);

    expect(await pending).toBeNull();
    expect(oldClicks).toBe(0);
    dom.window.close();
  });

  it("never redirects a pasted draft to a replacement composer", async () => {
    vi.useFakeTimers();
    const dom = createDom(`
      <main>
        <form id="composer-a"><textarea aria-label="Message"></textarea></form>
      </main>
    `);
    const main = dom.window.document.querySelector("main")!;
    const formA = dom.window.document.querySelector<HTMLFormElement>("#composer-a")!;
    const composerA = formA.querySelector<HTMLTextAreaElement>("textarea")!;
    const receipt = pasteComposerWithReceipt(dom.window.document, "只可留在 A");
    expect(receipt?.composer).toBe(composerA);

    formA.style.display = "none";
    const formB = dom.window.document.createElement("form");
    formB.innerHTML = `
      <textarea aria-label="Message"></textarea>
      <button type="button" data-testid="send-button">B 送出</button>
    `;
    const buttonB = formB.querySelector<HTMLButtonElement>("button")!;
    markRendered(buttonB);
    let buttonBClicks = 0;
    buttonB.addEventListener("click", () => { buttonBClicks += 1; });
    main.prepend(formB);

    const pending = waitForNativeComposerSendTarget(dom.window.document, receipt!.composer, 100);
    await vi.advanceTimersByTimeAsync(101);

    expect(await pending).toBeNull();
    expect(composerA.value).toBe("只可留在 A");
    expect(buttonBClicks).toBe(0);
    dom.window.close();
  });

  it("discards a deferred clipboard read when the conversation route changes", async () => {
    const dom = createDom(`
      <main>
        <form id="composer-a">
          <textarea aria-label="Message"></textarea>
          <button type="button" data-testid="send-button">A 送出</button>
        </form>
        <form id="composer-b" style="display:none">
          <textarea aria-label="Message"></textarea>
          <button type="button" data-testid="send-button">B 送出</button>
        </form>
      </main>
    `, "https://chatgpt.com/c/A");
    const formA = dom.window.document.querySelector<HTMLFormElement>("#composer-a")!;
    const formB = dom.window.document.querySelector<HTMLFormElement>("#composer-b")!;
    const composerA = formA.querySelector<HTMLTextAreaElement>("textarea")!;
    const composerB = formB.querySelector<HTMLTextAreaElement>("textarea")!;
    const buttons = [...dom.window.document.querySelectorAll<HTMLButtonElement>("button")];
    let nativeClicks = 0;
    buttons.forEach(button => button.addEventListener("click", () => { nativeClicks += 1; }));

    let resolveClipboard!: (value: string) => void;
    const clipboardRead = new Promise<string>(resolve => { resolveClipboard = resolve; });
    const pending = onStableDocumentRoute(dom.window.document, () => clipboardRead);

    dom.window.history.pushState({}, "", "/c/B");
    formA.style.display = "none";
    formB.style.display = "block";
    resolveClipboard("不得跨對話貼上");
    const routeBoundRead = await pending;
    if (routeBoundRead) pasteComposer(dom.window.document, routeBoundRead.value);

    expect(routeBoundRead).toBeNull();
    expect(composerA.value).toBe("");
    expect(composerB.value).toBe("");
    expect(nativeClicks).toBe(0);
    dom.window.close();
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

  it("positions the pin control above the assistant message", async () => {
    const dom = createDom(`
      <main>
        <article data-message-author-role="assistant" data-message-id="m1">reply</article>
        <form><textarea aria-label="Message"></textarea></form>
      </main>
    `);
    const root = dom.window.document.querySelector("main") as HTMLElement;
    const message = root.querySelector("article") as HTMLElement;
    Object.defineProperty(dom.window, "innerWidth", { value: 1000, configurable: true });
    Object.defineProperty(dom.window, "innerHeight", { value: 800, configurable: true });
    Object.defineProperty(dom.window, "requestAnimationFrame", { value: (callback: FrameRequestCallback) => dom.window.setTimeout(() => callback(0), 0), configurable: true });
    Object.defineProperty(message, "getBoundingClientRect", { value: () => ({ top: 100, right: 700, bottom: 300, left: 100, width: 600, height: 200 }) });
    Object.defineProperty(dom.window.document, "elementsFromPoint", { value: () => [message] });

    const handle = createQuickActionUi(
      dom.window.document,
      root,
      message,
      [],
      { composer: false },
      false,
      {
        onCommand: () => ({ status: "FILLED" }),
        onToolbarCollapseChange: vi.fn(),
        canPin: () => true,
        isPinned: () => false,
        onTogglePin: vi.fn(),
      },
    );

    message.dispatchEvent(new dom.window.Event("pointerover", { bubbles: true }));
    await new Promise(resolve => dom.window.setTimeout(resolve, 10));

    const pin = dom.window.document.querySelector<HTMLElement>("[data-planloop-pin-control='true']")!;
    expect(Number.parseFloat(pin.style.top)).toBeLessThan(100);

    handle.dispose();
    dom.window.close();
  });

  it("keeps the pin visible while moving through the assistant message shell", async () => {
    const dom = createDom(`
      <main>
        <div data-message-shell="m1">
          <div data-processing-time="true">處理時間為 1m 6s</div>
          <article data-message-author-role="assistant" data-message-id="m1">reply</article>
        </div>
        <form><textarea aria-label="Message"></textarea></form>
      </main>
    `);
    const root = dom.window.document.querySelector("main") as HTMLElement;
    const shell = root.querySelector<HTMLElement>("[data-message-shell]")!;
    const processingTime = shell.querySelector<HTMLElement>("[data-processing-time]")!;
    const message = shell.querySelector("article") as HTMLElement;
    Object.defineProperty(dom.window, "innerWidth", { value: 1000, configurable: true });
    Object.defineProperty(dom.window, "innerHeight", { value: 800, configurable: true });
    Object.defineProperty(dom.window, "requestAnimationFrame", { value: (callback: FrameRequestCallback) => dom.window.setTimeout(() => callback(0), 0), configurable: true });
    Object.defineProperty(message, "getBoundingClientRect", { value: () => ({ top: 100, right: 700, bottom: 300, left: 100, width: 600, height: 200 }) });
    Object.defineProperty(dom.window.document, "elementsFromPoint", { value: () => [message] });

    const handle = createQuickActionUi(
      dom.window.document,
      root,
      message,
      [],
      { composer: false },
      false,
      {
        onCommand: () => ({ status: "FILLED" }),
        onToolbarCollapseChange: vi.fn(),
        canPin: () => true,
        isPinned: () => false,
        onTogglePin: vi.fn(),
      },
    );

    message.dispatchEvent(new dom.window.Event("pointerover", { bubbles: true }));
    await new Promise(resolve => dom.window.setTimeout(resolve, 10));
    const pin = dom.window.document.querySelector<HTMLElement>("[data-planloop-pin-control='true']")!;
    expect(pin.hidden).toBe(false);

    const pointerOut = new dom.window.Event("pointerout", { bubbles: true });
    Object.defineProperty(pointerOut, "relatedTarget", { value: processingTime });
    message.dispatchEvent(pointerOut);
    processingTime.dispatchEvent(new dom.window.Event("pointerover", { bubbles: true }));
    await new Promise(resolve => dom.window.setTimeout(resolve, 10));

    expect(pin.hidden).toBe(false);
    handle.dispose();
    dom.window.close();
  });
});

describe("direct quick-action toolbar", () => {
  const action = (
    id: string,
    label: string,
    prompt: string,
    clickMode: "fill" | "send" = "fill",
    displayLabel?: string,
  ): QuickAction => ({
    id,
    label,
    ...(displayLabel ? { displayLabel } : {}),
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
    const results: QuickActionCommandResult[] = [];
    const handle = createQuickActionUi(
      dom.window.document,
      root,
      assistant,
      actions,
      { composer: false },
      streaming,
      {
        onCommand: (nextAction, mode) => {
          commands.push({ actionId: nextAction.id, mode });
          const result: QuickActionCommandResult = mode === "send" ? { status: "SENT" } : { status: "FILLED" };
          results.push(result);
          return result;
        },
        onToolbarCollapseChange: vi.fn(),
        canPin: () => false,
        isPinned: () => false,
        onTogglePin: vi.fn(),
      },
    );
    return { dom, root, handle, commands, results };
  }

  it("renders only the input toolbar", () => {
    const { dom, root, handle } = createToolbarTest();

    expect(root.querySelector("[data-planloop-quick-action-location='reply']")).toBeNull();
    expect(root.querySelector("[data-planloop-quick-action-location='composer']")).not.toBeNull();

    handle.dispose();
    dom.window.close();
  });

  it("requests a composer toolbar remount when the host removes its sibling", async () => {
    const dom = createDom(`
      <main>
        <article data-message-author-role="assistant" data-message-id="assistant-1">reply</article>
        <form><textarea aria-label="Message"></textarea></form>
      </main>
    `);
    const root = dom.window.document.querySelector("main") as HTMLElement;
    const onComposerMountChange = vi.fn();
    const handle = createQuickActionUi(
      dom.window.document,
      root,
      null,
      [action("summary", "總結", "請整理")],
      { composer: false },
      false,
      {
        onCommand: () => ({ status: "FILLED" }),
        onToolbarCollapseChange: vi.fn(),
        onComposerMountChange,
        canPin: () => false,
        isPinned: () => false,
        onTogglePin: vi.fn(),
      },
    );
    const composer = root.querySelector("form[data-chatgpt-composer]")!;
    const toolbar = root.querySelector<HTMLElement>("[data-planloop-quick-actions='true']")!;

    toolbar.remove();
    await new Promise(resolve => dom.window.setTimeout(resolve, 0));

    expect(composer.isConnected).toBe(true);
    expect(onComposerMountChange).toHaveBeenCalledTimes(1);

    handle.dispose();
    dom.window.close();
  });

  it("reports composer collapse changes without a reply toolbar", () => {
    const dom = createDom(`
      <main>
        <article data-message-author-role="assistant" data-message-id="assistant-1">reply</article>
        <form><textarea aria-label="Message"></textarea></form>
      </main>
    `);
    const root = dom.window.document.querySelector("main") as HTMLElement;
    const onToolbarCollapseChange = vi.fn();
    const handle = createQuickActionUi(
      dom.window.document,
      root,
      null,
      [action("summary", "總結", "請整理")],
      { composer: false },
      false,
      {
        onCommand: () => ({ status: "FILLED" }),
        onToolbarCollapseChange,
        canPin: () => false,
        isPinned: () => false,
        onTogglePin: vi.fn(),
      },
    );

    expect(root.querySelector("[data-planloop-quick-action-location='reply']")).toBeNull();
    const collapse = root.querySelector<HTMLButtonElement>("[data-planloop-quick-action-collapse='composer']")!;
    expect(collapse.getAttribute("aria-label")).toBe("收合輸入快捷鈕");
    collapse.click();
    expect(onToolbarCollapseChange).toHaveBeenCalledTimes(1);
    expect(onToolbarCollapseChange).toHaveBeenCalledWith(true);

    handle.dispose();
    dom.window.close();
  });

  it("omits the visible toolbar heading while keeping an accessible collapse control", () => {
    const { dom, root, handle } = createToolbarTest();
    const panel = root.querySelector<HTMLElement>("[data-planloop-quick-action-location='composer']")!;
    const collapse = panel.querySelector<HTMLButtonElement>("[data-planloop-quick-action-collapse='composer']")!;

    expect(panel.querySelector(".planloop-quick-action-header")).toBeNull();
    expect(panel.querySelector(".planloop-quick-action-title")).toBeNull();
    expect(collapse.getAttribute("aria-label")).toBe("收合輸入快捷鈕");

    handle.dispose();
    dom.window.close();
  });

  it("uses the downward arrow while expanded and upward arrow while collapsed", () => {
    const { dom, root, handle } = createToolbarTest();
    const panel = root.querySelector<HTMLElement>("[data-planloop-quick-action-location='composer']")!;
    const collapse = panel.querySelector<HTMLButtonElement>("[data-planloop-quick-action-collapse='composer']")!;

    expect(collapse.textContent).toBe("⌄");
    collapse.click();
    expect(collapse.textContent).toBe("⌃");

    handle.dispose();
    dom.window.close();
  });

  it("fills from the main action label and sends only from the secondary control", () => {
    const { dom, root, handle, commands } = createToolbarTest(false, [
      action("summary", "總結", "請整理", "send"),
      action("note", "記事", "請記錄"),
    ]);
    const group = root.querySelector<HTMLElement>("[data-planloop-quick-action-location='composer'] .planloop-quick-action-group")!;
    expect([...group.children].filter(child => !(child as HTMLElement).dataset.quickActionPin).map(child => child.getAttribute("data-quick-action-mode") ?? ((child as HTMLElement).dataset.quickActionMain === "true" ? "label" : ((child as HTMLElement).dataset.quickActionEdit === "true" ? "edit" : "unknown")))).toEqual([
      "fill",
      "send",
    ]);
    expect([...group.querySelectorAll<HTMLButtonElement>("button")]
      .filter(button => !button.dataset.quickActionPin)
      .map(button => button.textContent)).toEqual(["總結", "↵"]);
    expect(group.draggable).toBe(false);
    expect(group.querySelector("[data-quick-action-edit='true']")).toBeNull();
    expect(group.querySelector<HTMLButtonElement>("[data-quick-action-main='true']")?.title).toBe("總結（只填入，不送出）");
    expect(group.querySelector<HTMLButtonElement>("[data-quick-action-mode='send']")?.title).toBe("一次填入並送出");

    group.querySelector<HTMLButtonElement>("[data-quick-action-main='true']")!.click();
    group.querySelector<HTMLButtonElement>("[data-quick-action-mode='send']")!.click();
    expect(commands).toEqual([
      { actionId: "summary", mode: "fill" },
      { actionId: "summary", mode: "send" },
    ]);
    handle.dispose();
    dom.window.close();
  });

  it("uses the configured short label and keeps pin control outside the action text", () => {
    const { dom, root, handle } = createToolbarTest(false, [
      action("review", "這改動的效果是？", "完整提示詞不能被顯示標籤修改。", "fill", "改動效果"),
    ]);
    const group = root.querySelector<HTMLElement>(".planloop-quick-action-priority-main")!;
    const main = group.querySelector<HTMLButtonElement>("[data-quick-action-main='true']")!;
    const pin = group.querySelector<HTMLButtonElement>("[data-quick-action-pin]")!;

    expect(main.textContent).toBe("改動效果");
    expect(main.title).toBe("這改動的效果是？（只填入，不送出）");
    expect(main.dataset.quickActionPrompt).toBe("完整提示詞不能被顯示標籤修改。");
    expect(pin.parentElement).toBe(group);
    expect(main.contains(pin)).toBe(false);

    handle.dispose();
    dom.window.close();
  });

  it("keeps one manual-order main row, ordered overflow, and the fixed clipboard group", () => {
    const dom = createDom(`
      <main>
        <article data-message-author-role="assistant" data-message-id="assistant-1">reply</article>
        <form><textarea aria-label="Message"></textarea></form>
      </main>
    `);
    const root = dom.window.document.querySelector("main") as HTMLElement;
    const actions = ["a", "b", "c", "d", "e", "f", "g"].map(id => action(id, id, `prompt:${id}`));
    let priority = {
      pinnedIds: ["f", "b"],
      usage: { g: 7, a: 6, c: 4 },
      orderedActionIds: ["f", "b", "g", "a", "c", "d", "e"],
      orderRevision: JSON.stringify(["f", "b", "g", "a", "c", "d", "e"]),
    };
    const handle = createQuickActionUi(
      dom.window.document,
      root,
      root.querySelector("article"),
      actions,
      { composer: false },
      false,
      {
        onCommand: () => ({ status: "FILLED" }),
        onToolbarCollapseChange: vi.fn(),
        getQuickActionPriorityState: () => priority,
        onQuickActionPinToggle: async () => false,
        canPin: () => false,
        isPinned: () => false,
        onTogglePin: vi.fn(),
      },
    );

    const panel = root.querySelector<HTMLElement>("[data-planloop-quick-action-location='composer']")!;
    const toolbar = panel.querySelector<HTMLElement>("[data-planloop-quick-actions-content='true']")!;
    const ordinaryScroll = toolbar.querySelector<HTMLElement>("[data-planloop-quick-action-ordinary-scroll='true']")!;
    expect([...ordinaryScroll.querySelectorAll<HTMLElement>(".planloop-quick-action-group")]
      .map(group => group.dataset.quickActionId)).toEqual(["f", "b", "g", "a", "c"]);
    expect(toolbar.children[0]).toBe(ordinaryScroll);
    expect(toolbar.children[1]?.classList.contains("planloop-quick-action-more-control")).toBe(true);
    const clipboard = toolbar.querySelector<HTMLElement>("[data-planloop-clipboard-action='true']")!;
    expect(toolbar.children[2]).toBe(clipboard);
    expect(clipboard.querySelector("[data-planloop-clipboard-main='true']")).not.toBeNull();
    expect(clipboard.querySelector("[data-planloop-clipboard-mode='send']")).not.toBeNull();

    panel.querySelector<HTMLButtonElement>(".planloop-quick-action-more-button")!.click();
    const menu = panel.querySelector<HTMLElement>(".planloop-quick-action-more-menu")!;
    expect(menu.hidden).toBe(false);
    expect([...menu.querySelectorAll<HTMLElement>(".planloop-quick-action-more-action")]
      .map(group => group.dataset.quickActionId)).toEqual(["d", "e"]);
    expect(menu.querySelector<HTMLButtonElement>(".planloop-quick-action-sort-toggle")?.textContent).toBe("調整順序");

    handle.dispose();
    dom.window.close();
  });

  it("sorts all actions, including disabled ones, through the canonical order revision", async () => {
    const dom = createDom(`
      <main>
        <article data-message-author-role="assistant" data-message-id="assistant-1">reply</article>
        <form><textarea aria-label="Message"></textarea></form>
      </main>
    `);
    const root = dom.window.document.querySelector("main") as HTMLElement;
    const actions = ["a", "b", "c", "d", "e", "f", "disabled"].map(id => ({
      ...action(id, id, `prompt:${id}`),
      enabled: id !== "disabled",
    }));
    let order = ["a", "b", "c", "d", "e", "f", "disabled"];
    let priority = { pinnedIds: [] as string[], usage: {}, orderedActionIds: order, orderRevision: JSON.stringify(order) };
    let received: { ids: string[]; revision: string } | null = null;
    const handle = createQuickActionUi(
      dom.window.document,
      root,
      root.querySelector("article"),
      actions,
      { composer: false },
      false,
      {
        onCommand: () => ({ status: "FILLED" }),
        onToolbarCollapseChange: vi.fn(),
        getQuickActionPriorityState: () => priority,
        onQuickActionReorder: async (ids, revision) => {
          received = { ids, revision };
          order = ids;
          priority = { ...priority, orderedActionIds: ids, orderRevision: JSON.stringify(ids) };
          return true;
        },
        canPin: () => false,
        isPinned: () => false,
        onTogglePin: vi.fn(),
      },
    );

    const panel = root.querySelector<HTMLElement>("[data-planloop-quick-action-location='composer']")!;
    panel.querySelector<HTMLButtonElement>(".planloop-quick-action-more-button")!.click();
    const menu = panel.querySelector<HTMLElement>(".planloop-quick-action-more-menu")!;
    menu.querySelector<HTMLButtonElement>(".planloop-quick-action-sort-toggle")!.click();
    expect([...menu.querySelectorAll<HTMLElement>(".planloop-quick-action-sort-row")]
      .map(row => row.dataset.actionId)).toEqual(order);
    expect(menu.querySelector<HTMLElement>('[data-action-id="disabled"]')?.textContent).toContain("停用");
    expect(menu.querySelector<HTMLElement>('[data-action-id="disabled"] [data-quick-action-main="true"]')).toBeNull();

    menu.querySelector<HTMLButtonElement>('[data-action-id="d"] [data-quick-action-reorder="up"]')!.click();
    await Promise.resolve();
    await Promise.resolve();

    expect(received).toEqual({
      ids: ["a", "b", "d", "c", "e", "f", "disabled"],
      revision: JSON.stringify(["a", "b", "c", "d", "e", "f", "disabled"]),
    });
    expect([...menu.querySelectorAll<HTMLElement>(".planloop-quick-action-sort-row")]
      .map(row => row.dataset.actionId)).toEqual(["a", "b", "d", "c", "e", "f", "disabled"]);
    handle.dispose();
    dom.window.close();
  });

  it("applies a user pin immediately and reports one result per ordinary action without counting clipboard actions", async () => {
    const dom = createDom(`
      <main>
        <article data-message-author-role="assistant" data-message-id="assistant-1">reply</article>
        <form><textarea aria-label="Message"></textarea></form>
      </main>
    `);
    const root = dom.window.document.querySelector("main") as HTMLElement;
    const actions = [action("a", "A", "prompt A"), action("b", "B", "prompt B")];
    const results: Array<{ actionId: string; status: string }> = [];
    let priority = { pinnedIds: [] as string[], usage: {}, orderedActionIds: ["a", "b"], orderRevision: JSON.stringify(["a", "b"]) };
    const handle = createQuickActionUi(
      dom.window.document,
      root,
      root.querySelector("article"),
      actions,
      { composer: false },
      false,
      {
        onCommand: (_action, mode) => mode === "send" ? { status: "SENT" } : { status: "FILLED" },
        onClipboardCommand: () => ({ status: "FILLED" }),
        onCommandFeedback: vi.fn(),
        onToolbarCollapseChange: vi.fn(),
        getQuickActionPriorityState: () => priority,
        onQuickActionPinToggle: async actionId => {
          priority = { pinnedIds: [actionId], usage: {}, orderedActionIds: ["a", "b"], orderRevision: JSON.stringify(["a", "b"]) };
          return true;
        },
        onQuickActionCommandResult: (actionId, result) => results.push({ actionId, status: result.status }),
        canPin: () => false,
        isPinned: () => false,
        onTogglePin: vi.fn(),
      },
    );

    const panel = root.querySelector<HTMLElement>("[data-planloop-quick-action-location='composer']")!;
    panel.querySelector<HTMLButtonElement>(".planloop-quick-action-group[data-quick-action-id='b'] [data-quick-action-pin]")!.click();
    await Promise.resolve();
    await Promise.resolve();
    expect([...panel.querySelectorAll<HTMLElement>("[data-planloop-quick-action-ordinary-scroll] .planloop-quick-action-group")]
      .map(group => group.dataset.quickActionId)).toEqual(["a", "b"]);

    panel.querySelector<HTMLButtonElement>("[data-quick-action-id='b'][data-quick-action-main='true']")!.click();
    panel.querySelector<HTMLButtonElement>("[data-quick-action-id='b'][data-quick-action-mode='send']")!.click();
    panel.querySelector<HTMLButtonElement>("[data-planloop-clipboard-main='true']")!.click();
    await Promise.resolve();
    await Promise.resolve();
    expect(results).toEqual([
      { actionId: "b", status: "FILLED" },
      { actionId: "b", status: "SENT" },
    ]);

    handle.dispose();
    dom.window.close();
  });

  it("maps the clipboard main label to fill and its right control to one busy paste-and-send transaction", async () => {
    vi.useFakeTimers();
    const dom = createDom(`
      <main>
        <article data-message-author-role="assistant" data-message-id="assistant-1">reply</article>
        <form><textarea aria-label="Message"></textarea></form>
      </main>
    `);
    const root = dom.window.document.querySelector("main") as HTMLElement;
    const assistant = root.querySelector("article") as HTMLElement;
    const modes: string[] = [];
    const activations: Array<{ eventTrusted: boolean; userActivationActive: boolean }> = [];
    const handle = createQuickActionUi(
      dom.window.document,
      root,
      assistant,
      [],
      { composer: false },
      false,
      {
        onCommand: () => ({ status: "FILLED" }),
        onClipboardCommand: async (mode, _selection, activation) => {
          modes.push(mode);
          activations.push(activation);
          return { status: "SENT" };
        },
        onToolbarCollapseChange: vi.fn(),
        canPin: () => false,
        isPinned: () => false,
        onTogglePin: vi.fn(),
      },
    );
    const main = root.querySelector<HTMLButtonElement>("[data-planloop-clipboard-main='true']")!;
    const send = root.querySelector<HTMLButtonElement>("[data-planloop-clipboard-mode='send']")!;
    expect(main.dataset.planloopClipboardMode).toBe("fill");
    expect(send.dataset.planloopClipboardMode).toBe("send");
    expect(main.getAttribute("aria-label")).toBe("只貼上剪貼簿文字或圖片，不送出（文字保留換行格式）");
    expect(send.textContent).toBe("↵");
    expect(send.getAttribute("aria-label")).toBe("貼上剪貼簿文字或圖片後送出");

    main.click();
    expect(modes).toEqual(["fill"]);
    await vi.runAllTimersAsync();
    send.click();
    send.click();
    expect(modes).toEqual(["fill", "send"]);
    expect(activations).toEqual([
      {
        eventTrusted: false,
        userActivationActive: false,
        eventTargetTag: "button",
        hitMode: "fill",
        pathContainsButton: true,
      },
      {
        eventTrusted: false,
        userActivationActive: false,
        eventTargetTag: "button",
        hitMode: "send",
        pathContainsButton: true,
      },
    ]);
    expect(send.disabled).toBe(true);
    expect(send.getAttribute("aria-busy")).toBe("true");

    await vi.runAllTimersAsync();
    expect(send.disabled).toBe(false);
    expect(send.hasAttribute("aria-busy")).toBe(false);
    expect(main.disabled).toBe(false);
    main.click();
    await Promise.resolve();
    expect(modes).toEqual(["fill", "send", "fill"]);
    handle.dispose();
    dom.window.close();
  });

  it("reports blocked command results through the feedback callback", async () => {
    const dom = createDom(`
      <main>
        <article data-message-author-role="assistant" data-message-id="assistant-1">reply</article>
        <form><textarea aria-label="Message"></textarea></form>
      </main>
    `);
    const root = dom.window.document.querySelector("main") as HTMLElement;
    const assistant = root.querySelector("article") as HTMLElement;
    const feedback = vi.fn();
    const handle = createQuickActionUi(
      dom.window.document,
      root,
      assistant,
      [action("summary", "總結", "請整理")],
      { composer: false },
      false,
      {
        onCommand: () => ({ status: "BLOCKED", reason: "STREAMING" }),
        onCommandFeedback: feedback,
        onToolbarCollapseChange: vi.fn(),
        canPin: () => false,
        isPinned: () => false,
        onTogglePin: vi.fn(),
      },
    );

    root.querySelector<HTMLButtonElement>("[data-quick-action-main='true']")!.click();
    await Promise.resolve();

    expect(feedback).toHaveBeenCalledWith({ status: "BLOCKED", reason: "STREAMING" });
    handle.dispose();
    dom.window.close();
  });

  it("keeps main fill enabled while streaming and disables secondary send with an explicit hint", () => {
    const { dom, root, handle } = createToolbarTest(true);
    const panel = root.querySelector<HTMLElement>("[data-planloop-quick-action-location='composer']")!;
    const send = panel.querySelector<HTMLButtonElement>("[data-quick-action-mode='send']")!;
    expect(send.disabled).toBe(true);
    expect(send.title).toContain("等待目前回答完成");
    const actionGroup = panel.querySelector<HTMLElement>(".planloop-quick-action-group[data-quick-action-id='summary']")!;
    expect(actionGroup.querySelector<HTMLButtonElement>("[data-quick-action-main='true']")!.disabled).toBe(false);
    const clipboard = panel.querySelector<HTMLElement>("[data-planloop-clipboard-action='true']")!;
    expect(clipboard.querySelector<HTMLButtonElement>("[data-planloop-clipboard-main='true']")!.disabled).toBe(false);
    expect(clipboard.querySelector<HTMLButtonElement>("[data-planloop-clipboard-mode='send']")!.disabled).toBe(true);
    handle.dispose();
    dom.window.close();
  });

  it("binds toolbar commands to the bottom composer while a history editor owns focus", () => {
    const dom = createDom(`
      <main>
        <article data-message-author-role="user" data-message-id="history-1">
          <div id="history-editor" contenteditable="true">歷史草稿</div>
        </article>
        <form data-testid="composer-shell">
          <textarea aria-label="Message"></textarea>
          <button type="button" data-testid="send-button">送出</button>
        </form>
      </main>
    `);
    const root = dom.window.document.querySelector("main") as HTMLElement;
    const history = dom.window.document.querySelector<HTMLElement>("#history-editor")!;
    Object.defineProperty(history, "isContentEditable", { value: true });
    history.focus();
    const bottom = dom.window.document.querySelector<HTMLTextAreaElement>("textarea")!;
    const send = dom.window.document.querySelector<HTMLButtonElement>("[data-testid='send-button']")!;
    markRendered(send);
    let submitCount = 0;
    send.addEventListener("click", () => { submitCount += 1; });
    const handle = createQuickActionUi(
      dom.window.document,
      root,
      null,
      [action("summary", "總結", "請整理")],
      { composer: false },
      false,
      {
        onCommand: (_nextAction, mode, selection, expectedComposer) => {
          expect(expectedComposer).toBe(bottom);
          if (selection) expect(selection.composer).toBe(bottom);
          expect(fillComposer(dom.window.document, "請整理", selection, expectedComposer)).toBe(true);
          if (mode === "send") expect(submitComposer(dom.window.document, expectedComposer)).toBe(true);
          return mode === "send" ? { status: "SENT" } : { status: "FILLED" };
        },
        onToolbarCollapseChange: vi.fn(),
        canPin: () => false,
        isPinned: () => false,
        onTogglePin: vi.fn(),
      },
    );

    const panel = root.querySelector<HTMLElement>("[data-planloop-quick-action-location='composer']")!;
    panel.querySelector<HTMLButtonElement>("[data-quick-action-main='true']")!.click();
    panel.querySelector<HTMLElement>(".planloop-quick-action-group[data-quick-action-id='summary']")!
      .querySelector<HTMLButtonElement>("[data-quick-action-mode='send']")!.click();

    expect(bottom.value).toBe("請整理請整理");
    expect(history.textContent).toBe("歷史草稿");
    expect(submitCount).toBe(1);
    handle.dispose();
    dom.window.close();
  });

  it("fails closed for an expected composer that is disconnected before mutation", () => {
    const dom = createDom(`
      <main>
        <form><textarea aria-label="Message"></textarea></form>
      </main>
    `);
    const composer = dom.window.document.querySelector<HTMLTextAreaElement>("textarea")!;
    composer.remove();
    expect(fillComposer(dom.window.document, "不可貼入", null, composer)).toBe(false);
    expect(submitComposer(dom.window.document, composer)).toBe(false);
    dom.window.close();
  });

  it("fails closed for multiple usable non-history composers without a toolbar boundary", () => {
    const dom = createDom(`
      <main>
        <form><textarea aria-label="One"></textarea></form>
        <form><textarea aria-label="Two"></textarea></form>
      </main>
    `);
    const composers = [...dom.window.document.querySelectorAll<HTMLTextAreaElement>("textarea")];
    composers[0]!.focus();
    expect(fillComposer(dom.window.document, "不可猜測")).toBe(false);
    expect(submitComposer(dom.window.document)).toBe(false);
    expect(composers.map(composer => composer.value)).toEqual(["", ""]);
    dom.window.close();
  });

  it("keeps a toolbar binding when a history editor opens after toolbar creation", () => {
    const dom = createDom(`
      <main>
        <form data-testid="composer-shell">
          <textarea aria-label="Message"></textarea>
        </form>
      </main>
    `);
    const root = dom.window.document.querySelector("main") as HTMLElement;
    const bottom = dom.window.document.querySelector<HTMLTextAreaElement>("textarea")!;
    const handle = createQuickActionUi(
      dom.window.document,
      root,
      null,
      [action("summary", "總結", "固定到底部")],
      { composer: false },
      false,
      {
        onCommand: (_nextAction, _mode, selection, expectedComposer) => {
          expect(selection).toBeNull();
          expect(fillComposer(dom.window.document, "固定到底部", selection, expectedComposer)).toBe(true);
          return { status: "FILLED" };
        },
        onToolbarCollapseChange: vi.fn(),
        canPin: () => false,
        isPinned: () => false,
        onTogglePin: vi.fn(),
      },
    );
    const history = dom.window.document.createElement("div");
    history.dataset.messageAuthorRole = "user";
    history.setAttribute("contenteditable", "true");
    history.textContent = "歷史不應改動";
    root.prepend(history);
    history.focus();

    root.querySelector<HTMLButtonElement>("[data-quick-action-main='true']")!.click();
    expect(bottom.value).toBe("固定到底部");
    expect(history.textContent).toBe("歷史不應改動");
    handle.dispose();
    dom.window.close();
  });

  it("rejects an expected historical editor for paste and never mutates it", () => {
    const dom = createDom(`
      <main>
        <article data-message-author-role="user"><div id="history" contenteditable="true">歷史</div></article>
        <form><textarea aria-label="Message"></textarea></form>
      </main>
    `);
    const history = dom.window.document.querySelector<HTMLElement>("#history")!;
    Object.defineProperty(history, "isContentEditable", { value: true });
    const bottom = dom.window.document.querySelector<HTMLTextAreaElement>("textarea")!;
    expect(pasteComposerWithReceipt(dom.window.document, "禁止", null, undefined, history)).toBeNull();
    expect(fillComposer(dom.window.document, "禁止", null, history)).toBe(false);
    expect(submitComposer(dom.window.document, history)).toBe(false);
    expect(history.textContent).toBe("歷史");
    expect(bottom.value).toBe("");
    dom.window.close();
  });

});
