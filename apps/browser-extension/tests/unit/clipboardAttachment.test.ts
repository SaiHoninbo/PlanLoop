import { afterEach, describe, expect, it, vi } from "vitest";
import { JSDOM } from "jsdom";
import {
  attachClipboardImages,
  isComposerAttachmentReady,
  resolveComposerAttachmentTarget,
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
  const dom = new JSDOM(`<!doctype html><body><main><form data-testid="composer-shell"><textarea></textarea><input type="file" accept="image/png" hidden>${extra}</form></main></body>`, {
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
  it("hands one deterministic File to the unique composer input and waits for a new stable preview", async () => {
    const { dom, input, assignedFiles } = fixture();
    const binding = captureComposerActivationBinding(dom.window.document)!;
    const events: string[] = [];
    input.addEventListener("input", () => events.push("input"));
    input.addEventListener("change", () => {
      events.push("change");
      const preview = dom.window.document.createElement("div");
      preview.dataset.attachmentId = "fixture-only";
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

  it("reports a new upload error and never converts it into readiness", async () => {
    const { dom, input } = fixture();
    input.addEventListener("change", () => {
      const error = dom.window.document.createElement("div");
      error.dataset.state = "error";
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
