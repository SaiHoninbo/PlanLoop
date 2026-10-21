import { afterEach, describe, expect, it, vi } from "vitest";
import { JSDOM } from "jsdom";
import {
  attachClipboardTextFile,
  attachClipboardImages,
  captureNativeAttachmentObservation,
  findNativeComposerImageIndicator,
  findNativeComposerPastedTextCardIndicator,
  isNativeComposerImageAccepted,
  isNativeComposerPastedTextCardStable,
  isComposerAttachmentReady,
  resolveComposerAttachmentTarget,
  waitForComposerImageAccepted,
  waitForNativeComposerPastedTextCardReady,
  waitForNativeComposerPastedTextCardIndicator,
  waitForComposerAttachmentReady,
} from "../../src/content/chatgpt/clipboardAttachment.js";
import type { ClipboardImage } from "../../src/content/chatgpt/clipboardPayload.js";
import { captureComposerActivationBinding } from "../../src/content/chatgpt/quickActionBar.js";

const originalGlobals = {
  HTMLInputElement: globalThis.HTMLInputElement,
  HTMLTextAreaElement: globalThis.HTMLTextAreaElement,
  HTMLElement: globalThis.HTMLElement,
  Element: globalThis.Element,
  Node: globalThis.Node,
  MutationObserver: globalThis.MutationObserver,
};

interface Fixture {
  dom: JSDOM;
  composer: HTMLTextAreaElement;
  input: HTMLInputElement;
  assignedFiles: File[];
}

function fixture(extra = ""): Fixture {
  const dom = new JSDOM(`<!doctype html><body><main><form data-testid="composer-shell" data-chatgpt-composer data-composer-placement="conversation"><textarea></textarea><input type="file" accept="image/png" hidden>${extra}</form></main></body>`, {
    url: "https://chatgpt.com/c/A",
    pretendToBeVisual: true,
  });
  Object.assign(globalThis, {
    HTMLInputElement: dom.window.HTMLInputElement,
    HTMLTextAreaElement: dom.window.HTMLTextAreaElement,
    HTMLElement: dom.window.HTMLElement,
    Element: dom.window.Element,
    Node: dom.window.Node,
    MutationObserver: dom.window.MutationObserver,
  });
  const assignedFiles: File[] = [];
  class FakeDataTransfer {
    readonly files = Object.assign([] as File[], { item: (index: number) => this.files[index] ?? null }) as unknown as FileList;
    readonly items = {
      add: (file: File) => {
        (this.files as unknown as File[]).push(file);
        return null;
      },
    };
  }
  Object.defineProperty(dom.window, "DataTransfer", { configurable: true, value: FakeDataTransfer });
  const composer = dom.window.document.querySelector<HTMLTextAreaElement>("textarea")!;
  const input = dom.window.document.querySelector<HTMLInputElement>("input[type=file]")!;
  Object.defineProperty(input, "files", {
    configurable: true,
    get: () => Object.assign([...assignedFiles], { item: (index: number) => assignedFiles[index] ?? null }) as unknown as FileList,
    set: (files: FileList) => {
      assignedFiles.splice(0, assignedFiles.length, ...Array.from(files));
    },
  });
  composer.focus();
  return { dom, composer, input, assignedFiles };
}

function image(dom: JSDOM): ClipboardImage {
  return {
    blob: new dom.window.Blob([new Uint8Array([0x89, 0x50, 0x4e, 0x47])], { type: "image/png" }),
    mimeType: "image/png",
    fileName: "clipboard-image.png",
  };
}

afterEach(() => {
  vi.useRealTimers();
  Object.assign(globalThis, originalGlobals);
});

