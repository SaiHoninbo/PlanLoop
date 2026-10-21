import { afterEach, describe, expect, it, vi } from "vitest";
import { JSDOM } from "jsdom";
import {
  executeClipboardCommand as executeClipboardCommandImpl,
  resetClipboardCommandStateForTests,
} from "../../src/content/chatgpt/clipboardCommand.js";
import { captureComposerSelection } from "../../src/content/chatgpt/quickActionBar.js";
import type { ClipboardReader } from "../../src/content/chatgpt/clipboardPayload.js";
import type { ClipboardCommandOptions } from "../../src/content/chatgpt/clipboardCommand.js";

function executeClipboardCommand(
  document: Document,
  mode: "fill" | "send",
  selection: Parameters<typeof executeClipboardCommandImpl>[2],
  streaming: boolean,
  clipboard?: ClipboardReader,
  options: ClipboardCommandOptions = {},
) {
  return executeClipboardCommandImpl(document, mode, selection, streaming, clipboard, {
    activation: { eventTrusted: true, userActivationActive: true },
    ...options,
  });
}

const originalGlobals = {
  HTMLInputElement: globalThis.HTMLInputElement,
  HTMLTextAreaElement: globalThis.HTMLTextAreaElement,
  HTMLElement: globalThis.HTMLElement,
  HTMLImageElement: globalThis.HTMLImageElement,
  Element: globalThis.Element,
  Node: globalThis.Node,
  InputEvent: globalThis.InputEvent,
  MutationObserver: globalThis.MutationObserver,
};

interface CommandFixture {
  dom: JSDOM;
  composer: HTMLTextAreaElement;
  input: HTMLInputElement;
  send: HTMLButtonElement;
  assignedFiles: File[];
  hostSend: { accepts: boolean; delayMs: number; clickCount: number; acceptedMessageCount: number };
  simulateHostAccept(): void;
}

function commandFixture(): CommandFixture {
  const dom = new JSDOM(`<!doctype html><body><main><div data-message-author-role="assistant"></div><form data-testid="composer-shell" data-chatgpt-composer data-composer-placement="conversation"><textarea></textarea><input type="file" accept="image/png" hidden><button type="button" data-testid="send-button" disabled>Send</button></form></main></body>`, {
    url: "https://chatgpt.com/c/A",
    pretendToBeVisual: true,
  });
  Object.assign(globalThis, {
    HTMLInputElement: dom.window.HTMLInputElement,
    HTMLTextAreaElement: dom.window.HTMLTextAreaElement,
    HTMLElement: dom.window.HTMLElement,
    HTMLImageElement: dom.window.HTMLImageElement,
    Element: dom.window.Element,
    Node: dom.window.Node,
    InputEvent: dom.window.InputEvent,
    MutationObserver: dom.window.MutationObserver,
  });
  const assignedFiles: File[] = [];
  class FakeDataTransfer {
    readonly data = new Map<string, string>();
    readonly files = Object.assign([] as File[], { item: (index: number) => this.files[index] ?? null }) as unknown as FileList;
    readonly items = { add: (file: File) => ((this.files as unknown as File[]).push(file), null) };
    setData(type: string, value: string): void { this.data.set(type, value); }
    getData(type: string): string { return this.data.get(type) ?? ""; }
  }
  Object.defineProperty(dom.window, "DataTransfer", { configurable: true, value: FakeDataTransfer });
  const composer = dom.window.document.querySelector<HTMLTextAreaElement>("textarea")!;
  const input = dom.window.document.querySelector<HTMLInputElement>("input[type=file]")!;
  const send = dom.window.document.querySelector<HTMLButtonElement>("button[data-testid=send-button]")!;
  const hostSend = { accepts: true, delayMs: 0, clickCount: 0, acceptedMessageCount: 0 };
  const simulateHostAccept = (): void => {
    if (!hostSend.accepts) return;
    const appendAcceptedMessage = (): void => {
      const message = dom.window.document.createElement("div");
      message.dataset.messageAuthorRole = "user";
      message.dataset.messageId = `fixture-user-message-${hostSend.acceptedMessageCount + 1}`;
      dom.window.document.querySelector("main")?.append(message);
      hostSend.acceptedMessageCount += 1;
    };
    if (hostSend.delayMs > 0) dom.window.setTimeout(appendAcceptedMessage, hostSend.delayMs);
    else appendAcceptedMessage();
  };
  Object.defineProperty(send, "getClientRects", { configurable: true, value: () => [{ width: 32, height: 32 }] });
  Object.defineProperty(input, "files", {
    configurable: true,
    get: () => Object.assign([...assignedFiles], { item: (index: number) => assignedFiles[index] ?? null }) as unknown as FileList,
    set: (files: FileList) => assignedFiles.splice(0, assignedFiles.length, ...Array.from(files)),
  });
  send.addEventListener("click", () => {
    hostSend.clickCount += 1;
    simulateHostAccept();
  });
  composer.focus();
  return { dom, composer, input, send, assignedFiles, hostSend, simulateHostAccept };
}

function imageItem(dom: JSDOM, text?: string): ClipboardItem {
  const blobs: Record<string, Blob> = {
    "image/png": new dom.window.Blob([new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])], { type: "image/png" }),
  };
  const types = ["image/png"];
  if (text !== undefined) {
    types.push("text/plain");
    blobs["text/plain"] = new dom.window.Blob([text], { type: "text/plain" });
  }
  return {
    types,
    presentationStyle: "unspecified",
    getType: vi.fn(async (type: string) => {
      const blob = blobs[type];
      if (!blob) throw new DOMException("missing", "NotFoundError");
      return blob;
    }),
  } as ClipboardItem;
}

function textItem(dom: JSDOM, text: string): ClipboardItem {
  return {
    types: ["text/plain"],
    presentationStyle: "unspecified",
    getType: vi.fn(async () => new dom.window.Blob([text], { type: "text/plain" })),
  } as ClipboardItem;
}

function installReadyAttachmentHost(fixture: CommandFixture, delayMs = 0): { changeCount: () => number } {
  let changes = 0;
  fixture.input.addEventListener("change", () => {
    changes += 1;
    fixture.dom.window.setTimeout(() => {
      const preview = fixture.dom.window.document.createElement("div");
      preview.dataset.attachmentId = `fixture-${changes}`;
      preview.dataset.mimeType = "image/png";
      preview.dataset.uploadState = "complete";
      fixture.input.closest("form")?.append(preview);
      fixture.send.disabled = false;
    }, delayMs);
  });
  return { changeCount: () => changes };
}

afterEach(() => {
  resetClipboardCommandStateForTests();
  vi.useRealTimers();
  Object.assign(globalThis, originalGlobals);
});

