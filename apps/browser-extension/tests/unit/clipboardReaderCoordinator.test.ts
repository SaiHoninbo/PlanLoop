import { describe, expect, it, vi } from "vitest";
import { JSDOM } from "jsdom";
import { createClipboardReaderForActivation } from "../../src/content/chatgpt/clipboardReaderCoordinator.js";
import type { ClipboardReader } from "../../src/content/chatgpt/clipboardPayload.js";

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
        images: [{ blob: new Blob([new Uint8Array([1])], { type: "image/png" }), mimeType: "image/png", fileName: "clipboard-image.png" }],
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

  it("does not use the bridge after an explicit page denial or unsupported type", async () => {
    const offscreen = vi.fn(async () => ({ status: "OK", content: { text: "wrong", images: [] } } as const));
    const deniedReader = createClipboardReaderForActivation(
      document(),
      { read: async () => { throw new DOMException("denied", "NotAllowedError"); } },
      { readSnapshot: offscreen },
    );
    await expect(deniedReader.readSnapshot?.()).resolves.toEqual({ status: "DENIED" });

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
    await expect(unsupportedReader.readSnapshot?.()).resolves.toEqual({ status: "UNSUPPORTED", reason: "FILE" });
    expect(offscreen).not.toHaveBeenCalled();
  });
});