describe("clipboard attachment host seam", () => {
  it("hands plain text off through the current composer’s general file input", () => {
    const current = fixture(`<input type="file" hidden>`);
    const input = current.dom.window.document.querySelectorAll<HTMLInputElement>("input[type=file]")[1]!;
    const assignedTextFiles: File[] = [];
    Object.defineProperty(input, "files", {
      configurable: true,
      get: () => Object.assign([...assignedTextFiles], { item: (index: number) => assignedTextFiles[index] ?? null }) as unknown as FileList,
      set: (files: FileList) => assignedTextFiles.splice(0, assignedTextFiles.length, ...Array.from(files)),
    });
    const binding = captureComposerActivationBinding(current.dom.window.document)!;
    const attempt = attachClipboardTextFile(current.dom.window.document, binding, "x".repeat(32 * 1024 + 1));

    expect(attempt.status).toBe("ATTACHED");
    expect(assignedTextFiles).toHaveLength(1);
    expect(assignedTextFiles[0]?.name).toBe("貼上的文字.txt");
    expect(assignedTextFiles[0]?.type).toBe("text/plain;charset=utf-8");
    expect(assignedTextFiles[0]?.size).toBe(32 * 1024 + 1);
  });

  it("does not route a text document through an image-only input", () => {
    const current = fixture();
    const binding = captureComposerActivationBinding(current.dom.window.document)!;

    expect(attachClipboardTextFile(current.dom.window.document, binding, "large text")).toEqual({
      status: "UNAVAILABLE",
      mutationAttempted: false,
    });
    expect(current.assignedFiles).toHaveLength(0);
  });

  it("stops if the composer route changes during a text-file handoff", () => {
    const current = fixture(`<input type="file" hidden>`);
    const input = current.dom.window.document.querySelectorAll<HTMLInputElement>("input[type=file]")[1]!;
    const assignedTextFiles: File[] = [];
    Object.defineProperty(input, "files", {
      configurable: true,
      get: () => Object.assign([...assignedTextFiles], { item: (index: number) => assignedTextFiles[index] ?? null }) as unknown as FileList,
      set: (files: FileList) => assignedTextFiles.splice(0, assignedTextFiles.length, ...Array.from(files)),
    });
    input.addEventListener("change", () => current.dom.window.history.pushState({}, "", "/c/B"));
    const binding = captureComposerActivationBinding(current.dom.window.document)!;

    expect(attachClipboardTextFile(current.dom.window.document, binding, "large text").status).toBe("STALE");
    expect(assignedTextFiles).toHaveLength(1);
  });

  it("rechecks a generic native shell for a settled image before fallback", () => {
    const { dom } = fixture();
    const binding = captureComposerActivationBinding(dom.window.document)!;
    const observation = captureNativeAttachmentObservation(dom.window.document, binding)!;
    const shell = dom.window.document.createElement("div");
    shell.dataset.testid = "file-preview";
    shell.setAttribute("role", "group");
    shell.className = "group/file-tile";
    const imageElement = dom.window.document.createElement("img");
    imageElement.src = "https://chatgpt.com/backend-api/estuary/content?id=file_fixture";
    shell.append(imageElement);
    dom.window.document.querySelector("form")!.append(shell);

    expect(findNativeComposerImageIndicator(dom.window.document, observation)).toBe(imageElement);
    expect(isNativeComposerImageAccepted(dom.window.document, observation, imageElement)).toBe(true);
  });

  it("does not treat an inherited native file tile as a new image", () => {
    const { dom } = fixture();
    const tile = dom.window.document.createElement("div");
    tile.setAttribute("role", "group");
    tile.className = "group/file-tile";
    const imageElement = dom.window.document.createElement("img");
    imageElement.src = "https://chatgpt.com/backend-api/estuary/content?id=inherited";
    tile.append(imageElement);
    dom.window.document.body.append(tile);
    const binding = captureComposerActivationBinding(dom.window.document)!;
    const observation = captureNativeAttachmentObservation(dom.window.document, binding)!;

    expect(findNativeComposerImageIndicator(dom.window.document, observation)).toBeNull();
    expect(isNativeComposerImageAccepted(dom.window.document, observation, imageElement)).toBe(false);
  });

  it("accepts a new host-owned native file tile rendered outside the composer shell", () => {
    const { dom } = fixture();
    const binding = captureComposerActivationBinding(dom.window.document)!;
    const observation = captureNativeAttachmentObservation(dom.window.document, binding)!;
    const tile = dom.window.document.createElement("div");
    tile.setAttribute("role", "group");
    tile.className = "group/file-tile";
    const imageElement = dom.window.document.createElement("img");
    imageElement.src = "https://chatgpt.com/backend-api/estuary/content?id=outside_shell";
    tile.append(imageElement);
    dom.window.document.body.append(tile);

    expect(observation.shell.contains(tile)).toBe(false);
    expect(findNativeComposerImageIndicator(dom.window.document, observation)).toBe(imageElement);
    expect(isNativeComposerImageAccepted(dom.window.document, observation, imageElement)).toBe(true);
  });

  it("does not treat a local image preview as uploaded until the tile reports completion", () => {
    const { dom } = fixture();
    const binding = captureComposerActivationBinding(dom.window.document)!;
    const observation = captureNativeAttachmentObservation(dom.window.document, binding)!;
    const tile = dom.window.document.createElement("div");
    tile.setAttribute("role", "group");
    tile.className = "group/file-tile";
    const imageElement = dom.window.document.createElement("img");
    imageElement.src = "blob:https://chatgpt.com/local-preview";
    tile.append(imageElement);
    dom.window.document.querySelector("form")!.append(tile);

    expect(isNativeComposerImageAccepted(dom.window.document, observation, imageElement)).toBe(false);
    tile.dataset.uploadState = "complete";
    expect(isNativeComposerImageAccepted(dom.window.document, observation, imageElement)).toBe(true);
  });

  it("does not treat a new native file tile under chat history as the active image", () => {
    const { dom } = fixture();
    const binding = captureComposerActivationBinding(dom.window.document)!;
    const observation = captureNativeAttachmentObservation(dom.window.document, binding)!;
    const message = dom.window.document.createElement("div");
    message.dataset.messageAuthorRole = "assistant";
    const tile = dom.window.document.createElement("div");
    tile.setAttribute("role", "group");
    tile.className = "group/file-tile";
    const imageElement = dom.window.document.createElement("img");
    imageElement.src = "https://chatgpt.com/backend-api/estuary/content?id=history";
    tile.append(imageElement);
    message.append(tile);
    dom.window.document.body.append(message);

    expect(findNativeComposerImageIndicator(dom.window.document, observation)).toBeNull();
    expect(isNativeComposerImageAccepted(dom.window.document, observation, imageElement)).toBe(false);
  });

  it("hands one deterministic File to the unique composer input and waits for a new stable preview", async () => {
    const { dom, input, assignedFiles } = fixture();
    const binding = captureComposerActivationBinding(dom.window.document)!;
    const events: string[] = [];
    input.addEventListener("input", () => events.push("input"));
    input.addEventListener("change", () => {
      events.push("change");
      const preview = dom.window.document.createElement("div");
      preview.dataset.attachmentId = "fixture-only";
      preview.dataset.mimeType = "image/png";
      preview.dataset.uploadState = "complete";
      input.closest("form")!.append(preview);
    });

    const attempt = attachClipboardImages(dom.window.document, binding, [image(dom)]);

    expect(attempt.status).toBe("ATTACHED");
    if (attempt.status !== "ATTACHED") throw new Error("expected attachment receipt");
    expect(events).toEqual(["input", "change"]);
    expect(assignedFiles).toHaveLength(1);
    expect(assignedFiles[0]).toMatchObject({ name: "clipboard-image.png", type: "image/png", lastModified: 0 });
    const ready = await waitForComposerAttachmentReady(dom.window.document, attempt.receipt, 250);
    expect(ready.status).toBe("READY");
    if (ready.status === "READY") {
      expect(isComposerAttachmentReady(dom.window.document, attempt.receipt, ready.indicator)).toBe(true);
    }
  });

  it("fails closed for compatible ambiguity while allowing one compatible plus one incompatible input", async () => {
    const ambiguous = fixture(`<input type="file" accept="image/png" hidden>`);
    const ambiguousBinding = captureComposerActivationBinding(ambiguous.dom.window.document)!;
    expect(resolveComposerAttachmentTarget(ambiguous.dom.window.document, ambiguousBinding, "image/png")).toBeNull();
    expect(attachClipboardImages(ambiguous.dom.window.document, ambiguousBinding, [image(ambiguous.dom)]).mutationAttempted).toBe(false);

    const incompatible = fixture();
    incompatible.input.accept = "image/jpeg";
    const incompatibleBinding = captureComposerActivationBinding(incompatible.dom.window.document)!;
    expect(resolveComposerAttachmentTarget(incompatible.dom.window.document, incompatibleBinding, "image/png")).toBeNull();

    const oneCompatible = fixture(`<input type="file" accept="application/pdf" hidden>`);
    const oneCompatibleBinding = captureComposerActivationBinding(oneCompatible.dom.window.document)!;
    expect(resolveComposerAttachmentTarget(oneCompatible.dom.window.document, oneCompatibleBinding, "image/png")?.input).toBe(oneCompatible.input);
    oneCompatible.input.addEventListener("change", () => {
      const preview = oneCompatible.dom.window.document.createElement("div");
      preview.dataset.attachmentId = "png-only";
      preview.dataset.mimeType = "image/png";
      preview.dataset.uploadState = "complete";
      oneCompatible.input.closest("form")!.append(preview);
    });
    const attempt = attachClipboardImages(oneCompatible.dom.window.document, oneCompatibleBinding, [image(oneCompatible.dom)]);
    expect(attempt.status).toBe("ATTACHED");
    if (attempt.status !== "ATTACHED") throw new Error("expected attachment receipt");
    expect((await waitForComposerAttachmentReady(oneCompatible.dom.window.document, attempt.receipt, 250)).status).toBe("READY");
  });

  it("rejects a nested input whose form attribute points at another form", () => {
    const current = fixture();
    const other = current.dom.window.document.createElement("form");
    other.id = "other-form";
    current.dom.window.document.body.append(other);
    current.input.setAttribute("form", other.id);
    const binding = captureComposerActivationBinding(current.dom.window.document)!;

    expect(resolveComposerAttachmentTarget(current.dom.window.document, binding, "image/png")).toBeNull();
    expect(attachClipboardImages(current.dom.window.document, binding, [image(current.dom)]).mutationAttempted).toBe(false);
  });

  it("does not mutate while an inherited attachment is pending or failed", () => {
    for (const marker of [`<div aria-busy="true"></div>`, `<div data-state="error"></div>`]) {
      const current = fixture(marker);
      const binding = captureComposerActivationBinding(current.dom.window.document)!;
      const attempt = attachClipboardImages(current.dom.window.document, binding, [image(current.dom)]);
      expect(attempt).toEqual({ status: "UNAVAILABLE", mutationAttempted: false });
      expect(current.assignedFiles).toHaveLength(0);
    }
  });

  it("does not treat an inherited attachment or an already-ready send surface as a new image", async () => {
    const { dom } = fixture(`<div data-attachment-id="existing"></div><button data-testid="send-button">Send</button>`);
    const binding = captureComposerActivationBinding(dom.window.document)!;
    const attempt = attachClipboardImages(dom.window.document, binding, [image(dom)]);
    expect(attempt.status).toBe("ATTACHED");
    if (attempt.status !== "ATTACHED") throw new Error("expected attachment receipt");

    expect(await waitForComposerAttachmentReady(dom.window.document, attempt.receipt, 40)).toEqual({ status: "TIMEOUT" });
  });

  it("waits while the new attachment is busy and completes only after the busy marker clears", async () => {
    const { dom, input } = fixture();
    input.addEventListener("change", () => {
      const preview = dom.window.document.createElement("div");
      preview.dataset.attachmentId = "uploading";
      preview.dataset.mimeType = "image/png";
      preview.setAttribute("aria-busy", "true");
      input.closest("form")!.append(preview);
      dom.window.setTimeout(() => {
        preview.removeAttribute("aria-busy");
        preview.dataset.uploadState = "complete";
      }, 35);
    });
    const binding = captureComposerActivationBinding(dom.window.document)!;
    const attempt = attachClipboardImages(dom.window.document, binding, [image(dom)]);
    expect(attempt.status).toBe("ATTACHED");
    if (attempt.status !== "ATTACHED") throw new Error("expected attachment receipt");

    expect((await waitForComposerAttachmentReady(dom.window.document, attempt.receipt, 250)).status).toBe("READY");
  });

  it("waits for the image upload marker to clear before accepting its preview", async () => {
    vi.useFakeTimers();
    const { dom, input } = fixture();
    let uploadCompleted = false;
    input.addEventListener("change", () => {
      const preview = dom.window.document.createElement("div");
      preview.dataset.attachmentId = "accepted-before-upload-complete";
      preview.dataset.mimeType = "image/png";
      preview.dataset.uploadState = "uploading";
      input.closest("form")!.append(preview);
      dom.window.setTimeout(() => {
        uploadCompleted = true;
        preview.dataset.uploadState = "complete";
      }, 35);
    });
    const binding = captureComposerActivationBinding(dom.window.document)!;
    const attempt = attachClipboardImages(dom.window.document, binding, [image(dom)]);
    expect(attempt.status).toBe("ATTACHED");
    if (attempt.status !== "ATTACHED") throw new Error("expected attachment receipt");

    let settled = false;
    const acceptedPromise = waitForComposerImageAccepted(dom.window.document, attempt.receipt, 250)
      .then(result => { settled = true; return result; });
    await vi.advanceTimersByTimeAsync(25);
    expect(settled).toBe(false);
    expect(uploadCompleted).toBe(false);
    await vi.advanceTimersByTimeAsync(100);
    const accepted = await acceptedPromise;
    expect(accepted.status).toBe("READY");
    expect(uploadCompleted).toBe(true);
    if (accepted.status === "READY") {
      expect(accepted.indicator.getAttribute("data-upload-state")).toBe("complete");
    }
  });

  it("waits for a native pasted-text card to clear processing and remain stable", async () => {
    const { dom } = fixture();
    const binding = captureComposerActivationBinding(dom.window.document)!;
    const observation = captureNativeAttachmentObservation(dom.window.document, binding)!;
    const card = dom.window.document.createElement("div");
    card.dataset.testid = "pasted-text-card";
    card.setAttribute("aria-busy", "true");
    card.textContent = "long document";
    dom.window.document.querySelector("form")!.append(card);
    dom.window.setTimeout(() => card.removeAttribute("aria-busy"), 35);

    const ready = await waitForNativeComposerPastedTextCardReady(dom.window.document, observation, card, 250);
    expect(ready.status).toBe("READY");
    expect(isNativeComposerPastedTextCardStable(dom.window.document, observation, card)).toBe(true);
  });

  it("discovers a pasted-text card that materializes after the initial classification fence", async () => {
    vi.useFakeTimers();
    const { dom } = fixture();
    const binding = captureComposerActivationBinding(dom.window.document)!;
    const observation = captureNativeAttachmentObservation(dom.window.document, binding)!;
    const cardPromise = waitForNativeComposerPastedTextCardIndicator(
      dom.window.document,
      observation,
      1_000,
    );
    dom.window.setTimeout(() => {
      const card = dom.window.document.createElement("div");
      card.setAttribute("role", "group");
      card.className = "group/file-tile";
      const icon = dom.window.document.createElement("div");
      icon.dataset.libraryFileIconKind = "document";
      card.append(icon);
      dom.window.document.querySelector("form")!.append(card);
    }, 250);

    await vi.advanceTimersByTimeAsync(500);

    const indicator = await cardPromise;
    expect(indicator).not.toBeNull();
    expect(findNativeComposerPastedTextCardIndicator(dom.window.document, observation)).toBe(indicator);
  });

  it("recognizes the text-field action before the document icon render pass", () => {
    const { dom } = fixture();
    const binding = captureComposerActivationBinding(dom.window.document)!;
    const observation = captureNativeAttachmentObservation(dom.window.document, binding)!;
    const tile = dom.window.document.createElement("div");
    tile.setAttribute("role", "group");
    tile.className = "group/file-tile";
    const action = dom.window.document.createElement("button");
    action.name = "expand-file-tile";
    action.textContent = "顯示於文字欄位";
    tile.append(action);
    dom.window.document.querySelector("form")!.append(tile);

    expect(findNativeComposerPastedTextCardIndicator(dom.window.document, observation)).toBe(tile);
  });

  it("rejects a generic shell as image acceptance even when it is visible", async () => {
    const { dom, input } = fixture();
    input.addEventListener("change", () => {
      const shell = dom.window.document.createElement("div");
      shell.dataset.attachmentId = "generic-shell";
      shell.setAttribute("aria-busy", "true");
      input.closest("form")!.append(shell);
    });
    const binding = captureComposerActivationBinding(dom.window.document)!;
    const attempt = attachClipboardImages(dom.window.document, binding, [image(dom)]);
    expect(attempt.status).toBe("ATTACHED");
    if (attempt.status !== "ATTACHED") throw new Error("expected attachment receipt");
    expect(await waitForComposerImageAccepted(dom.window.document, attempt.receipt, 40)).toEqual({ status: "TIMEOUT" });
  });

  it("reports a new upload error and never converts it into readiness", async () => {
    const { dom, input } = fixture();
    input.addEventListener("change", () => {
      const error = dom.window.document.createElement("div");
      error.dataset.uploadState = "error";
      input.closest("form")!.append(error);
    });
    const binding = captureComposerActivationBinding(dom.window.document)!;
    const attempt = attachClipboardImages(dom.window.document, binding, [image(dom)]);
    expect(attempt.status).toBe("ATTACHED");
    if (attempt.status !== "ATTACHED") throw new Error("expected attachment receipt");

    expect(await waitForComposerAttachmentReady(dom.window.document, attempt.receipt, 250)).toEqual({ status: "FAILED" });
  });

  it("requires a positive completion signal and rejects uploading or hidden controls", async () => {
    const cases = [
      `<div data-attachment-id="pending" data-testid="attachment-uploading"></div>`,
      `<div data-attachment-id="pending" class="uploading"></div>`,
      `<div data-attachment-id="pending"><button aria-label="Remove attachment" hidden></button></div>`,
      `<div data-attachment-id="pending"><button aria-label="Remove attachment" disabled></button></div>`,
    ];
    for (const markup of cases) {
      const current = fixture();
      current.input.addEventListener("change", () => current.input.closest("form")!.insertAdjacentHTML("beforeend", markup));
      const binding = captureComposerActivationBinding(current.dom.window.document)!;
      const attempt = attachClipboardImages(current.dom.window.document, binding, [image(current.dom)]);
      expect(attempt.status).toBe("ATTACHED");
      if (attempt.status !== "ATTACHED") throw new Error("expected attachment receipt");
      expect(await waitForComposerAttachmentReady(current.dom.window.document, attempt.receipt, 40)).toEqual({ status: "TIMEOUT" });
    }
  });

  it("collapses nested indicators into one logical root and rejects a second cross-selector root", async () => {
    const single = fixture();
    single.input.addEventListener("change", () => {
      const root = single.dom.window.document.createElement("div");
      root.dataset.attachmentId = "one";
      root.dataset.mimeType = "image/png";
      root.dataset.uploadState = "complete";
      const child = single.dom.window.document.createElement("div");
      child.dataset.testid = "attachment-ready";
      root.append(child);
      single.input.closest("form")!.append(root);
    });
    const singleBinding = captureComposerActivationBinding(single.dom.window.document)!;
    const singleAttempt = attachClipboardImages(single.dom.window.document, singleBinding, [image(single.dom)]);
    expect(singleAttempt.status).toBe("ATTACHED");
    if (singleAttempt.status !== "ATTACHED") throw new Error("expected attachment receipt");
    expect((await waitForComposerAttachmentReady(single.dom.window.document, singleAttempt.receipt, 250)).status).toBe("READY");

    const multiple = fixture();
    multiple.input.addEventListener("change", () => {
      const first = multiple.dom.window.document.createElement("div");
      first.dataset.attachmentId = "one";
      first.dataset.mimeType = "image/png";
      first.dataset.uploadState = "complete";
      const second = multiple.dom.window.document.createElement("img");
      second.src = "blob:https://chatgpt.com/second";
      multiple.input.closest("form")!.append(first, second);
    });
    const multipleBinding = captureComposerActivationBinding(multiple.dom.window.document)!;
    const multipleAttempt = attachClipboardImages(multiple.dom.window.document, multipleBinding, [image(multiple.dom)]);
    expect(multipleAttempt.status).toBe("ATTACHED");
    if (multipleAttempt.status !== "ATTACHED") throw new Error("expected attachment receipt");
    expect(await waitForComposerAttachmentReady(multiple.dom.window.document, multipleAttempt.receipt, 250)).toEqual({ status: "AMBIGUOUS" });
  });

  it("invalidates the receipt when the same-route composer is replaced", async () => {
    const { dom, composer } = fixture();
    const binding = captureComposerActivationBinding(dom.window.document)!;
    const attempt = attachClipboardImages(dom.window.document, binding, [image(dom)]);
    expect(attempt.status).toBe("ATTACHED");
    if (attempt.status !== "ATTACHED") throw new Error("expected attachment receipt");
    const replacement = dom.window.document.createElement("textarea");
    composer.replaceWith(replacement);
    replacement.focus();

    expect(await waitForComposerAttachmentReady(dom.window.document, attempt.receipt, 250)).toEqual({ status: "STALE" });
  });
});