describe("one-click clipboard image command", () => {
  it("treats a pasted-text card committed after the legacy 750ms fence as one native paste", async () => {
    vi.useFakeTimers();
    const fixture = commandFixture();
    const read = vi.fn(async () => [textItem(fixture.dom, "fallback must not run")]);
    let pasteCalls = 0;
    let submitCount = 0;
    fixture.send.addEventListener("click", () => { submitCount += 1; });
    Object.defineProperty(fixture.dom.window.document, "execCommand", {
      configurable: true,
      value: vi.fn((command: string) => {
        if (command !== "paste") return false;
        pasteCalls += 1;
        fixture.dom.window.setTimeout(() => {
          const card = fixture.dom.window.document.createElement("div");
          card.dataset.testid = "pasted-text-card";
          card.textContent = "delayed card";
          fixture.input.closest("form")?.append(card);
        }, 1_500);
        fixture.dom.window.setTimeout(() => { fixture.send.disabled = false; }, 1_600);
        return true;
      }),
    });

    const pending = executeClipboardCommand(fixture.dom.window.document, "send", null, false, { read }, {
      sendTimeoutMs: 2_000,
    });
    await vi.advanceTimersByTimeAsync(8_000);

    await expect(pending).resolves.toEqual({ status: "SENT" });
    expect(read).not.toHaveBeenCalled();
    expect(pasteCalls).toBe(1);
    expect(fixture.dom.window.document.querySelectorAll("[data-testid='pasted-text-card']")).toHaveLength(1);
    expect(submitCount).toBe(1);
  });

  it("keeps classifying an accepted native paste until its delayed text attachment appears", async () => {
    vi.useFakeTimers();
    const fixture = commandFixture();
    const read = vi.fn(async () => [textItem(fixture.dom, "fallback must not run")]);
    let pasteCalls = 0;
    const sendClick = vi.fn();
    fixture.send.addEventListener("click", sendClick);
    Object.defineProperty(fixture.dom.window.document, "execCommand", {
      configurable: true,
      value: vi.fn((command: string) => {
        if (command !== "paste") return false;
        pasteCalls += 1;
        const form = fixture.input.closest("form")!;
        fixture.dom.window.setTimeout(() => {
          const tile = fixture.dom.window.document.createElement("span");
          tile.className = "group/composer-attachment relative block";
          tile.setAttribute("aria-busy", "true");
          form.append(tile);
          fixture.dom.window.setTimeout(() => {
            const icon = fixture.dom.window.document.createElement("svg");
            icon.setAttribute("class", "text-file-document");
            tile.append(icon);
            const label = fixture.dom.window.document.createElement("span");
            label.textContent = "貼上的文字 (1).txt";
            tile.append(label);
            const openButton = fixture.dom.window.document.createElement("button");
            openButton.setAttribute("aria-label", "貼上的文字 (1).txt");
            tile.append(openButton);
          }, 2_400);
          fixture.dom.window.setTimeout(() => {
            tile.removeAttribute("aria-busy");
            fixture.send.disabled = false;
          }, 3_100);
        }, 100);
        return true;
      }),
    });

    const pending = executeClipboardCommand(fixture.dom.window.document, "send", null, false, { read }, {
      nativePastedTextSendTimeoutMs: 5_000,
    });
    await vi.advanceTimersByTimeAsync(3_400);

    await expect(pending).resolves.toEqual({ status: "SENT" });
    expect(read).not.toHaveBeenCalled();
    expect(pasteCalls).toBe(1);
    expect(sendClick).toHaveBeenCalledTimes(1);
    expect(fixture.dom.window.document.querySelectorAll("[class*='group/composer-attachment']")).toHaveLength(1);
  });

  it("classifies ChatGPT's native document file tile as a pasted-text card", async () => {
    vi.useFakeTimers();
    const fixture = commandFixture();
    const read = vi.fn(async () => [textItem(fixture.dom, "fallback must not run")]);
    let pasteCalls = 0;
    let submitCount = 0;
    fixture.send.addEventListener("click", () => { submitCount += 1; });
    Object.defineProperty(fixture.dom.window.document, "execCommand", {
      configurable: true,
      value: vi.fn((command: string) => {
        if (command !== "paste") return false;
        pasteCalls += 1;
        fixture.dom.window.setTimeout(() => {
          const tile = fixture.dom.window.document.createElement("span");
          tile.className = "group/composer-attachment relative block";
          const icon = fixture.dom.window.document.createElement("svg");
          icon.setAttribute("class", "text-file-document");
          tile.append(icon);
          const label = fixture.dom.window.document.createElement("span");
          label.textContent = "貼上的文字 (1).txt";
          tile.append(label);
          const openButton = fixture.dom.window.document.createElement("button");
          openButton.setAttribute("aria-label", "貼上的文字 (1).txt");
          tile.append(openButton);
          fixture.input.closest("form")?.append(tile);
          fixture.dom.window.setTimeout(() => {
            const replacement = tile.cloneNode(true);
            tile.replaceWith(replacement);
          }, 100);
        }, 100);
        fixture.dom.window.setTimeout(() => { fixture.send.disabled = false; }, 150);
        return true;
      }),
    });

    const pending = executeClipboardCommand(fixture.dom.window.document, "send", null, false, { read }, {
      sendTimeoutMs: 500,
      attachmentTimeoutMs: 500,
    });
    await vi.advanceTimersByTimeAsync(4_000);

    await expect(pending).resolves.toEqual({ status: "SENT" });
    expect(read).not.toHaveBeenCalled();
    expect(pasteCalls).toBe(1);
    expect(fixture.dom.window.document.querySelectorAll("[class*='group/composer-attachment']")).toHaveLength(1);
    expect(submitCount).toBe(1);
  });

  it("accepts a positive host mutation even when no paste input event is emitted", async () => {
    vi.useFakeTimers();
    const fixture = commandFixture();
    const read = vi.fn(async () => [textItem(fixture.dom, "fallback must not run")]);
    let pasteCalls = 0;
    Object.defineProperty(fixture.dom.window.document, "execCommand", {
      configurable: true,
      value: vi.fn((command: string) => {
        if (command !== "paste") return false;
        pasteCalls += 1;
        fixture.dom.window.setTimeout(() => {
          fixture.composer.value = "mutation-only acceptance";
          fixture.composer.dispatchEvent(new fixture.dom.window.Event("input", { bubbles: true }));
          fixture.send.disabled = false;
        }, 1_200);
        return true;
      }),
    });

    const pending = executeClipboardCommand(fixture.dom.window.document, "send", null, false, { read }, {
      sendTimeoutMs: 1_000,
    });
    await vi.advanceTimersByTimeAsync(2_500);

    await expect(pending).resolves.toEqual({ status: "SENT" });
    expect(read).not.toHaveBeenCalled();
    expect(pasteCalls).toBe(1);
  });

  it("fails closed after native acceptance when no host commit settles", async () => {
    vi.useFakeTimers();
    const fixture = commandFixture();
    const read = vi.fn(async () => [textItem(fixture.dom, "fallback must not run")]);
    let pasteCalls = 0;
    Object.defineProperty(fixture.dom.window.document, "execCommand", {
      configurable: true,
      value: vi.fn((command: string) => {
        if (command !== "paste") return false;
        pasteCalls += 1;
        return true;
      }),
    });

    const pending = executeClipboardCommand(fixture.dom.window.document, "send", null, false, { read }, {
      sendTimeoutMs: 100,
    });
    await vi.advanceTimersByTimeAsync(8_000);

    await expect(pending).resolves.toEqual({ status: "BLOCKED", reason: "ATTACHMENT_NOT_READY" });
    expect(read).not.toHaveBeenCalled();
    expect(pasteCalls).toBe(1);
  });

  it("treats a request-local paste event as acceptance and never falls back without a commit", async () => {
    vi.useFakeTimers();
    const fixture = commandFixture();
    const read = vi.fn(async () => [textItem(fixture.dom, "fallback must not run")]);
    let pasteCalls = 0;
    Object.defineProperty(fixture.dom.window.document, "execCommand", {
      configurable: true,
      value: vi.fn((command: string) => {
        if (command !== "paste") return false;
        pasteCalls += 1;
        const InputEventCtor = fixture.dom.window.InputEvent;
        fixture.composer.dispatchEvent(new InputEventCtor("beforeinput", {
          bubbles: true,
          cancelable: true,
          inputType: "insertFromPaste",
        }));
        return true;
      }),
    });

    const pending = executeClipboardCommand(fixture.dom.window.document, "send", null, false, { read }, {
      sendTimeoutMs: 100,
      nativePastedTextSendTimeoutMs: 100,
    });
    await vi.advanceTimersByTimeAsync(200);

    await expect(pending).resolves.toEqual({ status: "BLOCKED", reason: "ATTACHMENT_NOT_READY" });
    expect(read).not.toHaveBeenCalled();
    expect(pasteCalls).toBe(1);
  });

  it("waits for a delayed host paste-event commit before custom fallback", async () => {
    vi.useFakeTimers();
    const fixture = commandFixture();
    const read = vi.fn(async () => [textItem(fixture.dom, "host event text")]);
    let submitCount = 0;
    fixture.send.addEventListener("click", () => { submitCount += 1; });
    Object.defineProperty(fixture.dom.window.document, "execCommand", {
      configurable: true,
      value: vi.fn(() => false),
    });
    class FakeClipboardEvent extends fixture.dom.window.Event {
      readonly clipboardData: DataTransfer | null;
      constructor(type: string, init: EventInit & { clipboardData?: DataTransfer } = {}) {
        super(type, init);
        this.clipboardData = init.clipboardData ?? null;
      }
    }
    Object.defineProperty(fixture.dom.window, "ClipboardEvent", { configurable: true, value: FakeClipboardEvent });
    fixture.composer.addEventListener("paste", () => {
      fixture.dom.window.setTimeout(() => {
        const card = fixture.dom.window.document.createElement("div");
        card.dataset.testid = "pasted-text-card";
        card.textContent = "host event card";
        fixture.input.closest("form")?.append(card);
        fixture.send.disabled = false;
      }, 1_500);
    });

    const pending = executeClipboardCommand(fixture.dom.window.document, "send", null, false, { read }, {
      sendTimeoutMs: 2_000,
    });
    await vi.advanceTimersByTimeAsync(8_000);

    await expect(pending).resolves.toEqual({ status: "SENT" });
    expect(read).toHaveBeenCalledTimes(1);
    expect(fixture.dom.window.document.querySelectorAll("[data-testid='pasted-text-card']")).toHaveLength(1);
    expect(submitCount).toBe(1);
  });

  it("ignores an unrelated attachment indicator outside the bound composer", async () => {
    const fixture = commandFixture();
    const outside = fixture.dom.window.document.createElement("div");
    outside.dataset.testid = "attachment-card";
    fixture.dom.window.document.querySelector("main")!.append(outside);
    const read = vi.fn(async () => [textItem(fixture.dom, "bound fallback")]);
    const events: Array<Record<string, unknown>> = [];
    Object.defineProperty(fixture.dom.window.document, "execCommand", {
      configurable: true,
      value: vi.fn(() => false),
    });

    const result = await executeClipboardCommand(fixture.dom.window.document, "fill", null, false, { read }, {
      diagnostics: { record: event => events.push(event as unknown as Record<string, unknown>) },
    });

    expect(result).toEqual({ status: "FILLED" });
    expect(read).toHaveBeenCalledTimes(1);
    expect(fixture.composer.value).toBe("bound fallback");
    expect(events).toEqual(expect.arrayContaining([
      expect.objectContaining({ phase: "host_paste_event", resultCode: "HOST_PASTE_EVENT_START" }),
      expect.objectContaining({ phase: "host_paste_event", resultCode: "CUSTOM_TEXT_FALLBACK_START", fallbackStarted: true }),
    ]));
    expect(JSON.stringify(events)).not.toContain("bound fallback");
  });

  it("does not treat a generic host shell as a sendable image attachment", async () => {
    vi.useFakeTimers();
    const fixture = commandFixture();
    const read = vi.fn(async () => [textItem(fixture.dom, "fallback must not run")]);
    const events: Array<Record<string, unknown>> = [];
    let submitCount = 0;
    fixture.send.disabled = false;
    fixture.send.addEventListener("click", () => { submitCount += 1; });
    Object.defineProperty(fixture.dom.window.document, "execCommand", {
      configurable: true,
      value: vi.fn((command: string) => {
        if (command !== "paste") return false;
        fixture.dom.window.setTimeout(() => {
          const shell = fixture.dom.window.document.createElement("div");
          shell.dataset.testid = "attachment-card";
          fixture.input.closest("form")?.append(shell);
        }, 1_200);
        return true;
      }),
    });

    const pending = executeClipboardCommand(fixture.dom.window.document, "send", null, false, { read }, {
      sendTimeoutMs: 100,
      nativePastedTextSendTimeoutMs: 2_500,
      diagnostics: { record: event => events.push(event as unknown as Record<string, unknown>) },
    });
    await vi.advanceTimersByTimeAsync(8_000);

    await expect(pending).resolves.toEqual({ status: "BLOCKED", reason: "SEND_UNAVAILABLE" });
    expect(read).not.toHaveBeenCalled();
    expect(fixture.assignedFiles).toHaveLength(0);
    expect(submitCount).toBe(0);
    expect(events).toEqual(expect.arrayContaining([
      expect.objectContaining({ phase: "host_mutation", resultCode: "GENERIC_SHELL_APPEARED" }),
    ]));
  });

  it("consumes a settled backend-url native image tile without replaying the clipboard", async () => {
    vi.useFakeTimers();
    const fixture = commandFixture();
    const read = vi.fn(async () => [imageItem(fixture.dom)]);
    let pasteCalls = 0;
    let submitCount = 0;
    fixture.send.addEventListener("click", () => { submitCount += 1; });
    Object.defineProperty(fixture.dom.window.document, "execCommand", {
      configurable: true,
      value: vi.fn((command: string) => {
        if (command !== "paste") return false;
        pasteCalls += 1;
        fixture.dom.window.setTimeout(() => {
          const tile = fixture.dom.window.document.createElement("div");
          tile.setAttribute("role", "group");
          tile.className = "group/file-tile";
          const image = fixture.dom.window.document.createElement("img");
          image.src = "blob:fixture-image-preview";
          tile.dataset.uploadState = "uploading";
          tile.append(image);
          fixture.input.closest("form")?.append(tile);
          fixture.dom.window.setTimeout(() => { fixture.send.disabled = false; }, 50);
          fixture.dom.window.setTimeout(() => {
            image.src = "https://chatgpt.com/backend-api/estuary/content?id=fixture";
            tile.dataset.uploadState = "complete";
          }, 150);
        }, 100);
        return true;
      }),
    });

    const pending = executeClipboardCommand(fixture.dom.window.document, "send", null, false, { read }, {
      attachmentTimeoutMs: 500,
      sendTimeoutMs: 500,
    });
    await vi.advanceTimersByTimeAsync(250);
    expect(submitCount).toBe(0);
    await vi.advanceTimersByTimeAsync(2_000);

    await expect(pending).resolves.toEqual({ status: "SENT" });
    expect(read).not.toHaveBeenCalled();
    expect(pasteCalls).toBe(1);
    expect(fixture.assignedFiles).toHaveLength(0);
    expect(fixture.dom.window.document.querySelectorAll("[role='group'].group\\/file-tile")).toHaveLength(1);
    expect(submitCount).toBe(1);
  });

  it("waits a bounded grace interval for a late native image tile after an uncertain paste command", async () => {
    vi.useFakeTimers();
    const fixture = commandFixture();
    const read = vi.fn(async () => [imageItem(fixture.dom)]);
    let pasteCalls = 0;
    let submitCount = 0;
    fixture.send.addEventListener("click", () => { submitCount += 1; });
    Object.defineProperty(fixture.dom.window.document, "execCommand", {
      configurable: true,
      value: vi.fn((command: string) => {
        if (command !== "paste") return false;
        pasteCalls += 1;
        fixture.dom.window.setTimeout(() => {
          const tile = fixture.dom.window.document.createElement("div");
          tile.setAttribute("role", "group");
          tile.className = "group/file-tile";
          const image = fixture.dom.window.document.createElement("img");
          image.src = "https://chatgpt.com/backend-api/estuary/content?id=late_fixture";
          tile.append(image);
          fixture.dom.window.document.body.append(tile);
        }, 2_050);
        fixture.dom.window.setTimeout(() => { fixture.send.disabled = false; }, 2_100);
        return true;
      }),
    });

    const pending = executeClipboardCommand(fixture.dom.window.document, "send", null, false, { read }, {
      attachmentTimeoutMs: 500,
      sendTimeoutMs: 500,
    });
    await vi.advanceTimersByTimeAsync(8_000);

    await expect(pending).resolves.toEqual({ status: "SENT" });
    expect(read).not.toHaveBeenCalled();
    expect(pasteCalls).toBe(1);
    expect(fixture.assignedFiles).toHaveLength(0);
    expect(fixture.dom.window.document.querySelectorAll("[role='group'].group\\/file-tile")).toHaveLength(1);
    expect(submitCount).toBe(1);
  });

  it("recognizes a late native image tile rendered outside the composer shell", async () => {
    vi.useFakeTimers();
    const fixture = commandFixture();
    const read = vi.fn(async () => [imageItem(fixture.dom)]);
    let pasteCalls = 0;
    let submitCount = 0;
    fixture.send.addEventListener("click", () => { submitCount += 1; });
    Object.defineProperty(fixture.dom.window.document, "execCommand", {
      configurable: true,
      value: vi.fn((command: string) => {
        if (command !== "paste") return false;
        pasteCalls += 1;
        fixture.dom.window.setTimeout(() => {
          const tile = fixture.dom.window.document.createElement("div");
          tile.setAttribute("role", "group");
          tile.className = "group/file-tile";
          tile.dataset.uploadState = "complete";
          const image = fixture.dom.window.document.createElement("img");
          image.src = "blob:late-outside-shell";
          tile.append(image);
          fixture.dom.window.document.body.append(tile);
        }, 4_100);
        fixture.dom.window.setTimeout(() => { fixture.send.disabled = false; }, 4_150);
        return false;
      }),
    });

    const pending = executeClipboardCommand(fixture.dom.window.document, "send", null, false, { read }, {
      attachmentTimeoutMs: 500,
      sendTimeoutMs: 500,
    });
    await vi.advanceTimersByTimeAsync(8_000);

    await expect(pending).resolves.toEqual({ status: "SENT" });
    expect(read).toHaveBeenCalledTimes(1);
    expect(pasteCalls).toBe(1);
    expect(fixture.assignedFiles).toHaveLength(0);
    expect(fixture.dom.window.document.querySelectorAll("[role='group'].group\\/file-tile")).toHaveLength(1);
    expect(submitCount).toBe(1);
  });

  it("holds image fallback long enough to consume a late native tile", async () => {
    vi.useFakeTimers();
    const fixture = commandFixture();
    const read = vi.fn(async () => [imageItem(fixture.dom)]);
    const events: Array<Record<string, unknown>> = [];
    let submitCount = 0;
    fixture.send.addEventListener("click", () => { submitCount += 1; });
    Object.defineProperty(fixture.dom.window.document, "execCommand", {
      configurable: true,
      value: vi.fn((command: string) => {
        if (command !== "paste") return false;
        fixture.dom.window.setTimeout(() => {
          const tile = fixture.dom.window.document.createElement("div");
          tile.setAttribute("role", "group");
          tile.className = "group/file-tile";
          tile.dataset.uploadState = "complete";
          const image = fixture.dom.window.document.createElement("img");
          image.src = "blob:late-nine-second-tile";
          tile.append(image);
          fixture.dom.window.document.body.append(tile);
        }, 9_000);
        fixture.dom.window.setTimeout(() => { fixture.send.disabled = false; }, 9_050);
        return false;
      }),
    });

    const pending = executeClipboardCommand(fixture.dom.window.document, "send", null, false, { read }, {
      attachmentTimeoutMs: 500,
      sendTimeoutMs: 500,
      diagnostics: { record: event => events.push(event as unknown as Record<string, unknown>) },
    });
    await vi.advanceTimersByTimeAsync(12_000);

    await expect(pending).resolves.toEqual({ status: "SENT" });
    expect(read).toHaveBeenCalledTimes(1);
    expect(fixture.assignedFiles).toHaveLength(0);
    expect(fixture.dom.window.document.querySelectorAll("[role='group'].group\\/file-tile")).toHaveLength(1);
    expect(submitCount).toBe(1);
    expect(events).toEqual(expect.arrayContaining([
      expect.objectContaining({ phase: "native_probe", resultCode: "START" }),
      expect.objectContaining({ phase: "classification_complete", mimeCategory: "image", selectedImageMime: "image/png" }),
      expect.objectContaining({ phase: "native_probe", resultCode: "IMAGE_RECHECK_FOUND" }),
      expect.objectContaining({ phase: "host_mutation", resultCode: "NATIVE_IMAGE_EVIDENCE", mimeCategory: "image" }),
      expect.objectContaining({ phase: "native_send_ready", resultCode: "READY" }),
      expect.objectContaining({ phase: "submit" }),
    ]));
    expect(events.some(event => event.resultCode === "FILE_FALLBACK_START")).toBe(false);
    expect(events.every(event => typeof event.at === "number")).toBe(true);
    expect(events.map(event => event.at as number)).toEqual([...events.map(event => event.at as number)].sort((a, b) => a - b));
    expect(JSON.stringify(events)).not.toContain("late-nine-second-tile");
  });

  it("tries the host paste-event image route before the long native-image recheck", async () => {
    vi.useFakeTimers();
    const fixture = commandFixture();
    const read = vi.fn(async () => [imageItem(fixture.dom)]);
    const events: Array<Record<string, unknown>> = [];
    let pasteCalls = 0;
    let submitCount = 0;
    fixture.send.addEventListener("click", () => { submitCount += 1; });
    Object.defineProperty(fixture.dom.window.document, "execCommand", {
      configurable: true,
      value: vi.fn((command: string) => {
        if (command !== "paste") return false;
        pasteCalls += 1;
        return false;
      }),
    });
    class FakeClipboardEvent extends fixture.dom.window.Event {
      readonly clipboardData: DataTransfer | null;
      constructor(type: string, init: EventInit & { clipboardData?: DataTransfer } = {}) {
        super(type, init);
        this.clipboardData = init.clipboardData ?? null;
      }
    }
    Object.defineProperty(fixture.dom.window, "ClipboardEvent", {
      configurable: true,
      value: FakeClipboardEvent,
    });
    fixture.composer.addEventListener("paste", () => {
      fixture.dom.window.setTimeout(() => {
        const tile = fixture.dom.window.document.createElement("div");
        tile.setAttribute("role", "group");
        tile.className = "group/file-tile";
        tile.dataset.uploadState = "complete";
        const image = fixture.dom.window.document.createElement("img");
        image.src = "blob:host-paste-event-image";
        tile.append(image);
        fixture.input.closest("form")?.append(tile);
        fixture.send.disabled = false;
      }, 80);
    });

    const startedAt = Date.now();
    const pending = executeClipboardCommand(fixture.dom.window.document, "send", null, false, { read }, {
      attachmentTimeoutMs: 500,
      sendTimeoutMs: 500,
      diagnostics: { record: event => events.push(event as unknown as Record<string, unknown>) },
    });
    await vi.advanceTimersByTimeAsync(8_000);

    const hostPasteStart = events.find(event =>
      event.phase === "host_paste_event" && event.resultCode === "HOST_PASTE_EVENT_START");
    await expect(pending).resolves.toEqual({ status: "SENT" });

    expect(hostPasteStart).toBeDefined();
    expect((hostPasteStart?.at as number) - startedAt).toBeLessThan(8_000);
    expect(read).toHaveBeenCalledTimes(1);
    expect(pasteCalls).toBe(1);
    expect(fixture.assignedFiles).toHaveLength(0);
    expect(fixture.dom.window.document.querySelectorAll("[role='group'].group\\/file-tile")).toHaveLength(1);
    expect(submitCount).toBe(1);
    expect(events.some(event => event.resultCode === "FILE_FALLBACK_START")).toBe(false);
  });

  it("prioritizes later positive text-card evidence over an earlier generic shell", async () => {
    vi.useFakeTimers();
    const fixture = commandFixture();
    const read = vi.fn(async () => [textItem(fixture.dom, "fallback must not run")]);
    let pasteCalls = 0;
    let submitCount = 0;
    fixture.send.addEventListener("click", () => { submitCount += 1; });
    Object.defineProperty(fixture.dom.window.document, "execCommand", {
      configurable: true,
      value: vi.fn((command: string) => {
        if (command !== "paste") return false;
        pasteCalls += 1;
        const form = fixture.input.closest("form")!;
        fixture.dom.window.setTimeout(() => {
          const shell = fixture.dom.window.document.createElement("div");
          shell.dataset.testid = "attachment-card";
          form.append(shell);
        }, 100);
        fixture.dom.window.setTimeout(() => {
          const card = fixture.dom.window.document.createElement("div");
          card.dataset.testid = "pasted-text-card";
          card.textContent = "late text card";
          form.append(card);
          fixture.send.disabled = false;
        }, 1_200);
        return true;
      }),
    });

    const pending = executeClipboardCommand(fixture.dom.window.document, "send", null, false, { read }, {
      sendTimeoutMs: 500,
    });
    await vi.advanceTimersByTimeAsync(2_100);

    await expect(pending).resolves.toEqual({ status: "SENT" });
    expect(read).not.toHaveBeenCalled();
    expect(pasteCalls).toBe(1);
    expect(submitCount).toBe(1);
    expect(fixture.dom.window.document.querySelectorAll("[data-testid='pasted-text-card']")).toHaveLength(1);
  });

  it("waits for a delayed native text card and never falls back or duplicates the paste", async () => {
    vi.useFakeTimers();
    const fixture = commandFixture();
    const read = vi.fn(async () => [textItem(fixture.dom, "fallback must not run")]);
    let submitCount = 0;
    fixture.send.addEventListener("click", () => { submitCount += 1; });
    Object.defineProperty(fixture.dom.window.document, "execCommand", {
      configurable: true,
      value: vi.fn((command: string) => {
        if (command !== "paste") return false;
        fixture.dom.window.setTimeout(() => {
          fixture.composer.value = "a delayed pasted-text card";
          fixture.composer.dispatchEvent(new fixture.dom.window.Event("input", { bubbles: true }));
        }, 250);
        fixture.dom.window.setTimeout(() => { fixture.send.disabled = false; }, 3500);
        return true;
      }),
    });

    const pending = executeClipboardCommand(fixture.dom.window.document, "send", null, false, { read });
    await vi.advanceTimersByTimeAsync(3600);

    await expect(pending).resolves.toEqual({ status: "SENT" });
    expect(read).not.toHaveBeenCalled();
    expect(fixture.composer.value).toBe("a delayed pasted-text card");
    expect(submitCount).toBe(1);
  });

  it("does not route a text card-like host indicator through image upload readiness", async () => {
    vi.useFakeTimers();
    const fixture = commandFixture();
    const read = vi.fn(async () => [textItem(fixture.dom, "fallback must not run")]);
    let submitCount = 0;
    fixture.send.addEventListener("click", () => { submitCount += 1; });
    Object.defineProperty(fixture.dom.window.document, "execCommand", {
      configurable: true,
      value: vi.fn((command: string) => {
        if (command !== "paste") return false;
        fixture.dom.window.setTimeout(() => {
          const card = fixture.dom.window.document.createElement("div");
          card.dataset.testid = "pasted-text-card";
          card.textContent = "long pasted text";
          fixture.input.closest("form")?.append(card);
          fixture.dom.window.setTimeout(() => { fixture.send.disabled = false; }, 50);
        }, 250);
        return true;
      }),
    });

    const pending = executeClipboardCommand(fixture.dom.window.document, "send", null, false, { read }, {
      attachmentTimeoutMs: 40,
      sendTimeoutMs: 200,
    });
    await vi.advanceTimersByTimeAsync(1000);

    await expect(pending).resolves.toEqual({ status: "SENT" });
    expect(read).not.toHaveBeenCalled();
    expect(submitCount).toBe(1);
    expect(fixture.assignedFiles).toHaveLength(0);
  });

  it("waits for image evidence when the host inserts a generic attachment shell first", async () => {
    vi.useFakeTimers();
    const fixture = commandFixture();
    const read = vi.fn(async () => [textItem(fixture.dom, "fallback must not run")]);
    let submitCount = 0;
    fixture.send.addEventListener("click", () => { submitCount += 1; });
    Object.defineProperty(fixture.dom.window.document, "execCommand", {
      configurable: true,
      value: vi.fn((command: string) => {
        if (command !== "paste") return false;
        fixture.dom.window.setTimeout(() => {
          const shell = fixture.dom.window.document.createElement("div");
          shell.dataset.testid = "attachment-card";
          fixture.input.closest("form")?.append(shell);
          fixture.dom.window.setTimeout(() => {
            const image = fixture.dom.window.document.createElement("img");
            image.src = "blob:fixture-image";
            shell.append(image);
            shell.dataset.state = "complete";
            fixture.send.disabled = false;
          }, 100);
        }, 100);
        return true;
      }),
    });

    const pending = executeClipboardCommand(fixture.dom.window.document, "send", null, false, { read }, {
      attachmentTimeoutMs: 500,
      sendTimeoutMs: 500,
    });
    await vi.advanceTimersByTimeAsync(1000);

    await expect(pending).resolves.toEqual({ status: "SENT" });
    expect(read).not.toHaveBeenCalled();
    expect(submitCount).toBe(1);
  });

  it("does not resume a timed-out text send as a send-only second-click retry", async () => {
    const fixture = commandFixture();
    const read = vi.fn(async () => [textItem(fixture.dom, "fallback must not run")]);
    let pasteCalls = 0;
    let submitCount = 0;
    fixture.send.addEventListener("click", () => { submitCount += 1; });
    Object.defineProperty(fixture.dom.window.document, "execCommand", {
      configurable: true,
      value: vi.fn((command: string) => {
        if (command !== "paste") return false;
        pasteCalls += 1;
        fixture.composer.value = "accepted native card";
        fixture.composer.dispatchEvent(new fixture.dom.window.Event("input", { bubbles: true }));
        return true;
      }),
    });

    const firstAttempt = executeClipboardCommand(fixture.dom.window.document, "send", null, false, { read }, {
      sendTimeoutMs: 40,
    });
    await expect(firstAttempt).resolves.toEqual({ status: "BLOCKED", reason: "SEND_UNAVAILABLE" });
    fixture.send.disabled = false;

    await expect(executeClipboardCommand(fixture.dom.window.document, "send", null, false, { read }, {
      sendTimeoutMs: 100,
    })).resolves.toEqual({ status: "BLOCKED", reason: "SEND_UNAVAILABLE" });
    expect(pasteCalls).toBe(1);
    expect(read).not.toHaveBeenCalled();
    expect(submitCount).toBe(0);
  });

  it("starts a fresh clipboard transaction after command state reset", async () => {
    vi.useFakeTimers();
    const fixture = commandFixture();
    const read = vi.fn(async () => [textItem(fixture.dom, "fallback must not run")]);
    let pasteCalls = 0;
    Object.defineProperty(fixture.dom.window.document, "execCommand", {
      configurable: true,
      value: vi.fn((command: string) => {
        if (command !== "paste") return false;
        pasteCalls += 1;
        fixture.composer.value = `native ${pasteCalls}`;
        fixture.composer.dispatchEvent(new fixture.dom.window.Event("input", { bubbles: true }));
        return true;
      }),
    });

    const first = executeClipboardCommand(fixture.dom.window.document, "send", null, false, { read }, {
      sendTimeoutMs: 40,
    });
    // Native acceptance classification has a bounded 2s window even when
    // the host only mutates the composer value (no MutationObserver record).
    await vi.advanceTimersByTimeAsync(2_100);
    await expect(first).resolves.toEqual({ status: "BLOCKED", reason: "SEND_UNAVAILABLE" });
    resetClipboardCommandStateForTests();
    fixture.send.disabled = false;

    const second = executeClipboardCommand(fixture.dom.window.document, "send", null, false, { read }, {
      sendTimeoutMs: 100,
    });
    await vi.advanceTimersByTimeAsync(2_100);
    await expect(second).resolves.toEqual({ status: "SENT" });
    expect(pasteCalls).toBe(2);
    expect(read).not.toHaveBeenCalled();
  });

  it("keeps fill and send as independent clipboard transactions", async () => {
    vi.useFakeTimers();
    const fixture = commandFixture();
    const read = vi.fn(async () => [textItem(fixture.dom, "fallback must not run")]);
    let pasteCalls = 0;
    Object.defineProperty(fixture.dom.window.document, "execCommand", {
      configurable: true,
      value: vi.fn((command: string) => {
        if (command !== "paste") return false;
        pasteCalls += 1;
        fixture.composer.value = `native ${pasteCalls}`;
        fixture.composer.dispatchEvent(new fixture.dom.window.Event("input", { bubbles: true }));
        return true;
      }),
    });

    const first = executeClipboardCommand(fixture.dom.window.document, "send", null, false, { read }, {
      sendTimeoutMs: 40,
    });
    // Native acceptance classification has a bounded 2s window even when
    // the host only mutates the composer value (no MutationObserver record).
    await vi.advanceTimersByTimeAsync(2_100);
    await expect(first).resolves.toEqual({ status: "BLOCKED", reason: "SEND_UNAVAILABLE" });
    await vi.advanceTimersByTimeAsync(800);

    const fill = executeClipboardCommand(fixture.dom.window.document, "fill", null, false, { read });
    await vi.advanceTimersByTimeAsync(2_100);
    await expect(fill).resolves.toEqual({
      status: "FILLED",
    });
    await vi.advanceTimersByTimeAsync(800);
    fixture.send.disabled = false;

    const second = executeClipboardCommand(fixture.dom.window.document, "send", null, false, { read }, {
      sendTimeoutMs: 100,
    });
    await vi.advanceTimersByTimeAsync(2_100);
    await expect(second).resolves.toEqual({ status: "SENT" });
    expect(pasteCalls).toBe(3);
    expect(read).not.toHaveBeenCalled();
  });

  it("blocks the browser clipboard before any read without a trusted active gesture", async () => {
    const fixture = commandFixture();
    const read = vi.fn(async () => [imageItem(fixture.dom)]);
    Object.defineProperty(fixture.dom.window.navigator, "clipboard", {
      configurable: true,
      value: { read },
    });

    expect(await executeClipboardCommand(fixture.dom.window.document, "send", null, false, undefined, {
      activation: { eventTrusted: false, userActivationActive: false },
    })).toEqual({ status: "BLOCKED", reason: "USER_GESTURE_REQUIRED" });
    expect(read).not.toHaveBeenCalled();
    expect(fixture.assignedFiles).toHaveLength(0);
  });

  it("reads, attaches, waits, and clicks the native send button exactly once", async () => {
    const fixture = commandFixture();
    const host = installReadyAttachmentHost(fixture, 20);
    const sendClick = vi.fn();
    fixture.send.addEventListener("click", sendClick);
    const read = vi.fn(async () => [imageItem(fixture.dom)]);
    const events: Array<Record<string, unknown>> = [];

    const result = await executeClipboardCommand(fixture.dom.window.document, "send", null, false, { read }, {
      attachmentTimeoutMs: 500,
      sendTimeoutMs: 500,
      diagnostics: { record: event => events.push(event as unknown as Record<string, unknown>) },
    });

    expect(result).toEqual({ status: "SENT" });
    expect(read).toHaveBeenCalledTimes(1);
    expect(host.changeCount()).toBe(1);
    expect(fixture.assignedFiles).toHaveLength(1);
    expect(sendClick).toHaveBeenCalledTimes(1);
    expect(fixture.hostSend.clickCount).toBe(1);
    expect(fixture.hostSend.acceptedMessageCount).toBe(1);
    expect(events).toEqual(expect.arrayContaining([
      expect.objectContaining({ phase: "image_handoff", resultCode: "FILE_FALLBACK_START", fallbackStarted: true, mimeCategory: "image" }),
      expect.objectContaining({ phase: "image_handoff", mimeCategory: "image" }),
      expect.objectContaining({ phase: "attachment_ready", resultCode: "FILE_INPUT_ACCEPTED", mimeCategory: "image" }),
      expect.objectContaining({ phase: "native_send_ready", resultCode: "READY" }),
      expect.objectContaining({ phase: "submit" }),
    ]));
  });

  it("records the first native-send failure before reporting the actual timeout", async () => {
    const fixture = commandFixture();
    const events: Array<Record<string, unknown>> = [];
    fixture.input.addEventListener("change", () => {
      const preview = fixture.dom.window.document.createElement("div");
      preview.dataset.attachmentId = "synthetic-image-attachment";
      preview.dataset.mimeType = "image/png";
      preview.dataset.uploadState = "complete";
      fixture.input.closest("form")?.append(preview);
      // Keep the native send button disabled to exercise the failure boundary.
    });

    const pending = executeClipboardCommand(fixture.dom.window.document, "send", null, false, {
      read: async () => [imageItem(fixture.dom)],
    }, {
      attachmentTimeoutMs: 300,
      sendTimeoutMs: 80,
      hostAcceptanceTimeoutMs: 80,
      diagnostics: { record: event => events.push(event as unknown as Record<string, unknown>) },
    });

    await expect(pending).resolves.toEqual({ status: "BLOCKED", reason: "SEND_UNAVAILABLE" });
    expect(fixture.hostSend.clickCount).toBe(0);
    expect(events).toEqual(expect.arrayContaining([
      expect.objectContaining({ phase: "attachment_ready" }),
      expect.objectContaining({ phase: "native_send_ready", resultCode: "BUTTON_DISABLED" }),
      expect.objectContaining({ phase: "native_send_ready", resultCode: "TIMEOUT" }),
    ]));
    expect(JSON.stringify(events)).not.toContain("synthetic-image-attachment");
  });

  it("does not report an image send as SENT when ChatGPT creates no user message", async () => {
    const fixture = commandFixture();
    fixture.hostSend.accepts = false;
    const host = installReadyAttachmentHost(fixture);
    const events: Array<Record<string, unknown>> = [];

    const result = await executeClipboardCommand(fixture.dom.window.document, "send", null, false, {
      read: async () => [imageItem(fixture.dom)],
    }, {
      attachmentTimeoutMs: 500,
      sendTimeoutMs: 500,
      hostAcceptanceTimeoutMs: 35,
      diagnostics: { record: event => events.push(event as unknown as Record<string, unknown>) },
    });

    expect(result).toEqual({ status: "BLOCKED", reason: "HOST_SEND_NOT_CONFIRMED" });
    expect(host.changeCount()).toBe(1);
    expect(fixture.assignedFiles).toHaveLength(1);
    expect(fixture.hostSend.clickCount).toBe(1);
    expect(fixture.hostSend.acceptedMessageCount).toBe(0);
    expect(fixture.dom.window.document.querySelectorAll('[data-message-author-role="user"]')).toHaveLength(0);
    expect(events).toEqual(expect.arrayContaining([
      expect.objectContaining({ phase: "submit", resultCode: "BUTTON_CLICK_DISPATCHED" }),
      expect.objectContaining({ phase: "host_acceptance", resultCode: "TIMEOUT_NO_NEW_MESSAGE" }),
      expect.objectContaining({ phase: "result", resultCode: "BLOCKED:HOST_SEND_NOT_CONFIRMED" }),
    ]));
  });

  it("waits for a delayed host user message before confirming an image send", async () => {
    const fixture = commandFixture();
    fixture.hostSend.delayMs = 35;
    const host = installReadyAttachmentHost(fixture);
    const result = await executeClipboardCommand(fixture.dom.window.document, "send", null, false, {
      read: async () => [imageItem(fixture.dom)],
    }, { attachmentTimeoutMs: 500, sendTimeoutMs: 500, hostAcceptanceTimeoutMs: 250 });

    expect(result).toEqual({ status: "SENT" });
    expect(host.changeCount()).toBe(1);
    expect(fixture.assignedFiles).toHaveLength(1);
    expect(fixture.hostSend.clickCount).toBe(1);
    expect(fixture.hostSend.acceptedMessageCount).toBe(1);
  });

  it("sends an accepted image through a unique host send button outside the composer shell", async () => {
    const fixture = commandFixture();
    const composerForm = fixture.composer.closest("form")!;
    composerForm.id = "composer-form";
    fixture.send.setAttribute("form", composerForm.id);
    composerForm.after(fixture.send);
    const host = installReadyAttachmentHost(fixture, 10);
    const sendClick = vi.fn();
    fixture.send.addEventListener("click", sendClick);
    const read = vi.fn(async () => [imageItem(fixture.dom)]);

    const result = await executeClipboardCommand(fixture.dom.window.document, "send", null, false, { read }, {
      attachmentTimeoutMs: 500,
      sendTimeoutMs: 500,
    });

    expect(result).toEqual({ status: "SENT" });
    expect(read).toHaveBeenCalledTimes(1);
    expect(host.changeCount()).toBe(1);
    expect(fixture.assignedFiles).toHaveLength(1);
    expect(sendClick).toHaveBeenCalledTimes(1);
  });

  it("waits for the image upload state to settle before sending once", async () => {
    vi.useFakeTimers();
    const fixture = commandFixture();
    fixture.send.disabled = false;
    let uploadCompleted = false;
    fixture.input.addEventListener("change", () => {
      const preview = fixture.dom.window.document.createElement("div");
      preview.dataset.attachmentId = "busy-image";
      preview.dataset.mimeType = "image/png";
      preview.dataset.uploadState = "uploading";
      fixture.input.closest("form")!.append(preview);
      fixture.dom.window.setTimeout(() => {
        uploadCompleted = true;
        preview.dataset.uploadState = "complete";
      }, 100);
    });
    const sendClick = vi.fn();
    fixture.send.addEventListener("click", sendClick);

    const pending = executeClipboardCommand(fixture.dom.window.document, "send", null, false, {
      read: async () => [imageItem(fixture.dom)],
    }, { attachmentTimeoutMs: 250, sendTimeoutMs: 250 });

    await vi.advanceTimersByTimeAsync(50);
    expect(uploadCompleted).toBe(false);
    expect(sendClick).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1_000);

    await expect(pending).resolves.toEqual({ status: "SENT" });
    expect(uploadCompleted).toBe(true);
    expect(sendClick).toHaveBeenCalledTimes(1);
    expect(fixture.assignedFiles).toHaveLength(1);
  });

  it("waits for pasted-text document processing before sending", async () => {
    vi.useFakeTimers();
    const fixture = commandFixture();
    const read = vi.fn(async () => [textItem(fixture.dom, "fallback must not run")]);
    let pasteCalls = 0;
    const sendClick = vi.fn();
    fixture.send.addEventListener("click", sendClick);
    Object.defineProperty(fixture.dom.window.document, "execCommand", {
      configurable: true,
      value: vi.fn((command: string) => {
        if (command !== "paste") return false;
        pasteCalls += 1;
        fixture.dom.window.setTimeout(() => {
          const card = fixture.dom.window.document.createElement("div");
          card.dataset.testid = "pasted-text-card";
          card.setAttribute("aria-busy", "true");
          card.textContent = "long document";
          fixture.input.closest("form")!.append(card);
          fixture.dom.window.setTimeout(() => {
            card.removeAttribute("aria-busy");
            fixture.send.disabled = false;
          }, 100);
        }, 10);
        return true;
      }),
    });

    const pending = executeClipboardCommand(fixture.dom.window.document, "send", null, false, { read }, {
      attachmentTimeoutMs: 500,
      sendTimeoutMs: 500,
    });
    await vi.advanceTimersByTimeAsync(700);

    await expect(pending).resolves.toEqual({ status: "SENT" });
    expect(read).not.toHaveBeenCalled();
    expect(pasteCalls).toBe(1);
    expect(sendClick).toHaveBeenCalledTimes(1);
    expect(fixture.dom.window.document.querySelector("[data-testid='pasted-text-card']")?.getAttribute("aria-busy")).toBe(null);
  });

  it("waits beyond the old native-send timeout for a long Markdown card and sends once", async () => {
    vi.useFakeTimers();
    const fixture = commandFixture();
    const read = vi.fn(async () => [textItem(fixture.dom, "fallback must not run")]);
    const sendClick = vi.fn();
    fixture.send.addEventListener("click", sendClick);
    const card = fixture.dom.window.document.createElement("div");
    card.dataset.testid = "pasted-text-card";
    card.setAttribute("aria-busy", "true");
    card.textContent = "large Markdown document";
    Object.defineProperty(fixture.dom.window.document, "execCommand", {
      configurable: true,
      value: vi.fn((command: string) => {
        if (command !== "paste") return false;
        fixture.input.closest("form")!.append(card);
        fixture.dom.window.setTimeout(() => {
          card.removeAttribute("aria-busy");
        }, 80);
        fixture.dom.window.setTimeout(() => { fixture.send.disabled = false; }, 140);
        return true;
      }),
    });

    const pending = executeClipboardCommand(fixture.dom.window.document, "send", null, false, { read }, {
      nativePastedTextSendTimeoutMs: 200,
    });
    await vi.advanceTimersByTimeAsync(180);

    await expect(pending).resolves.toEqual({ status: "SENT" });
    expect(read).not.toHaveBeenCalled();
    expect(sendClick).toHaveBeenCalledTimes(1);
  });

  it("uses the host send control after a pasted-text card is replaced by React", async () => {
    vi.useFakeTimers();
    const fixture = commandFixture();
    const composerForm = fixture.composer.closest("form")!;
    composerForm.id = "composer-form";
    const read = vi.fn(async () => [textItem(fixture.dom, "fallback must not run")]);
    const portalSend = fixture.dom.window.document.createElement("button");
    portalSend.type = "button";
    portalSend.dataset.testid = "send-button";
    portalSend.setAttribute("form", composerForm.id);
    portalSend.textContent = "Send";
    Object.defineProperty(portalSend, "getClientRects", {
      configurable: true,
      value: () => [{ width: 32, height: 32 }],
    });
    fixture.dom.window.document.body.append(portalSend);
    const sendClick = vi.fn();
    portalSend.addEventListener("click", sendClick);
    portalSend.addEventListener("click", () => {
      fixture.hostSend.clickCount += 1;
      fixture.simulateHostAccept();
    });
    const card = fixture.dom.window.document.createElement("div");
    card.dataset.testid = "pasted-text-card";
    card.setAttribute("aria-busy", "true");
    card.textContent = "pasted report.md";
    let pasteCalls = 0;
    Object.defineProperty(fixture.dom.window.document, "execCommand", {
      configurable: true,
      value: vi.fn((command: string) => {
        if (command !== "paste") return false;
        pasteCalls += 1;
        fixture.input.closest("form")!.append(card);
        fixture.dom.window.setTimeout(() => {
          const replacement = card.cloneNode(true) as HTMLDivElement;
          card.replaceWith(replacement);
          fixture.dom.window.setTimeout(() => { replacement.removeAttribute("aria-busy"); }, 40);
        }, 20);
        fixture.dom.window.setTimeout(() => { portalSend.disabled = false; }, 80);
        return true;
      }),
    });

    const pending = executeClipboardCommand(fixture.dom.window.document, "send", null, false, { read }, {
      nativePastedTextSendTimeoutMs: 250,
    });
    await vi.advanceTimersByTimeAsync(220);

    await expect(pending).resolves.toEqual({ status: "SENT" });
    expect(pasteCalls).toBe(1);
    expect(read).not.toHaveBeenCalled();
    expect(sendClick).toHaveBeenCalledTimes(1);
    expect(fixture.send.disabled).toBe(true);
    expect(portalSend.disabled).toBe(false);
  });

  it("waits for a processing pasted-text card and sends within the original click", async () => {
    vi.useFakeTimers();
    const fixture = commandFixture();
    const read = vi.fn(async () => [textItem(fixture.dom, "fallback must not run")]);
    let pasteCalls = 0;
    const sendClick = vi.fn();
    fixture.send.addEventListener("click", sendClick);
    Object.defineProperty(fixture.dom.window.document, "execCommand", {
      configurable: true,
      value: vi.fn((command: string) => {
        if (command !== "paste") return false;
        pasteCalls += 1;
        const card = fixture.dom.window.document.createElement("div");
        card.dataset.testid = "pasted-text-card";
        card.setAttribute("aria-busy", "true");
        card.textContent = "slow report.md";
        fixture.input.closest("form")!.append(card);
        fixture.dom.window.setTimeout(() => {
          const replacement = card.cloneNode(true) as HTMLDivElement;
          card.replaceWith(replacement);
          fixture.dom.window.setTimeout(() => {
            replacement.removeAttribute("aria-busy");
            fixture.send.disabled = false;
          }, 80);
        }, 40);
        return true;
      }),
    });

    const pending = executeClipboardCommand(fixture.dom.window.document, "send", null, false, { read }, {
      nativePastedTextSendTimeoutMs: 500,
    });
    await vi.advanceTimersByTimeAsync(250);
    await expect(pending).resolves.toEqual({ status: "SENT" });
    expect(fixture.dom.window.document.querySelector("[data-testid='pasted-text-card']")?.getAttribute("aria-busy")).toBeNull();
    expect(pasteCalls).toBe(1);
    expect(read).not.toHaveBeenCalled();
    expect(sendClick).toHaveBeenCalledTimes(1);
  });

  it("waits for the pasted-text card to finish processing even when native Send enables early", async () => {
    vi.useFakeTimers();
    const fixture = commandFixture();
    const read = vi.fn(async () => [textItem(fixture.dom, "fallback must not run")]);
    const sendClick = vi.fn();
    fixture.send.addEventListener("click", sendClick);
    const card = fixture.dom.window.document.createElement("div");
    card.dataset.testid = "pasted-text-card";
    card.setAttribute("aria-busy", "true");
    card.textContent = "host-ready report.md";
    let pasteCalls = 0;
    Object.defineProperty(fixture.dom.window.document, "execCommand", {
      configurable: true,
      value: vi.fn((command: string) => {
        if (command !== "paste") return false;
        pasteCalls += 1;
        fixture.input.closest("form")!.append(card);
        fixture.dom.window.setTimeout(() => { fixture.send.disabled = false; }, 80);
        fixture.dom.window.setTimeout(() => { card.removeAttribute("aria-busy"); }, 180);
        return true;
      }),
    });

    const pending = executeClipboardCommand(fixture.dom.window.document, "send", null, false, { read }, {
      nativePastedTextSendTimeoutMs: 400,
    });
    await vi.advanceTimersByTimeAsync(120);
    expect(sendClick).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(500);

    await expect(pending).resolves.toEqual({ status: "SENT" });
    expect(card.getAttribute("aria-busy")).toBeNull();
    expect(pasteCalls).toBe(1);
    expect(read).not.toHaveBeenCalled();
    expect(sendClick).toHaveBeenCalledTimes(1);
    expect(fixture.hostSend.clickCount).toBe(1);
    expect(fixture.hostSend.acceptedMessageCount).toBe(1);
  });

  it("does not report a long-text card as SENT when no host user message appears", async () => {
    vi.useFakeTimers();
    const fixture = commandFixture();
    fixture.hostSend.accepts = false;
    const read = vi.fn(async () => [textItem(fixture.dom, "clipboard read must not run")]);
    const card = fixture.dom.window.document.createElement("div");
    card.dataset.testid = "pasted-text-card";
    card.textContent = "report.md";
    let pasteCalls = 0;
    Object.defineProperty(fixture.dom.window.document, "execCommand", {
      configurable: true,
      value: vi.fn((command: string) => {
        if (command !== "paste") return false;
        pasteCalls += 1;
        fixture.input.closest("form")!.append(card);
        fixture.send.disabled = false;
        return true;
      }),
    });

    const pending = executeClipboardCommand(fixture.dom.window.document, "send", null, false, { read }, {
      nativePastedTextSendTimeoutMs: 500,
      hostAcceptanceTimeoutMs: 80,
    });
    await vi.advanceTimersByTimeAsync(250);

    await expect(pending).resolves.toEqual({ status: "BLOCKED", reason: "HOST_SEND_NOT_CONFIRMED" });
    expect(pasteCalls).toBe(1);
    expect(read).not.toHaveBeenCalled();
    expect(fixture.hostSend.clickCount).toBe(1);
    expect(fixture.hostSend.acceptedMessageCount).toBe(0);
    expect(fixture.dom.window.document.querySelectorAll('[data-message-author-role="user"]')).toHaveLength(0);
  });

  it("preserves a still-processing text card on timeout without asking for another click", async () => {
    vi.useFakeTimers();
    const fixture = commandFixture();
    const read = vi.fn(async () => [textItem(fixture.dom, "fallback must not run")]);
    let pasteCalls = 0;
    const sendClick = vi.fn();
    fixture.send.addEventListener("click", sendClick);
    const card = fixture.dom.window.document.createElement("div");
    card.dataset.testid = "pasted-text-card";
    card.setAttribute("aria-busy", "true");
    card.textContent = "pending report.md";
    Object.defineProperty(fixture.dom.window.document, "execCommand", {
      configurable: true,
      value: vi.fn((command: string) => {
        if (command !== "paste") return false;
        pasteCalls += 1;
        fixture.input.closest("form")!.append(card);
        return true;
      }),
    });

    const pending = executeClipboardCommand(fixture.dom.window.document, "send", null, false, { read }, {
      nativePastedTextSendTimeoutMs: 250,
    });
    await vi.advanceTimersByTimeAsync(300);
    await expect(pending).resolves.toEqual({ status: "BLOCKED", reason: "ATTACHMENT_NOT_READY" });
    expect(fixture.dom.window.document.querySelector("[data-testid='pasted-text-card']")).toBe(card);
    expect(card.getAttribute("aria-busy")).toBe("true");
    expect(pasteCalls).toBe(1);
    expect(read).not.toHaveBeenCalled();
    expect(sendClick).not.toHaveBeenCalled();
  });

  it("allows same-attachment React replacement during the single-click readiness wait", async () => {
    vi.useFakeTimers();
    const fixture = commandFixture();
    const read = vi.fn(async () => [textItem(fixture.dom, "fallback must not run")]);
    const sendClick = vi.fn();
    fixture.send.addEventListener("click", sendClick);
    const card = fixture.dom.window.document.createElement("div");
    card.dataset.testid = "pasted-text-card";
    card.setAttribute("aria-busy", "true");
    card.textContent = "same report.md";
    let pasteCalls = 0;
    Object.defineProperty(fixture.dom.window.document, "execCommand", {
      configurable: true,
      value: vi.fn((command: string) => {
        if (command !== "paste") return false;
        pasteCalls += 1;
        fixture.input.closest("form")!.append(card);
        fixture.dom.window.setTimeout(() => {
          const replacement = card.cloneNode(true) as HTMLDivElement;
          card.replaceWith(replacement);
          fixture.dom.window.setTimeout(() => {
            replacement.removeAttribute("aria-busy");
            fixture.send.disabled = false;
          }, 70);
        }, 25);
        return true;
      }),
    });

    const pending = executeClipboardCommand(fixture.dom.window.document, "send", null, false, { read }, {
      nativePastedTextSendTimeoutMs: 400,
    });
    await vi.advanceTimersByTimeAsync(180);
    await expect(pending).resolves.toEqual({ status: "SENT" });
    expect(pasteCalls).toBe(1);
    expect(read).not.toHaveBeenCalled();
    expect(sendClick).toHaveBeenCalledTimes(1);
  });

  it("accepts ChatGPT's generated filename and file ID update for the same pasted-text card", async () => {
    vi.useFakeTimers();
    const fixture = commandFixture();
    const read = vi.fn(async () => [textItem(fixture.dom, "fallback must not run")]);
    const sendClick = vi.fn();
    fixture.send.addEventListener("click", sendClick);
    const card = fixture.dom.window.document.createElement("div");
    card.dataset.testid = "pasted-text-card";
    card.dataset.fileName = "貼上的文字.txt";
    card.setAttribute("aria-busy", "true");
    card.textContent = "貼上的文字.txt";
    let pasteCalls = 0;
    Object.defineProperty(fixture.dom.window.document, "execCommand", {
      configurable: true,
      value: vi.fn((command: string) => {
        if (command !== "paste") return false;
        pasteCalls += 1;
        fixture.input.closest("form")!.append(card);
        fixture.dom.window.setTimeout(() => {
          const replacement = card.cloneNode(true) as HTMLDivElement;
          replacement.dataset.fileName = "貼上的文字(4).txt";
          replacement.dataset.fileId = "host-text-file-4";
          replacement.textContent = "貼上的文字(4).txt";
          card.replaceWith(replacement);
          fixture.dom.window.setTimeout(() => {
            replacement.removeAttribute("aria-busy");
            fixture.send.disabled = false;
          }, 70);
        }, 25);
        return true;
      }),
    });

    const pending = executeClipboardCommand(fixture.dom.window.document, "send", null, false, { read }, {
      nativePastedTextSendTimeoutMs: 400,
    });
    await vi.advanceTimersByTimeAsync(180);

    await expect(pending).resolves.toEqual({ status: "SENT" });
    expect(pasteCalls).toBe(1);
    expect(read).not.toHaveBeenCalled();
    expect(sendClick).toHaveBeenCalledTimes(1);
  });

  it.each(["conversation", "composer", "attachment"] as const)(
    "stops the active one-click transaction if the %s changes",
    async change => {
      vi.useFakeTimers();
      const fixture = commandFixture();
      const read = vi.fn(async () => [textItem(fixture.dom, "fallback must not run")]);
      const sendClick = vi.fn();
      fixture.send.addEventListener("click", sendClick);
      let pasteCalls = 0;
      const card = fixture.dom.window.document.createElement("div");
      card.dataset.testid = "pasted-text-card";
      card.dataset.fileName = "bound.md";
      card.setAttribute("aria-busy", "true");
      card.textContent = "bound.md";
      Object.defineProperty(fixture.dom.window.document, "execCommand", {
        configurable: true,
        value: vi.fn((command: string) => {
          if (command !== "paste") return false;
          pasteCalls += 1;
          fixture.input.closest("form")!.append(card);
          return true;
        }),
      });

      const first = executeClipboardCommand(fixture.dom.window.document, "send", null, false, { read }, {
        nativePastedTextSendTimeoutMs: 300,
      });
      await vi.advanceTimersByTimeAsync(40);

      if (change === "conversation") {
        fixture.dom.window.history.pushState({}, "", "/c/B");
      } else if (change === "composer") {
        const replacement = fixture.dom.window.document.createElement("textarea");
        fixture.composer.replaceWith(replacement);
        replacement.focus();
      } else {
        card.remove();
        const replacement = fixture.dom.window.document.createElement("div");
        replacement.dataset.testid = "pasted-text-card";
        replacement.dataset.fileName = "different replacement.md";
        replacement.textContent = "different replacement.md";
        fixture.input.closest("form")!.append(replacement);
      }
      fixture.send.disabled = false;

      await vi.advanceTimersByTimeAsync(350);
      const result = await first;
      expect(result).toMatchObject({ status: "BLOCKED" });
      expect(pasteCalls).toBe(1);
      expect(read).not.toHaveBeenCalled();
      expect(sendClick).not.toHaveBeenCalled();
    },
  );

  it("does not retry a custom image send when the upload never becomes ready", async () => {
    vi.useFakeTimers();
    const fixture = commandFixture();
    let attachChanges = 0;
    const sendClick = vi.fn();
    fixture.send.addEventListener("click", sendClick);
    fixture.input.addEventListener("change", () => {
      attachChanges += 1;
      const preview = fixture.dom.window.document.createElement("div");
      preview.dataset.attachmentId = `retry-image-${attachChanges}`;
      preview.dataset.mimeType = "image/png";
      fixture.input.closest("form")!.append(preview);
    });
    const read = vi.fn(async () => [imageItem(fixture.dom)]);

    const first = executeClipboardCommand(fixture.dom.window.document, "send", null, false, { read }, {
      attachmentTimeoutMs: 100,
      sendTimeoutMs: 40,
    });
    await vi.advanceTimersByTimeAsync(100);
    await expect(first).resolves.toEqual({ status: "BLOCKED", reason: "ATTACHMENT_NOT_READY" });
    expect(attachChanges).toBe(1);
    fixture.send.disabled = false;

    const secondClick = executeClipboardCommand(fixture.dom.window.document, "send", null, false, { read }, {
      attachmentTimeoutMs: 100,
      sendTimeoutMs: 100,
    });
    await vi.advanceTimersByTimeAsync(300);
    await expect(secondClick).resolves.toEqual({ status: "BLOCKED", reason: "SEND_UNAVAILABLE" });
    expect(attachChanges).toBe(1);
    expect(read).toHaveBeenCalledTimes(1);
    expect(sendClick).not.toHaveBeenCalled();
  });

  it("preserves mixed plain text and sends the same image transaction once", async () => {
    const fixture = commandFixture();
    installReadyAttachmentHost(fixture);
    const sendClick = vi.fn();
    fixture.send.addEventListener("click", sendClick);

    const result = await executeClipboardCommand(fixture.dom.window.document, "send", null, false, {
      read: async () => [imageItem(fixture.dom, "caption")],
    }, { attachmentTimeoutMs: 500, sendTimeoutMs: 500 });

    expect(result).toEqual({ status: "SENT" });
    expect(fixture.composer.value).toBe("caption");
    expect(fixture.assignedFiles).toHaveLength(1);
    expect(sendClick).toHaveBeenCalledTimes(1);
  });

  it("waits for a mixed pasted-text card before sending its image handoff", async () => {
    vi.useFakeTimers();
    const fixture = commandFixture();
    installReadyAttachmentHost(fixture, 50);
    const read = vi.fn(async () => [imageItem(fixture.dom, "long document caption")]);
    let sendClicks = 0;
    fixture.send.addEventListener("click", () => { sendClicks += 1; });
    Object.defineProperty(fixture.dom.window.document, "execCommand", {
      configurable: true,
      value: vi.fn(() => false),
    });
    class FakeClipboardEvent extends fixture.dom.window.Event {
      readonly clipboardData: DataTransfer | null;
      constructor(type: string, init: EventInit & { clipboardData?: DataTransfer } = {}) {
        super(type, init);
        this.clipboardData = init.clipboardData ?? null;
      }
    }
    Object.defineProperty(fixture.dom.window, "ClipboardEvent", { configurable: true, value: FakeClipboardEvent });
    fixture.composer.addEventListener("paste", () => {
      const card = fixture.dom.window.document.createElement("div");
      card.dataset.testid = "pasted-text-card";
      card.setAttribute("aria-busy", "true");
      card.textContent = "processing document";
      fixture.input.closest("form")!.append(card);
      fixture.dom.window.setTimeout(() => {
        card.removeAttribute("aria-busy");
        card.textContent = "processed document";
      }, 300);
    });

    const pending = executeClipboardCommand(fixture.dom.window.document, "send", null, false, { read }, {
      attachmentTimeoutMs: 1_000,
      sendTimeoutMs: 1_000,
    });
    await vi.advanceTimersByTimeAsync(100);
    expect(sendClicks).toBe(0);
    await vi.advanceTimersByTimeAsync(8_000);

    await expect(pending).resolves.toEqual({ status: "SENT" });
    expect(sendClicks).toBe(1);
    expect(read).toHaveBeenCalledTimes(1);
    expect(fixture.assignedFiles).toHaveLength(1);
  });

  it("keeps the text-only insertion and native-send contract", async () => {
    const fixture = commandFixture();
    fixture.send.disabled = false;
    const sendClick = vi.fn();
    fixture.send.addEventListener("click", sendClick);

    const result = await executeClipboardCommand(fixture.dom.window.document, "send", null, false, {
      read: async () => [textItem(fixture.dom, "text only")],
    }, { sendTimeoutMs: 500 });

    expect(result).toEqual({ status: "SENT" });
    expect(fixture.composer.value).toBe("text only");
    expect(fixture.assignedFiles).toHaveLength(0);
    expect(sendClick).toHaveBeenCalledTimes(1);
  });

  it("falls back promptly exactly once after an explicit native command rejection", async () => {
    const fixture = commandFixture();
    fixture.send.disabled = false;
    const read = vi.fn(async () => [textItem(fixture.dom, "rejected native route")]);
    Object.defineProperty(fixture.dom.window.document, "execCommand", {
      configurable: true,
      value: vi.fn(() => false),
    });

    const result = await executeClipboardCommand(fixture.dom.window.document, "send", null, false, { read }, {
      sendTimeoutMs: 500,
    });

    expect(result).toEqual({ status: "SENT" });
    expect(read).toHaveBeenCalledTimes(1);
    expect(fixture.composer.value).toBe("rejected native route");
  });

  it("keeps the final fallback when the synthetic host event is not accepted", async () => {
    vi.useFakeTimers();
    const fixture = commandFixture();
    fixture.send.disabled = false;
    const read = vi.fn(async () => [textItem(fixture.dom, "synthetic event ignored")]);
    Object.defineProperty(fixture.dom.window.document, "execCommand", {
      configurable: true,
      value: vi.fn(() => false),
    });
    class FakeClipboardEvent extends fixture.dom.window.Event {
      readonly clipboardData: DataTransfer | null;
      constructor(type: string, init: EventInit & { clipboardData?: DataTransfer } = {}) {
        super(type, init);
        this.clipboardData = init.clipboardData ?? null;
      }
    }
    Object.defineProperty(fixture.dom.window, "ClipboardEvent", { configurable: true, value: FakeClipboardEvent });

    const pending = executeClipboardCommand(fixture.dom.window.document, "send", null, false, { read }, {
      sendTimeoutMs: 1_000,
    });
    await vi.advanceTimersByTimeAsync(8_000);

    await expect(pending).resolves.toEqual({ status: "SENT" });
    expect(read).toHaveBeenCalledTimes(1);
    expect(fixture.composer.value).toBe("synthetic event ignored");
  });

  it("returns immediately after a rich image handoff for fill", async () => {
    const fixture = commandFixture();
    const read = vi.fn(async () => [imageItem(fixture.dom)]);

    const result = await executeClipboardCommand(fixture.dom.window.document, "fill", null, false, { read }, {
      attachmentTimeoutMs: 500,
    });

    expect(result).toEqual({ status: "FILLED" });
    expect(read).toHaveBeenCalledTimes(1);
    expect(fixture.assignedFiles).toHaveLength(1);
  });

  it("fences a later rich activation before a duplicate attachment while allowing FAST_TEXT", async () => {
    vi.useFakeTimers();
    const fixture = commandFixture();
    const imageRead = vi.fn(async () => [imageItem(fixture.dom)]);
    expect(await executeClipboardCommand(fixture.dom.window.document, "fill", null, false, { read: imageRead })).toEqual({
      status: "FILLED",
    });
    await vi.advanceTimersByTimeAsync(800);

    expect(await executeClipboardCommand(fixture.dom.window.document, "fill", null, false, { read: imageRead })).toEqual({
      status: "BLOCKED",
      reason: "ATTACHMENT_NOT_READY",
    });
    expect(imageRead).toHaveBeenCalledTimes(2);
    expect(fixture.assignedFiles).toHaveLength(1);

    resetClipboardCommandStateForTests();
    const textRead = vi.fn(async () => [textItem(fixture.dom, "during upload")]);
    expect(await executeClipboardCommand(fixture.dom.window.document, "fill", null, false, { read: textRead })).toEqual({
      status: "FILLED",
    });
    expect(textRead).toHaveBeenCalledTimes(1);
    expect(fixture.composer.value).toBe("during upload");
  });

  it("releases the non-blocking rich guard after the host exposes an attachment indicator", async () => {
    vi.useFakeTimers();
    const fixture = commandFixture();
    const host = installReadyAttachmentHost(fixture, 10);
    const read = vi.fn(async () => [imageItem(fixture.dom)]);

    expect(await executeClipboardCommand(fixture.dom.window.document, "fill", null, false, { read })).toEqual({
      status: "FILLED",
    });
    await vi.advanceTimersByTimeAsync(11);
    await vi.advanceTimersByTimeAsync(800);

    expect(await executeClipboardCommand(fixture.dom.window.document, "fill", null, false, { read })).toEqual({
      status: "FILLED",
    });
    expect(host.changeCount()).toBe(2);
  });

  it("returns PARTIAL when the image handoff succeeds but mixed text cannot be inserted", async () => {
    const fixture = commandFixture();
    const contentEditable = fixture.dom.window.document.createElement("div");
    contentEditable.setAttribute("contenteditable", "true");
    contentEditable.setAttribute("role", "textbox");
    Object.defineProperty(contentEditable, "isContentEditable", { configurable: true, value: false });
    fixture.composer.replaceWith(contentEditable);

    const result = await executeClipboardCommand(fixture.dom.window.document, "send", null, false, {
      read: async () => [imageItem(fixture.dom, "caption")],
    });

    expect(result).toEqual({ status: "PARTIAL", reason: "RICH_PASTE_PARTIAL" });
    expect(fixture.assignedFiles).toHaveLength(1);
    expect(fixture.send.disabled).toBe(true);
  });

  it("deduplicates simultaneous activations before a second clipboard read", async () => {
    const fixture = commandFixture();
    installReadyAttachmentHost(fixture);
    let resolveRead!: (items: readonly ClipboardItem[]) => void;
    const pendingRead = new Promise<readonly ClipboardItem[]>(resolve => { resolveRead = resolve; });
    const read = vi.fn(() => pendingRead);

    const first = executeClipboardCommand(fixture.dom.window.document, "send", null, false, { read }, {
      attachmentTimeoutMs: 500,
      sendTimeoutMs: 500,
    });
    const second = await executeClipboardCommand(fixture.dom.window.document, "send", null, false, { read });
    resolveRead([imageItem(fixture.dom)]);

    expect(second).toEqual({ status: "BLOCKED", reason: "SEND_UNAVAILABLE" });
    expect((await first).status).toBe("SENT");
    expect(read).toHaveBeenCalledTimes(1);
  });

  it("deduplicates a rapid second activation after clipboard permission is denied", async () => {
    const fixture = commandFixture();
    const read = vi.fn(async () => {
      throw new DOMException("denied", "NotAllowedError");
    });

    expect(await executeClipboardCommand(fixture.dom.window.document, "send", null, false, { read })).toEqual({
      status: "BLOCKED",
      reason: "CLIPBOARD_UNAVAILABLE",
    });
    expect(await executeClipboardCommand(fixture.dom.window.document, "send", null, false, { read })).toEqual({
      status: "BLOCKED",
      reason: "SEND_UNAVAILABLE",
    });
    expect(read).toHaveBeenCalledTimes(1);
    expect(fixture.assignedFiles).toHaveLength(0);
  });

  it("does not attach when the route changes during the clipboard read", async () => {
    const fixture = commandFixture();
    const host = installReadyAttachmentHost(fixture);
    let resolveRead!: (items: readonly ClipboardItem[]) => void;
    const read = vi.fn(() => new Promise<readonly ClipboardItem[]>(resolve => { resolveRead = resolve; }));
    const pending = executeClipboardCommand(fixture.dom.window.document, "send", null, false, { read });
    fixture.dom.window.history.pushState({}, "", "/c/B");
    resolveRead([imageItem(fixture.dom)]);

    expect(await pending).toEqual({ status: "BLOCKED", reason: "COMPOSER_REPLACED" });
    expect(host.changeCount()).toBe(0);
    expect(fixture.assignedFiles).toHaveLength(0);
  });

  it("does not redirect to a replacement composer on the same route", async () => {
    const fixture = commandFixture();
    let resolveRead!: (items: readonly ClipboardItem[]) => void;
    const read = vi.fn(() => new Promise<readonly ClipboardItem[]>(resolve => { resolveRead = resolve; }));
    const pending = executeClipboardCommand(fixture.dom.window.document, "send", null, false, { read });
    const replacement = fixture.dom.window.document.createElement("textarea");
    fixture.composer.replaceWith(replacement);
    replacement.focus();
    resolveRead([imageItem(fixture.dom)]);

    expect(await pending).toEqual({ status: "BLOCKED", reason: "COMPOSER_REPLACED" });
    expect(fixture.assignedFiles).toHaveLength(0);
    expect(replacement.value).toBe("");
  });

  it("fails closed when the toolbar-bound composer is replaced during an async clipboard read", async () => {
    const fixture = commandFixture();
    let resolveRead!: (items: readonly ClipboardItem[]) => void;
    const read = vi.fn(() => new Promise<readonly ClipboardItem[]>(resolve => { resolveRead = resolve; }));
    const pending = executeClipboardCommand(
      fixture.dom.window.document,
      "fill",
      null,
      false,
      { read },
      { expectedComposer: fixture.composer },
    );
    const replacement = fixture.dom.window.document.createElement("textarea");
    fixture.composer.replaceWith(replacement);
    replacement.focus();
    resolveRead([textItem(fixture.dom, "不可重新導向")]);

    expect(await pending).toEqual({ status: "BLOCKED", reason: "COMPOSER_REPLACED" });
    expect(replacement.value).toBe("");
  });

  it("keeps a focused captured composer authoritative when an unrelated contenteditable is visible", async () => {
    const fixture = commandFixture();
    const unrelated = fixture.dom.window.document.createElement("div");
    unrelated.setAttribute("contenteditable", "true");
    fixture.dom.window.document.querySelector("main")!.prepend(unrelated);
    fixture.composer.focus();
    const focusedSelection = captureComposerSelection(fixture.dom.window.document);
    installReadyAttachmentHost(fixture);
    fixture.send.addEventListener("click", () => undefined);

    const result = await executeClipboardCommand(fixture.dom.window.document, "send", focusedSelection, false, {
      read: async () => [imageItem(fixture.dom, "bound")],
    }, { attachmentTimeoutMs: 500, sendTimeoutMs: 500, expectedComposer: fixture.composer });

    expect(result).toEqual({ status: "SENT" });
    expect(fixture.composer.value).toBe("bound");
    expect(unrelated.textContent).toBe("");
  });

  it("keeps the pointerdown composer binding after a PlanLoop toolbar button takes focus", async () => {
    const imageFixture = commandFixture();
    const unrelated = imageFixture.dom.window.document.createElement("div");
    unrelated.setAttribute("contenteditable", "true");
    imageFixture.dom.window.document.querySelector("main")!.prepend(unrelated);
    imageFixture.composer.focus();
    const imageSelection = captureComposerSelection(imageFixture.dom.window.document);
    const imageToolbar = imageFixture.dom.window.document.createElement("section");
    imageToolbar.dataset.planloopQuickActions = "true";
    imageToolbar.dataset.planloopQuickActionLocation = "composer";
    const toolbarButton = imageFixture.dom.window.document.createElement("button");
    toolbarButton.dataset.planloopOwned = "quick-actions";
    imageToolbar.append(toolbarButton);
    imageFixture.composer.closest("form")!.before(imageToolbar);
    toolbarButton.focus();
    installReadyAttachmentHost(imageFixture);

    expect(await executeClipboardCommand(imageFixture.dom.window.document, "send", imageSelection, false, {
      read: async () => [imageItem(imageFixture.dom, "image caption")],
    }, { attachmentTimeoutMs: 500, sendTimeoutMs: 500, expectedComposer: imageFixture.composer })).toEqual({ status: "SENT" });
    expect(imageFixture.composer.value).toBe("image caption");
    expect(unrelated.textContent).toBe("");

    resetClipboardCommandStateForTests();
    const textFixture = commandFixture();
    const textUnrelated = textFixture.dom.window.document.createElement("div");
    textUnrelated.setAttribute("contenteditable", "true");
    textFixture.dom.window.document.querySelector("main")!.prepend(textUnrelated);
    textFixture.composer.focus();
    const textSelection = captureComposerSelection(textFixture.dom.window.document);
    const textToolbar = textFixture.dom.window.document.createElement("section");
    textToolbar.dataset.planloopQuickActions = "true";
    textToolbar.dataset.planloopQuickActionLocation = "composer";
    const textToolbarButton = textFixture.dom.window.document.createElement("button");
    textToolbarButton.dataset.planloopOwned = "quick-actions";
    textToolbar.append(textToolbarButton);
    textFixture.composer.closest("form")!.before(textToolbar);
    textToolbarButton.focus();
    textFixture.send.disabled = false;

    expect(await executeClipboardCommand(textFixture.dom.window.document, "send", textSelection, false, {
      read: async () => [textItem(textFixture.dom, "text payload")],
    }, { sendTimeoutMs: 500, expectedComposer: textFixture.composer })).toEqual({ status: "SENT" });
    expect(textFixture.composer.value).toBe("text payload");
    expect(textUnrelated.textContent).toBe("");
  });

  it("resolves the exact composer toolbar anchor when no pointerdown selection is available", async () => {
    const fixture = commandFixture();
    const unrelated = fixture.dom.window.document.createElement("div");
    unrelated.setAttribute("contenteditable", "true");
    fixture.dom.window.document.querySelector("main")!.prepend(unrelated);
    const toolbar = fixture.dom.window.document.createElement("section");
    toolbar.dataset.planloopQuickActions = "true";
    toolbar.dataset.planloopQuickActionLocation = "composer";
    const button = fixture.dom.window.document.createElement("button");
    toolbar.append(button);
    fixture.composer.closest("form")!.before(toolbar);
    button.focus();
    installReadyAttachmentHost(fixture);

    expect(await executeClipboardCommand(fixture.dom.window.document, "send", null, false, {
      read: async () => [imageItem(fixture.dom, "toolbar bound")],
    }, { attachmentTimeoutMs: 500, sendTimeoutMs: 500, expectedComposer: fixture.composer })).toEqual({ status: "SENT" });
    expect(fixture.composer.value).toBe("toolbar bound");
    expect(unrelated.textContent).toBe("");
  });

  it("does not read when multiple composers are usable and none is authoritative", async () => {
    const fixture = commandFixture();
    const otherComposerForm = fixture.dom.window.document.createElement("form");
    otherComposerForm.dataset.chatgptComposer = "";
    otherComposerForm.dataset.composerPlacement = "conversation";
    const unrelated = fixture.dom.window.document.createElement("div");
    unrelated.setAttribute("contenteditable", "true");
    unrelated.setAttribute("role", "textbox");
    otherComposerForm.append(unrelated);
    fixture.dom.window.document.querySelector("main")!.prepend(otherComposerForm);
    fixture.composer.blur();
    const read = vi.fn(async () => [imageItem(fixture.dom)]);

    expect(await executeClipboardCommand(fixture.dom.window.document, "send", null, false, { read }, { attachmentTimeoutMs: 40 })).toEqual({
      status: "BLOCKED",
      reason: "COMPOSER_UNAVAILABLE",
    });
    expect(read).not.toHaveBeenCalled();
  });

  it("keeps clipboard fill on the toolbar-bound bottom composer when history edit is focused", async () => {
    const fixture = commandFixture();
    const history = fixture.dom.window.document.createElement("div");
    history.dataset.messageAuthorRole = "user";
    history.setAttribute("contenteditable", "true");
    history.textContent = "歷史草稿";
    fixture.dom.window.document.querySelector("main")!.prepend(history);
    history.focus();

    const result = await executeClipboardCommand(
      fixture.dom.window.document,
      "fill",
      null,
      false,
      { read: async () => [textItem(fixture.dom, "只貼到底部")] },
      { expectedComposer: fixture.composer },
    );

    expect(result).toEqual({ status: "FILLED" });
    expect(fixture.composer.value).toBe("只貼到底部");
    expect(history.textContent).toBe("歷史草稿");
  });

  it("does not follow focus into history while an async clipboard read is pending", async () => {
    const fixture = commandFixture();
    const history = fixture.dom.window.document.createElement("div");
    history.dataset.messageAuthorRole = "user";
    history.setAttribute("contenteditable", "true");
    history.textContent = "不可改動";
    fixture.dom.window.document.querySelector("main")!.prepend(history);
    let resolveRead!: (items: readonly ClipboardItem[]) => void;
    const read = vi.fn(() => new Promise<readonly ClipboardItem[]>(resolve => { resolveRead = resolve; }));
    const pending = executeClipboardCommand(
      fixture.dom.window.document,
      "fill",
      null,
      false,
      { read },
      { expectedComposer: fixture.composer },
    );
    history.focus();
    resolveRead([textItem(fixture.dom, "延遲後仍貼到底部")]);

    expect(await pending).toEqual({ status: "FILLED" });
    expect(fixture.composer.value).toBe("延遲後仍貼到底部");
    expect(history.textContent).toBe("不可改動");
  });

  it("classifies rich content before blocking on an inherited attachment state", async () => {
    for (const markup of [`<div aria-busy="true"></div>`, `<div data-state="error"></div>`]) {
      resetClipboardCommandStateForTests();
      const fixture = commandFixture();
      fixture.input.closest("form")!.insertAdjacentHTML("beforeend", markup);
      const read = vi.fn(async () => [imageItem(fixture.dom)]);
      expect(await executeClipboardCommand(fixture.dom.window.document, "send", null, false, { read })).toEqual({
        status: "BLOCKED",
        reason: "ATTACHMENT_NOT_READY",
      });
      expect(read).toHaveBeenCalledTimes(1);
    }
  });

  it("does not block FAST_TEXT while a background attachment is busy", async () => {
    const fixture = commandFixture();
    fixture.input.closest("form")!.insertAdjacentHTML("beforeend", `<div aria-busy="true"></div>`);
    fixture.send.disabled = false;
    const sendClick = vi.fn();
    fixture.send.addEventListener("click", sendClick);

    const result = await executeClipboardCommand(fixture.dom.window.document, "send", null, false, {
      read: async () => [textItem(fixture.dom, "fast text")],
    }, { sendTimeoutMs: 100 });

    expect(result).toEqual({ status: "SENT" });
    expect(fixture.composer.value).toBe("fast text");
    expect(sendClick).toHaveBeenCalledTimes(1);
  });

  it("leaves an accepted image unsent when no new ready attachment appears", async () => {
    const fixture = commandFixture();
    fixture.send.disabled = false;
    const sendClick = vi.fn();
    fixture.send.addEventListener("click", sendClick);

    const result = await executeClipboardCommand(fixture.dom.window.document, "send", null, false, {
      read: async () => [imageItem(fixture.dom)],
    }, { attachmentTimeoutMs: 40, sendTimeoutMs: 100 });

    expect(result).toEqual({ status: "BLOCKED", reason: "ATTACHMENT_NOT_READY" });
    expect(fixture.assignedFiles).toHaveLength(1);
    expect(sendClick).not.toHaveBeenCalled();
  });

  it("does not send after upload error or a route switch during upload", async () => {
    const errorFixture = commandFixture();
    const errorClick = vi.fn();
    errorFixture.send.addEventListener("click", errorClick);
    errorFixture.input.addEventListener("change", () => {
      const error = errorFixture.dom.window.document.createElement("div");
      error.dataset.attachmentId = "failed";
      error.dataset.state = "error";
      errorFixture.input.closest("form")!.append(error);
      errorFixture.send.disabled = false;
    });
    expect(await executeClipboardCommand(errorFixture.dom.window.document, "send", null, false, {
      read: async () => [imageItem(errorFixture.dom)],
    }, { attachmentTimeoutMs: 250, sendTimeoutMs: 100 })).toEqual({ status: "BLOCKED", reason: "ATTACHMENT_NOT_READY" });
    expect(errorClick).not.toHaveBeenCalled();
    resetClipboardCommandStateForTests();

    const routeFixture = commandFixture();
    const routeClick = vi.fn();
    routeFixture.send.addEventListener("click", routeClick);
    routeFixture.input.addEventListener("change", () => {
      const preview = routeFixture.dom.window.document.createElement("div");
      preview.dataset.attachmentId = "late";
      preview.dataset.mimeType = "image/png";
      preview.setAttribute("aria-busy", "true");
      routeFixture.input.closest("form")!.append(preview);
      routeFixture.dom.window.setTimeout(() => routeFixture.dom.window.history.pushState({}, "", "/c/B"), 20);
      routeFixture.dom.window.setTimeout(() => {
        preview.removeAttribute("aria-busy");
        preview.dataset.mimeType = "image/png";
        preview.dataset.uploadState = "complete";
        routeFixture.send.disabled = false;
      }, 80);
    });
    expect(await executeClipboardCommand(routeFixture.dom.window.document, "send", null, false, {
      read: async () => [imageItem(routeFixture.dom)],
    }, { attachmentTimeoutMs: 250, sendTimeoutMs: 100 })).toEqual({ status: "BLOCKED", reason: "SEND_UNAVAILABLE" });
    expect(routeClick).not.toHaveBeenCalled();
  });

  it("blocks streaming before reading the clipboard", async () => {
    const fixture = commandFixture();
    const read = vi.fn(async () => [imageItem(fixture.dom)]);

    expect(await executeClipboardCommand(fixture.dom.window.document, "send", null, true, { read })).toEqual({
      status: "BLOCKED",
      reason: "STREAMING",
    });
    expect(read).not.toHaveBeenCalled();
  });

  it("keeps fill mode image-only and never clicks send", async () => {
    const fixture = commandFixture();
    installReadyAttachmentHost(fixture);
    const sendClick = vi.fn();
    fixture.send.addEventListener("click", sendClick);
    const clipboard: ClipboardReader = { read: async () => [imageItem(fixture.dom)] };

    expect(await executeClipboardCommand(fixture.dom.window.document, "fill", null, false, clipboard, {
      attachmentTimeoutMs: 500,
    })).toEqual({ status: "FILLED" });
    expect(fixture.assignedFiles).toHaveLength(1);
    expect(sendClick).not.toHaveBeenCalled();
  });

  it("accepts an observed native text paste before any clipboard API read", async () => {
    const fixture = commandFixture();
    fixture.send.disabled = false;
    const read = vi.fn(async () => [textItem(fixture.dom, "fallback must not run")]);
    Object.defineProperty(fixture.dom.window.document, "execCommand", {
      configurable: true,
      value: vi.fn((command: string) => {
        if (command !== "paste") return false;
        fixture.composer.value = "native host text";
        fixture.composer.dispatchEvent(new fixture.dom.window.Event("input", { bubbles: true }));
        return true;
      }),
    });

    await expect(executeClipboardCommand(fixture.dom.window.document, "fill", null, false, { read })).resolves.toEqual({
      status: "FILLED",
    });
    expect(fixture.composer.value).toBe("native host text");
    expect(read).not.toHaveBeenCalled();
  });

  it("completes the image handoff when the host paste event accepts text but ignores its file item", async () => {
    const fixture = commandFixture();
    const read = vi.fn(async () => [imageItem(fixture.dom, "caption")]);
    installReadyAttachmentHost(fixture);
    class FakeClipboardEvent extends fixture.dom.window.Event {
      readonly clipboardData: DataTransfer;

      constructor(type: string, init: { clipboardData: DataTransfer }) {
        super(type, { bubbles: true, cancelable: true });
        this.clipboardData = init.clipboardData;
      }
    }
    Object.defineProperty(fixture.dom.window, "ClipboardEvent", {
      configurable: true,
      value: FakeClipboardEvent,
    });
    fixture.composer.addEventListener("paste", event => {
      const clipboardData = (event as ClipboardEvent).clipboardData;
      fixture.composer.value = clipboardData?.getData("text/plain") ?? "";
      fixture.composer.dispatchEvent(new fixture.dom.window.Event("input", { bubbles: true }));
    });

    const result = await executeClipboardCommand(fixture.dom.window.document, "fill", null, false, { read });

    expect(result).toEqual({ status: "FILLED" });
    expect(fixture.composer.value).toBe("caption");
    expect(fixture.assignedFiles).toHaveLength(1);
    expect(read).toHaveBeenCalledTimes(1);
  });

  it("does not expand a large text payload into the composer when native paste is unavailable", async () => {
    const fixture = commandFixture();
    const payload = "x".repeat(32 * 1024 + 1);
    const read = vi.fn(async () => [textItem(fixture.dom, payload)]);

    await expect(executeClipboardCommand(fixture.dom.window.document, "fill", null, false, { read })).resolves.toEqual({
      status: "BLOCKED",
      reason: "CLIPBOARD_LARGE_TEXT",
    });
    expect(fixture.composer.value).toBe("");
  });

  it("attaches and sends rejected long clipboard text once through ChatGPT’s text-file input", async () => {
    vi.useFakeTimers();
    const fixture = commandFixture();
    const payload = `# Regression\n\n${"long markdown line\n".repeat(2_000)}`;
    const read = vi.fn(async () => [textItem(fixture.dom, payload)]);
    const form = fixture.composer.closest("form")!;
    const textInput = fixture.dom.window.document.createElement("input");
    textInput.type = "file";
    textInput.hidden = true;
    form.append(textInput);
    const assignedTextFiles: File[] = [];
    Object.defineProperty(textInput, "files", {
      configurable: true,
      get: () => Object.assign([...assignedTextFiles], { item: (index: number) => assignedTextFiles[index] ?? null }) as unknown as FileList,
      set: (files: FileList) => assignedTextFiles.splice(0, assignedTextFiles.length, ...Array.from(files)),
    });
    let cardCount = 0;
    textInput.addEventListener("change", () => {
      cardCount += 1;
      const card = fixture.dom.window.document.createElement("span");
      card.className = "group/composer-attachment relative block";
      card.setAttribute("aria-busy", "true");
      const icon = fixture.dom.window.document.createElement("svg");
      icon.setAttribute("class", "text-file-document");
      const name = fixture.dom.window.document.createElement("button");
      name.setAttribute("aria-label", "貼上的文字.txt");
      card.append(icon, name);
      form.append(card);
      fixture.dom.window.setTimeout(() => {
        card.removeAttribute("aria-busy");
        fixture.send.disabled = false;
      }, 200);
    });
    Object.defineProperty(fixture.dom.window.document, "execCommand", {
      configurable: true,
      value: vi.fn(() => false),
    });
    const sendClick = vi.fn();
    fixture.send.addEventListener("click", sendClick);

    const pending = executeClipboardCommand(fixture.dom.window.document, "send", null, false, { read }, {
      nativePastedTextSendTimeoutMs: 5_000,
    });
    await vi.advanceTimersByTimeAsync(6_000);

    await expect(pending).resolves.toEqual({ status: "SENT" });
    expect(read).toHaveBeenCalledTimes(1);
    expect(assignedTextFiles).toHaveLength(1);
    expect(assignedTextFiles[0]?.name).toBe("貼上的文字.txt");
    expect(assignedTextFiles[0]?.size).toBe(new TextEncoder().encode(payload).length);
    expect(cardCount).toBe(1);
    expect(sendClick).toHaveBeenCalledTimes(1);
    expect(fixture.composer.value).toBe("");
  });

  it("recognizes a baseline attachment shell that ChatGPT fills with the text-file handoff", async () => {
    vi.useFakeTimers();
    const fixture = commandFixture();
    const form = fixture.composer.closest("form")!;
    const textInput = fixture.dom.window.document.createElement("input");
    textInput.type = "file";
    textInput.accept = ".txt";
    textInput.hidden = true;
    form.append(textInput);
    const assignedTextFiles: File[] = [];
    Object.defineProperty(textInput, "files", {
      configurable: true,
      get: () => Object.assign([...assignedTextFiles], { item: (index: number) => assignedTextFiles[index] ?? null }) as unknown as FileList,
      set: (files: FileList) => assignedTextFiles.splice(0, assignedTextFiles.length, ...Array.from(files)),
    });
    const placeholder = fixture.dom.window.document.createElement("span");
    placeholder.className = "group/composer-attachment relative block";
    const payload = `# Reused shell regression\n\n${"a long markdown row for attachment handoff\n".repeat(900)}`;
    const read = vi.fn(async () => {
      // ChatGPT can render an empty attachment shell before the extension
      // hands the generated text file to its input. The host then fills this
      // same DOM node instead of replacing it.
      form.append(placeholder);
      return [textItem(fixture.dom, payload)];
    });
    textInput.addEventListener("change", () => {
      placeholder.setAttribute("aria-busy", "true");
      const icon = fixture.dom.window.document.createElement("svg");
      icon.setAttribute("class", "text-file-document");
      const name = fixture.dom.window.document.createElement("button");
      name.setAttribute("aria-label", "貼上的文字(6).txt");
      placeholder.append(icon, name);
      fixture.dom.window.setTimeout(() => {
        placeholder.removeAttribute("aria-busy");
        fixture.send.disabled = false;
      }, 200);
    });
    Object.defineProperty(fixture.dom.window.document, "execCommand", {
      configurable: true,
      value: vi.fn(() => false),
    });
    const sendClick = vi.fn();
    fixture.send.addEventListener("click", sendClick);

    const pending = executeClipboardCommand(fixture.dom.window.document, "send", null, false, { read }, {
      nativePastedTextSendTimeoutMs: 5_000,
      sendTimeoutMs: 500,
    });
    await vi.advanceTimersByTimeAsync(6_000);

    await expect(pending).resolves.toEqual({ status: "SENT" });
    expect(read).toHaveBeenCalledTimes(1);
    expect(assignedTextFiles).toHaveLength(1);
    expect(assignedTextFiles[0]?.name).toBe("貼上的文字.txt");
    expect(placeholder.querySelector("button[aria-label$='.txt' i]")).not.toBeNull();
    expect(sendClick).toHaveBeenCalledTimes(1);
  });
});
