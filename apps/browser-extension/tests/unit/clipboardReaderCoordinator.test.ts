import { describe, expect, it, vi } from "vitest";
import { JSDOM } from "jsdom";
import { createClipboardReaderForActivation } from "../../src/content/chatgpt/clipboardReaderCoordinator.js";
import type { ClipboardReader } from "../../src/content/chatgpt/clipboardPayload.js";

const validPngHeader = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

function document(): Document {
  return new JSDOM("<!doctype html><body></body>").window.document;
}

describe("clipboard reader context coordinator", () => {
  it("keeps a valid page text result on the focused page reader", async () => {
    const offscreen = vi.fn(async () => ({ status: "OK", content: { text: "wrong", images: [] } } as const));
    const reader = createClipboardReaderForActivation(
      document(),
      { readText: async () => "page text" },
      { readSnapshot: offscreen },
    );

    await expect(reader.readSnapshot?.()).resolves.toEqual({
      status: "OK",
      content: { text: "page text", images: [] },
    });
    expect(offscreen).not.toHaveBeenCalled();
  });

  it("uses the offscreen context when the page exposes an empty snapshot", async () => {
    const offscreen = vi.fn(async () => ({
      status: "OK",
      content: {
        text: "",
        images: [{ blob: new Blob([validPngHeader], { type: "image/png" }), mimeType: "image/png", fileName: "clipboard-image.png" }],
      },
    } as const));
    const reader = createClipboardReaderForActivation(
      document(),
      { read: async () => [] },
      { readSnapshot: offscreen },
    );

    const result = await reader.readSnapshot?.();
    expect(result?.status).toBe("OK");
    if (result?.status === "OK") expect(result.content.images).toHaveLength(1);
    expect(offscreen).toHaveBeenCalledTimes(1);
  });

  it("can fail closed on an empty page snapshot when extension fallback is not authorized", async () => {
    const offscreen = vi.fn(async () => ({ status: "OK", content: { text: "bridge", images: [] } } as const));
    const reader = createClipboardReaderForActivation(
      document(),
      { read: async () => [] },
      { readSnapshot: offscreen },
      { allowOffscreenOnPageEmpty: false },
    );

    await expect(reader.readSnapshot?.()).resolves.toEqual({ status: "EMPTY" });
    expect(offscreen).not.toHaveBeenCalled();
  });

  it("does not start offscreen when the page has no Clipboard API and fallback is unauthorized", async () => {
    const offscreen = vi.fn(async () => ({ status: "OK", content: { text: "bridge", images: [] } } as const));
    const reader = createClipboardReaderForActivation(
      document(),
      undefined,
      { readSnapshot: offscreen },
      { allowOffscreenOnPageEmpty: false, allowOffscreenOnPageDenied: false },
    );

    await expect(reader.readSnapshot?.()).resolves.toEqual({ status: "DENIED" });
    expect(offscreen).not.toHaveBeenCalled();
  });

  it("does not use the bridge after an explicit page denial unless authorized", async () => {
    const offscreen = vi.fn(async () => ({ status: "OK", content: { text: "wrong", images: [] } } as const));
    const deniedReader = createClipboardReaderForActivation(
      document(),
      { read: async () => { throw new DOMException("denied", "NotAllowedError"); } },
      { readSnapshot: offscreen },
    );
    await expect(deniedReader.readSnapshot?.()).resolves.toEqual({ status: "DENIED" });

    const authorizedOffscreen = vi.fn(async () => ({
      status: "OK",
      content: {
        text: "",
        images: [{ blob: new Blob([validPngHeader], { type: "image/png" }), mimeType: "image/png", fileName: "clipboard-image.png" }],
      },
    } as const));
    const authorizedDeniedReader = createClipboardReaderForActivation(
      document(),
      { read: async () => { throw new DOMException("denied", "NotAllowedError"); } },
      { readSnapshot: authorizedOffscreen },
      { allowOffscreenOnPageDenied: true },
    );
    await expect(authorizedDeniedReader.readSnapshot?.()).resolves.toMatchObject({ status: "OK" });
    expect(authorizedOffscreen).toHaveBeenCalledTimes(1);

    const unsupportedReader = createClipboardReaderForActivation(
      document(),
      {
        read: async () => [{
          types: ["image/svg+xml"],
          getType: vi.fn(),
          presentationStyle: "unspecified",
        } as unknown as ClipboardItem],
      },
      { readSnapshot: offscreen },
    );
    await expect(unsupportedReader.readSnapshot?.()).resolves.toEqual({ status: "UNSUPPORTED", reason: "IMAGE" });
    expect(offscreen).not.toHaveBeenCalled();
  });

  it("uses one authorized offscreen attempt for a page-hidden unsupported image", async () => {
    const offscreen = vi.fn(async () => ({
      status: "OK",
      content: {
        text: "",
        images: [{ blob: new Blob([validPngHeader], { type: "image/png" }), mimeType: "image/png", fileName: "clipboard-image.png" }],
      },
    } as const));
    const reader = createClipboardReaderForActivation(
      document(),
      {
        read: async () => [{
          types: ["image/tiff"],
          getType: vi.fn(),
          presentationStyle: "unspecified",
        } as unknown as ClipboardItem],
      },
      { readSnapshot: offscreen },
      { allowOffscreenOnPageUnsupportedImage: true },
    );

    await expect(reader.readSnapshot?.()).resolves.toMatchObject({ status: "OK" });
    expect(offscreen).toHaveBeenCalledTimes(1);
  });

  it("uses the denied fallback at most once and preserves offscreen failure", async () => {
    const offscreen = vi.fn(async () => ({ status: "DENIED" } as const));
    const reader = createClipboardReaderForActivation(
      document(),
      { read: async () => { throw new DOMException("denied", "SecurityError"); } },
      { readSnapshot: offscreen },
      { allowOffscreenOnPageDenied: true },
    );

    await expect(reader.readSnapshot?.()).resolves.toEqual({ status: "DENIED" });
    expect(offscreen).toHaveBeenCalledTimes(1);
  });
});
